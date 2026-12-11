import React, { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Eye, EyeOff, History, Image as ImageIcon, Loader2, Play, Settings2, Square, Trash2 } from 'lucide-react';
import type { FigmaConnection, TestCase, VisualComparison, VisualImage } from '../shared/types';
import { legacyPixelWarning, visualCaseLabel, visualCaseStatus } from '../shared/visual-comparison';
import { Blank, Heading, time, type TargetProps, useActions, usePoll, WindowPicker } from './windows-ui';
import { Modal } from './Modal';

const api = window.api;
const statusLabels: Record<VisualComparison['status'], string> = {
  design: '正在读取 Figma 画板', running: '正在执行测试用例', comparing: '正在生成差异图',
  completed: '对比完成', failed: '对比失败', stopped: '已停止'
};
const inProgress = (record: VisualComparison) => ['design', 'running', 'comparing'].includes(record.status);
const canDownloadReport = (record: VisualComparison) => !inProgress(record) && Boolean(record.reportReady || record.result || record.status === 'failed');
const recordStatusLabel = (record: VisualComparison) => record.status === 'completed' && record.modelStatus === 'failed'
  ? '实测结束 · 模型分析失败' : record.status === 'completed' && record.result?.pixel?.alignment?.mode === 'unavailable'
    ? '无法进行像素对比' : statusLabels[record.status];
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');
const imageLabels: Record<VisualImage, string> = { design: 'Figma 画板', screenshot: '窗口截图', difference: '按比例差异图', heatmap: '像素差异热力图' };
const imageKeys = Object.keys(imageLabels) as VisualImage[];
const imageLabelFor = (name: VisualImage, record?: VisualComparison) => name === 'design' ? 'Figma 画板' : imageLabels[name];
const historyPageSize = 20;
function frameLabel(url: string) {
  try {
    const parsed = new URL(url);
    const node = parsed.searchParams.get('node-id')?.replace(/-/g, ':');
    return node ? `画板 ${node}` : '打开画板';
  } catch { return '打开画板'; }
}
function openFrame(url: string) { void api.openFigma(url).catch(error => console.error(errorText(error))); }

