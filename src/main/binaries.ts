import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicWrite } from './atomic-write';
import { type Desktop } from './desktop';
import { escapeHtml, htmlReport } from './desktop-jobs';
import { runTool, type ExternalTools } from './external-tools';
import { msiFields, type BinaryInfo, type BinaryDiff, type BinaryScan, type MsiInfo, type PeSection, type XraySupplement } from '../shared/windows';

const maxFileSize = 4 * 1024 ** 3;

async function hashRange(filename: string, start?: number, end?: number) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filename, { start, end })) hash.update(chunk);
  return hash.digest('hex');
}

export async function readBinary(file: string): Promise<BinaryInfo> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const start = await handle.stat();
    const { size } = start;
    if (!start.isFile() || size < 96 || size > maxFileSize) throw new Error('文件大小超出 Windows PE 检查范围（96 B–4 GiB）。');
    async function read(offset: number, length: number) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > size) throw new Error('PE 标头或节范围无效。');
      const buffer = Buffer.alloc(length);
      if ((await handle.read(buffer, 0, length, offset)).bytesRead !== length) throw new Error('读取 PE 时文件已变化。');
      return buffer;
    }
    const dos = await read(0, 64);
    const offset = dos.readUInt32LE(60);
    if (dos.readUInt16LE(0) !== 0x5a4d || offset < 64) throw new Error('文件不是有效的 Windows PE 可执行程序。');
    const pe = await read(offset, 24);
    if (pe.readUInt32LE(0) !== 0x4550) throw new Error('文件缺少有效的 PE 标记。');
    const count = pe.readUInt16LE(6), headerSize = pe.readUInt16LE(20);
    if (count < 1 || count > 96 || headerSize < 72) throw new Error('PE 节数量或可选头长度无效。');
    const header = await read(offset + 24, headerSize);
    const magic = header.readUInt16LE(0);
    if (magic !== 0x10b && magic !== 0x20b) throw new Error('文件缺少受支持的 PE32 或 PE32+ 标头。');
    const dll = header.readUInt16LE(70);
    const machine = pe.readUInt16LE(4);
    const architecture = ({ 332: 'x86', 34404: 'x64', 43620: 'ARM64', 452: 'ARM' } as Record<number, string>)[machine] ?? '0x' + machine.toString(16);
    const sectionTable = await read(offset + 24 + headerSize, count * 40);
    const sections: PeSection[] = [];
    const names = new Map<string, number>();
    let total = 0;
    for (let i = 0; i < count; i++) {
      const entry = sectionTable.subarray(i * 40, (i + 1) * 40);
      const name = entry.toString('ascii', 0, 8).replace(/\0.*$/, '') || '(未命名)';
      const number = (names.get(name) || 0) + 1;
      names.set(name, number);
      const rawOffset = entry.readUInt32LE(20), rawSize = entry.readUInt32LE(16);
      total += rawSize;
      if (rawSize && (rawOffset + rawSize > size || total > size * 2)) throw new Error('PE 节包含无效或重叠的数据范围。');
      sections.push({ name: number === 1 ? name : name + ' #' + number, size: rawSize, virtualSize: entry.readUInt32LE(8),
        hash: rawSize ? await hashRange(file, rawOffset, rawOffset + rawSize - 1) : createHash('sha256').digest('hex') });
    }
    const hash = await hashRange(file);
    const current = await fs.promises.stat(file);
    if (start.mtimeMs !== current.mtimeMs || start.size !== current.size || start.ino !== current.ino) throw new Error('文件在读取期间已变化，请重试。');
    return { file: path.basename(file), hash, size, architecture, format: magic === 0x20b ? 'PE32+' : 'PE32',
      flags: { ASLR: Boolean(dll & 0x40), DEP: Boolean(dll & 0x100), CFG: Boolean(dll & 0x4000), HighEntropyVA: Boolean(dll & 0x20) }, sections };
  } finally { await handle.close(); }
}

