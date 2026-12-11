import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { atomicWrite } from './atomic-write';
import type { ExternalTool, ExternalToolPaths, ExternalToolState } from '../shared/windows';

const names: Record<ExternalTool, string> = {
  bindiff: 'bindiff.exe', ghidra: 'analyzeHeadless.bat', xray: 'exe-xray.exe', testar: 'testar.bat'
};
const system = process.env.SystemRoot || 'C:\\Windows';

export class ExternalTools {
  private file: string;
  private configured: ExternalToolPaths = {};
  constructor(directory: string, private bundledXray: string) {
    this.file = path.join(directory, 'windows-tools.json');
    try { this.configured = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  name(tool: ExternalTool) {
    if (!Object.hasOwn(names, tool)) throw new Error('未知的 Windows 测试工具。');
    return names[tool];
  }
  state(): ExternalToolState {
    const result: ExternalToolState = { xrayBundled: false };
    for (const tool of Object.keys(names) as ExternalTool[]) {
      const name = names[tool];
      const entries = [this.configured[tool]];
      if (tool === 'xray') entries.unshift(this.bundledXray);
      if (tool === 'bindiff' && process.env.ProgramFiles) entries.push(path.join(process.env.ProgramFiles, 'BinDiff', 'bin', name));
      if (tool === 'xray' || tool === 'bindiff') {
        for (const folder of (process.env.Path || '').split(path.delimiter).filter(path.isAbsolute)) entries.push(path.join(folder, name));
      }
      result[tool] = entries.find(file => {
        if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
        try { return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true; }
        catch { return false; }
      });
    }
    result.xrayBundled = result.xray === this.bundledXray;
    return result;
  }
  save(tool: ExternalTool, file: string) {
    if (path.basename(file).toLowerCase() !== this.name(tool).toLowerCase() || !fs.statSync(file).isFile()) {
      throw new Error('请选择实际安装的 ' + this.name(tool) + '。');
    }
    const next = { ...this.configured, [tool]: file };
    atomicWrite(this.file, JSON.stringify(next));
    this.configured = next;
    return this.state();
  }
  require(tool: ExternalTool) {
    const file = this.state()[tool];
    if (!file) throw new Error('请先选择已安装的 ' + this.name(tool) + '。');
    return file;
  }
}

export function runTool(file: string, args: string[], options: {
  cwd: string; signal?: AbortSignal; timeout: number;
  log?: (text: string) => void; outputLimit?: number;
}) {
  options.signal?.throwIfAborted();
  const batch = path.extname(file).toLowerCase() === '.bat';
  let command = file;
  let argv = args;
  if (batch) {
    // cmd.exe expands these characters even in certain quoted batch arguments.
    if ([file, options.cwd, ...args].some(text => /["%!^&|<>\r\n\0]/.test(text))) {
      throw new Error('批处理工具、工作目录或窗口标题包含 CMD 特殊字符，请使用普通路径或窗口标题。');
    }
    command = path.join(system, 'System32', 'cmd.exe');
    argv = ['/d', '/v:off', '/s', '/c', '"' + [file, ...args].map(value => '"' + value + '"').join(' ') + '"'];
  }
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, argv, {
      cwd: options.cwd, windowsHide: true, windowsVerbatimArguments: batch,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let bytes = 0;
    let stopped: Error | undefined;
    const stop = (error: Error) => {
      if (stopped) return;
      stopped = error;
      if (!child.pid) return;
      if (batch) {
        const kill = spawn(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        kill.once('error', () => child.kill());
        kill.once('close', code => { if (code) child.kill(); });
      } else child.kill();
    };
    const abort = () => stop(new Error('操作已停止。'));
    const timer = setTimeout(() => stop(new Error('工具执行超时。')), options.timeout);
    options.signal?.addEventListener('abort', abort, { once: true });
    const collect = (stream: Buffer[], data: Buffer) => {
      if (stopped) return;
      bytes += data.length;
      if (bytes > (options.outputLimit || 16 * 1024 * 1024)) { stop(new Error('工具输出超出允许大小。')); return; }
      stream.push(data);
      options.log?.(data.toString('utf8'));
    };
    child.stdout.on('data', data => collect(stdout, data));
    child.stderr.on('data', data => collect(stderr, data));
    child.once('error', error => { stopped ||= error; });
    child.once('close', code => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (stopped) { reject(stopped); return; }
      const output = Buffer.concat(stdout).toString('utf8');
      if (code !== 0) {
        const detail = (Buffer.concat(stderr).toString('utf8').trim() || output.trim()).slice(-1000);
        reject(new Error(path.basename(file) + ' 退出码 ' + code + (detail ? ' · ' + detail : '')));
      } else resolve(output);
    });
  });
}
