import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite } from './atomic-write';
import { describeStep, explain, type Desktop } from './desktop';
import { parseSteps, type DesktopJobs, type Scripts } from './desktop-jobs';
import { updateCheckLabels, updateStages, updateStatusLabels, type OnlineUpdateInput, type OnlineUpdateRun } from '../shared/online-update';
import type { DesktopControl, DesktopWindow } from '../shared/windows';

const pathKey = (value: string) => path.normalize(value).toLowerCase();
const processKey = (target: DesktopWindow) => target.pid + ':' + target.started;
const ticksNow = () => 621355968000000000n + BigInt(Date.now()) * 10000n;
const sameControl = (actual: string, expected: string) => actual.trim().toLowerCase() === expected.toLowerCase();
const hasControl = (controls: DesktopControl[], expected: string) =>
  controls.some(control => sameControl(control.name, expected) || sameControl(control.resource, expected));
const fileVersion = (version: string) => {
  const value = version.trim().toLowerCase();
  const numbers = value.match(/^v?(\d+(?:\s*[.,]\s*\d+){0,3})$/)?.[1];
  return numbers ? numbers.split(/[.,]/).map(part => Number(part)).join('.').replace(/(?:\.0)+$/, '') : value;
};
const escape = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

function requiredText(value: unknown, label: string, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value.trim())) {
    throw new Error(label + '须为 1–' + max + ' 个字符。');
  }
  return value.trim();
}

async function waitFor<T>(signal: AbortSignal, seconds: number, message: string, read: (attempt: AbortSignal) => Promise<T | undefined>): Promise<T> {
  const timeout = AbortSignal.timeout(seconds * 1000);
  const attempt = AbortSignal.any([signal, timeout]);
  try {
    while (!attempt.aborted) {
      const found = await read(attempt);
      attempt.throwIfAborted();
      if (found !== undefined) return found;
      await delay(450, undefined, { signal: attempt });
    }
  } catch (error) {
    if (!attempt.aborted) throw error;
  }
  signal.throwIfAborted();
  throw new Error(message);
}

export class OnlineUpdates {
  private records = new Map<string, OnlineUpdateRun>();
  private active?: { id: string; abort: AbortController; done: Promise<void> };
  get running() { return Boolean(this.active); }

  constructor(private directory: string, private desktop: Desktop, private jobs: DesktopJobs, private scripts: Scripts,
    private openApp: (file: string) => Promise<string>) {
    fs.mkdirSync(directory, { recursive: true });
    for (const file of fs.readdirSync(directory)) {
      if (!/^[a-f\d-]{36}\.json$/i.test(file)) continue;
      try {
        const run: OnlineUpdateRun = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
        if (file !== run.id + '.json' || !Array.isArray(run.checks)) continue;
        if (run.status === 'running') {
          run.status = 'stopped';
          run.ended = new Date().toISOString();
          run.error = '工作台退出导致验收中断。';
          for (const check of run.checks) if (check.status === 'running') check.status = 'stopped';
        }
        this.records.set(run.id, run);
      } catch { /* Other records remain available. */ }
    }
  }

  list() {
    return [...this.records.values()].sort((a, b) => b.started.localeCompare(a.started)).slice(0, 50);
  }

  async stop(id: string) {
    if (this.active?.id !== id) return;
    const { abort, done } = this.active;
    abort.abort();
    await done;
  }

  shutdown() { this.active?.abort.abort(); }

  private save(run: OnlineUpdateRun) {
    atomicWrite(path.join(this.directory, run.id + '.json'), JSON.stringify(run));
  }

