import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { Store } from './store';
import { Database, defaultDatabaseConfig, sameDatabaseTarget } from './database';
import { cleanOldReports, retainedRuns, writeReports } from './reports';
import { atomicWrite } from './atomic-write';
import { validateCases, validateProject, validateModelConfig, redact } from './domain';
import { generateCases, listModels, testModelConnection } from './models';
import { deployLmStudioModel, stopLmStudioModel } from './lm-studio-deploy';
import { readRequirement } from './documents';
import { FigmaConfiguration } from './figma-config';
import { figmaFrame, figmaPng, figmaUrl } from './figma';
import { fetchDesignInfo } from './visual-analysis';
import { VisualComparisons } from './visual-comparison';
import { CodeScans } from './code-scans';
import { dockerContexts, normalizeOcrSettings } from './code-scan-docker';
import { codeScanDocument } from './code-scan-export';
import { gitLabUrl } from './gitlab';
import { codeScanLabels, codeScanSourceUrl } from '../shared/code-scan';
import { deployLocalService, localMinioUrl, type LocalService } from './local-services';
import { MinioConfiguration, minioStorage } from './minio-config';
import { Desktop, explain } from './desktop';
import { DesktopJobs, Scripts, type CaseExecutionOptions } from './desktop-jobs';
import { Binaries } from './binaries';
import { BinDiff } from './bindiff';
import { ExternalTools } from './external-tools';
import { OnlineUpdates } from './online-updates';
import { Uninstalls } from './uninstalls';
import type { LmStudioDeployProgress, ModelKind, WorkspaceModel } from '../shared/model-config';
import type { AppState, Run, Settings, TestCase } from '../shared/types';
import type { DesktopWindow, DesktopJobInput, InstallerPackage, JobMode, Step, WindowsApi } from '../shared/windows';

app.setName('Windowser');
let win: BrowserWindow;
let store: Store;
let database: Database;
let codeScans: CodeScans;
let minioConfiguration: MinioConfiguration;
let figmaConfiguration: FigmaConfiguration;
let visualComparisons: VisualComparisons;
let desktop: Desktop;
let jobs: DesktopJobs;
let scripts: Scripts;
let binaries: Binaries;
let externalTools: ExternalTools;
let binDiff: BinDiff;
let onlineUpdates: OnlineUpdates;
let uninstalls: Uninstalls;
let generation: AbortController | undefined;
let databaseChanging = false;
let persisting = false;
const deploying = new Set<LocalService>();
const resources = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');

function handle(name: string, fn: (...args: any[]) => any) {
  ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== win.webContents || !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) throw new Error('无效的工作台请求。');
    return fn(...args);
  });
}
function windows<K extends keyof WindowsApi>(name: K, handler: WindowsApi[K]) { handle(name, handler); }

function snapshot(): AppState {
  return { project: store.project, settings: store.settings, runs: store.runs, prompt: store.prompt(), promptPath: store.promptPath,
    dataPath: store.dataPath, database: database.state(), credentialWarnings: store.credentialWarnings, modelMigration: store.modelMigration };
}

function checkDeployment(service: LocalService) {
  if (deploying.has(service)) throw new Error('正在部署本机服务，请等待部署完成。');
}
async function withDeployment<T>(service: LocalService, operation: () => Promise<T>) {
  checkDeployment(service);
  deploying.add(service);
  try { return await operation(); }
  finally { deploying.delete(service); }
}
function deploymentPaths() { return { resources, directory: path.join(store.dataPath, 'local-services') }; }

function checkDatabaseIdle() {
  if (jobs.caseRunning || persisting || databaseChanging) throw new Error('测试或数据库操作正在进行，请稍后重试。');
}
async function changeDatabase<T>(action: () => Promise<T>) {
  checkDatabaseIdle();
  databaseChanging = true;
  try { return await action(); }
  finally { databaseChanging = false; }
}

async function refreshDatabase(activate = false) {
  const backup = () => store.atomic('local-workspace.json', JSON.stringify({ project: store.project, runs: store.runs }));
  if (activate && !database.config.enabled) backup();
  if (database.initialized) {
    for (const id of [...store.pendingRunIds]) {
      const run = store.runs.find(item => item.id === id);
      if (run) await database.persistRun(run);
      store.pendingRunIds = store.pendingRunIds.filter(item => item !== id);
      store.save();
    }
    const [project, runs] = await Promise.all([database.loadProject(), database.loadRuns()]);
    const previous = store.runs;
    store.project = project;
    store.runs = runs;
    if (activate) database.enable();
    store.save();
    cleanOldReports(store.dataPath, previous, runs);
  } else {
    if (activate) database.enable();
    store.save();
  }
}

