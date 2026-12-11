import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ClipboardList, Download, FileText, Loader2, Pencil, Play, Plus, Search, Settings2, Sparkles, Square, Trash2, Upload } from 'lucide-react';
import type { AppState, Settings, TestCase } from '../shared/types';
import { api, Blank, Heading, time, type TargetProps, useActions, WindowPicker } from './windows-ui';
import { Modal } from './Modal';

const statuses = { pending: '等待中', running: '执行中', passed: '通过', failed: '失败', skipped: '未执行', cancelled: '已停止' };
const empty = { id: 0, name: '', steps: '', expected: '' };
type Props = TargetProps & { state: AppState; refresh: () => Promise<AppState> };

export function CasesPage({ state, refresh, notice, target, onTarget }: Props) {
  const [edit, setEdit] = useState<TestCase>();
  const [remove, setRemove] = useState<TestCase>();
  const [draft, setDraft] = useState<TestCase>(empty);
  const [selected, setSelected] = useState<number[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [request, setRequest] = useState<{ ids: number[]; kind: 'single' | 'batch' }>();
  const [progress, setProgress] = useState(false);
  const [generator, setGenerator] = useState(false);
  const [requirement, setRequirement] = useState('');
  const [filename, setFilename] = useState('');
  const [prompt, setPrompt] = useState<string>();
  const [executionSettings, setExecutionSettings] = useState<Pick<Settings, 'caseTimeout' | 'continueOnFailure'>>();
  const { busy, run } = useActions(notice);
  const { project, runs, settings } = state;
  const latest = runs[0];
  const running = latest?.status === 'running';
  const batch = runs.find(item => item.kind === 'batch' && item.status !== 'running');
  const passed = project.cases.filter(item => runs.find(run => run.results.some(result => result.id === item.id))?.results.find(result => result.id === item.id)?.status === 'passed').length;
  const filtered = project.cases.filter(item => [item.id, item.name, item.steps, item.expected].some(value => String(value).toLowerCase().includes(query.trim().toLowerCase())));
  const pages = Math.max(1, Math.ceil(filtered.length / 30));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * 30, current * 30);
  const activeSelection = selected.filter(id => project.cases.some(item => item.id === id));
  const allVisible = Boolean(visible.length) && visible.every(item => selected.includes(item.id));
  const editCase = (item: TestCase) => { setEdit(item); setDraft({ ...item }); };
  function generate() { setRequirement(project.requirement); setFilename(project.requirementName); setGenerator(true); }
  function toggle(id: number, checked: boolean) { setSelected(old => checked ? [...new Set([...old, id])] : old.filter(value => value !== id)); }
  useEffect(() => { if (!running) return; const timer = setInterval(() => void refresh().catch(() => undefined), 1000); return () => clearInterval(timer); }, [running]);

  async function saveDraft(event: React.FormEvent) {
    event.preventDefault();
    await run(async () => {
      const id = draft.id || project.nextCaseId;
      const item = { ...draft, id, name: draft.name.trim() };
      await api.saveProject({ ...project, cases: draft.id ? project.cases.map(previous => previous.id === id ? item : previous) : [...project.cases, item] });
      await refresh(); setEdit(undefined); notice('用例已保存。');
    });
  }
  function merge(incoming: TestCase[], requirementText = project.requirement, requirementName = project.requirementName) {
    return api.saveProject({ ...project, requirement: requirementText, requirementName,
      cases: [...project.cases, ...incoming.map((item, index) => ({ ...item, id: project.nextCaseId + index }))] });
  }

  return <>
    <Heading title="测试用例" description="管理测试用例并在本机 Windows 应用窗口执行。">
      <div className="button-group windows-wrap">
        <button className="button" disabled={busy || running} onClick={() => setExecutionSettings({ caseTimeout: settings.caseTimeout, continueOnFailure: settings.continueOnFailure })}><Settings2 size={15}/>执行设置</button>
        <button className="button" onClick={() => setPrompt(state.prompt)}><Settings2 size={15}/>生成提示词</button>
      </div>
    </Heading>
    <div className="overview-grid">
      <div className="stat-card"><span className="stat-icon purple"><ClipboardList size={20}/></span><div><span>测试用例</span><strong>{project.cases.length}<small>条</small></strong></div></div>
      <div className="stat-card"><span className="stat-icon green"><FileText size={20}/></span><div><span>已通过</span><strong>{passed}<small>条</small></strong></div></div>
      <div className="stat-card"><span className="stat-icon blue"><Play size={20}/></span><div><span>最近执行</span><strong className="windows-stat-text">{running ? '正在执行' : latest ? time(latest.startedAt) : '暂无记录'}</strong></div></div>
    </div>
    {latest && <div className="info-banner windows-summary">
      {running ? <Loader2 size={17} className="spin"/> : <FileText size={17}/>}
      <div><strong>{running ? '测试正在运行' : '最近一次测试'}</strong><p>{latest.results.filter(item => !['running', 'pending'].includes(item.status)).length} / {latest.results.length} 条已结束 {latest.persistenceWarning || latest.persistenceNotice || latest.error || ''}</p></div>
      <button className="button" onClick={() => setProgress(true)}>查看进度</button>
      {running && <button className="button" disabled={busy} onClick={() => void run(async () => { await api.desktopStopRun(); await refresh(); })}><Square size={14}/>停止</button>}
    </div>}
    <section className="case-panel">
      <div className="panel-toolbar windows-toolbar"><div className="toolbar-title"><h2>用例列表</h2><span className="count-pill">{project.cases.length}</span></div>
        <div className="button-group">
          {activeSelection.length > 0 && <button className="button" disabled={running || busy} onClick={() => setRequest({ ids: activeSelection, kind: 'batch' })}><Play size={14}/>执行选中 ({activeSelection.length})</button>}
          <button className="button" disabled={!batch} onClick={() => batch && void run(() => api.openReport(batch.id))}><FileText size={15}/>查看报告</button>
          <button className="button" disabled={running || busy} onClick={() => void run(async () => {
            const value = await api.importCases(); if (value) { await merge(value); await refresh(); notice('已导入 ' + value.length + ' 条测试用例。'); }
          })}><Upload size={15}/>导入用例</button>
          <button className="button primary" disabled={running || busy} onClick={() => editCase(empty)}><Plus size={15}/>新增用例</button>
          <button className="button primary" disabled={running || busy} onClick={generate}><Sparkles size={15}/>AI 生成用例</button>
        </div></div>
      <div className="list-controls"><label className="search-box"><Search size={15}/><input aria-label="搜索测试用例" value={query} placeholder="搜索名称、步骤或预期结果"
        onChange={event => { setQuery(event.target.value); setPage(1); }}/></label>
        <div className="button-group">{(['json', 'md'] as const).map(format => <button key={format} className="button" disabled={busy || !project.cases.length} onClick={() => void run(() => api.exportCases(activeSelection.length ? project.cases.filter(item => activeSelection.includes(item.id)) : project.cases, format))}><Download size={13}/>{format.toUpperCase()}</button>)}</div></div>
      <div className="table-wrap windows-overflow"><table className="case-table"><thead><tr>
        <th className="select-col"><input type="checkbox" aria-label="选择当前页全部用例" checked={allVisible} disabled={!visible.length} onChange={event => visible.forEach(item => toggle(item.id, event.target.checked))}/></th>
        <th className="number-col">用例编号</th><th className="name-col">用例名称</th><th>操作步骤</th><th className="expected-col">预期结果</th><th className="status-col">状态</th><th className="action-col">操作</th>
      </tr></thead><tbody>{visible.map(item => {
        const recent = runs.find(run => run.results.some(result => result.id === item.id));
        const result = recent?.results.find(result => result.id === item.id);
        const report = runs.find(run => run.status !== 'running' && run.results.some(result => result.id === item.id));
        return <tr key={item.id}><td><input type="checkbox" aria-label={'选择用例 ' + item.id} checked={selected.includes(item.id)} onChange={event => toggle(item.id, event.target.checked)}/></td>
          <td><span className="case-number">{String(item.id).padStart(3, '0')}</span></td><td><div className="case-name">{item.name}</div></td>
          <td><div className="cell-text">{item.steps}</div></td><td><div className="cell-text expected-text">{item.expected}</div></td>
          <td><span className={'case-status ' + (result?.status || 'waiting')}>{result ? statuses[result.status] : '未执行'}</span></td>
          <td><div className="row-actions"><button disabled={running || busy} onClick={() => setRequest({ ids: [item.id], kind: 'single' })}><Play size={13}/>执行</button>
            <button disabled={running || busy} onClick={() => editCase(item)}><Pencil size={13}/>修改</button>
            <button className="danger" disabled={running || busy} onClick={() => setRemove(item)}><Trash2 size={13}/>删除</button>
            <button disabled={!report} onClick={() => report && void run(() => api.openReport(report.id, item.id))}><FileText size={13}/>报告</button></div></td></tr>;
      })}</tbody></table></div>
      {!filtered.length && <Blank>{query ? '没有找到匹配的用例。' : '导入用例、手工新增，或从需求文档生成用例。'}</Blank>}
      <div className="table-footer"><span>共 {filtered.length} 条用例{activeSelection.length ? ' · 已选 ' + activeSelection.length + ' 条' : ''}</span>
        <div className="pagination"><button aria-label="上一页" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft size={16}/></button>
          <span>{current} / {pages}</span><button aria-label="下一页" disabled={current >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={16}/></button></div>
      </div>
    </section>
    {executionSettings && <Modal title="用例执行设置" subtitle="设置单条超时和勾选执行时的失败处理。" onClose={() => { if (!busy) setExecutionSettings(undefined); }}
      footer={<button type="submit" form="case-execution-settings" className="button primary" disabled={busy}>保存执行设置</button>}>
      <form id="case-execution-settings" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          await api.saveSettings({ ...settings, ...executionSettings });
          await refresh(); setExecutionSettings(undefined); notice('用例执行设置已保存。');
        });
      }}>
        <label className="field">单条用例超时（秒）<input type="number" required min={30} max={3600}
          value={Number.isFinite(executionSettings.caseTimeout) ? executionSettings.caseTimeout : ''}
          onChange={event => setExecutionSettings({ ...executionSettings, caseTimeout: event.target.valueAsNumber })}/></label>
        <label className="windows-check"><input type="checkbox" checked={executionSettings.continueOnFailure}
          onChange={event => setExecutionSettings({ ...executionSettings, continueOnFailure: event.target.checked })}/>用例失败后继续执行批次</label>
      </form>
    </Modal>}
    {edit && <Modal wide title={edit.id ? '修改测试用例' : '新增测试用例'} onClose={() => { if (!busy) setEdit(undefined); }} footer={<button type="submit" form="edit-case" className="button primary" disabled={busy}>保存用例</button>}>
      <form id="edit-case" onSubmit={event => void saveDraft(event)}>
        <label className="field">用例名称<input maxLength={100} required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
        <label className="field">操作步骤<textarea required rows={7} maxLength={50000} value={draft.steps} onChange={event => setDraft({ ...draft, steps: event.target.value })}/><small>支持自然语言及 YAML。Midscene 视觉用例使用项目配置的多模态模型。</small></label>
        <label className="field">预期结果<textarea required rows={3} maxLength={50000} value={draft.expected} onChange={event => setDraft({ ...draft, expected: event.target.value })}/><small>例如“确认：保存成功”。YAML 也可以包含 assert 操作。</small></label>
      </form>
    </Modal>}
    {remove && <Modal title="删除测试用例" onClose={() => setRemove(undefined)} footer={<button className="button danger" disabled={busy} onClick={() => void run(async () => {
      await api.saveProject({ ...project, cases: project.cases.filter(item => item.id !== remove.id) });
      toggle(remove.id, false); setRemove(undefined); await refresh();
    })}>删除</button>}><p>删除「{remove.name}」？</p></Modal>}
    {request && <Modal title="执行测试用例" subtitle={'将顺序执行 ' + request.ids.length + ' 条用例。'} onClose={() => { if (!busy) setRequest(undefined); }}
      footer={<button className="button primary" disabled={busy || !target} onClick={() => target && void run(async () => {
        await api.desktopRun(request.ids, target, request.kind); setRequest(undefined); await refresh(); setProgress(true);
      })}><Play size={15}/>开始执行</button>}>
      <WindowPicker value={target} onChange={onTarget} disabled={busy} notice={notice}/>
    </Modal>}
    {progress && latest && <Modal title="执行进度" wide onClose={() => setProgress(false)} footer={<>
      {running && <button className="button" disabled={busy} onClick={() => void run(async () => { await api.desktopStopRun(); await refresh(); })}><Square size={14}/>停止</button>}
      <button className="button primary" disabled={running} onClick={() => void run(() => api.openReport(latest.id))}><FileText size={15}/>打开最近报告</button></>}>
      <div className="windows-log" role="log">{latest.logs.length ? latest.logs.slice(-250).join('\n') : '准备执行…'}</div>
    </Modal>}
    {generator && <Modal title="从需求生成测试用例" wide onClose={() => { if (!busy) setGenerator(false); }} footer={<>
      {busy && <button className="button" onClick={() => void api.cancelGeneration()}>取消生成</button>}
      <button className="button primary" disabled={busy || !requirement.trim() || !settings.textModel?.model} onClick={() => void run(async () => {
        const items = await api.generate(requirement);
        await merge(items, requirement, filename);
        setGenerator(false); await refresh(); notice('已生成 ' + items.length + ' 条测试用例。');
      })}>{busy ? <Loader2 size={15} className="spin"/> : <Sparkles size={15}/>}生成并追加</button></>}>
      {!settings.textModel?.model && <p className="error-banner">先在项目设置的模型配置中设置文本模型。</p>}
      <button className="button" disabled={busy} onClick={() => void run(async () => {
        const doc = await api.importRequirement(); if (doc) { setRequirement(doc.text); setFilename(doc.name); }
      })}><Upload size={15}/>导入 TXT / Markdown / DOCX / PDF</button>
      <label className="field windows-spaced">{filename || '需求内容'}<textarea rows={12} value={requirement} maxLength={500000} onChange={event => setRequirement(event.target.value)}/></label>
    </Modal>}
    {prompt !== undefined && <Modal title="用例生成提示词" wide onClose={() => setPrompt(undefined)}
      footer={<button className="button primary" disabled={busy || !prompt.trim()} onClick={() => void run(async () => {
        await api.savePrompt(prompt); await refresh(); setPrompt(undefined); notice('提示词已保存。');
      })}>保存提示词</button>}>
      <label className="field">Markdown 提示词<textarea rows={12} value={prompt} maxLength={100000} onChange={event => setPrompt(event.target.value)}/></label>
    </Modal>}
  </>;
}

