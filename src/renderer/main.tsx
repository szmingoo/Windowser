import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowRight, ChevronDown, ChevronRight, ClipboardList, Code2, Container, Database, Download, FileCode2, FolderOpen,
  GitBranch, GitCompareArrows, Images, Layers3, Loader2, PlugZap, RefreshCw, Search, Settings2, ShieldAlert, ShieldCheck, Sparkles, Trash2, X
} from 'lucide-react';
import { CasesPage } from './CasesPage';
import { BinaryPage, JobsPage } from './DesktopPages';
import { InstallationPage } from './InstallationPage';
import { UninstallPage } from './UninstallPage';
import { RecorderPage } from './RecorderPage';
import { CodeScanPage } from './CodeScanPage';
import { GitLabSettingsPage, OcrSettingsPage } from './CodeScanSettings';
import { DatabasePage } from './DatabasePages';
import { MinioConfigPage } from './MinioConfigPage';
import { ModelPage } from './ModelPage';
import { VisualComparisonPage, FigmaConfigPage } from './VisualComparisonPage';
import { api, errorText, usePoll } from './windows-ui';
import { codeScanLabels } from '../shared/code-scan';
import type { AppState } from '../shared/types';
import type { DesktopWindow } from '../shared/windows';
import './style.css';
import './windows.css';

declare const WINDOWSER_VERSION: string;
const workspace = [
  { id: 'cases', label: '测试用例', icon: ClipboardList }, { id: 'regression', label: '录制回放', icon: RefreshCw },
  { id: 'binary', label: '版本差异', icon: GitCompareArrows }, { id: 'installation', label: '安装升级', icon: Download },
  { id: 'uninstall', label: '卸载应用', icon: Trash2 },
  { id: 'security', label: '安全扫描', icon: ShieldAlert }, { id: 'exploration', label: '探索测试', icon: Search },
  { id: 'performance', label: '性能监控', icon: Activity }, { id: 'visual', label: '页面对比', icon: Images },
  { id: 'stability', label: '稳定性测试', icon: Activity }
] as const;
const scans = [
  { id: 'code-review', kind: 'review', label: codeScanLabels.review, icon: FileCode2 },
  { id: 'code-security', kind: 'security', label: codeScanLabels.security, icon: ShieldCheck },
  { id: 'code-performance', kind: 'performance', label: codeScanLabels.performance, icon: Activity }
] as const;
const settings = [
  { id: 'models', label: '模型配置', icon: Sparkles },
  { id: 'database', label: '数据库配置', icon: Database }, { id: 'minio', label: 'MinIO 连接配置', icon: Database },
  { id: 'figma', label: 'Figma 连接配置', icon: PlugZap }, { id: 'gitlab', label: 'GitLab 配置', icon: GitBranch },
  { id: 'scanner', label: '扫描服务配置', icon: Container }
] as const;
type Navigation = (typeof workspace | typeof scans | typeof settings)[number];
type Page = Navigation['id'];

