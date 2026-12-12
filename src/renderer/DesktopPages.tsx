import { useEffect, useState } from 'react';
import { Activity, Check, Download, FileText, FolderOpen, Loader2, Play, ShieldCheck, Square } from 'lucide-react';
import { msiFields, type BinaryDiff, type BinaryScan, type DesktopJob, type ExternalToolState, type JobMode, type Sample, type ScriptInfo } from '../shared/windows';
import { DeepDiffPage, ToolPath } from './DeepDiffPage';
import { api, Blank, Heading, jobStatus, time, type Notice, type TargetProps, useActions, usePoll, WindowPicker } from './windows-ui';

const mib = (value: number) => (value / 1048576).toFixed(1);
const descriptions = {
  performance: ['性能监控', '采集所选进程的 CPU、工作集、私有内存、线程与句柄。'],
  stability: ['稳定性测试', '用 TESTAR 探索或循环回放录制脚本，收集进程采样和故障证据。'],
  exploration: ['探索测试', '用 TESTAR 为所选 Windows 窗口生成探索操作，保存原始报告和进程采样。'],
  replay: ['录制回放', '在 Windows 应用窗口中执行已保存的 YAML 脚本。']
};
export function JobHistory({ mode, notice }: { mode: JobMode; notice: Notice }) {
  const [records, setRecords] = useState<DesktopJob[]>([]);
  const [selected, select] = useState('');
  const { busy, run } = useActions(notice);
  usePoll(() => api.desktopJobs(mode), setRecords, notice, mode, 1400);
  const data = records.find(item => item.id === selected) || records[0];
  return <section className="config-card visual-history">
    <header><Activity size={19}/><div><h2>{mode === 'replay' ? '回放记录' : '运行记录'}</h2><p>查看进程采样、运行日志和 Windows 事件</p></div></header>
    {!data ? <Blank>暂无运行记录。</Blank> : <>
      <div className="windows-job-header">
        <label className="field">运行记录<select value={data.id} onChange={event => select(event.target.value)}>{records.map(item => <option key={item.id} value={item.id}>{time(item.started)} · {item.title} · {jobStatus[item.status]}</option>)}</select></label>
        {data.status === 'running' ? <button className="button" disabled={busy} onClick={() => void run(() => api.desktopStopJob(data.id))}><Square size={14}/>停止</button> :
          <div className="button-group windows-wrap">{data.engine === 'testar' && <button className="button" disabled={busy} onClick={() => void run(() => api.desktopJobFolder(data.id))}><FolderOpen size={15}/>TESTAR 原始报告</button>}<button className="button" disabled={busy} onClick={() => void run(() => api.desktopJobReport(data.id))}><Download size={15}/>导出报告</button></div>}
      </div>
      {data.error && <div className="error-banner" role="alert">{data.error}</div>}
      <div className="visual-summary"><strong>{jobStatus[data.status]}</strong><p>{data.samples.length} 个采样 · {data.events.length} 条应用事件 · {data.screenshots.length} 张证据截图{data.engine === 'script' && ' · ' + data.rounds + ' 轮'}</p></div>
      {data.samples.length > 0 && <Charts records={data.samples}/>}
      {Boolean(data.logs.length || data.events.length) && <pre className="windows-log">{[...data.logs, ...data.events.map(event => time(event.time) + ' #' + event.id + ' ' + event.message)].slice(-250).join('\n')}</pre>}
    </>}
  </section>;
}

