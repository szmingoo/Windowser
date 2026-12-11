import { useState } from 'react';
import { Download, Loader2, Play, RefreshCw, Square } from 'lucide-react';
import { updateCheckLabels, updateStages, updateStatusLabels, type OnlineUpdateInput, type OnlineUpdateRun } from '../shared/online-update';
import type { DesktopWindow, ScriptInfo } from '../shared/windows';
import { Modal } from './Modal';
import { api, time, type Notice, useActions, WindowPicker } from './windows-ui';

type Draft = Omit<OnlineUpdateInput, 'target' | 'downloadControl' | 'downloadScriptId'>;
const defaults: Draft = {
  scriptId: '', versionSource: 'file', oldVersion: '', newVersion: '', accountControl: '',
  recordControl: '', updatedPath: '', updatedTitle: '', seconds: 300
};

export function OnlineUpdateCard({ disabled, records, onStarted, notice }: {
  disabled: boolean; records: OnlineUpdateRun[]; onStarted: (run: OnlineUpdateRun) => void; notice: Notice;
}) {
  const [scripts, setScripts] = useState<ScriptInfo[]>();
  const [draft, setDraft] = useState(defaults);
  const [target, setTarget] = useState<DesktopWindow>();
  const [interrupt, setInterrupt] = useState(false);
  const [download, setDownload] = useState('');
  const [downloadScriptId, setDownloadScriptId] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const { busy, run } = useActions(notice);
  const active = records.find(item => item.status === 'running');
  const selected = active ?? records.find(item => item.id === selectedId) ?? records[0];
  const valid = target && draft.scriptId && draft.oldVersion.trim() && draft.newVersion.trim() &&
    draft.accountControl.trim() && draft.recordControl.trim() && (!interrupt || download.trim());
  const versionHint = draft.versionSource === 'file' ? '例如 1.2.3' : '例如 版本 1.2.3（完整名称）';

  function field<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
  }

  return <section className="config-card online-update" aria-labelledby="online-update-title">
    <header>
      <span className="stat-icon purple"><RefreshCw size={20}/></span>
      <div><h2 id="online-update-title">在线更新</h2><p>触发应用自身的更新，校验新版启动、版本、登录状态和测试记录。</p></div>
      <button className="button primary" disabled={disabled || busy || Boolean(active)} onClick={() => void run(async () => {
        const available = await api.desktopScripts();
        if (!available.some(script => script.id === draft.scriptId)) field('scriptId', '');
        if (!available.some(script => script.id === downloadScriptId)) setDownloadScriptId('');
        setScripts(available);
      })}><Play size={15}/>配置验收</button>
    </header>

    {selected && <>
      <div className="windows-job-header">
        <label className="field">在线更新记录<select value={selected.id} disabled={Boolean(active)} onChange={event => setSelectedId(event.target.value)}>
          {records.map(item => <option key={item.id} value={item.id}>{time(item.started)} · {item.target.title} · {updateStatusLabels[item.status]}</option>)}
        </select></label>
        {selected.status === 'running'
          ? <button className="button" disabled={busy} onClick={() => void run(() => api.desktopStopOnlineUpdate(selected.id))}><Square size={15}/>停止验收</button>
          : <button className="button" disabled={busy} onClick={() => void run(() => api.desktopOnlineUpdateReport(selected.id))}><Download size={15}/>导出验收报告</button>}
      </div>
      <div className="visual-summary" role="status"><strong>{updateStatusLabels[selected.status]}</strong><p>{selected.oldVersion} → {selected.newVersion} · {selected.script}</p></div>
      {selected.error && <p className="error-banner" role="alert">{selected.error}</p>}
      <div className="visual-history-table online-update-checks"><table><thead><tr><th scope="col">检查</th><th scope="col">结果</th><th scope="col">详情</th></tr></thead>
        <tbody>{selected.checks.map(check => <tr key={check.stage}>
          <th scope="row">{updateStages[check.stage]}</th>
          <td><span className={'case-status ' + check.status}>{updateCheckLabels[check.status]}</span></td>
          <td>{check.detail || '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}

    {scripts && <Modal title="在线更新验收" wide onClose={() => { if (!busy) setScripts(undefined); }}
      footer={<button type="submit" form="online-update-form" className="button primary" disabled={busy || disabled || !valid}>
        {busy ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始验收
      </button>}>
      <form id="online-update-form" onSubmit={event => {
        event.preventDefault();
        if (target && valid && !disabled && !busy) void run(async () => {
          const update = await api.desktopStartOnlineUpdate({
            ...draft, target, downloadControl: interrupt ? download : undefined, downloadScriptId: interrupt ? downloadScriptId : undefined
          });
          onStarted(update);
          setSelectedId(update.id);
          setScripts(undefined);
        });
      }}>
        <div className="windows-form-grid">
          <WindowPicker value={target} onChange={setTarget} disabled={busy} notice={notice} hint="先打开旧版、保持登录，并让测试记录可见。"/>
          <label className="field">应用内更新脚本
            <select required value={draft.scriptId} onChange={event => field('scriptId', event.target.value)}>
              <option value="">{scripts.length ? '选择录制或导入的 YAML 脚本' : '请先在「录制回放」保存更新脚本'}</option>
              {scripts.map(script => <option value={script.id} key={script.id}>{script.name}</option>)}
            </select>
            <small>脚本触发应用下载并安装更新。验收会等待应用重启。</small>
          </label>
          <label className="field">版本检查方式
            <select value={draft.versionSource} onChange={event => field('versionSource', event.target.value === 'control' ? 'control' : 'file')}>
              <option value="file">EXE 文件版本</option><option value="control">界面版本控件名称</option>
            </select>
          </label>
          <label className="field">等待更新（秒）
            <input type="number" min={30} max={1800} required value={Number.isFinite(draft.seconds) ? draft.seconds : ''}
              onChange={event => field('seconds', event.target.valueAsNumber)}/>
          </label>
          <label className="field">旧版版本
            <input required maxLength={200} value={draft.oldVersion} placeholder={versionHint} onChange={event => field('oldVersion', event.target.value)}/>
          </label>
          <label className="field">预期新版版本
            <input required maxLength={200} value={draft.newVersion} placeholder={versionHint} onChange={event => field('newVersion', event.target.value)}/>
          </label>
          <label className="field">登录状态控件
            <input required maxLength={200} value={draft.accountControl} placeholder="例如登录后显示的账号名" onChange={event => field('accountControl', event.target.value)}/>
          </label>
          <label className="field">测试记录控件
            <input required maxLength={200} value={draft.recordControl} placeholder="例如旧版中已有的唯一记录名称" onChange={event => field('recordControl', event.target.value)}/>
          </label>
        </div>
        <p className="online-update-hint">登录状态和测试记录支持完整控件名称或 Automation ID。可在「录制回放 → 查看窗口和控件」读取。</p>
        <details>
          <summary>新版窗口匹配</summary>
          <div className="windows-form-grid windows-spaced">
            <label className="field">新版 EXE 路径（可选）
              <input value={draft.updatedPath} maxLength={1024} placeholder="留空时使用旧版 EXE 路径" onChange={event => field('updatedPath', event.target.value)}/>
              <small>更新后路径会变化时，填写新版 EXE 的绝对路径。</small>
            </label>
            <label className="field">新版窗口标题关键字（可选）
              <input value={draft.updatedTitle} maxLength={200} placeholder="例如新版主窗口标题的一部分" onChange={event => field('updatedTitle', event.target.value)}/>
            </label>
          </div>
        </details>
        <label className="windows-check"><input type="checkbox" checked={interrupt} onChange={event => setInterrupt(event.target.checked)}/>同时验收下载中断和重试</label>
        {interrupt && <div className="windows-form-grid">
          <label className="field">下载中控件
            <input required maxLength={200} value={download} placeholder="下载进度控件的名称或 Automation ID" onChange={event => setDownload(event.target.value)}/>
            <small>检测到此控件后正常关闭应用，重启旧版，再重试更新。</small>
          </label>
          <label className="field">首次下载脚本（可选）
            <select value={downloadScriptId} onChange={event => setDownloadScriptId(event.target.value)}>
              <option value="">使用应用内更新脚本</option>
              {scripts.map(script => <option value={script.id} key={script.id}>{script.name}</option>)}
            </select>
            <small>更新脚本会等待下载完成时，可单独录制一个启动下载的脚本。</small>
          </label>
        </div>}
      </form>
    </Modal>}
  </section>;
}
