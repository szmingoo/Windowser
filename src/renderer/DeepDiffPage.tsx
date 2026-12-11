import { useEffect, useState } from 'react';
import { Download, FileCode2, FolderOpen, Loader2 } from 'lucide-react';
import type { DeepComparison, ExternalTool, ExternalToolPaths } from '../shared/windows';
import { api, Blank, type Notice, useActions } from './windows-ui';

export function ToolPath({ tool, label, value, disabled, onChange }: {
  tool: ExternalTool; label: string; value?: string; disabled?: boolean;
  onChange: (tool: ExternalTool) => void;
}) {
  return <div className="windows-tool"><div><strong>{label}</strong><small>{value || '未配置'}</small></div>
    <button className="button" disabled={disabled} type="button" onClick={() => onChange(tool)}><FolderOpen size={14}/>选择路径</button></div>;
}

export function DeepDiffPage({ notice }: { notice: Notice }) {
  const [tools, setTools] = useState<ExternalToolPaths>({});
  const [result, setResult] = useState<DeepComparison>();
  const [changed, setChanged] = useState(true);
  const { busy, run } = useActions(notice);
  useEffect(() => { void run(async () => {
    const [paths, last] = await Promise.all([api.desktopTools(), api.desktopDeepLatest()]);
    setTools(paths); if (last) setResult(last);
  }); }, []);
  const select = (tool: ExternalTool) => void run(async () => { const paths = await api.desktopChooseTool(tool); if (paths) setTools(paths); });
  const compare = (kind: 'exe' | 'export') => void run(async () => { const next = await api.desktopDeepDiff(kind); if (next) setResult(next); });
  const pct = (value: number) => (value * 100).toFixed(2) + '%';
  return <>
    <section className="config-card">
      <header><FileCode2 size={19}/><div><h2>BinDiff 深度对比</h2><p>比较两版 EXE 的函数匹配、相似度和控制流变化。</p></div></header>
      <div className="windows-form-grid"><ToolPath tool="bindiff" label="BinDiff CLI（必选）" value={tools.bindiff} disabled={busy} onChange={select}/>
        <ToolPath tool="ghidra" label="Ghidra analyzeHeadless（直接比较 EXE 时使用）" value={tools.ghidra} disabled={busy} onChange={select}/></div>
      <footer className="windows-wrap"><span>比较 EXE 时，Ghidra 需启用 BinExport 扩展。</span>
        <div className="button-group windows-wrap"><button className="button" disabled={busy || !tools.bindiff} onClick={() => compare('export')}><FolderOpen size={15}/>比较两个 BinExport</button>
          <button className="button primary" disabled={busy || !tools.bindiff || !tools.ghidra} onClick={() => compare('exe')}><FolderOpen size={15}/>比较两个 EXE</button></div></footer>
      {busy && <div className="info-banner windows-spaced" role="status"><Loader2 size={15} className="spin"/><span>等待文件选择或分析完成…</span></div>}
    </section>
    <section className="config-card windows-spaced">
      {!result ? <Blank>暂无深度对比结果。</Blank> : <>
        <header><FileCode2 size={19}/><div><h2>{result.before} → {result.after}</h2><p>{result.version}</p></div></header>
        <div className="visual-summary"><strong>相似度 {pct(result.similarity)} · 置信度 {pct(result.confidence)}</strong>
          <p>匹配 {result.matched} · 变化 {result.changed} · 基准未配对 {result.beforeUnmatched ?? '—'} · 新版未配对 {result.afterUnmatched ?? '—'}</p></div>
        <label className="windows-check"><input type="checkbox" checked={changed} onChange={event => setChanged(event.target.checked)}/>仅显示有变化的匹配</label>
        <div className="visual-history-table"><table><thead><tr><th>基准函数</th><th>新版函数</th><th>相似度</th><th>置信度</th><th>变化标记</th></tr></thead><tbody>
          {result.matches.filter(row => !changed || row.similarity < 1 || row.flags !== 0).map(row => <tr key={row.beforeAddress + ':' + row.afterAddress}>
            <td>{row.beforeName || '—'}<small>{row.beforeAddress}</small></td><td>{row.afterName || '—'}<small>{row.afterAddress}</small></td>
            <td>{pct(row.similarity)}</td><td>{pct(row.confidence)}</td><td>{row.flags}</td></tr>)}
        </tbody></table></div>
        <footer><span>预览前 {result.matches.length} 个匹配项</span><div className="button-group"><button className="button" disabled={busy} onClick={() => void run(() => api.desktopDeepReport(result.id))}><Download size={15}/>导出 HTML</button>
          <button className="button" disabled={busy} onClick={() => void run(() => api.desktopDeepReport(result.id, true))}><Download size={15}/>导出 .BinDiff</button></div></footer>
      </>}
    </section>
  </>;
}
