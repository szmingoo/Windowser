import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite } from './atomic-write';
import { explain, type Desktop, type UninstallAudit } from './desktop';
import type { DesktopJobs } from './desktop-jobs';
import { hiddenProcesses, inspectFiles, relatedProcesses, relatedServices, sameFile, uninstallScope,
  type FileEvidence, type UninstallScope } from './uninstall-evidence';
import { uninstallChecks, uninstallCheckStates, uninstallRunStates, type UninstallCheck, type UninstallReport } from '../shared/uninstall';

interface Baseline {
  files: FileEvidence;
  services: string[];
  processes: number;
}
interface Entry {
  report: UninstallReport;
  scope?: UninstallScope;
  before?: Baseline;
  booted?: number;
}

const booted = () => Date.now() - os.uptime() * 1000;
const needsReboot = (code?: number) => code === 1641 || code === 3010;
const samePath = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
const html = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const paths = (scope: UninstallScope) => [scope.root, scope.executable].filter((value): value is string => Boolean(value));

export class Uninstalls {
  private entries = new Map<string, Entry>();
  private active?: AbortController;
  get running() { return Boolean(this.active); }

  constructor(private directory: string, private desktop: Desktop, private jobs: DesktopJobs, private openApp: (file: string) => Promise<string>) {
    fs.mkdirSync(directory, { recursive: true });
    for (const file of fs.readdirSync(directory)) {
      if (!/^[a-f\d-]{36}\.json$/i.test(file)) continue;
      try {
        const entry: Entry = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
        if (file !== entry.report.id + '.json' || !Array.isArray(entry.report.checks)) continue;
        if (entry.report.status === 'running') {
          entry.report.status = 'review';
          entry.report.issue = '工作台退出时验收尚未结束。请确认卸载程序已结束后重新检查。';
        }
        this.entries.set(entry.report.id, entry);
      } catch { /* Other reports remain accessible. */ }
    }
  }

  list() {
    return [...this.entries.values()].map(entry => entry.report).sort((a, b) => b.started.localeCompare(a.started)).slice(0, 50);
  }

  shutdown() { this.active?.abort(); }

  private save(entry: Entry) { atomicWrite(path.join(this.directory, entry.report.id + '.json'), JSON.stringify(entry)); }

  start(id: string, verifyLaunch: boolean) {
    if (this.running) throw new Error('已有卸载或复检正在进行。');
    if (this.jobs.inputBusy) throw new Error('已有测试正在使用桌面窗口，请等待或停止后再卸载。');
    const app = this.desktop.app(id);
    const entry: Entry = { report: {
      id: randomUUID(), app: { name: app.name, version: app.version }, started: new Date().toISOString(),
      phase: 'baseline', status: 'running', checks: [], canRecheck: false
    }, booted: booted() };
    this.save(entry);
    this.entries.set(entry.report.id, entry);
    return this.run(entry, signal => this.jobs.exclusive(entry.report.id, async () => {
      const item = await this.desktop.uninstallRegistration(id, signal);
      const scope = uninstallScope(item);
      const { audit, files } = await this.read(scope, signal);
      if (audit.registration !== true) throw new Error(audit.registryError || '卸载注册表项已变化，请刷新应用列表。');
      entry.scope = scope;
      entry.before = { files, services: relatedServices(scope, audit).map(service => service.name),
        processes: relatedProcesses(scope, audit).length };
      entry.report.canRecheck = true;
      entry.report.phase = 'uninstall';
      this.save(entry);
      try {
        const result = await this.desktop.uninstall(item, signal);
        entry.report.exitCode = result.exitCode ?? undefined;
      } catch (error) {
        signal.throwIfAborted();
        entry.report.issue = '未取得卸载程序的退出码 · ' + explain(error);
      }
      await delay(600, undefined, { signal });
      await this.verify(entry, signal, verifyLaunch && entry.report.exitCode === 0);
    }));
  }

  recheck(id: string) {
    if (this.running) throw new Error('已有卸载或复检正在进行。');
    const entry = this.entries.get(id);
    if (!entry?.scope || !entry.before) throw new Error('该记录缺少卸载前的检查数据。');
    return this.run(entry, signal => this.verify(entry, signal, false));
  }

  private run(entry: Entry, execute: (signal: AbortSignal) => Promise<void>) {
    const abort = new AbortController();
    this.active = abort;
    void execute(abort.signal).catch(error => {
      entry.report.status = abort.signal.aborted ? 'review' : 'failed';
      entry.report.issue = abort.signal.aborted ? '验收中断。请确认卸载程序已结束后重新检查。' : explain(error);
    }).finally(() => {
      try { this.save(entry); }
      catch (error) { entry.report.issue = [entry.report.issue, '保存报告失败 · ' + explain(error)].filter(Boolean).join('\n'); }
      finally { this.active = undefined; }
    });
    return entry.report;
  }