function pick(title: string, name: string, extensions: string[]) {
  return dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name, extensions }] })
    .then(result => result.canceled ? null : result.filePaths[0] || null);
}
async function saveExport(title: string, defaultPath: string, extension: string, content: string) {
  const result = await dialog.showSaveDialog(win, { title, defaultPath, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
  if (!result.canceled && result.filePath) await fs.promises.writeFile(result.filePath, content, 'utf8');
}

function updateRuns(run: Run) {
  store.save();
  if (run.status === 'running' || persisting) return;
  persisting = true;
  void (async () => {
    try {
      writeReports(store.dataPath, run);
      if (database.config.enabled) {
        store.pendingRunIds = [...new Set([...store.pendingRunIds, run.id])];
        store.save();
        if (database.connected && database.initialized) {
          await database.persistRun(run);
          store.pendingRunIds = store.pendingRunIds.filter(id => id !== run.id);
        } else run.persistenceNotice = '结果已保存到本机，连接已初始化的数据库后会自动补写。';
      }
      const before = store.runs;
      const recent = retainedRuns(before, store.project.cases.map(item => item.id));
      store.runs = before.filter(item => recent.includes(item) || store.pendingRunIds.includes(item.id));
      store.save();
      cleanOldReports(store.dataPath, before, store.runs);
    } catch (error) { run.persistenceWarning = '报告或数据库写入失败 · ' + explain(error); store.save(); }
    finally { persisting = false; }
  })();
}

function runnableCase(id: number) {
  const item = store.project.cases.find(testCase => testCase.id === id);
  if (!item || !item.steps.trim() || !item.expected.trim()) throw new Error('所选用例不存在或内容不完整，请检查后重试。');
  return item;
}

function startCaseRun(cases: TestCase[], target: DesktopWindow, kind: Run['kind'], options?: CaseExecutionOptions) {
  checkDatabaseIdle();
  desktop.check(target);
  if (jobs.inputBusy) throw new Error('窗口正被其他测试使用。');
  const run: Run = { id: randomUUID(), kind, startedAt: new Date().toISOString(), deviceIds: [target.title],
    status: 'running', results: cases.map(item => ({ ...item, deviceId: target.title, status: 'pending' })), logs: [] };
  store.runs.unshift(run);
  store.save();
  return jobs.runCases(cases, target, run, store.settings, () => updateRuns(run), options);
}

function registerWindows() {
  let selectedInstaller: Awaited<ReturnType<typeof chooseInstaller>>;
  let installationBusy = false;

  async function chooseInstaller() {
    const chosen = await pick('选择用于安装或升级的 EXE / MSI', 'Windows 安装包', ['exe', 'msi']);
    if (!chosen) return null;
    const file = await fs.promises.realpath(chosen);
    const details = await fs.promises.stat(file);
    if (!details.isFile() || details.size === 0 || !['.exe', '.msi'].includes(path.extname(file).toLowerCase())) {
      throw new Error('请选择有效的 EXE 或 MSI 安装包。');
    }
    const metadata: InstallerPackage = { id: randomUUID(), name: path.basename(file), size: details.size };
    return { file, details, metadata };
  }

  async function installationAction<T>(run: () => Promise<T>) {
    if (installationBusy || onlineUpdates.running || uninstalls.running) throw new Error('已有安装、卸载或在线更新操作正在进行，请稍后重试。');
    installationBusy = true;
    try { return await run(); }
    finally { installationBusy = false; }
  }

  windows('desktopApps', () => desktop.apps());
  windows('desktopWindows', () => desktop.windows());
  const returnToWorkspace = () => { if (!win.isDestroyed()) win.focus(); };
  windows('desktopCapture', (target, controls) => jobs.exclusive('preview', async () => {
    try { return await desktop.preview(target, controls); }
    finally { returnToWorkspace(); }
  }));
  windows('desktopInput', (target, step: Step) => jobs.exclusive('record', async () => {
    try { await desktop.action(target, step); return await desktop.preview(target); }
    finally { returnToWorkspace(); }
  }));
  windows('desktopRun', async (ids, target, kind) => {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 2000 || !['single', 'batch'].includes(kind) ||
      (kind === 'single' && ids.length !== 1)) throw new Error('请选择有效的测试用例。');
    return startCaseRun([...new Set(ids)].map(runnableCase), target, kind).run;
  });
  windows('desktopStopRun', () => jobs.stopCases());
  windows('desktopScripts', async () => scripts.list());
  windows('desktopScript', async id => scripts.get(id).yaml);
  windows('desktopScriptSave', async (id, name, yaml) => scripts.save(id, name, yaml));
  windows('desktopScriptDelete', async id => scripts.delete(id));
  windows('desktopScriptUpload', id => scripts.upload(id));
  windows('desktopScriptImport', async () => {
    const file = await pick('导入回放脚本', 'YAML', ['yaml', 'yml']);
    if (!file) return null;
    if ((await fs.promises.stat(file)).size > 1024 * 1024) throw new Error('脚本不能超过 1 MB。');
    return scripts.save(undefined, path.parse(file).name, await fs.promises.readFile(file, 'utf8'));
  });
  windows('desktopScriptExport', id => saveExport('导出回放脚本', 'Windowser-' + id.slice(0, 8) + '.yaml', 'yaml', scripts.get(id).yaml));
  windows('desktopStartJob', async (input: DesktopJobInput) => jobs.start(input));
  windows('desktopJobs', async (mode: JobMode) => jobs.list(mode));
  windows('desktopStopJob', id => jobs.stop(id));
  windows('desktopJobReport', async id => saveExport('导出运行报告', 'Windowser-' + id.slice(0, 8) + '.html', 'html', await jobs.report(id)));
  windows('desktopJobFolder', async id => {
    const result = await shell.openPath(jobs.folder(id));
    if (result) throw new Error(result);
  });
  windows('desktopInstaller', () => installationAction(async () => {
    const installer = await chooseInstaller();
    return installer ? desktop.install(installer.file) : null;
  }));
  windows('desktopChooseInstaller', () => installationAction(async () => {
    const installer = await chooseInstaller();
    if (installer) selectedInstaller = installer;
    return installer?.metadata ?? null;
  }));
  windows('desktopInstallSelected', id => installationAction(async () => {
    const installer = selectedInstaller;
    if (!installer || installer.metadata.id !== id) throw new Error('请重新选择安装包。');
    const current = await fs.promises.stat(installer.file).catch(() => undefined);
    if (!current?.isFile() || current.size !== installer.details.size || current.mtimeMs !== installer.details.mtimeMs ||
      current.ino !== installer.details.ino || current.dev !== installer.details.dev) {
      selectedInstaller = null;
      throw new Error('安装包已移动或发生变化，请重新选择。');
    }
    return desktop.install(installer.file);
  }));
  windows('desktopUninstall', (id, verifyLaunch) => installationAction(async () => {
    const item = desktop.app(id);
    const selected = await dialog.showMessageBox(win, { type: 'warning', title: '卸载应用', message: '卸载 ' + item.name + '？',
      detail: verifyLaunch === true ? '卸载后将复查残留，并尝试启动仍存在的主程序。' : '卸载后将复查注册表、安装文件、服务和进程。',
      buttons: ['取消', '卸载并检查'], cancelId: 0, defaultId: 0 });
    return selected.response === 1 ? uninstalls.start(id, verifyLaunch === true) : null;
  }));
  windows('desktopUninstallReports', async () => uninstalls.list());
  windows('desktopRecheckUninstall', id => installationAction(async () => uninstalls.recheck(id)));
  windows('desktopUninstallReport', async id => {
    const content = uninstalls.html(id);
    await saveExport('下载卸载报告', '卸载报告-' + id.slice(0, 8) + '.html', 'html', content);
  });
  windows('desktopStartOnlineUpdate', async input => {
    if (installationBusy || uninstalls.running) throw new Error('安装、卸载或复检正在进行，请稍后重试。');
    return onlineUpdates.start(input);
  });
  windows('desktopOnlineUpdates', async () => onlineUpdates.list());
  windows('desktopStopOnlineUpdate', id => onlineUpdates.stop(id));
  windows('desktopOnlineUpdateReport', async id => {
    const html = onlineUpdates.report(id);
    await saveExport('导出在线更新报告', '在线更新-' + id.slice(0, 8) + '.html', 'html', html);
  });
  windows('desktopSecurityList', async () => binaries.list());
  windows('desktopSecurity', async supplement => {
    const file = await pick('选择可执行程序', 'Windows 可执行程序 (EXE / MSI)', ['exe', 'msi']);
    return file ? binaries.scan(file, supplement === true) : null;
  });
  windows('desktopTools', async () => externalTools.state());
  windows('desktopChooseTool', async tool => {
    const name = externalTools.name(tool);
    const file = await pick('选择已安装的 ' + name, name, [path.extname(name).slice(1)]);
    return file ? externalTools.save(tool, file) : null;
  });
  windows('desktopDeepLatest', async () => binDiff.latest());
  windows('desktopDeepDiff', async source => {
    if (!['exe', 'export'].includes(source)) throw new Error('无效的深度对比输入类型。');
    externalTools.require('bindiff');
    if (source === 'exe') externalTools.require('ghidra');
    const extension = source === 'exe' ? 'exe' : 'binexport';
    const before = await pick('深度对比 · 选择基准文件', extension, [extension]);
    if (!before) return null;
    const after = await pick('深度对比 · 选择新版文件', extension, [extension]);
    return after ? binDiff.compare(before, after, source) : null;
  });
  windows('desktopDeepReport', async (id, raw) => {
    if (!raw) { await saveExport('导出 BinDiff 深度对比报告', 'Windowser-BinDiff.html', 'html', binDiff.html(id)); return; }
    const file = binDiff.raw(id);
    const result = await dialog.showSaveDialog(win, { title: '导出原始 BinDiff 结果', defaultPath: path.basename(file), filters: [{ name: 'BinDiff', extensions: ['BinDiff'] }] });
    if (!result.canceled && result.filePath) await fs.promises.copyFile(file, result.filePath);
  });
  windows('desktopBinaryDiff', async () => {
    const before = await pick('选择基准 EXE', 'Windows EXE', ['exe']);
    if (!before) return null;
    const after = await pick('选择新版 EXE', 'Windows EXE', ['exe']);
    return after ? binaries.diff(before, after) : null;
  });
  windows('desktopBinaryReport', id => saveExport('导出 EXE 报告', 'Windowser-EXE-' + id.slice(0, 8) + '.html', 'html', binaries.report(id)));
  windows('desktopVisualStart', async (link, caseId, target, useModel) => {
    checkDatabaseIdle();
    if (jobs.inputBusy) throw new Error('有其他任务正在使用应用窗口。');
    desktop.check(target);
    const testCase = runnableCase(caseId);
    const frame = figmaFrame(link);
    const token = figmaConfiguration.token;
    if (!token) throw new Error('请在 Figma 连接配置中保存访问令牌。');
    if (useModel && !store.settings.model.model) throw new Error('请先配置支持图片的多模态模型。');
    return visualComparisons.start({ source: 'figma', link: frame.link, secrets: [token], load: async signal => {
      const info = await fetchDesignInfo(frame.fileKey, frame.nodeId, token, signal);
      return { info, png: await figmaPng(frame, token, signal, { version: info.version || undefined, useAbsoluteBounds: true }) };
    } }, target, testCase, useModel === true, options => startCaseRun([testCase], target, 'single', options));
  });
  windows('desktopVisualImage', (id, image) => visualComparisons.image(id, image));
  handle('visual:list', () => visualComparisons.list());
  handle('visual:stop', id => visualComparisons.stop(id));
  handle('visual:report', async id => saveExport('下载页面对比报告', '页面对比-' + id.slice(0, 8) + '.html', 'html',
    await fs.promises.readFile(await visualComparisons.reportFile(id), 'utf8')));
  handle('open:figma', url => shell.openExternal(figmaUrl(url).href));
  handle('data:open', async () => {
    const result = await shell.openPath(store.dataPath);
    if (result) throw new Error(result);
  });
  handle('report:open', async (id, caseId) => {
    const run = store.runs.find(item => item.id === id && /^[a-f\d-]{36}$/i.test(id) && item.status !== 'running');
    if (!run) throw new Error('测试报告尚未生成。');
    if (caseId !== undefined && !run.results.some(result => result.id === caseId)) throw new Error('报告中没有该用例。');
    const file = path.join(store.dataPath, 'reports', id, caseId === undefined ? 'index.html' : 'case-' + caseId + '.html');
    if (!fs.existsSync(file) || run.results.some(result => result.screenshot === 'database')) {
      if (database.config.enabled && database.initialized) await database.materialize(run);
      else writeReports(store.dataPath, run);
    }
    const failure = await shell.openPath(file);
    if (failure) throw new Error(failure);
  });
}

function registerCommon() {
  handle('state', snapshot);
  handle('gitlab:state', () => codeScans.gitlab.state());
  handle('gitlab:save', input => codeScans.gitlab.save(input));
  handle('gitlab:test', input => codeScans.gitlab.test(input));
  handle('gitlab:token', () => codeScans.gitlab.reveal());
  handle('gitlab:clear', () => codeScans.gitlab.clearToken());
  handle('ocr:state', () => codeScans.ocr.state());
  handle('ocr:save', input => codeScans.ocr.save(input));
  handle('ocr:test', input => codeScans.testOcr(normalizeOcrSettings(input)));
  handle('ocr:contexts', dockerContexts);
  handle('ocr:pick-ssh-key', async () => {
    const selected = await dialog.showOpenDialog(win, {
      title: '选择 SSH 私钥文件', properties: ['openFile'],
      filters: [{ name: 'SSH 私钥', extensions: ['', 'pem', 'key', 'txt'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    const content = fs.readFileSync(file, 'utf8');
    if (content.length > 64 * 1024 || !/-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(content)) {
      throw new Error('所选文件不是有效的 OpenSSH 私钥（未找到 PRIVATE KEY 标记）。');
    }
    return file;
  });
  handle('ocr:deploy', input => codeScans.deployOcr(normalizeOcrSettings(input)));
  handle('ocr:deploy-service', () => codeScans.deployService());
  handle('code-scan:environment', () => codeScans.environment());
  handle('code-scan:list', kind => codeScans.list(kind));
  handle('code-scan:create', input => codeScans.create(input));
  handle('code-scan:start', id => codeScans.start(id));
  handle('code-scan:stop', id => codeScans.stop(id));
  handle('code-scan:cleanup', id => codeScans.retryCleanup(id));
  handle('code-scan:delete', id => codeScans.delete(id));
  handle('code-scan:report', id => codeScans.report(id).report);
  handle('code-scan:open-target', id => shell.openExternal(gitLabUrl(codeScans.target(id)).href));
  handle('code-scan:open-finding', (id, index) => {
    const { row, report } = codeScans.report(id);
    const finding = Number.isSafeInteger(index) ? report.findings[index] : undefined;
    const source = finding && codeScanSourceUrl(row, finding);
    if (!source) throw new Error('这条发现没有可查看的源码位置。');
    return shell.openExternal(gitLabUrl(source).href);
  });
  handle('code-scan:export', async id => {
    const { row, report } = codeScans.report(id);
    const selection = await dialog.showSaveDialog(win, {
      title: '下载代码扫描报告', defaultPath: `${codeScanLabels[row.input.kind]}-${row.id.slice(0, 8)}.docx`,
      filters: [{ name: 'Word 文档', extensions: ['docx'] }]
    });
    if (selection.canceled || !selection.filePath) return null;
    await fs.promises.writeFile(selection.filePath, await codeScanDocument(row, report));
    return selection.filePath;
  });
  handle('minio:state', includeSecret => minioConfiguration.state(includeSecret === true));
  handle('minio:save', config => {
    checkDeployment('minio');
    return minioConfiguration.save(config, true);
  });
  handle('minio:test', async config => {
    const target = minioConfiguration.resolve(config);
    try { await minioStorage(target).probe(); }
    catch (error) { throw new Error(redact(String((error as Error)?.message || error), [target.secretKey])); }
  });
  handle('minio:deploy', () => withDeployment('minio', async () => {
    const current = minioConfiguration.current();
    const local = { endpoint: localMinioUrl, bucket: 'windowser', prefix: 'regression', accessKey: 'windowser' };
    const secretKey = await deployLocalService('minio', {
      ...deploymentPaths(),
      savedSecret: current.endpoint === local.endpoint ? current.secretKey : undefined,
      probe: async secretKey => {
        const storage = minioStorage({ ...local, secretKey });
        await storage.ensureBucket();
        await storage.probe();
      }
    });
    return minioConfiguration.save({ ...local, secretKey }, true);
  }));
  handle('figma:connection', includeToken => figmaConfiguration.state(includeToken === true));
  handle('figma:save', async (token: string, verificationLink?: string) => {
    return figmaConfiguration.save(token, verificationLink);
  });
  handle('figma:test', async (token: string, link: string) => {
    await figmaPng(figmaFrame(link), token || figmaConfiguration.token);
    figmaConfiguration.saveVerificationLink(link);
  });
  handle('project:save', project => changeDatabase(async () => {
    const validated = validateProject(project);
    store.project = database.config.enabled ? await database.saveProject(validated) : validated;
    const before = [...store.runs];
    const kept = retainedRuns(before, store.project.cases.map(c => c.id));
    store.runs = before.filter(r => kept.some(k => k.id === r.id) || store.pendingRunIds.includes(r.id));
    store.save(); cleanOldReports(store.dataPath, before, store.runs); return store.project;
  }));
  handle('requirement:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '选择需求文档', properties: ['openFile'], filters: [{ name: '需求文档', extensions: ['md', 'txt', 'docx', 'pdf'] }] });
    return selected.canceled ? null : readRequirement(selected.filePaths[0]);
  });
  handle('generate', async requirement => {
    if (generation) throw new Error('正在生成用例，请等待完成或取消。');
    if (typeof requirement !== 'string' || requirement.length > 500000) throw new Error('需求内容格式错误或过长。');
    const textModel = store.settings.textModel;
    if (!textModel?.model) throw new Error('请先在模型配置中设置文本模型。');
    generation = new AbortController();
    try { return await generateCases(textModel, store.prompt(), requirement, generation.signal); }
    finally { generation = undefined; }
  });
  handle('generate:cancel', () => generation?.abort());
  handle('cases:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '导入用例 JSON', properties: ['openFile'], filters: [{ name: '用例 JSON', extensions: ['json'] }] });
    if (selected.canceled) return null;
    if (fs.statSync(selected.filePaths[0]).size > 10 * 1024 * 1024) throw new Error('用例文件不能超过 10 MB。');
    const parsed = JSON.parse(fs.readFileSync(selected.filePaths[0], 'utf8').replace(/^\uFEFF/, ''));
    return validateCases(Array.isArray(parsed) ? parsed : parsed.cases);
  });
  handle('cases:export', async (input: TestCase[], format: 'json' | 'md') => {
    const cases = validateCases(input);
    if (!['json', 'md'].includes(format)) throw new Error('导出格式无效。');
    const selected = await dialog.showSaveDialog(win, { title: '导出测试用例', defaultPath: `测试用例.${format}`, filters: [{ name: format === 'json' ? 'JSON' : 'Markdown', extensions: [format] }] });
    if (selected.canceled || !selected.filePath) return null;
    const content = format === 'json' ? JSON.stringify({ cases }, null, 2) : '# 测试用例\n\n' + cases.map(c => `## 用例 ${c.id}：${c.name}\n\n### 操作步骤\n\n${c.steps}\n\n### 预期结果\n\n${c.expected}\n`).join('\n');
    fs.writeFileSync(selected.filePath, content, 'utf8'); return selected.filePath;
  });
  handle('settings:save', (settings: Settings) => store.saveSettings(settings));
  handle('models:list', (config: WorkspaceModel, kind?: ModelKind) => listModels(validateModelConfig(config), kind));
  handle('models:test', (config: WorkspaceModel, kind?: ModelKind) => testModelConnection(validateModelConfig(config), kind));
  handle('models:lm-studio-deploy', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await deployLmStudioModel(kind, message => notify(message));
      notify(`${result.model} 已部署并加载，模型信息已自动填写。`, 'done');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('models:lm-studio-stop', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await stopLmStudioModel(kind, message => notify(message));
      notify(result.message, result.stopped ? 'done' : 'running');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('prompt:save', prompt => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100000) throw new Error('提示词不能为空，且不能超过 10 万字符。');
    atomicWrite(store.promptPath, prompt); return store.promptPath;
  });
  handle('prompt:open', async () => { const error = await shell.openPath(store.promptPath); if (error) throw new Error(error); });
  handle('database:save', config => changeDatabase(async () => {
    checkDeployment('postgres');
    if (database.config.enabled && !sameDatabaseTarget(config, database.config)) throw new Error('请先断开当前数据库。');
    return database.save({ ...config, enabled: database.config.enabled });
  }));
  handle('database:test', config => database.test(config));
  handle('database:deploy', () => changeDatabase(() => withDeployment('postgres', async () => {
    const current = database.config;
    const sameTarget = sameDatabaseTarget(current, defaultDatabaseConfig);
    if (current.enabled && !sameTarget) throw new Error('请先断开当前数据库。');
    const local = { ...defaultDatabaseConfig, enabled: current.enabled };
    local.password = await deployLocalService('postgres', {
      ...deploymentPaths(), sqlPath: database.sqlPath, savedSecret: sameTarget ? current.password : undefined,
      probe: password => database.test({ ...local, password })
    });
    if (!sameTarget || local.ssl !== current.ssl || local.password !== current.password) await database.save(local);
    if (local.enabled) { await database.connect(); await refreshDatabase(); }
    return database.state();
  })));
  handle('database:connect', () => changeDatabase(async () => {
    await database.connect();
    await refreshDatabase(true);
    return snapshot();
  }));
  handle('database:disconnect', () => changeDatabase(async () => {
    if (store.pendingRunIds.length) throw new Error('尚有执行结果待补写，请先初始化并重新连接数据库完成同步。');
    const before = store.runs;
    await database.save({ ...database.config, enabled: false });
    const backup = path.join(store.dataPath, 'local-workspace.json');
    if (fs.existsSync(backup)) {
      const local = JSON.parse(fs.readFileSync(backup, 'utf8'));
      store.project = validateProject(local.project);
      store.runs = local.runs || [];
      store.save();
      fs.unlinkSync(backup);
    }
    store.save();
    cleanOldReports(store.dataPath, before, store.runs);
    return snapshot();
  }));
  handle('database:initialize', () => changeDatabase(async () => {
    await database.initialize();
    if (database.config.enabled) await refreshDatabase();
    return snapshot();
  }));
}

// For a disposable or CI profile the caller can set a dedicated data path.
if (process.env.WINDOWSER_DATA_DIR) {
  const profile = path.resolve(process.env.WINDOWSER_DATA_DIR);
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const dir = app.getPath('userData');
    process.env.MIDSCENE_RUN_DIR = path.join(dir, 'midscene');
    store = new Store(dir, path.join(resources, 'prompts', 'test-cases.md'));
    database = new Database(dir, path.join(resources, 'database', 'init.sql'));
    figmaConfiguration = new FigmaConfiguration(dir);
    minioConfiguration = new MinioConfiguration(dir);
    codeScans = new CodeScans(dir, path.join(resources, 'scripts', 'code-scan-runtime'), () => store.settings.textModel);
    void codeScans.reconcile();
    desktop = new Desktop(path.join(resources, 'scripts', 'windows', 'desktop.ps1'), dir);
    scripts = new Scripts(path.join(dir, 'windows-scripts'), minioConfiguration);
    const xrayDirectory = app.isPackaged ? path.join(resources, 'tools', 'exe-xray') : path.join(resources, '.electron-cache', 'exe-xray', 'bundle');
    externalTools = new ExternalTools(dir, path.join(xrayDirectory, 'exe-xray.exe'));
    jobs = new DesktopJobs(path.join(dir, 'windows-jobs'), desktop, scripts, externalTools);
    onlineUpdates = new OnlineUpdates(path.join(dir, 'online-updates'), desktop, jobs, scripts, file => shell.openPath(file));
    uninstalls = new Uninstalls(path.join(dir, 'uninstall-reports'), desktop, jobs, file => shell.openPath(file));
    binaries = new Binaries(path.join(dir, 'binaries'), desktop, externalTools);
    binDiff = new BinDiff(path.join(dir, 'bindiff'), externalTools);
    visualComparisons = new VisualComparisons(dir, desktop, { model: () => store.settings.model });
    win = new BrowserWindow({ width: 1440, height: 940, minWidth: 1000, minHeight: 650,
      title: 'Windowser · 智能测试工作台', backgroundColor: '#f6f7fb',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    registerCommon();
    registerWindows();
    await win.loadFile(path.join(__dirname, 'index.html'));
    if (database.config.enabled) void changeDatabase(async () => {
      try { await database.connect(); await refreshDatabase(); }
      catch { /* The configuration page surfaces connection errors. */ }
    });
  }).catch(error => { dialog.showErrorBox('Windowser 启动失败', explain(error)); app.quit(); });
  app.on('before-quit', () => { onlineUpdates?.shutdown(); uninstalls?.shutdown(); jobs?.shutdown(); generation?.abort(); });
  app.on('window-all-closed', () => app.quit());
}