function Charts({ records }: { records: Sample[] }) {
  const shown = records.slice(-100);
  const last = shown.at(-1)!;
  const graph = (values: number[], ceiling: number) => values.map((value, index) => [5 + index / Math.max(1, values.length - 1) * 390,
    90 - Math.min(80, value / Math.max(0.001, ceiling) * 80)].join(',')).join(' ');
  const memory = shown.map(item => item.workingSet / 1048576);
  const privateMemory = shown.map(item => item.privateBytes / 1048576);
  const limit = Math.max(...memory, ...privateMemory, 1);
  return <>
    <div className="windows-metrics">
      <section><span>CPU</span><strong>{last.cpuPercent?.toFixed(2) ?? '—'}%</strong></section>
      <section><span>工作集</span><strong>{mib(last.workingSet)} MiB</strong></section>
      <section><span>私有内存</span><strong>{mib(last.privateBytes)} MiB</strong></section>
      <section><span>句柄 / 线程</span><strong>{last.handles} / {last.threads}</strong></section>
    </div>
    <div className="windows-charts"><figure><figcaption>CPU 使用率（%）</figcaption><svg role="img" aria-label="CPU 使用率趋势" viewBox="0 0 400 100" preserveAspectRatio="none"><path d="M5 90H395 M5 50H395 M5 10H395" className="axis"/><polyline points={graph(shown.map(item => item.cpuPercent || 0), 100)}/></svg></figure>
      <figure><figcaption>工作集和私有内存（MiB）</figcaption><svg role="img" aria-label="内存使用趋势" viewBox="0 0 400 100" preserveAspectRatio="none"><path d="M5 90H395 M5 50H395 M5 10H395" className="axis"/><polyline points={graph(memory, limit)}/><polyline className="secondary" points={graph(privateMemory, limit)}/></svg><small>紫色为工作集，蓝色为私有内存</small></figure></div>
  </>;
}

