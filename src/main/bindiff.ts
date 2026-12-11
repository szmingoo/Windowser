import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { atomicWrite } from './atomic-write';
import { escapeHtml, htmlReport } from './desktop-jobs';
import { runTool, type ExternalTools } from './external-tools';
import type { DeepComparison } from '../shared/windows';

const previewLimit = 500;
function summarize(database: string) {
  const db = new DatabaseSync(database, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const meta = db.prepare('SELECT version, similarity, confidence FROM metadata LIMIT 1').get();
    if (!meta || !Number.isFinite(meta.similarity) || !Number.isFinite(meta.confidence)) throw new Error('该文件没有有效的 BinDiff 概要。');
    const files = db.prepare('SELECT functions + COALESCE(libfunctions,0) AS total FROM file ORDER BY id LIMIT 2').all();
    const counts = db.prepare('SELECT COUNT(*) AS matched, SUM(CASE WHEN similarity < 1 OR flags != 0 THEN 1 ELSE 0 END) AS changed FROM function').get()!;
    const matched = Number(counts.matched), changed = Number(counts.changed || 0);
    const matches = db.prepare('SELECT printf(' + "'0x%X'" + ', address1) AS beforeAddress, printf(' + "'0x%X'" +
      ', address2) AS afterAddress, name1, name2, similarity, confidence, flags FROM function ORDER BY (similarity < 1 OR flags != 0) DESC, similarity, id LIMIT ?').all(previewLimit)
      .map(row => ({ beforeAddress: String(row.beforeAddress), afterAddress: String(row.afterAddress), beforeName: String(row.name1 || ''),
        afterName: String(row.name2 || ''), similarity: Number(row.similarity), confidence: Number(row.confidence), flags: Number(row.flags) }));
    return { version: String(meta.version || 'BinDiff'), similarity: Number(meta.similarity), confidence: Number(meta.confidence),
      matched, changed, beforeUnmatched: files[0] ? Math.max(0, Number(files[0].total) - matched) : null,
      afterUnmatched: files[1] ? Math.max(0, Number(files[1].total) - matched) : null, matches };
  } finally { db.close(); }
}

export class BinDiff {
  private active = false;
  constructor(private directory: string, private tools: ExternalTools) { fs.mkdirSync(directory, { recursive: true }); }
  latest(): DeepComparison | null {
    const dirs = fs.readdirSync(this.directory, { withFileTypes: true });
    let latest: DeepComparison | null = null;
    for (const item of dirs) {
      if (!item.isDirectory() || !/^[a-f\d-]{36}$/.test(item.name)) continue;
      try {
        const result: DeepComparison = JSON.parse(fs.readFileSync(path.join(this.directory, item.name, 'record.json'), 'utf8'));
        if (result.id === item.name && (!latest || result.time > latest.time)) latest = result;
      } catch { /* Ignore incomplete and unreadable work directories. */ }
    }
    return latest;
  }
  async compare(before: string, after: string, source: 'exe' | 'export') {
    if (this.active) throw new Error('已有 BinDiff 深度对比正在执行。');
    const tool = this.tools.require('bindiff');
    const ghidra = source === 'exe' ? this.tools.require('ghidra') : undefined;
    const id = randomUUID();
    const work = path.join(this.directory, id);
    this.active = true;
    try {
      await fs.promises.mkdir(work);
      for (const [side, input] of [['baseline', before], ['target', after]]) {
        const requiredExtension = ghidra ? '.exe' : '.binexport';
        const size = (await fs.promises.stat(input)).size;
        if (path.extname(input).toLowerCase() !== requiredExtension || size === 0 || size > 2 * 1024 ** 3) {
          throw new Error('请选择有效的输入文件，大小须在 1 B–2 GiB 范围内。');
        }
        const result = path.join(work, side + '.BinExport');
        if (ghidra) {
          const staged = path.join(work, side + '.exe');
          await fs.promises.copyFile(input, staged);
          try {
            await runTool(ghidra, [work, 'ghidra-' + side, '-import', staged, '-deleteProject', '-analysisTimeoutPerFile', '600',
              '-postScript', 'BinExport.java', result], { cwd: work, timeout: 660000 });
          } catch (error) {
            throw new Error('Ghidra 导出失败。请检查 JDK 和已启用的 BinExport 扩展。' + (error instanceof Error ? ' ' + error.message : ''));
          } finally { await fs.promises.rm(staged, { force: true }); }
        } else await fs.promises.copyFile(input, result);
        if (!fs.existsSync(result)) throw new Error('Ghidra 没有生成 .BinExport 文件。请检查 BinExport 扩展。');
      }
      await runTool(tool, ['--primary=' + path.join(work, 'baseline.BinExport'), '--secondary=' + path.join(work, 'target.BinExport'),
        '--output_dir=' + work, '--output_format=bin'], { cwd: work, timeout: 600000 });
      const resultFile = (await fs.promises.readdir(work)).find(name => name.toLowerCase().endsWith('.bindiff'));
      if (!resultFile) throw new Error('BinDiff 没有生成 .BinDiff 结果。');
      const file = path.join(work, resultFile);
      const result: DeepComparison = { id, time: new Date().toISOString(), before: path.basename(before), after: path.basename(after), ...summarize(file) };
      atomicWrite(path.join(work, 'record.json'), JSON.stringify(result));
      return result;
    } finally { this.active = false; }
  }
  private record(id: string) {
    if (typeof id !== 'string' || !/^[a-f\d-]{36}$/.test(id)) throw new Error('无效的深度对比记录。');
    const root = path.join(this.directory, id);
    const record: DeepComparison = JSON.parse(fs.readFileSync(path.join(root, 'record.json'), 'utf8'));
    return { root, record };
  }
  raw(id: string) {
    const { root } = this.record(id);
    const output = fs.readdirSync(root).find(file => file.toLowerCase().endsWith('.bindiff'));
    if (!output) throw new Error('找不到原始 BinDiff 结果。');
    return path.join(root, output);
  }
  html(id: string) {
    const { record } = this.record(id);
    const pct = (score: number) => (score * 100).toFixed(2) + '%';
    return htmlReport('BinDiff 深度对比', '<p>' + escapeHtml(record.before) + ' → ' + escapeHtml(record.after) +
      '</p><p>' + escapeHtml(record.version) + ' · 相似度 ' + pct(record.similarity) + ' · 置信度 ' + pct(record.confidence) +
      '</p><p>匹配 ' + record.matched + ' 个 · 变化 ' + record.changed + ' 个 · 基准未配对 ' + (record.beforeUnmatched ?? '—') +
      ' 个 · 新版未配对 ' + (record.afterUnmatched ?? '—') + ' 个</p><p>显示前 ' + record.matches.length + ' 个匹配项。</p>' +
      '<table><thead><tr><th>基准函数</th><th>新版函数</th><th>相似度</th><th>置信度</th><th>变化标记</th></tr></thead><tbody>' +
      record.matches.map(match => '<tr><td>' + escapeHtml(match.beforeAddress + ' ' + match.beforeName) + '</td><td>' +
        escapeHtml(match.afterAddress + ' ' + match.afterName) + '</td><td>' + pct(match.similarity) + '</td><td>' + pct(match.confidence) +
        '</td><td>' + match.flags + '</td></tr>').join('') + '</tbody></table>');
  }
}
