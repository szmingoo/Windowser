import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import type { DesktopApp, DesktopWindow, DesktopControl, Step, Sample, DesktopEvent, InstallerResult, BinaryScan, MsiMetadata, ExplorationLogin } from '../shared/windows';

type Registration = Omit<DesktopApp, 'id'> & { key: string; location: string };
export type UninstallRegistration = Registration & { command: string };
export interface UninstallAudit {
  registration: boolean | null;
  services: { name: string; image: string; serviceDll: string }[] | null;
  processes: { name: string; pid: number; path: string }[] | null;
  registryError?: string;
  serviceError?: string;
  processError?: string;
}
const exec = promisify(execFile);
const canonical = (text: string) => path.normalize(text).toLowerCase();
const appId = (key: string) => createHash('sha256').update(canonical(key)).digest('hex').slice(0, 32);
export function explain(error: unknown) { return error instanceof Error ? error.message : String(error); }
export const asImage = (file: Buffer) => 'data:image/png;base64,' + file.toString('base64');

export class Desktop {
  private known = new Map<string, Registration>();
  constructor(private helper: string, private directory: string) {}

  private async invoke<T>(op: string, args = {}, signal?: AbortSignal, timeout = 25000, input?: string): Promise<T> {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const powershell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const request = Buffer.from(JSON.stringify({ op, ...args })).toString('base64');
    const params = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.helper, '-Request', request];
    const options = { signal, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' as const };
    try {
      const result = input === undefined ? await exec(powershell, params, options) : await new Promise<{ stdout: string }>((resolve, reject) => {
        const child = execFile(powershell, params, options, (error, stdout, stderr) => {
          if (error) reject(Object.assign(error, { stderr }));
          else resolve({ stdout });
        });
        child.stdin?.on('error', () => {}); // The exec callback reports early exits.
        child.stdin?.end(input, 'utf8');
      });
      return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
    } catch (error) {
      signal?.throwIfAborted();
      const stderr = (error as { stderr?: string }).stderr?.split(/\r?\n/).find(Boolean);
      throw new Error(stderr || ((error as { killed?: boolean }).killed ? 'Windows 操作超时。' : explain(error)));
    }
  }