export class Binaries {
  private diffs = new Map<string, BinaryDiff>();
  private scans = new Map<string, BinaryScan>();
  constructor(private dir: string, private desktop: Desktop, private tools: ExternalTools) {
    fs.mkdirSync(dir, { recursive: true });
    for (const file of fs.readdirSync(dir)) {
      if (!/^(scan|diff)-[a-f\d-]{36}\.json$/i.test(file)) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (file === 'scan-' + data.id + '.json') this.scans.set(data.id, data);
        if (file === 'diff-' + data.id + '.json') this.diffs.set(data.id, data);
      } catch { /* Other inspection results remain accessible. */ }
    }
  }
  list() { return [...this.scans.values()].sort((a, b) => b.time.localeCompare(a.time)); }
  async scan(file: string, supplemental = false) {
    const extension = path.extname(file).toLowerCase();
    if (extension !== '.exe' && extension !== '.msi') throw new Error('请选择 EXE 或 MSI 文件。');
    const start = await fs.promises.stat(file);
    if (!start.isFile() || !start.size || start.size > maxFileSize) throw new Error('请选择有效且不超过 4 GiB 的 EXE 或 MSI 文件。');

    let binary: BinaryInfo | MsiInfo;
    if (extension === '.msi') {
      const metadata = await this.desktop.msiMetadata(file);
      binary = { ...metadata, format: 'MSI', file: path.basename(file), hash: await hashRange(file), size: start.size };
    } else {
      binary = await readBinary(file);
    }
    const signature = await this.desktop.signature(file);
    const record: BinaryScan = { id: randomUUID(), time: new Date().toISOString(), binary, signature };
    if (supplemental && binary.format === 'MSI') record.xraySkipped = true;
    else if (supplemental) {
      try {
        const output = await runTool(this.tools.require('xray'), [file, '--json', '--max-strings', '30'], { cwd: this.dir, timeout: 180000 });
        record.xray = readXray(output, binary.hash);
      } catch (error) { record.xrayError = error instanceof Error ? error.message : String(error); }
    }
    const current = await fs.promises.stat(file);
    if (start.mtimeMs !== current.mtimeMs || start.size !== current.size || start.ino !== current.ino || start.dev !== current.dev) {
      throw new Error('文件在扫描期间已变化，请重试。');
    }
    atomicWrite(path.join(this.dir, 'scan-' + record.id + '.json'), JSON.stringify(record));
    this.scans.set(record.id, record);
    return record;
  }
  async diff(base: string, latest: string) {
    const [before, after] = await Promise.all([readBinary(base), readBinary(latest)]);
    const names = new Set([...before.sections, ...after.sections].map(item => item.name));
    const sections: BinaryDiff['sections'] = [...names].map(name => {
      const left = before.sections.find(section => section.name === name);
      const right = after.sections.find(section => section.name === name);
      return { name, before: left, after: right, status: !left ? '新增' : !right ? '移除' :
        left.hash === right.hash && left.virtualSize === right.virtualSize ? '相同' : '变化' };
    });
    const diff = { id: randomUUID(), before, after, sections };
    atomicWrite(path.join(this.dir, 'diff-' + diff.id + '.json'), JSON.stringify(diff));
    this.diffs.set(diff.id, diff);
    return diff;
  }
  report(id: string) {
    const diff = this.diffs.get(id);
    const scan = this.scans.get(id);
    if (!diff && !scan) throw new Error('找不到扫描或对比报告。');
    const facts = (file: BinaryInfo | MsiInfo) => '<h2>' + escapeHtml(file.file) + '</h2><p>' +
      [file.format, file.format === 'MSI' ? '' : file.architecture, file.size + ' B'].filter(Boolean).join(' · ') +
      '</p><p>SHA-256 <code>' + file.hash + '</code></p>';
    const binary = (file: BinaryInfo) => facts(file) + '<p>' +
      Object.entries(file.flags).map(([key, value]) => key + ' ' + (value ? '已声明' : '未声明')).join(' · ') + '</p>';
    if (scan) {
      const signature = '<p>Authenticode ' + escapeHtml([scan.signature.status, scan.signature.signer, scan.signature.message].filter(Boolean).join(' · ')) + '</p>';
      const file = scan.binary;
      if (file.format === 'MSI') {
        const metadata = msiFields(file).map(([label, value]) =>
          '<tr><th scope="row">' + label + '</th><td>' + escapeHtml(value || '—') + '</td></tr>').join('');
        return htmlReport('MSI 安全扫描', facts(file) + signature + '<h2>安装包元数据</h2><table><tbody>' + metadata + '</tbody></table>' +
          (scan.xraySkipped ? '<p>exe-xray 补充扫描适用于 EXE。</p>' : ''));
      }
      return htmlReport('EXE 安全扫描', binary(file) + signature + '<p>标记反映 PE 文件头的声明。签名结果来自 Windows Authenticode。</p>' +
        '<table><thead><tr><th>节名</th><th>大小</th><th>SHA-256</th></tr></thead><tbody>' +
        file.sections.map(section => '<tr><td>' + escapeHtml(section.name) + '</td><td>' + section.size + '</td><td>' + section.hash + '</td></tr>').join('') + '</tbody></table>' +
        (scan.xray ? '<h2>exe-xray 补充证据</h2><p>启发式评分 ' + (scan.xray.score ?? '—') + '</p><pre>' + escapeHtml(scan.xray.evidence) + '</pre>' :
          scan.xrayError ? '<p>exe-xray 未生成补充结果 · ' + escapeHtml(scan.xrayError) + '</p>' : ''));
    }
    return htmlReport('EXE 版本差异', binary(diff!.before) + binary(diff!.after) + '<p>文件内容' + (diff!.before.hash === diff!.after.hash ? '相同' : '不同') + '</p>' +
      '<table><thead><tr><th>节名</th><th>变化</th><th>旧版 SHA-256</th><th>新版 SHA-256</th></tr></thead><tbody>' +
      diff!.sections.map(section => '<tr><td>' + escapeHtml(section.name) + '</td><td>' + section.status +
        '</td><td>' + (section.before?.hash || '—') + '</td><td>' + (section.after?.hash || '—') + '</td></tr>').join('') + '</tbody></table>');
  }
}

