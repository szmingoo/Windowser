import { useEffect, useRef, useState } from 'react';
import { Download, FileText, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { uninstallChecks, uninstallCheckStates, uninstallPhases, uninstallRunStates, type UninstallReport } from '../shared/uninstall';
import type { DesktopApp } from '../shared/windows';
import { api, Blank, Heading, time, type Notice, useActions, usePoll } from './windows-ui';

const colors = { running: 'running', clean: 'passed', remaining: 'failed', review: 'waiting', failed: 'failed' };
const checkColors = { clear: 'passed', remaining: 'failed', unknown: 'waiting', skipped: 'waiting' };

export function UninstallPage({ notice }: { notice: Notice }) {
  const [apps, setApps] = useState<DesktopApp[]>();
  const [appId, setAppId] = useState('');
  const [probe, setProbe] = useState(false);
  const [reports, setReports] = useState<UninstallReport[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const reportSection = useRef<HTMLElement>(null);
  const { run, busy } = useActions(notice);
  const application = apps?.find(app => app.id === appId);
  const active = reports.find(report => report.status === 'running');
  const latest = reports[0];
  const selected = active ?? reports.find(report => report.id === selectedId) ?? latest;

  async function refresh() {
    const next = await api.desktopApps();
    setApps(next);
    setAppId(current => next.some(app => app.id === current) ? current : '');
  }
  usePoll(api.desktopUninstallReports, setReports, notice, 'uninstall-reports', 1000);
  useEffect(() => {
    if (!active) void run(refresh);
  }, [active?.id, latest?.id, latest?.status]);

  function show(report: UninstallReport) {
    setSelectedId(report.id);
    setReports(previous => [report, ...previous.filter(item => item.id !== report.id)].sort((a, b) => b.started.localeCompare(a.started)));
  }

  return <>
    <Heading title="卸载应用" description="卸载本机 Windows 应用，复查注册表、安装文件、服务和进程。"/>
    <section className="config-card uninstall-target">
      <header>
        <span className="stat-icon purple"><Trash2 size={20}/></span>
        <div><h2>选择要卸载的应用</h2><p>本机 Windows</p></div>
        <button className="button" disabled={busy || Boolean(active)} onClick={() => void run(refresh)}><RefreshCw size={15}/>刷新应用</button>
      </header>
      <label className="field">已安装应用
        <select aria-label="要卸载的应用" value={appId} disabled={busy || Boolean(active) || !apps?.length} onChange={event => setAppId(event.target.value)}>
          <option value="">{!apps ? busy ? '正在读取应用…' : '应用列表读取失败' : apps.length ? '选择已安装应用' : '没有可卸载应用'}</option>
          {apps?.map(item => <option key={item.id} value={item.id}>{item.name}{item.version ? '（' + item.version + '）' : ''}</option>)}
        </select>
        {application?.path && <small className="windows-break">{application.path}</small>}
      </label>
      <label className="windows-check"><input type="checkbox" checked={probe} disabled={!application?.path || busy || Boolean(active)}
        onChange={event => setProbe(event.target.checked)}/>尝试启动仍存在的主程序</label>
      <footer>
        <button className="button primary" disabled={!application || busy || Boolean(active)} onClick={() => {
          if (application) void run(async () => {
            const report = await api.desktopUninstall(application.id, probe && Boolean(application.path));
            if (report) {
              show(report);
              reportSection.current?.scrollIntoView({ block: 'start' });
            }
          });
        }}>{active ? <Loader2 size={15} className="spin"/> : <Trash2 size={15}/>}卸载并检查</button>
      </footer>
    </section>

    <section className="config-card visual-history uninstall-results" ref={reportSection}>
      <header><FileText size={19}/><div><h2>卸载报告</h2><p>查看卸载结果和残留项明细。</p></div></header>
      {!selected ? <Blank>暂无卸载报告。</Blank> : <>
        <div className="windows-job-header">
          <label className="field">卸载记录<select value={selected.id} disabled={Boolean(active)} onChange={event => setSelectedId(event.target.value)}>
            {reports.map(report => <option key={report.id} value={report.id}>{time(report.started)} · {report.app.name} · {uninstallRunStates[report.status]}</option>)}
          </select></label>
          <div className="button-group windows-wrap">
            <button className="button" disabled={busy || Boolean(active) || !selected.canRecheck} onClick={() => void run(async () =>
              show(await api.desktopRecheckUninstall(selected.id)))}><RefreshCw size={15}/>重新检查</button>
            <button className="button primary" disabled={busy || selected.status === 'running'} onClick={() => void run(() =>
              api.desktopUninstallReport(selected.id))}><Download size={15}/>下载报告</button>
          </div>
        </div>
        <div className="visual-summary" role="status">
          <strong>{selected.app.name}{selected.app.version ? ' · ' + selected.app.version : ''}</strong>
          <span className={'case-status ' + colors[selected.status]}>{uninstallRunStates[selected.status]}</span>
          <p>{selected.status === 'running' ? uninstallPhases[selected.phase] :
            [selected.exitCode === undefined ? '' : '退出码 ' + selected.exitCode, selected.checked ? '复检时间 ' + time(selected.checked) : ''].filter(Boolean).join(' · ')}</p>
        </div>
        {selected.issue && <p className="error-banner" role="status">{selected.issue}</p>}
        {selected.checks.length > 0 && <div className="visual-history-table uninstall-checks">
          <table><thead><tr><th scope="col">检查项</th><th scope="col">结果</th><th scope="col">明细</th></tr></thead>
            <tbody>{selected.checks.map(check => <tr key={check.kind}>
              <th scope="row">{uninstallChecks[check.kind]}</th>
              <td><span className={'case-status ' + checkColors[check.status]}>{uninstallCheckStates[check.status]}</span></td>
              <td>{check.message}{check.evidence.length > 0 && <details>
                <summary>查看 {check.evidence.length} 条明细</summary>
                <ul>{check.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul>
              </details>}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
    </section>
  </>;
}