  async apps() {
    const entries = await this.invoke<Registration[]>('apps');
    this.known = new Map(entries.filter(entry => entry.name && entry.key &&
      (!entry.path || canonical(entry.path) !== canonical(process.execPath))).map(entry => [appId(entry.key), entry]));
    return [...this.known].map(([id, { name, path, version }]) => ({ id, name, path, version }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  app(id: string) {
    const item = this.known.get(id);
    if (!item) throw new Error('应用清单已变化，请刷新后重新选择。');
    return item;
  }

  async windows(signal?: AbortSignal) {
    const targets = await this.invoke<DesktopWindow[]>('windows', {}, signal);
    return targets.filter(target => canonical(target.path) !== canonical(process.execPath) &&
      !['explorer.exe', 'applicationframehost.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'startmenuexperiencehost.exe'].includes(path.basename(target.path).toLowerCase()));
  }

  check(target: DesktopWindow) {
    if (!target || !Number.isSafeInteger(target.handle) || target.handle <= 0 || !Number.isSafeInteger(target.pid) || target.pid <= 0 ||
        typeof target.started !== 'string' || !/^\d{17,21}$/.test(target.started) || typeof target.path !== 'string') throw new Error('请选择实际运行的应用窗口。');
    if (canonical(target.path) === canonical(process.execPath)) throw new Error('请选择工作台之外的应用窗口。');
    return { handle: target.handle, pid: target.pid, started: target.started };
  }

  inspect(target: DesktopWindow, signal?: AbortSignal) {
    return this.invoke<DesktopControl[]>('inspect', this.check(target), signal);
  }

  async loginForExploration(target: DesktopWindow, login: ExplorationLogin, signal: AbortSignal) {
    const deadline = AbortSignal.timeout(35000);
    const bounded = AbortSignal.any([deadline, signal]);
    try {
      await this.invoke<boolean>('explorationLogin', this.check(target), bounded, 15000,
        JSON.stringify({ username: login.username, password: login.password }));
      let readyHandle: number | undefined;
      let readySince = 0;
      while (true) {
        const windows = (await this.windows(bounded)).filter(item => item.pid === target.pid && item.started === target.started);
        const current = windows.find(item => item.handle === target.handle) ?? (windows.length === 1 ? windows[0] : undefined);
        const ready = current && await this.invoke<boolean>('explorationLoginReady', {
          ...this.check(current), successControl: login.successControl ?? ''
        }, bounded).catch(error => {
          bounded.throwIfAborted();
          // A login window can be replaced between enumeration and inspection.
          if (/目标窗口已关闭|元素不再可用|element not available/i.test(explain(error))) return false;
          throw error;
        });
        if (!ready) readyHandle = undefined;
        else if (readyHandle !== current.handle) { readyHandle = current.handle; readySince = Date.now(); }
        else if (Date.now() - readySince >= 1400) return current;
        await delay(500, undefined, { signal: bounded });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted) throw new Error('未能确认登录成功，探索未启动。请检查账号密码或填写登录成功控件。');
      throw error;
    }
  }

  async capture(target: DesktopWindow, signal?: AbortSignal) {
    const file = path.join(this.directory, randomUUID() + '.png');
    try {
      await this.invoke<number[]>('capture', { ...this.check(target), file }, signal);
      return await fs.readFile(file);
    } finally { await fs.rm(file, { force: true }).catch(() => undefined); }
  }

  async preview(target: DesktopWindow, includeControls = false) {
    const image = await sharp(await this.capture(target)).resize(1400, 1000, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    const controls = includeControls ? await this.inspect(target) : undefined;
    return { image: asImage(image), controls };
  }

  async action(target: DesktopWindow, step: Step, signal?: AbortSignal) {
    step = validateStep(step);
    const identity = this.check(target);
    signal?.throwIfAborted();
    if (step.kind === 'wait') { await delay(step.ms, undefined, { signal }); return; }
    // Let native mouse gestures finish their button-up event when a job is stopped.
    const pointer = 'x' in step;
    await this.invoke('action', { ...step, ...identity }, pointer ? undefined : signal, pointer ? 12000 : 25000);
    signal?.throwIfAborted();
  }

  async sample(target: DesktopWindow, prior: RawSample | undefined, signal?: AbortSignal) {
    const raw = await this.invoke<RawSample>('sample', this.check(target), signal);
    const elapsed = prior ? (raw.time - prior.time) / 1000 : 0;
    const cpuPercent = prior && elapsed > 0 ? Math.min(100, Math.max(0, (raw.cpuSeconds - prior.cpuSeconds) / elapsed / raw.processors * 100)) : null;
    const { time, workingSet, privateBytes, handles, threads, responding } = raw;
    const value: Sample = { time, cpuPercent, workingSet, privateBytes, handles, threads, responding };
    return { raw, value };
  }

  events(target: DesktopWindow, since: string) {
    return this.invoke<DesktopEvent[]>('events', { name: path.basename(target.path), since });
  }

  signature(file: string) { return this.invoke<BinaryScan['signature']>('signature', { path: file }); }
  msiMetadata(file: string) { return this.invoke<MsiMetadata>('msiMetadata', { path: file }); }
  install(file: string) { return this.invoke<InstallerResult>('install', { path: file }, undefined, 120000); }
  async uninstallRegistration(id: string, signal: AbortSignal) {
    const listed = this.app(id);
    const current = await this.invoke<UninstallRegistration>('uninstallRegistration', { key: listed.key }, signal);
    if (current.name !== listed.name || current.version !== listed.version ||
      (current.path && canonical(current.path) === canonical(process.execPath))) {
      throw new Error('应用的注册信息已发生变化，请刷新后重新选择。');
    }
    return current;
  }

  uninstallAudit(key: string, signal: AbortSignal) {
    return this.invoke<UninstallAudit>('uninstallAudit', { key }, signal, 30000);
  }

  uninstall(item: UninstallRegistration, signal: AbortSignal) {
    const { key, name, version, command } = item;
    return this.invoke<InstallerResult>('uninstall', { key, name, version, command }, signal, 16 * 60 * 1000);
  }
}

export interface RawSample extends Omit<Sample, 'cpuPercent'> { cpuSeconds: number; processors: number }

export function validateStep(step: Step): Step {
  if (!step || typeof step !== 'object') throw new Error('脚本中存在无效的操作。');
  if (step.kind === 'wait') {
    if (!Number.isInteger(step.ms) || step.ms < 0 || step.ms > 30000) throw new Error('等待时间须为 0–30000 毫秒。');
    return { kind: step.kind, ms: step.ms };
  }
  if (step.kind === 'invoke' || step.kind === 'text' || step.kind === 'assert') {
    if (typeof step.text !== 'string' || !step.text.trim() || step.text.length > 1000) throw new Error('操作文本须为 1–1000 个字符。');
    if (step.kind === 'text' && step.selector !== undefined) {
      if (typeof step.selector !== 'string' || !step.selector.trim() || step.selector.length > 100) throw new Error('输入框名称须为 1–100 个字符。');
      return { kind: 'text', text: step.text, selector: step.selector.trim() };
    }
    return { kind: step.kind, text: step.text };
  }
  const point = (x: number, y: number) => [x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1);
  if ('x' in step && point(step.x, step.y)) {
    const { kind, x, y } = step;
    if (kind === 'click' || kind === 'hold') return { kind, x, y };
    if (kind === 'drag' && point(step.toX, step.toY)) return { kind, x, y, toX: step.toX, toY: step.toY };
    if (kind === 'scroll' && Number.isInteger(step.delta) && step.delta && Math.abs(step.delta) <= 1200) return { kind, x, y, delta: step.delta };
  }
  throw new Error('脚本包含不支持的操作或无效坐标。');
}

export function describeStep(step: Step) {
  if (step.kind === 'text') return '输入文本';
  if (step.kind === 'invoke') return '点击控件 ' + step.text;
  if (step.kind === 'assert') return '确认控件 ' + step.text;
  if (step.kind === 'wait') return '等待 ' + step.ms + 'ms';
  return { click: '点击', hold: '长按', drag: '拖动', scroll: '滚动' }[step.kind as 'click' | 'hold' | 'drag' | 'scroll'];
}