  private async read(scope: UninstallScope, signal: AbortSignal) {
    const [files, audit] = await Promise.all([
      inspectFiles(scope, signal),
      this.desktop.uninstallAudit(scope.key, signal).catch((error): UninstallAudit => {
        signal.throwIfAborted();
        const message = explain(error);
        return { registration: null, services: null, processes: null, registryError: message, serviceError: message, processError: message };
      })
    ]);
    signal.throwIfAborted();
    return { files, audit };
  }

  private async verify(entry: Entry, signal: AbortSignal, verifyLaunch: boolean) {
    const { report } = entry;
    const scope = entry.scope!;
    const before = entry.before!;
    report.status = 'running';
    report.phase = 'verify';
    report.checks = [];
    report.checked = undefined;
    if (report.exitCode !== undefined) report.issue = undefined;
    this.save(entry);
    const { files, audit } = await this.read(scope, signal);
    const foundServices = relatedServices(scope, audit, before.services);
    const foundProcesses = relatedProcesses(scope, audit);
    const inaccessible = hiddenProcesses(scope, audit);
    const located = Boolean(scope.root || scope.executable);
    const registry: UninstallCheck = {
      kind: 'registry', status: audit.registration === null ? 'unknown' : audit.registration ? 'remaining' : 'clear',
      message: audit.registryError || (audit.registration ? '卸载前登记的注册表项仍然存在。' : '卸载前登记的注册表项已移除。'),
      evidence: [scope.key.replace(/^Microsoft\.PowerShell\.Core\\/, '')]
    };
    const fileCheck: UninstallCheck = {
      kind: 'files', status: files.files || files.directory === true ? 'remaining' : !located || files.issues.length ? 'unknown' : 'clear',
      message: located ? '卸载前采集 ' + before.files.files + ' 个文件，复检采集 ' + files.files + ' 个文件。' +
        (files.directory === true ? ' 安装目录仍存在。' : !scope.root ? ' 文件检查范围为主程序路径。' : '')
        : '注册表未提供可安全检查的安装目录或应用 EXE。',
      evidence: [...paths(scope), ...files.samples.filter(file => !paths(scope).includes(file)),
        ...before.files.issues.map(issue => '卸载前 · ' + issue), ...files.issues]
    };
    const services: UninstallCheck = {
      kind: 'services', status: foundServices.length ? 'remaining' : !located || !audit.services ? 'unknown' : 'clear',
      message: '卸载前关联 ' + before.services.length + ' 项，复检关联 ' + foundServices.length + ' 项。' +
        (audit.serviceError ? ' ' + audit.serviceError : !located ? ' 缺少可关联服务的应用路径。' : ''),
      evidence: [...foundServices.map(service => [service.name, service.file].filter(Boolean).join(' · ')),
        ...(audit.services ? before.services : []).filter(name => !foundServices.some(service => service.name.toLowerCase() === name.toLowerCase()))
          .map(name => name + ' · 复检未发现')]
    };
    const processes: UninstallCheck = {
      kind: 'processes', status: foundProcesses.length ? 'remaining' : !located || !audit.processes || inaccessible.length ? 'unknown' : 'clear',
      message: '卸载前关联 ' + before.processes + ' 个进程，复检关联 ' + foundProcesses.length + ' 个进程。' +
        (audit.processError ? ' ' + audit.processError : !located ? ' 缺少可关联进程的应用路径。' : ''),
      evidence: [...foundProcesses.map(process => process.name + ' · PID ' + process.pid + ' · ' + process.path),
        ...inaccessible.map(process => process.name + ' · PID ' + process.pid + ' · 无法读取进程路径')]
    };
    report.checks = [registry, fileCheck, services, processes];
    const launch = await this.verifyLaunch(scope, before.files, files, foundProcesses, verifyLaunch, signal);
    report.checks.push(launch);
    report.checked = new Date().toISOString();
    if (report.exitCode !== undefined && report.exitCode !== 0 && !needsReboot(report.exitCode)) {
      report.status = 'failed';
      report.issue = report.exitCode === 1602 ? '卸载程序返回取消。' : '卸载程序返回退出码 ' + report.exitCode + '。';
    } else if (needsReboot(report.exitCode) && booted() < (entry.booted ?? 0) + 3000) {
      report.status = 'review';
      report.issue = '卸载程序要求重启。重启 Windows 后可重新检查。';
    } else if (report.checks.some(check => check.status === 'remaining')) {
      report.status = 'remaining';
    } else if (report.exitCode === undefined || report.checks.some(check => check.status === 'unknown')) {
      report.status = 'review';
    } else {
      report.status = 'clean';
    }
  }