export function FigmaConfigPage() {
  const [connection, setConnection] = useState<FigmaConnection>();
  const [token, setToken] = useState('');
  const [link, setLink] = useState('');
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    let alive = true;
    void api.figmaConnection(true).then(saved => {
      if (alive) { setConnection(saved); setToken(saved.token || ''); setLink(saved.verificationLink || ''); }
    }).catch(cause => { if (alive) setMessage({ text: errorText(cause), error: true }); });
    return () => { alive = false; };
  }, []);
  async function action(callback: () => Promise<string>) {
    setPending(true); setMessage(undefined);
    try { setMessage({ text: await callback() }); }
    catch (cause) { setMessage({ text: errorText(cause), error: true }); }
    finally { setPending(false); }
  }
  async function save(value: string) {
    const saved = await api.figmaSaveToken(value, link.trim());
    setConnection(saved);
    setToken(saved.token || ''); setLink(saved.verificationLink || ''); setShown(false);
    return value ? 'Figma 令牌已加密保存。' : '已移除 Figma 令牌。';
  }
  return <>
    <div className="page-heading"><div><h1>Figma 连接配置</h1><p>配置可以读取目标画板的 Figma 个人访问令牌。</p></div></div>
    <section className="config-card figma-config">
      <label className="field">Figma 个人访问令牌
        <div className="input-with-button"><input aria-label="Figma 个人访问令牌" disabled={pending || !connection} autoComplete="off" maxLength={512}
          type={shown ? 'text' : 'password'} value={token} placeholder="输入个人访问令牌"
          onChange={event => setToken(event.target.value)}/>
        <button className="button" type="button" aria-label={shown ? '隐藏令牌' : '显示令牌'} aria-pressed={shown} disabled={pending || !token} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        <small>读取设计图需要 file_content:read。</small>
      </label>
      <label className="field">验证用画板链接<input aria-label="验证用画板链接" maxLength={2000} value={link} disabled={pending}
        placeholder="https://www.figma.com/design/…?node-id=…" onChange={event => setLink(event.target.value)}/></label>
      {connection?.verificationLink && <div className="figma-verified-link"><span>已保存：{frameLabel(connection.verificationLink)}</span><code>{connection.verificationLink}</code><button className="text-link" type="button" onClick={() => openFrame(connection.verificationLink!)}>打开</button></div>}
      {connection?.warning && <p className="error-banner" role="alert">{connection.warning}</p>}
      {message && <p className={message.error ? 'error-banner' : 'connection-reply'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <footer><button className="button" disabled={pending || !connection?.configured} onClick={() => void action(() => save(''))}><Trash2 size={15}/>移除令牌</button>
        <div className="button-group"><button className="button" disabled={pending || (!connection?.configured && !token.trim()) || !link.trim()} onClick={() => void action(async () => {
          await api.figmaTest(token.trim(), link.trim());
          // 测试通过才落盘；令牌留空表示沿用已保存值，此时只由 figmaTest 保存验证链接，避免清空令牌。
          if (token.trim()) await save(token.trim());
          return '连接成功，已成功读取该画板的 PNG。';
        })}>{pending && <Loader2 className="spin" size={15}/>}测试连接</button>
        <button className="button primary" disabled={!connection || pending || !token.trim()} onClick={() => void action(() => save(token.trim()))}><Check size={15}/>保存令牌</button></div>
      </footer>
    </section>
  </>;
}

const categoryLabels: Record<string, string> = {
  layout: '页面布局', size: '组件尺寸', spacing: '间距', alignment: '对齐', shape: '组件形态',
  missing: '组件缺失', extra: '多余组件', typography: '字体排版', content: '文字与提示信息',
  color: '颜色', asset: '图标与图片', state: '组件状态'
};
const severityLabels: Record<string, string> = { high: '严重', medium: '一般', low: '轻微' };
const metricLabels: Record<string, string> = { x: '横向位置', y: '纵向位置', width: '宽度', height: '高度', text: '文字内容', fontSize: '字号', fontFamily: '字体', color: '颜色', clickable: '可点击状态', enabled: '启用状态' };

function VisualAnalysis({ analysis, record, hidePixels, onOpenFrame }: { analysis: NonNullable<VisualComparison['result']>; record: VisualComparison; hidePixels: boolean; onOpenFrame: (url: string) => void }) {
  const [filter, setFilter] = useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [tab, setTab] = useState<'issues' | 'measurements' | 'pixels'>('issues');
  const issues = filter === 'all' ? analysis.issues : analysis.issues.filter(issue => issue.severity === filter);
  const pixel = hidePixels ? null : analysis.pixel;
  return <>
    <div className="visual-summary"><div><strong>对比结论 · {analysis.issues.length} 项差异</strong><span>严重 {analysis.counts.high} · 一般 {analysis.counts.medium} · 轻微 {analysis.counts.low}</span></div>
      <p>{analysis.summary}</p>
      <small>{analysis.limitation}{analysis.modelName ? ` · 模型：${analysis.modelName}` : ''}</small></div>
    {analysis.warnings.map((warning, index) => <p key={index} className="error-banner" role="status">{warning}</p>)}
    <div className="visual-tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'issues'} className={tab === 'issues' ? 'active' : ''} onClick={() => setTab('issues')}>差异详情（{analysis.issues.length}）</button>
      <button role="tab" aria-selected={tab === 'measurements'} className={tab === 'measurements' ? 'active' : ''} onClick={() => setTab('measurements')}>视图实测（{analysis.measurements.length}）</button>
      {!hidePixels && <button role="tab" aria-selected={tab === 'pixels'} className={tab === 'pixels' ? 'active' : ''} onClick={() => setTab('pixels')}>像素与 SSIM</button>}
    </div>
    {tab === 'issues' && <>
      <div className="visual-filter" aria-label="按严重程度筛选">
        {(['all', 'high', 'medium', 'low'] as const).map(level => <button key={level} className={filter === level ? 'active' : ''} aria-pressed={filter === level} onClick={() => setFilter(level)}>{level === 'all' ? '全部' : severityLabels[level]}</button>)}
      </div>
      {issues.length ? <div className="visual-issues">{issues.map(issue => <article key={issue.id} className={`visual-issue ${issue.severity}`}>
        <header><strong>#{issue.id} {issue.title}</strong><span>{severityLabels[issue.severity]} · {categoryLabels[issue.category] || issue.category} · {issue.source === 'view' ? '视图层级实测' : '视觉模型（需复核）'}</span></header>
        <p>位置：{issue.location}</p>
        <p><strong>设计预期：</strong>{issue.expected}</p>
        <p><strong>实际情况：</strong>{issue.actual}</p>
        <p><strong>修改建议：</strong>{issue.suggestion}</p>
        {issue.nodeId && <p><small>Figma 节点：{issue.nodeId}{issue.metric ? ` · ${metricLabels[issue.metric] || issue.metric}` : ''}</small></p>}
        <div className="visual-issue-regions">
          {issue.designRegion && <button className="text-link" onClick={() => onOpenFrame(record.figmaUrl)}>设计图区域 {Math.round(issue.designRegion.x)}%,{Math.round(issue.designRegion.y)}%</button>}
          {issue.actualRegion && <span>截图区域 {Math.round(issue.actualRegion.x)}%,{Math.round(issue.actualRegion.y)}%</span>}
        </div>
      </article>)}</div> : <p>当前筛选下没有差异项。</p>}
    </>}
    {tab === 'measurements' && (analysis.measurements.length ? <div className="visual-table"><table>
      <thead><tr><th scope="col">控件</th><th scope="col">属性</th><th scope="col">设计值</th><th scope="col">实际值</th><th scope="col">结果</th></tr></thead>
      <tbody>{analysis.measurements.map((measurement, index) => <tr key={index}><td>{measurement.name}<br/><small>{measurement.selector}</small></td><td>{measurement.property}</td><td>{measurement.expected}</td><td>{measurement.actual}</td><td>{measurement.passed ? '一致' : `差异 ${measurement.delta}`}</td></tr>)}</tbody>
    </table></div> : <p>没有可实测的匹配控件，结果以视觉模型判断为主。</p>)}
    {tab === 'pixels' && pixel && <div className="visual-pixels">
      <p>{pixel.alignment ? '可比区域差异' : '整图差异'} <strong>{pixel.diffPercent === null ? '—' : `${pixel.diffPercent.toFixed(2)}%`}</strong> · SSIM <strong>{pixel.ssim === null ? '—' : pixel.ssim.toFixed(4)}</strong> · 颜色容差 {pixel.colorThreshold}/255 · {pixel.comparedPixels} 个可比较像素</p>
      {pixel.alignment && pixel.alignment.mode !== 'unavailable' && <p>{pixel.alignment.mode === 'app-window' ? '应用窗口' : '设备画面'}等比对齐 · 覆盖画板 {pixel.alignment.designCoverage.toFixed(1)}% · 覆盖截图 {pixel.alignment.screenshotCoverage.toFixed(1)}%</p>}
      {pixel.warnings.map((warning, index) => <p key={index} className="error-banner" role="status">{warning}</p>)}
      {pixel.regions.length > 0 && <div className="visual-table"><table><thead><tr><th scope="col">区域</th><th scope="col">差异比例</th><th scope="col">SSIM</th><th scope="col">可比较像素</th></tr></thead>
        <tbody>{pixel.regions.map(region => <tr key={region.id}><td>{region.name}</td><td>{region.diffPercent === null ? '—' : `${region.diffPercent.toFixed(2)}%`}</td><td>{region.ssim === null ? '—' : region.ssim.toFixed(4)}</td><td>{region.compared}</td></tr>)}</tbody></table></div>}
    </div>}
  </>;
}



export function VisualComparisonPage({ target, onTarget, notice, figma, provisioned, cases }: TargetProps & {
  figma: () => void; provisioned: boolean; cases: TestCase[];
}) {
  const [connection, setConnection] = useState<FigmaConnection>();
  const [link, setLink] = useState('');
  const [model, setModel] = useState(false);
  const [chosenCase, setChosenCase] = useState(0);
  const [records, setRecords] = useState<VisualComparison[]>([]);
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState(1);
  const [images, setImages] = useState<Partial<Record<VisualImage, string>>>();
  const [preview, setPreview] = useState<{ src: string; name: string }>();
  const { busy, run } = useActions(notice);
  const record = records.find(item => item.id === selected) || records[0];
  const active = records.find(inProgress);
  const runnableCases = cases.filter(item => item.steps.trim() && item.expected.trim());
  const caseId = runnableCases.some(item => item.id === chosenCase) ? chosenCase : runnableCases.length === 1 ? runnableCases[0].id : 0;
  const pageCount = Math.max(1, Math.ceil(records.length / historyPageSize));
  useEffect(() => {
    void run(async () => {
      const saved = await api.figmaConnection();
      setConnection(saved); setLink(saved.verificationLink || '');
    });
  }, []);
  usePoll(api.visualComparisons, setRecords, notice, 'visual');
  const imageRevision = record && [record.id, record.status, record.modelStatus].join('/');
  useEffect(() => {
    setImages(undefined);
    if (!record) return;
    let current = true;
    void Promise.all(imageKeys.map(async key => [key, await api.desktopVisualImage(record.id, key)] as const)).then(items => {
      if (current) setImages(Object.fromEntries(items.filter(([, value]) => value)) as Partial<Record<VisualImage, string>>);
    }).catch(cause => { if (current) notice(errorText(cause), true); });
    return () => { current = false; };
  }, [imageRevision]);

  return <>
    <Heading title="页面对比" description="在所选 Windows 窗口执行测试用例，将结束时的截图与 Figma 画板对比。">
      <button className="button" onClick={figma}><Settings2 size={16}/>Figma 连接配置</button>
    </Heading>
    <section className="config-card visual-form">
      {!connection?.configured && <p className="info-banner" role="status">请在 Figma 连接配置中保存可以读取目标画板的访问令牌。</p>}
      <form onSubmit={event => {
        event.preventDefault();
        if (target && caseId && !busy && !active) void run(async () => {
          const item = await api.desktopVisualStart(link.trim(), caseId, target, model);
          setRecords(previous => [item, ...previous.filter(record => record.id !== item.id)]); setSelected(item.id);
        });
      }}>
        <fieldset disabled={busy || Boolean(active)}>
          <label className="field">Figma 画板链接<input aria-label="Figma 画板链接" type="url" required maxLength={2000} value={link} onChange={event => setLink(event.target.value)}
            placeholder="https://www.figma.com/design/…?node-id=…"/><small>使用含 node-id 的画板链接，截图前可调整窗口比例。</small></label>
          <div className="windows-form-grid">
            <label className="field">测试用例
              <select aria-label="对比测试用例" required value={caseId || ''} onChange={event => setChosenCase(Number(event.target.value))}>
                <option value="" disabled>{runnableCases.length ? '选择测试用例' : '请在「测试用例」中创建或导入用例'}</option>
                {runnableCases.map(item => <option key={item.id} value={item.id}>#{item.id} · {item.name}</option>)}
              </select>
            </label>
            <WindowPicker value={target} onChange={onTarget} notice={notice} hint="先打开被测应用，并准备好用例要求的初始状态。"/>
          </div>
        <label className="windows-check"><input type="checkbox" checked={model} disabled={!provisioned} onChange={event => setModel(event.target.checked)}/>使用已配置的多模态模型分析设计图和窗口截图</label>
        </fieldset>
        <footer>
          {active && <span role="status"><Loader2 size={13} className="spin"/> {recordStatusLabel(active)}</span>}
          {active && <button type="button" className="button" disabled={busy} onClick={() => void run(async () => {
            await api.visualStop(active.id); setRecords(await api.visualComparisons());
          })}><Square size={14}/>停止</button>}
          <button className="button primary" type="submit" disabled={busy || Boolean(active) || !connection?.configured || !target || !caseId || !link.trim()}><Play size={15}/>开始对比</button>
        </footer>
      </form>
    </section>
    {record && <section className="config-card visual-result">
      <div className="visual-result-title"><div><h2>{record.result?.designName || '页面对比结果'}</h2>
        <p>{record.windowTitle} · {recordStatusLabel(record)} · {time(record.startedAt)}</p>
        <p>{visualCaseLabel(record)}{record.caseStatus && ' · ' + visualCaseStatus(record)}</p></div>
        <div className="button-group"><button className="text-link" onClick={() => openFrame(record.figmaUrl)}>{frameLabel(record.figmaUrl)}</button>
          <button className="button" disabled={!canDownloadReport(record) || busy} onClick={() => void run(() => api.visualReport(record.id))}><Download size={15}/>下载 HTML 报告</button></div></div>
      {record.error && <p className="error-banner" role="alert">{record.error}</p>}
      {record.modelError && <p className="error-banner" role="status">{record.modelError}</p>}
      <div className="visual-images">{imageKeys.filter(name => (name === 'design' || name === 'screenshot') || images?.[name]).map(name => <figure key={name}>
        <figcaption>{imageLabelFor(name, record)}</figcaption>
        {images?.[name] ? <button className="visual-image" onClick={() => setPreview({ src: images[name]!, name: imageLabels[name] })}><img src={images[name]} alt={imageLabels[name]}/></button> :
          <div className="visual-image-placeholder"><ImageIcon size={22}/>{inProgress(record) ? '等待生成' : '暂无图片'}</div>}
      </figure>)}</div>
      {record.result && <VisualAnalysis key={record.id} analysis={record.result} record={record} hidePixels={Boolean(legacyPixelWarning(record))} onOpenFrame={openFrame}/>}
    </section>}
    <section className="config-card visual-history">
      <header><History size={19}/><div><h2>对比历史</h2><p>查看历史截图、差异和报告</p></div></header>
      <div className="visual-history-table">
        {!records.length ? <Blank>暂无页面对比记录。</Blank> : <table><thead><tr><th>执行时间</th><th>测试用例</th><th>Windows 窗口</th><th>设计画板</th><th>状态</th><th>差异率</th><th>操作</th></tr></thead>
          <tbody>{records.slice((Math.min(page, pageCount) - 1) * historyPageSize, Math.min(page, pageCount) * historyPageSize).map(item => <tr key={item.id} className={record?.id === item.id ? 'selected' : ''}>
            <td>{time(item.startedAt)}</td><td>{visualCaseLabel(item)}</td><td>{item.windowTitle}</td><td><button className="text-link" onClick={() => openFrame(item.figmaUrl)}>{frameLabel(item.figmaUrl)}</button></td>
            <td>{recordStatusLabel(item)}</td><td>{item.differencePercent == null ? '—' : item.differencePercent.toFixed(2) + '%'}</td>
            <td><button className="button" onClick={() => setSelected(item.id)}>查看</button></td></tr>)}</tbody>
        </table>}
      </div>
      {pageCount > 1 && <footer className="pagination"><button aria-label="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={15}/></button>{page} / {pageCount}
        <button aria-label="下一页" disabled={page >= pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={15}/></button></footer>}
    </section>
    {preview && <Modal title={preview.name} wide onClose={() => setPreview(undefined)}><img className="windows-preview" src={preview.src} alt={preview.name}/></Modal>}
  </>;
}