  start(input: OnlineUpdateInput) {
    if (this.running || this.jobs.inputBusy) throw new Error('已有测试正在使用桌面窗口，请待其结束后重试。');
    if (!input || !['file', 'control'].includes(input.versionSource)) throw new Error('请选择版本检查方式。');
    const initial = input.target;
    this.desktop.check(initial);
    if (!Number.isInteger(input.seconds) || input.seconds < 30 || input.seconds > 1800) throw new Error('更新时间须为 30–1800 秒。');
    const oldVersion = requiredText(input.oldVersion, '旧版版本');
    const newVersion = requiredText(input.newVersion, '预期新版版本');
    const versionKey = input.versionSource === 'file' ? fileVersion : (value: string) => value.toLowerCase();
    if (versionKey(oldVersion) === versionKey(newVersion)) throw new Error('旧版和预期新版的版本须不同。');
    const account = requiredText(input.accountControl, '登录状态控件');
    const entry = requiredText(input.recordControl, '测试记录控件');
    if (sameControl(account, entry)) throw new Error('请为登录状态和测试记录指定不同的控件。');
    const download = input.downloadControl === undefined ? undefined : requiredText(input.downloadControl, '下载中控件');
    const updatedTitle = input.updatedTitle ? requiredText(input.updatedTitle, '新版窗口标题') : '';
    const updatedPath = input.updatedPath ? requiredText(input.updatedPath, '新版 EXE 路径', 1024) : '';
    if (updatedPath && (!path.isAbsolute(updatedPath) || path.extname(updatedPath).toLowerCase() !== '.exe')) {
      throw new Error('新版 EXE 路径须为绝对路径，并以 .exe 结尾。');
    }
    const loadTrigger = (id: string) => {
      const { info, yaml } = this.scripts.get(id);
      const steps = parseSteps(yaml);
      if (!steps.some(step => ['invoke', 'click', 'hold'].includes(step.kind))) {
        throw new Error('更新脚本「' + info.name + '」须包含点击操作。');
      }
      return { name: info.name, steps };
    };
    const updateScript = loadTrigger(input.scriptId);
    const initialScript = download && input.downloadScriptId ? loadTrigger(input.downloadScriptId) : updateScript;

    const stages: (keyof typeof updateStages)[] = ['baseline', 'trigger'];
    if (download) stages.push('interrupt', 'recover', 'retry');
    stages.push('restart', 'version', 'account', 'record');
    const run: OnlineUpdateRun = { id: randomUUID(), started: new Date().toISOString(), status: 'running',
      target: initial, script: updateScript.name, oldVersion, newVersion, checks: stages.map(stage => ({ stage, status: 'pending' })) };
    this.save(run);
    this.records.set(run.id, run);
    const abort = new AbortController();
    const { signal } = abort;
    const stage = async <T>(operation: () => Promise<T>, detail: (value: T) => string) => {
      signal.throwIfAborted();
      const check = run.checks.find(item => item.status === 'pending')!;
      check.status = 'running';
      this.save(run);
      const value = await operation();
      signal.throwIfAborted();
      check.detail = detail(value);
      check.status = 'passed';
      this.save(run);
      return value;
    };

    const readVersion = async (target: DesktopWindow, expected: string, unexpected: string, attempt: AbortSignal, controls?: DesktopControl[]) => {
      if (input.versionSource === 'file') {
        const actual = await this.desktop.fileVersion(target, attempt);
        if (!actual || fileVersion(actual) !== fileVersion(expected)) {
          throw new Error('预期 EXE 文件版本 ' + expected + '，实际为 ' + (actual || '未提供版本信息') + '。');
        }
        return actual;
      }
      const visible = controls ?? await this.desktop.inspect(target, attempt);
      const match = visible.find(control => sameControl(control.name, expected));
      if (match && !visible.some(control => sameControl(control.name, unexpected))) return match.name;
      return undefined;
    };
    const verifyOld = async (target: DesktopWindow, attempt: AbortSignal) => {
      const controls = await this.desktop.inspect(target, attempt);
      const version = await readVersion(target, oldVersion, newVersion, attempt, controls);
      if (!version) throw new Error('未看到旧版版本控件「' + oldVersion + '」。');
      if (!hasControl(controls, account)) throw new Error('未看到登录状态控件「' + account + '」。');
      if (!hasControl(controls, entry)) throw new Error('未看到测试记录控件「' + entry + '」。');
      if (download && hasControl(controls, download)) throw new Error('下载控件在触发更新前已出现，请先恢复更新前的页面。');
      return '版本 ' + version + ' · 已看到「' + account + '」和「' + entry + '」';
    };
    const trigger = async (target: DesktopWindow, script: typeof updateScript) => {
      const after = ticksNow();
      for (const step of script.steps) {
        try { await this.desktop.action(target, step, signal); }
        catch (error) { throw new Error(describeStep(step) + ' · ' + explain(error)); }
      }
      return after;
    };
    const findWindow = async (exe: string, after: bigint, title: string, attempt: AbortSignal, process?: DesktopWindow) => {
      const candidates = (await this.desktop.windows(attempt)).filter(window => pathKey(window.path) === pathKey(exe) &&
        BigInt(window.started) >= after && (!title || window.title.toLowerCase().includes(title.toLowerCase())) &&
        (!process || processKey(window) === processKey(process)));
      if (candidates.length === 1) return candidates[0];
      const main = candidates.filter(window => window.title === initial.title);
      return main.length === 1 ? main[0] : undefined;
    };
    const waitExit = (target: DesktopWindow, seconds: number) =>
      waitFor(signal, seconds, '原应用进程未退出。若应用最小化到了托盘，请确认它已退出。', async attempt =>
        await this.desktop.processAlive(target, attempt) ? undefined : true);

    const execution = this.jobs.exclusive(run.id, async () => {
      const old = await stage(async () => {
        const target = (await this.desktop.windows(signal)).find(window => window.handle === initial.handle && processKey(window) === processKey(initial));
        if (!target) throw new Error('旧版窗口已关闭，请刷新后重新选择。');
        run.target = target;
        return { target, result: await verifyOld(target, signal) };
      }, value => value.result);
      let target = old.target;
      let after = await stage(() => trigger(target, initialScript), () => initialScript.name);

      if (download) {
        await stage(async () => {
          await waitFor(signal, input.seconds, '未观察到下载控件「' + download + '」，未触发关闭。', async attempt => {
            const controls = await this.desktop.inspect(target, attempt);
            return hasControl(controls, download) ? true : undefined;
          });
          await this.desktop.closeWindow(target, signal);
          await waitExit(target, 20);
        }, () => '已看到「' + download + '」并正常关闭旧版进程');

        target = await stage(async () => {
          const opened = ticksNow();
          signal.throwIfAborted();
          const error = await this.openApp(target.path);
          if (error) throw new Error('无法重启旧版应用 · ' + error);
          let lastIssue = '';
          try {
            return await waitFor(signal, 30, '未找到可用的旧版窗口。', async attempt => {
              const restarted = await findWindow(target.path, opened, '', attempt);
              if (!restarted) return undefined;
              try { await verifyOld(restarted, attempt); return restarted; }
              catch (error) { lastIssue = explain(error); return undefined; }
            });
          } catch (error) {
            signal.throwIfAborted();
            throw new Error(lastIssue || explain(error));
          }
        }, value => '旧版 ' + oldVersion + ' · 登录状态和测试记录保留 · PID ' + value.pid);
        after = await stage(() => trigger(target, updateScript), () => updateScript.name);
      }

      const exe = updatedPath || old.target.path;
      let exited = false;
      const restarted = await stage(async () => {
        try {
          return await waitFor(signal, input.seconds, '未找到更新后的应用窗口。请检查新版 EXE 路径和窗口标题；若应用未自动启动，可手动打开。', async attempt => {
            if (!exited) exited = !await this.desktop.processAlive(target, attempt);
            return exited ? findWindow(exe, after, updatedTitle, attempt) : undefined;
          });
        } catch (error) {
          if (!exited && !signal.aborted) throw new Error('旧版未在等待时间内退出 · ' + explain(error));
          throw error;
        }
      }, value => value.title + ' · PID ' + value.pid + ' · ' + value.path);

      await stage(() => waitFor(signal, 20, '未能确认新版窗口的版本「' + newVersion + '」。', async attempt => {
        const window = await findWindow(exe, after, updatedTitle, attempt, restarted);
        return window ? readVersion(window, newVersion, oldVersion, attempt) : undefined;
      }), value => value);
      const verifyControl = (control: string) => waitFor(signal, 20, '重启后未看到「' + control + '」。', async attempt => {
        const window = await findWindow(exe, after, updatedTitle, attempt, restarted);
        return window && hasControl(await this.desktop.inspect(window, attempt), control) ? control : undefined;
      });
      await stage(() => verifyControl(account), value => value);
      await stage(() => verifyControl(entry), value => value);
      run.status = 'passed';
    });

    const done = execution.catch(error => {
      const status = signal.aborted ? 'stopped' : 'failed';
      run.status = status;
      run.error = signal.aborted ? '已停止验收。应用自身的更新可能仍在进行。' : explain(error);
      const check = run.checks.find(item => item.status === 'running');
      if (check) { check.status = status; check.detail = run.error; }
    }).finally(() => {
      run.ended = new Date().toISOString();
      try { this.save(run); }
      catch (error) { run.error = [run.error, '保存验收记录失败 · ' + explain(error)].filter(Boolean).join('\n'); }
      this.active = undefined;
    });
    this.active = { id: run.id, abort, done };
    return run;
  }

