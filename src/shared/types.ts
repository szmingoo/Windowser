import type { MinioConfig, MinioState } from './minio';
import type { WindowsApi } from './windows';
import type { LmStudioDeployProgress, LmStudioDeployResult, LmStudioStopResult, ModelKind, WorkspaceModel } from './model-config';
import type { CodeScanApi } from './code-scan';

export interface TestCase { id: number; name: string; steps: string; expected: string }
export interface ModelConfig { baseUrl: string; model: string; apiKey: string }
export interface ModelList { ids: string[]; source: 'lm-studio' | 'compatible' }
export interface Settings { model: WorkspaceModel; textModel?: WorkspaceModel; caseTimeout: number; continueOnFailure: boolean }
export interface FigmaConnection { configured: boolean; warning?: string; token?: string; verificationLink?: string }
export interface VisualRegion { x: number; y: number; width: number; height: number }
export interface VisualIssue {
  id: number; category: string; severity: 'high' | 'medium' | 'low'; title: string;
  location: string; expected: string; actual: string; suggestion: string;
  designRegion: VisualRegion | null; actualRegion: VisualRegion | null;
  nodeId: string | null; metric: string | null; source: 'visual' | 'view';
}
export interface VisualMeasurement {
  name: string; selector: string; property: string; expected: string;
  actual: string; delta: string; unit: string; passed: boolean;
}
export interface VisualPixelRegion extends VisualRegion {
  id: string; name: string; kind: 'component' | 'grid';
  compared: number; different: number; ignored: number; diffPercent: number | null; ssim: number | null;
}
export interface VisualAlignment {
  mode: 'screen' | 'app-window' | 'unavailable';
  designArea: VisualRegion;
  screenshotArea: VisualRegion;
  designCoverage: number;
  screenshotCoverage: number;
}
export interface VisualPixelInfo {
  width: number; height: number; designSize: string; screenshotSize: string;
  colorThreshold: number; version: string; changedPixels: number; comparedPixels: number;
  diffPercent: number | null; ssim: number | null; ssimSamples: number;
  regions: VisualPixelRegion[]; warnings: string[];
  alignment?: VisualAlignment;
}
export interface VisualAnalysisResult {
  comparable: boolean; summary: string; issues: VisualIssue[]; warnings: string[];
  counts: { high: number; medium: number; low: number }; scope: string[];
  limitation: string; measurementSource: 'view' | 'visual'; modelName: string;
  measurements: VisualMeasurement[]; pixel: VisualPixelInfo | null;
  designName?: string; designSize?: string; screenshotSize?: string;
}
export interface VisualComparison {
  id: string; figmaUrl: string; processId: number; windowTitle: string;
  executable: string;
  caseId?: number; caseName?: string; caseStatus?: CaseResult['status']; runId?: string;
  startedAt: string; finishedAt?: string; status: 'design' | 'running' | 'comparing' | 'completed' | 'failed' | 'stopped';
  differencePercent?: number; designSize?: string; screenshotSize?: string; error?: string;
  result?: VisualAnalysisResult; reportReady?: boolean;
  modelStatus?: 'pending' | 'completed' | 'failed' | 'skipped';
  modelError?: string;
}
export type VisualImage = 'design' | 'screenshot' | 'difference' | 'heatmap';
export interface CaseProgress { phase: 'preparing' | 'launching' | 'executing' | 'asserting' | 'finishing'; message: string; step?: number; totalSteps?: number }
export interface CaseResult { id: number; name?: string; steps: string; expected: string; deviceId: string; status: 'pending' | 'running' | 'passed' | 'failed' | 'cancelled' | 'skipped'; error?: string; startedAt?: string; finishedAt?: string; screenshot?: string; report?: string; progress?: CaseProgress }
export interface Run { id: string; kind: 'single' | 'batch'; startedAt: string; finishedAt?: string; deviceIds: string[]; status: 'running' | 'completed' | 'cancelled' | 'failed'; results: CaseResult[]; logs: string[]; error?: string; persistenceWarning?: string; persistenceNotice?: string }
export interface Project { name: string; requirementName: string; requirement: string; cases: TestCase[]; nextCaseId: number; revision?: number }
export interface DatabaseConfig { host: string; port: number; database: string; user: string; password: string; ssl: boolean; enabled: boolean }
export interface DatabaseState { config: DatabaseConfig; connected: boolean; initialized: boolean; error?: string }
export interface SqlResult { command: string; rowCount: number; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }
export interface AppState { project: Project; settings: Settings; runs: Run[]; prompt: string; promptPath: string; dataPath: string; database: DatabaseState; credentialWarnings?: string[]; modelMigration?: string }
export interface Api extends CodeScanApi, WindowsApi {
  minioState(includeSecret?: boolean): Promise<MinioState>;
  minioSave(config: MinioConfig): Promise<MinioState>;
  minioTest(config: MinioConfig): Promise<void>;
  minioDeploy(): Promise<MinioState>;
  state(): Promise<AppState>;
  figmaConnection(includeToken?: boolean): Promise<FigmaConnection>;
  figmaSaveToken(token: string, verificationLink?: string): Promise<FigmaConnection>;
  figmaTest(token: string, link: string): Promise<void>;
  openFigma(url: string): Promise<void>;
  visualComparisons(): Promise<VisualComparison[]>;
  visualStop(id: string): Promise<void>;
  visualReport(id: string): Promise<void>;
  saveProject(project: Project): Promise<Project>;
  importRequirement(): Promise<{name: string; text: string} | null>;
  generate(requirement: string): Promise<TestCase[]>;
  cancelGeneration(): Promise<void>;
  importCases(): Promise<TestCase[] | null>;
  exportCases(cases: TestCase[], format: 'json' | 'md'): Promise<string | null>;
  saveSettings(settings: Settings): Promise<Settings>;
  testModel(config: WorkspaceModel, kind?: ModelKind): Promise<string>;
  listModels(config: WorkspaceModel, kind?: ModelKind): Promise<ModelList>;
  deployLmStudioModel(kind: ModelKind): Promise<LmStudioDeployResult>;
  stopLmStudioModel(kind: ModelKind): Promise<LmStudioStopResult>;
  onLmStudioDeploy(callback: (update: LmStudioDeployProgress) => void): () => void;
  savePrompt(prompt: string): Promise<string>;
  openPrompt(): Promise<void>;
  openReport(runId: string, caseId?: number, deviceId?: string): Promise<void>;
  databaseSave(config: DatabaseConfig): Promise<DatabaseState>;
  databaseTest(config: DatabaseConfig): Promise<string>;
  databaseDeploy(): Promise<DatabaseState>;
  databaseConnect(): Promise<AppState>;
  databaseDisconnect(): Promise<AppState>;
  databaseInitialize(): Promise<AppState>;
  openData(): Promise<void>;
}
declare global { interface Window { api: Api } }



