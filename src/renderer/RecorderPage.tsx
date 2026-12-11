import { useRef, useState, useEffect, type PointerEvent } from 'react';
import { Circle, Download, FileText, Loader2, Monitor, Play, Plus, RefreshCw, Save, Square, Trash2, Upload } from 'lucide-react';
import { stringify } from 'yaml';
import type { Capture, ScriptInfo, Step } from '../shared/windows';
import { JobHistory } from './DesktopPages';
import { Modal } from './Modal';
import { api, Heading, time, type TargetProps, useActions, WindowPicker, windowKey } from './windows-ui';

const initialScript = 'version: 1\nsteps:\n  - kind: wait\n    ms: 1000\n';
type Gesture = 'click' | 'hold' | 'drag' | 'scroll';
export function RecorderPage({ notice, target, onTarget, minio }: TargetProps & { minio: () => void }) {
  const [records, setRecords] = useState<ScriptInfo[]>([]);
  const [current, setCurrent] = useState<ScriptInfo>();
  const [name, setName] = useState('');
  const [yaml, setYaml] = useState(initialScript);
  const [steps, setSteps] = useState<Step[]>();
  const [capture, setCapture] = useState<Capture>();
  const [inspection, setInspection] = useState<Capture>();
  const [gesture, setGesture] = useState<Gesture>('click');
  const [text, setText] = useState('');
  const [field, setField] = useState('');
  const [delta, setDelta] = useState(-120);
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const { busy, run } = useActions(notice);
  const refresh = async () => setRecords(await api.desktopScripts());
  useEffect(() => { void run(refresh); }, []);
  const identity = target && windowKey(target);
  useEffect(() => { setCapture(undefined); setSteps(undefined); }, [identity]);
  function load(item?: ScriptInfo) {
    return run(async () => {
      const content = item ? await api.desktopScript(item.id) : initialScript;
      setCurrent(item); setName(item?.name || ''); setYaml(content); setSteps(undefined); setCapture(undefined);
    });
  }
  async function record(step: Step) {
    if (!target || !steps || busy || steps.length >= 150) return;
    await run(async () => {
      const frame = step.kind === 'wait' ? capture : await api.desktopInput(target, step);
      const next = [...steps, step];
      setSteps(next); setCapture(frame);
      setYaml(stringify({ version: 1, steps: next }));
    });
  }
  function point(event: PointerEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
  }
  return <>
    <Heading title="录制回放" description="在窗口预览中记录操作，编辑 YAML，并在指定 Windows 窗口回放。">
      <button className="button" onClick={minio}><SettingsIcon/>MinIO 配置</button>
    </Heading>
    <section className="config-card">
      <div className="windows-form-grid">
        <WindowPicker value={target} onChange={onTarget} disabled={busy || !!steps} notice={notice}/>
        <label className="field">已保存脚本<select value={current?.id || ''} disabled={busy || !!steps} onChange={event => void load(records.find(item => item.id === event.target.value))}>
          <option value="">新建脚本</option>{records.map(item => <option key={item.id} value={item.id}>{item.name} · {time(item.updated)}{item.uploaded ? ' · 已备份' : ''}</option>)}</select></label>
      </div>
      <div className="button-group windows-wrap">
        <button className="button" disabled={busy || !!steps} onClick={() => void load()}><Plus size={15}/>新建脚本</button>
        <button className="button" disabled={busy || !!steps} onClick={() => void run(async () => {
          const imported = await api.desktopScriptImport(); if (imported) { await refresh(); setCurrent(imported); setName(imported.name); setYaml(await api.desktopScript(imported.id)); }
        })}><Upload size={15}/>导入 YAML</button>
        {!steps ? <button className="button primary" disabled={busy || !target} onClick={() => target && void run(async () => {
          const frame = await api.desktopCapture(target);
          setCurrent(undefined); setName(''); setSteps([]); setYaml('version: 1\nsteps: []\n'); setCapture(frame);
        })}>{busy ? <Loader2 size={15} className="spin"/> : <Circle size={15}/>}开始录制</button> :
          <button className="button" disabled={busy} onClick={() => { setSteps(undefined); setCapture(undefined); }}><Square size={15}/>结束录制（{steps.length} 步）</button>}
        <button className="button" disabled={busy || !target} onClick={() => target && void run(async () => setInspection(await api.desktopCapture(target, true)))}><Monitor size={15}/>查看窗口和控件</button>
        <button className="button primary" disabled={busy || !!steps || !current || !target} onClick={() => current && target && void run(async () => {
          await api.desktopStartJob({ mode: 'replay', target, seconds: 600, script: current.id }); notice('已开始回放。');
        })}><Play size={15}/>回放已保存脚本</button>
      </div>
      <div className={'windows-record-grid windows-spaced' + (capture ? '' : ' full')}>
        {capture && <div className="windows-record-preview">
          <div className="button-group windows-wrap">{(['click', 'hold', 'drag', 'scroll'] as const).map((item, index) =>
            <button key={item} className={'button' + (gesture === item ? ' primary' : '')} aria-pressed={gesture === item} disabled={busy} onClick={() => setGesture(item)}>{['点击', '长按', '拖动', '滚动'][index]}</button>)}
            <button className="button" disabled={busy || !target} onClick={() => target && void run(async () => setCapture(await api.desktopCapture(target)))}><RefreshCw size={14}/>更新预览</button></div>
          {gesture === 'scroll' && <label className="field windows-spaced">滚动方向<select value={delta} onChange={event => setDelta(Number(event.target.value))}><option value={-120}>向下</option><option value={120}>向上</option></select></label>}
          <img className={'windows-preview interactive' + (busy ? ' busy' : '')} src={capture.image} alt="录制操作的应用窗口"
            draggable={false} onPointerDown={event => {
              if (busy || event.button !== 0) return;
              start.current = point(event); event.currentTarget.setPointerCapture(event.pointerId);
            }} onPointerCancel={() => { start.current = undefined; }} onPointerUp={event => {
              const from = start.current; start.current = undefined;
              if (!from || busy) return;
              const to = point(event);
              if (gesture === 'drag') void record({ kind: 'drag', ...from, toX: to.x, toY: to.y });
              else if (gesture === 'scroll') void record({ kind: 'scroll', ...to, delta });
              else void record({ kind: gesture, ...to });
            }}/>
          <label className="field">操作文本<input maxLength={1000} value={text} placeholder="输入内容，或填写要操作的控件名" onChange={event => setText(event.target.value)}/></label>
          <label className="field">文本输入框（可选）<input maxLength={100} value={field} placeholder="填写控件名称或 Automation ID" onChange={event => setField(event.target.value)}/></label>
          <div className="button-group windows-wrap">
            <button className="button" disabled={busy || !text.trim()} onClick={() => void record({ kind: 'text', text, selector: field.trim() || undefined })}>填写输入框</button>
            <button className="button" disabled={busy || !text.trim()} onClick={() => void record({ kind: 'invoke', text })}>点击命名控件</button>
            <button className="button" disabled={busy || !text.trim()} onClick={() => void record({ kind: 'assert', text })}>确认控件存在</button>
            <button className="button" disabled={busy} onClick={() => void record({ kind: 'wait', ms: 1000 })}>插入等待 1 秒</button>
          </div>
        </div>}
        <div>
          <label className="field">脚本名称<input maxLength={100} value={name} onChange={event => setName(event.target.value)}/></label>
          <label className="field">YAML 操作脚本<textarea aria-label="YAML 操作脚本" rows={capture ? 18 : 12} spellCheck={false} className="windows-yaml"
            readOnly={Boolean(steps)} value={yaml} onChange={event => setYaml(event.target.value)}/></label>
        </div>
      </div>
      <footer className="windows-wrap">
        <button className="button primary" disabled={busy || !!steps || !name.trim()} onClick={() => void run(async () => {
          setCurrent(await api.desktopScriptSave(current?.id, name, yaml)); await refresh(); notice('脚本已保存。');
        })}><Save size={15}/>保存脚本</button>
        <div className="button-group windows-wrap">
          <button className="button" disabled={busy || !current} onClick={() => current && void run(() => api.desktopScriptExport(current.id))}><Download size={15}/>导出 YAML</button>
          <button className="button" disabled={busy || !current} onClick={() => current && void run(async () => {
            setCurrent(await api.desktopScriptUpload(current.id)); await refresh(); notice('脚本已备份到 MinIO。');
          })}><Upload size={15}/>备份到 MinIO</button>
          <button className="button" disabled={busy || !current} onClick={() => current && void run(async () => {
            await api.desktopScriptDelete(current.id); setCurrent(undefined); setName(''); setYaml(initialScript); await refresh();
          })}><Trash2 size={15}/>删除脚本</button>
        </div>
      </footer>
    </section>
    {inspection && <Modal title="窗口和控件" wide onClose={() => setInspection(undefined)}>
      <div className="windows-record-grid">
        <img className="windows-preview" src={inspection.image} alt="应用窗口客户区"/>
        <pre className="windows-log">{inspection.controls?.length
          ? inspection.controls.map(item => [item.kind, item.name, item.resource && 'ID=' + item.resource].filter(Boolean).join(' · ')).join('\n')
          : '没有可读取的 UI Automation 控件。'}</pre>
      </div>
    </Modal>}
    <JobHistory mode="replay" notice={notice}/>
  </>;
}
function SettingsIcon() { return <FileText size={15}/>; }