  report(id: string) {
    const run = this.records.get(id);
    if (!run || run.status === 'running') throw new Error('找不到已结束的验收记录。');
    const rows = run.checks.map(check => '<tr><th scope="row">' + updateStages[check.stage] + '</th><td>' +
      updateCheckLabels[check.status] + '</td><td>' + escape(check.detail || '—') + '</td></tr>').join('');
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>在线更新验收 · Windowser</title>
<style>body{max-width:950px;margin:48px auto;padding:0 20px;color:#342444;font:15px/1.55 'Segoe UI',sans-serif}table{width:100%;border-collapse:collapse}th,td{padding:12px;text-align:left;border-bottom:1px solid #e8dfef;overflow-wrap:anywhere}thead{background:#f3ecfb}th:first-child{min-width:110px}td:nth-child(2){white-space:nowrap}</style>
<h1>在线更新验收</h1><p>${escape(run.target.title)} · ${updateStatusLabels[run.status]} · ${escape(run.oldVersion)} → ${escape(run.newVersion)}</p>
<p>${escape(new Date(run.started).toLocaleString('zh-CN'))} · 更新脚本 ${escape(run.script)}</p>
${run.error ? '<p role="alert">' + escape(run.error) + '</p>' : ''}
<table><thead><tr><th scope="col">检查</th><th scope="col">结果</th><th scope="col">详情</th></tr></thead><tbody>${rows}</tbody></table></html>`;
  }
}
