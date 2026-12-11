import { useState } from 'react';
import { Check, Download, Loader2, Monitor, Upload } from 'lucide-react';
import type { InstallerPackage, InstallerResult } from '../shared/windows';
import type { OnlineUpdateRun } from '../shared/online-update';
import { OnlineUpdateCard } from './OnlineUpdateCard';
import { api, errorText, Heading, type Notice, usePoll } from './windows-ui';

type Action = 'file' | 'install';
type Operation = { title: string; message: string; tone: 'success' | 'error' | 'pending' };

function operation(title: string, result: InstallerResult): Operation {
  if (result.exitCode === null) {
    return { title, message: '程序已启动（PID ' + result.pid + '）。完成后可刷新应用列表。', tone: 'pending' };
  }
  if (result.exitCode === 0) return { title, message: '程序已结束（退出码 0）。', tone: 'success' };
  if ([1641, 3010].includes(result.exitCode)) {
    return { title, message: '程序提示重启后完成（退出码 ' + result.exitCode + '）。', tone: 'pending' };
  }
  return { title, message: '程序返回退出码 ' + result.exitCode + '。请查看安装程序提示。', tone: 'error' };
}

export function InstallationPage({ notice }: { notice: Notice }) {
  const [selected, setSelected] = useState(true);
  const [installer, setInstaller] = useState<InstallerPackage>();
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState('');
  const [result, setResult] = useState<Operation>();
  const [onlineUpdates, setOnlineUpdates] = useState<OnlineUpdateRun[]>([]);
  const onlineRunning = onlineUpdates.some(item => item.status === 'running');

  async function perform(action: Action, run: () => Promise<void>) {
    setBusy(action);
    setError('');
    try { await run(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(undefined); }
  }

  function finish(title: string, outcome: InstallerResult) {
    const next = operation(title, outcome);
    setResult(next);
    notice(next.message, next.tone === 'error');
  }

  usePoll(api.desktopOnlineUpdates, setOnlineUpdates, notice, 'installation-online-updates', 1000);

  return <>
    <Heading title="安装升级" description="安装 EXE 或 MSI、覆盖升级，或验收应用内在线更新。"/>
    <section className="config-card installation-device">
      <header><div><h2 id="installation-target">可用安装目标</h2><p>已选 {selected ? 1 : 0} 台</p></div></header>
      <fieldset className="installation-targets" aria-labelledby="installation-target" disabled={!!busy}>
        <label className={'installation-target' + (selected ? ' selected' : '')}>
          <span className="device-icon"><Monitor size={21}/></span>
          <span className="installation-target-name"><strong>本机 Windows</strong><code>当前计算机</code></span>
          <input type="checkbox" aria-label="本机 Windows" checked={selected} onChange={event => { setSelected(event.target.checked); setError(''); }}/>
          <span className="installation-check" aria-hidden="true">{selected && <Check size={15}/>}</span>
        </label>
      </fieldset>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <section className="config-card installation-actions">
        <header><span className="stat-icon purple"><Download size={20}/></span><div><h2>安装或升级</h2>
          <p>运行 Windows 安装程序。覆盖升级和数据保留由安装程序决定。</p></div></header>
        <div className="installation-apk"><div><strong>{installer?.name || '尚未选择安装包'}</strong>
          {installer && <small>{(installer.size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} KB</small>}</div>
          <button className="button" disabled={!!busy} onClick={() => void perform('file', async () => {
            const packageFile = await api.desktopChooseInstaller();
            if (packageFile) setInstaller(packageFile);
          })}>{busy === 'file' ? <Loader2 size={15} className="spin"/> : <Upload size={15}/>}选择 EXE / MSI</button>
        </div>
        <footer><button className="button primary" disabled={!!busy || onlineRunning || !selected || !installer} onClick={() => installer && void perform('install', async () => {
          finish('安装升级 · ' + installer.name, await api.desktopInstallSelected(installer.id));
        })}>{busy === 'install' ? <Loader2 size={15} className="spin"/> : <Download size={15}/>}安装升级</button></footer>
    </section>
    {result && <section className="config-card installation-results" aria-label="操作结果" role="status">
      <h2>{result.title}</h2><ul><li><span>本机 Windows · 当前计算机</span>
        <span className={result.tone === 'pending' ? '' : result.tone + '-text'}>{result.message}</span></li></ul>
    </section>}
    <OnlineUpdateCard notice={notice} disabled={!selected || Boolean(busy)} records={onlineUpdates}
      onStarted={run => setOnlineUpdates(previous => [run, ...previous.filter(item => item.id !== run.id)])}/>
  </>;
}