function readXray(output: string, expectedHash: string): XraySupplement {
  const value = JSON.parse(output.replace(/^\uFEFF/, ''));
  if (value?.tool?.name !== 'exe-xray' || value?.file?.sha256?.toLowerCase() !== expectedHash) {
    throw new Error('exe-xray 返回的报告与所选 EXE 不匹配。');
  }
  const text = (data: unknown) => typeof data === 'string' ? data.slice(0, 1000) : '';
  const count = (data: unknown) => typeof data === 'number' && Number.isSafeInteger(data) && data >= 0 ? data : 0;
  const signals = Array.isArray(value.risk?.signals) ? value.risk.signals.slice(0, 80).map((item: unknown) =>
    typeof item === 'string' ? text(item) : text(JSON.stringify(item))) : [];
  return { version: text(value.tool.version), score: Number.isFinite(value.risk?.score) ? Number(value.risk.score) : null,
    level: text(value.risk?.level), summary: text(value.verdict?.summary), packing: text(value.packing?.verdict),
    signature: text(value.signature?.status), dlls: count(value.imports?.dll_count), imports: count(value.imports?.function_count),
    categories: Object.keys(value.imports?.categories || {}).slice(0, 50), signals, evidence: JSON.stringify({
      tool: value.tool, pe: value.pe, signature: value.signature, imports: value.imports, strings: value.strings,
      packing: value.packing, risk: value.risk, verdict: value.verdict
    }, null, 2).slice(0, 400000) };
}