export function JobsPage({ notice, target, onTarget, mode }: TargetProps & { mode: Exclude<JobMode, 'replay'> }) {
  const [seconds, setSeconds] = useState(60);
  const [repeats, setRepeats] = useState(1);
  const [script, setScript] = useState('');
  const [engine, setEngine] = useState<'testar' | 'script'>('testar');
  const [sequenceLength, setSequenceLength] = useState(50);
  const [testarPath, setTestarPath] = useState<string>();
  const [scripts, setScripts] = useState<ScriptInfo[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [successControl, setSuccessControl] = useState('');
  const { busy, run } = useActions(notice);
  useEffect(() => {
    if (mode !== 'performance') void run(async () => {
      const [tools, available] = await Promise.all([api.desktopTools(), mode === 'stability' ? api.desktopScripts() : Promise.resolve([])]);
      setTestarPath(tools.testar); setScripts(available);
    });
  }, [mode]);
  const useTestar = mode === 'exploration' || (mode === 'stability' && engine === 'testar');
  const useScript = mode === 'stability' && engine === 'script';
  const useLogin = mode === 'exploration' && Boolean(username.trim() && password);
  const incompleteLogin = mode === 'exploration' && Boolean(username.trim()) !== Boolean(password);
  const [title, description] = descriptions[mode];
  return <>
    <Heading title={title} description={description}/>
    <section className="config-card visual-form"><form onSubmit={event => {
      event.preventDefault();
      if (incompleteLogin) return;
      if (target) void run(async () => {
        await api.desktopStartJob({ mode, target, seconds, script: useScript ? script : undefined, repeats,
          engine: useTestar ? 'testar' : useScript ? 'script' : undefined, sequenceLength: useTestar ? sequenceLength : undefined,
          login: useLogin ? { username, password, successControl: successControl.trim() || undefined } : undefined });
        if (useLogin) setPassword('');
        notice(title + '已启动。');
      });
    }}>
      <fieldset disabled={busy}><div className="windows-form-grid">
        <WindowPicker value={target} onChange={onTarget} notice={notice}/>
        <label className="field">运行时长（秒）<input type="number" required min={5} max={3600} value={Number.isFinite(seconds) ? seconds : ''} onChange={event => setSeconds(event.target.valueAsNumber)}/></label>
        {mode === 'stability' && <label className="field">测试方式<select value={engine} onChange={event => setEngine(event.target.value === 'script' ? 'script' : 'testar')}>
          <option value="testar">TESTAR 探索</option><option value="script">录制脚本回放</option></select></label>}
        {mode !== 'performance' && <label className="field">最多运行轮数<input type="number" required min={1} max={500} value={Number.isFinite(repeats) ? repeats : ''} onChange={event => setRepeats(event.target.valueAsNumber)}/></label>}
        {useScript && <label className="field">循环脚本<select required value={script} onChange={event => setScript(event.target.value)}><option value="">请选择已保存的录制脚本</option>
          {scripts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {useTestar && <label className="field">每轮最多动作数<input type="number" required min={1} max={1000}
          value={Number.isFinite(sequenceLength) ? sequenceLength : ''} onChange={event => setSequenceLength(event.target.valueAsNumber)}/></label>}
      </div>
      {mode === 'exploration' && <div className="exploration-login">
        <div className="exploration-login-head"><strong>探索前登录</strong><p>填写账号和密码会先登录目标应用。两项留空可直接探索。</p></div>
        <div className="windows-form-grid windows-spaced">
          <label className="field">账号<input type="text" autoComplete="off" maxLength={256} value={username} onChange={event => setUsername(event.target.value)}/></label>
          <label className="field">密码<input type="password" autoComplete="new-password" maxLength={512} value={password} onChange={event => setPassword(event.target.value)}/></label>
        </div>
        {incompleteLogin && <p className="error-banner">请同时填写账号和密码。</p>}
        {useLogin && <details>
          <summary>登录成功控件（可选）</summary>
          <label className="field windows-spaced">控件名称或 Automation ID<input type="text" maxLength={200}
            value={successControl} onChange={event => setSuccessControl(event.target.value)} placeholder="例如登录后出现的首页控件"/></label>
        </details>}
      </div>}
      {useTestar && <ToolPath tool="testar" label="TESTAR 启动脚本" value={testarPath} disabled={busy}
        onChange={tool => void run(async () => { const next = await api.desktopChooseTool(tool); if (next) setTestarPath(next.testar); })}/>}
      <footer><button className="button primary" type="submit" disabled={!target || busy || incompleteLogin || (useTestar && !testarPath) || (useScript && !script)}><Play size={15}/>开始{title}</button></footer>
      </fieldset>
    </form></section>
    <JobHistory mode={mode} notice={notice}/>
  </>;
}

function BinaryFacts({ item }: { item: BinaryScan['binary'] }) {
  return <div className="visual-summary windows-break"><strong>{item.file}</strong>
    <p>{item.format === 'MSI' ? 'MSI 安装包' : item.architecture + ' · ' + item.format} · {item.size.toLocaleString()} 字节</p>
    <p><code>{item.hash}</code></p>
    {item.format === 'MSI'
      ? <div className="visual-history-table"><table><tbody>{msiFields(item).map(([label, value]) =>
        <tr key={label}><th scope="row">{label}</th><td>{value || '—'}</td></tr>)}</tbody></table></div>
      : <div>{Object.entries(item.flags).map(([key, value]) => <span key={key}>{key} {value ? '已声明' : '未声明'}</span>)}</div>}
  </div>;
}
export function BinaryPage({ compare, notice }: { compare?: boolean; notice: Notice }) {
  const [scans, setScans] = useState<BinaryScan[]>([]);
  const [selected, setSelected] = useState('');
  const [diff, setDiff] = useState<BinaryDiff>();
  const [changed, setChanged] = useState(true);
  const [deep, setDeep] = useState(false);
  const [xray, setXray] = useState(false);
  const [xrayTool, setXrayTool] = useState<ExternalToolState>();
  const { busy, run } = useActions(notice);
  useEffect(() => { if (!compare) void run(async () => {
    const [items, tools] = await Promise.all([api.desktopSecurityList(), api.desktopTools()]);
    setScans(items); setXrayTool(tools);
  }); }, [compare]);
  const scan = scans.find(value => value.id === selected) || scans[0];
  return <>
    <Heading title={compare ? '版本差异' : '安全扫描'} description={compare ? '选择 PE 快速比较或 BinDiff 函数级比较。' : '检查 EXE 和 MSI 的签名、SHA-256 和文件格式信息。'}>
      {!deep && <div className="button-group windows-wrap">
        {!compare && <label className="windows-check"><input type="checkbox" checked={xray} disabled={!xrayTool?.xray || busy} onChange={event => setXray(event.target.checked)}/>同时运行 exe-xray 静态检查</label>}
        <button className="button primary" disabled={busy} onClick={() => void run(async () => {
          if (compare) { const value = await api.desktopBinaryDiff(); if (value) setDiff(value); }
          else { const value = await api.desktopSecurity(xray); if (value) { setSelected(value.id); setScans(await api.desktopSecurityList()); } }
        })}>{busy ? <Loader2 size={15} className="spin"/> : compare ? <FolderOpen size={15}/> : <ShieldCheck size={15}/>} {compare ? '选择基准和新版 EXE' : '选择可执行程序'}</button>
      </div>}
    </Heading>
    {compare && <div className="visual-tabs" role="tablist"><button role="tab" aria-selected={!deep} className={!deep ? 'active' : ''} disabled={busy} onClick={() => setDeep(false)}>普通对比</button>
      <button role="tab" aria-selected={deep} className={deep ? 'active' : ''} disabled={busy} onClick={() => setDeep(true)}>深度对比</button></div>}
    {!compare && xrayTool && !xrayTool.xrayBundled && <section className="config-card windows-spaced">
      <ToolPath tool="xray" label="exe-xray 工具路径" value={xrayTool.xray} disabled={busy} onChange={tool => void run(async () => {
        const next = await api.desktopChooseTool(tool); if (next) { setXrayTool(next); setXray(Boolean(next.xray)); }
      })}/>
    </section>}
    {deep ? <DeepDiffPage notice={notice}/> : <section className="config-card windows-spaced">
      {compare ? diff ? <>
        <header><FileText size={20}/><div><h2>EXE 版本差异</h2><p>文件内容{diff.before.hash === diff.after.hash ? '相同' : '不同'} · {diff.sections.filter(item => item.status !== '相同').length} 个节有变化</p></div></header>
        <div className="windows-form-grid"><BinaryFacts item={diff.before}/><BinaryFacts item={diff.after}/></div>
        <label className="windows-check"><input type="checkbox" checked={changed} onChange={event => setChanged(event.target.checked)}/>仅显示变化</label>
        <div className="visual-history-table"><table><thead><tr><th>节名</th><th>状态</th><th>基准（字节）</th><th>新版（字节）</th></tr></thead><tbody>
          {diff.sections.filter(item => !changed || item.status !== '相同').map(item => <tr key={item.name}><td>{item.name}</td><td>{item.status}</td><td>{item.before?.size ?? '—'}</td><td>{item.after?.size ?? '—'}</td></tr>)}
        </tbody></table></div>
        <footer><button className="button" disabled={busy} onClick={() => void run(() => api.desktopBinaryReport(diff.id))}><Download size={15}/>导出报告</button></footer>
      </> : <Blank>请选择基准 EXE，然后选择新版 EXE。</Blank> : scan ? <>
        <div className="windows-job-header"><label className="field">扫描历史<select value={scan.id} onChange={event => setSelected(event.target.value)}>{scans.map(item => <option key={item.id} value={item.id}>{time(item.time)} · {item.binary.file}</option>)}</select></label>
          <button className="button" disabled={busy} onClick={() => void run(() => api.desktopBinaryReport(scan.id))}><Download size={15}/>导出报告</button></div>
        <BinaryFacts item={scan.binary}/><div className="info-banner"><Check size={17}/><div><strong>签名状态 · {scan.signature.status}</strong><p>{scan.signature.signer || scan.signature.message}</p></div></div>
        {scan.xray && <div className="visual-summary"><strong>exe-xray {scan.xray.version} · 启发式评分 {scan.xray.score ?? '—'}</strong>
          <p>{scan.xray.summary}</p><p>导入 {scan.xray.dlls} 个 DLL / {scan.xray.imports} 个符号 · 嵌入式签名 {scan.xray.signature || '—'} · {scan.xray.packing || '—'}</p>
          <details><summary>补充证据（{scan.xray.signals.length} 条评分线索）</summary><pre className="windows-log">{scan.xray.evidence}</pre></details></div>}
        {scan.xrayError && <p className="error-banner" role="alert">exe-xray 补充扫描失败 · {scan.xrayError}</p>}
        {scan.xraySkipped && <p className="info-banner">exe-xray 补充扫描适用于 EXE。</p>}
      </> : <Blank>暂无安全扫描记录。</Blank>}
    </section>}
  </>;
}