function App() {
  const [state, setState] = useState<AppState>();
  const [page, setPage] = useState<Page>('cases');
  const [target, setTarget] = useState<DesktopWindow>();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('windowser.sidebarCollapsed') === 'true');
  const [scanExpanded, setScanExpanded] = useState(true);
  const [settingsExpanded, setSettingsExpanded] = useState(true);
  const [deploy, setDeploy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [toast, setToast] = useState<{ text: string; error: boolean }>();
  const notice = (text: string, error = false) => setToast({ text, error });
  const refresh = async () => { const result = await api.state(); setState(result); return result; };
  usePoll(api.state, setState, notice, 'workspace-state', 3500);
  useEffect(() => { localStorage.setItem('windowser.sidebarCollapsed', String(collapsed)); }, [collapsed]);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(undefined), toast.error ? 9000 : 4000);
    return () => clearTimeout(timeout);
  }, [toast]);
  const scan = scans.find(item => item.id === page);
  const setting = settings.find(item => item.id === page);
  const title = scan?.label || setting?.label || workspace.find(item => item.id === page)?.label || '';
  const settingsPage = (id: Page) => { setSettingsExpanded(true); setPage(id); };
  const targetProps = { target, onTarget: setTarget, notice };
  function nav(item: Navigation, nested = false) {
    return <button key={item.id} aria-label={item.label} title={collapsed ? item.label : undefined} aria-current={item.id === page ? 'page' : undefined}
      className={'nav-item' + (nested ? ' subnav-item' : '') + (page === item.id ? ' active' : '')} onClick={() => setPage(item.id)}>
      <item.icon size={nested ? 16 : 19}/><span>{item.label}</span>{item.id === 'cases' && state && <span className="nav-count">{state.project.cases.length}</span>}
    </button>;
  }
  return <div className="app-shell">
    <aside id="workspace-navigation" aria-label="工作空间导航" tabIndex={0} className={'sidebar' + (collapsed ? ' is-collapsed' : '')}
      onClick={event => { if (event.target instanceof Element && (event.target === event.currentTarget || event.target.matches('.sidebar-spacer, nav, .settings-subnav'))) setCollapsed(value => !value); }}
      onKeyDown={event => { if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); setCollapsed(value => !value); } }}>
      <div className="brand" title="Windowser · 智能测试工作台"><div className="brand-mark"><Layers3 size={23}/></div><div className="brand-copy"><strong>Windowser</strong><small>智能测试工作台</small></div></div>
      <div className="nav-label">工作空间</div>
      <nav className="workspace-nav">{workspace.map(item => nav(item))}
        <button aria-label="代码扫描" title={collapsed ? '代码扫描' : undefined} className="nav-item settings-parent" aria-expanded={scanExpanded}
          aria-controls="code-scan-navigation" onClick={() => setScanExpanded(value => !value)}><Code2 size={19}/><span>代码扫描</span><ChevronDown size={15} className={'settings-arrow' + (!scanExpanded ? ' collapsed' : '')}/></button>
        {scanExpanded && <div id="code-scan-navigation" className="settings-subnav">{scans.map(item => nav(item, true))}</div>}
        <button aria-label="项目设置" title={collapsed ? '项目设置' : undefined} className="nav-item settings-parent" aria-expanded={settingsExpanded}
          aria-controls="settings-navigation" onClick={() => setSettingsExpanded(value => !value)}><Settings2 size={19}/><span>项目设置</span><ChevronDown size={15} className={'settings-arrow' + (!settingsExpanded ? ' collapsed' : '')}/></button>
        {settingsExpanded && <div id="settings-navigation" className="settings-subnav">{settings.map(item => nav(item, true))}</div>}
      </nav>
      <div className="sidebar-spacer"/>
      <button className="storage-button" aria-label="打开数据目录" title={collapsed ? '打开数据目录' : undefined}
        onClick={() => void api.openData().catch(error => notice(errorText(error), true))}><FolderOpen size={16}/><span>打开数据目录</span><ArrowRight size={14}/></button>
      <div className="sidebar-foot"><span>Windowser</span><span>v{WINDOWSER_VERSION}</span></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="topbar-left"><div className="breadcrumb">工作空间 <ChevronRight size={14}/>
        {scan && <>代码扫描 <ChevronRight size={14}/></>}
        {setting && <>项目设置 <ChevronRight size={14}/></>}
        <span>{title}</span></div></div>
        <div className="top-status"><span className="status-dot"/>本机 Windows <span className="top-divider"/><Database size={14}/>{state?.database.config.enabled ? state.database.connected ? 'PostgreSQL 已连接' : 'PostgreSQL 待连接' : '本地工作空间'}</div>
      </header>
      <main className="content" key={page}>
        {!state ? <div className="empty-state" role="status"><Loader2 size={24} className="spin"/><p>正在载入工作空间…</p></div> : <>
          {page === 'cases' && <CasesPage state={state} refresh={refresh} {...targetProps}/>}
          {page === 'regression' && <RecorderPage {...targetProps} minio={() => settingsPage('minio')}/>}
          {page === 'binary' && <BinaryPage notice={notice} compare/>}
          {page === 'security' && <BinaryPage notice={notice}/>}
          {page === 'installation' && <InstallationPage notice={notice}/>}
          {page === 'uninstall' && <UninstallPage notice={notice}/>}
          {(['performance', 'exploration', 'stability'] as const).map(mode => page === mode && <JobsPage key={mode} {...targetProps} mode={mode}/>)}
          {page === 'visual' && <VisualComparisonPage {...targetProps} cases={state.project.cases} figma={() => settingsPage('figma')}
            provisioned={Boolean(state.settings.model.model)}/>}
          {page === 'figma' && <FigmaConfigPage/>}
          {page === 'minio' && <MinioConfigPage/>}
          {page === 'models' && <ModelPage initial={state.settings} migration={state.modelMigration} onSave={async next => {
            const result = await api.saveSettings(next); await refresh(); return result;
          }} notice={notice}/>}
          {page === 'database' && <DatabasePage state={state} deploying={deploy} deploymentRevision={revision} notice={notice} onState={setState} onDeploy={() => {
            setDeploy(true);
            void api.databaseDeploy().then(async () => { await refresh(); setRevision(value => value + 1); notice('PostgreSQL 部署完成。'); })
              .catch(error => notice(errorText(error), true)).finally(() => setDeploy(false));
          }}/>}
          {scan && <CodeScanPage kind={scan.kind} configureGitLab={() => settingsPage('gitlab')} configureOcr={() => settingsPage('scanner')} configureModel={() => settingsPage('models')}/>}
          {page === 'gitlab' && <GitLabSettingsPage/>}
          {page === 'scanner' && <OcrSettingsPage/>}
        </>}
      </main>
    </div>
    {toast && <div className={'toast' + (toast.error ? ' error' : '')} role={toast.error ? 'alert' : 'status'}>{toast.text}
      <button className="icon-button" aria-label="关闭消息" onClick={() => setToast(undefined)}><X size={15}/></button></div>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
