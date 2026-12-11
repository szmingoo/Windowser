import { useEffect, useState, type ReactNode } from 'react';
import { RefreshCw, Monitor, Loader2 } from 'lucide-react';
import type { DesktopWindow } from '../shared/windows';

export const api = window.api;
export type Notice = (message: string, error?: boolean) => void;
export type TargetProps = { notice: Notice; target?: DesktopWindow; onTarget: (window?: DesktopWindow) => void };
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
export const time = (value: string | number) => new Date(value).toLocaleString('zh-CN', { hour12: false });
export const windowKey = (target: DesktopWindow) => [target.pid, target.handle, target.started].join(':');
export const jobStatus = { running: '运行中', completed: '已完成', stopped: '已停止', failed: '失败' };

export function Heading({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>{children}</header>;
}
export function Blank({ children }: { children: ReactNode }) {
  return <div className="empty-state windows-empty"><div className="empty-art"><Monitor size={28}/></div><p>{children}</p></div>;
}
export function WindowPicker({ value, onChange, disabled, notice, hint = '先打开被测应用，再从列表选择窗口。' }: {
  value?: DesktopWindow; onChange: (target?: DesktopWindow) => void; disabled?: boolean; notice: Notice; hint?: string;
}) {
  const [targets, setTargets] = useState<DesktopWindow[]>([]);
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    try {
      const next = await api.desktopWindows();
      setTargets(next);
      if (value && !next.some(target => windowKey(target) === windowKey(value))) onChange(undefined);
    } catch (error) { notice(errorText(error), true); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const options = value && !targets.some(target => windowKey(target) === windowKey(value)) ? [value, ...targets] : targets;
  return <label className="field windows-target">Windows 应用窗口
    <div className="input-with-button"><select aria-label="Windows 应用窗口" value={value ? windowKey(value) : ''} disabled={disabled || busy}
      onChange={event => onChange(options.find(target => windowKey(target) === event.target.value))}>
      <option value="">{busy ? '正在查找应用窗口…' : '请选择正在运行的应用窗口'}</option>
      {options.map(target => <option key={windowKey(target)} value={windowKey(target)}>{target.title} · {target.path.split(/[\\/]/).at(-1)} ({target.pid})</option>)}</select>
      <button type="button" className="button" title="刷新窗口列表" disabled={busy || disabled} onClick={() => void refresh()}>
        {busy ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}刷新</button></div>
    <small>{hint}</small>
  </label>;
}
export function usePoll<T>(load: () => Promise<T>, onValue: (value: T) => void, notice: Notice, key: string, interval = 1500) {
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { const result = await load(); if (!disposed) onValue(result); }
      catch (error) { if (!disposed) notice(errorText(error), true); return; }
      if (!disposed) timer = setTimeout(tick, interval);
    };
    void tick();
    return () => { disposed = true; clearTimeout(timer); };
  }, [key, interval]);
}
export function useActions(notice: Notice) {
  const [busy, setBusy] = useState(false);
  async function run<T>(action: () => Promise<T>) {
    setBusy(true);
    try { return await action(); }
    catch (error) { notice(errorText(error), true); }
    finally { setBusy(false); }
  }
  return { busy, run };
}