  private async verifyLaunch(scope: UninstallScope, before: FileEvidence, after: FileEvidence,
    processes: ReturnType<typeof relatedProcesses>, probe: boolean, signal: AbortSignal): Promise<UninstallCheck> {
    const exe = scope.executable;
    const evidence = exe ? [exe] : [];
    if (!exe || !after.executableKnown) {
      return { kind: 'launch', status: exe ? 'unknown' : 'skipped', message: exe ? '主程序路径无法确认。' : '未识别到主程序启动路径。', evidence };
    }
    if (!after.executable) return { kind: 'launch', status: 'clear', message: '卸载前识别的主程序文件已移除。', evidence };
    if (processes.some(process => samePath(process.path, exe))) {
      return { kind: 'launch', status: 'remaining', message: '主程序在卸载后仍在运行。', evidence };
    }
    if (!probe || !scope.launchable || !sameFile(before, after)) {
      const note = probe ? ' 主程序身份无法确认，已跳过实际启动。' : ' 本次未尝试启动。';
      return { kind: 'launch', status: 'remaining', message: '主程序文件仍存在。' + note, evidence };
    }
    try {
      const prior = (await this.desktop.windows(signal)).filter(window => samePath(window.path, exe));
      if (prior.length) return { kind: 'launch', status: 'remaining', message: '主程序在卸载后仍有运行窗口。', evidence };
      signal.throwIfAborted();
      const error = await this.openApp(exe);
      if (error) return { kind: 'launch', status: 'remaining', message: '主程序文件仍存在，启动请求失败 · ' + error, evidence };
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      try {
        while (!deadline.aborted) {
          const window = (await this.desktop.windows(deadline)).find(item => samePath(item.path, exe));
          if (window) return { kind: 'launch', status: 'remaining', message: '主程序仍能启动，已看到应用窗口。', evidence: [...evidence, window.title + ' · PID ' + window.pid] };
          await delay(350, undefined, { signal: deadline });
        }
      } catch (error) { if (!deadline.aborted) throw error; }
      signal.throwIfAborted();
      return { kind: 'launch', status: 'remaining', message: '主程序文件仍存在，发送启动请求后未观察到应用窗口。', evidence };
    } catch (error) {
      signal.throwIfAborted();
      return { kind: 'launch', status: 'remaining', message: '主程序文件仍存在，启动检查遇到错误 · ' + explain(error), evidence };
    }
  }

  html(id: string) {
    const report = this.entries.get(id)?.report;
    if (!report || report.status === 'running') throw new Error('找不到已结束的卸载报告。');
    const rows = report.checks.map(check => '<tr><th scope="row">' + uninstallChecks[check.kind] + '</th><td>' +
      uninstallCheckStates[check.status] + '</td><td>' + html(check.message) +
      (check.evidence.length ? '<ul>' + check.evidence.map(value => '<li>' + html(value) + '</li>').join('') + '</ul>' : '') + '</td></tr>').join('');
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><title>卸载报告 · Windowser</title>' +
      '<style>body{max-width:950px;margin:48px auto;padding:0 20px;color:#342444;font:15px/1.55 Segoe UI,sans-serif}table{width:100%;border-collapse:collapse}th,td{padding:12px;text-align:left;border-bottom:1px solid #e8dfef;overflow-wrap:anywhere;vertical-align:top}thead{background:#f3ecfb}th:first-child,td:nth-child(2){white-space:nowrap}ul{padding-left:20px}</style>' +
      '<h1>卸载报告</h1><p>' + html([report.app.name, report.app.version, uninstallRunStates[report.status]].filter(Boolean).join(' · ')) + '</p>' +
      '<p>开始 ' + html(new Date(report.started).toLocaleString('zh-CN')) +
      (report.checked ? ' · 复检 ' + html(new Date(report.checked).toLocaleString('zh-CN')) : '') +
      (report.exitCode !== undefined ? ' · 退出码 ' + report.exitCode : '') + '</p>' +
      (report.issue ? '<p>' + html(report.issue) + '</p>' : '') +
      '<table><thead><tr><th scope="col">检查项</th><th scope="col">结果</th><th scope="col">明细</th></tr></thead><tbody>' + rows + '</tbody></table></html>';
  }
}
