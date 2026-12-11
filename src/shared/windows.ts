import type { Run, VisualComparison, VisualImage } from './types';
import type { OnlineUpdateInput, OnlineUpdateRun } from './online-update';
import type { UninstallReport } from './uninstall';

export interface DesktopWindow { handle: number; pid: number; title: string; path: string; started: string }
export interface DesktopApp { id: string; name: string; path?: string; version?: string }
export interface DesktopControl {
  id: string; name: string; kind: string; description: string; resource: string;
  enabled: boolean; clickable: boolean; box: [number, number, number, number];
}
export type Step =
  | { kind: 'click' | 'hold'; x: number; y: number }
  | { kind: 'drag'; x: number; y: number; toX: number; toY: number }
  | { kind: 'scroll'; x: number; y: number; delta: number }
  | { kind: 'invoke' | 'assert'; text: string }
  | { kind: 'text'; text: string; selector?: string }
  | { kind: 'wait'; ms: number };
export interface Capture { image: string; controls?: DesktopControl[] }
export interface ScriptInfo { id: string; name: string; updated: string; uploaded: boolean }
export interface Sample { time: number; cpuPercent: number | null; workingSet: number; privateBytes: number; handles: number; threads: number; responding: boolean }
export interface DesktopEvent { id: number; time: string; message: string }
export type JobMode = 'performance' | 'stability' | 'exploration' | 'replay';
export interface DesktopJobInput {
  mode: JobMode; target: DesktopWindow; seconds: number; engine?: 'testar' | 'script';
  script?: string; repeats?: number; sequenceLength?: number;
}
export interface DesktopJob {
  id: string; mode: JobMode; title: string; started: string; ended?: string;
  status: 'running' | 'completed' | 'stopped' | 'failed'; error?: string;
  samples: Sample[]; events: DesktopEvent[]; logs: string[]; rounds: number; screenshots: string[];
  engine?: 'testar' | 'script';
}
export interface PeSection { name: string; size: number; virtualSize: number; hash: string }
interface FileFacts { file: string; size: number; hash: string }
export interface BinaryInfo extends FileFacts {
  architecture: string; format: 'PE32' | 'PE32+';
  flags: Record<string, boolean>; sections: PeSection[];
}
export interface MsiMetadata {
  productName: string; productVersion: string; manufacturer: string; productCode: string;
  template: string; hasCustomActions: boolean;
}
export interface MsiInfo extends FileFacts, MsiMetadata { format: 'MSI' }
export function msiFields(file: MsiMetadata) {
  return [
    ['产品名称', file.productName], ['产品版本', file.productVersion], ['制造商', file.manufacturer],
    ['产品代码', file.productCode], ['平台与语言', file.template], ['安装自定义操作', file.hasCustomActions ? '存在' : '未发现']
  ];
}
export interface BinaryScan {
  id: string; time: string; binary: BinaryInfo | MsiInfo; signature: { status: string; message: string; signer?: string; issuer?: string };
  xray?: XraySupplement;
  xrayError?: string;
  xraySkipped?: boolean;
}
export interface XraySupplement {
  version: string; score: number | null; level: string; summary: string; packing: string;
  signature: string; dlls: number; imports: number; categories: string[]; signals: string[]; evidence: string;
}
export type ExternalTool = 'bindiff' | 'ghidra' | 'xray' | 'testar';
export type ExternalToolPaths = Partial<Record<ExternalTool, string>>;
export type ExternalToolState = ExternalToolPaths & { xrayBundled: boolean };
export interface DeepComparison {
  id: string; time: string; before: string; after: string; version: string;
  similarity: number; confidence: number; matched: number; changed: number;
  beforeUnmatched: number | null; afterUnmatched: number | null;
  matches: { beforeAddress: string; afterAddress: string; beforeName: string; afterName: string; similarity: number; confidence: number; flags: number }[];
}
export interface BinaryDiff {
  id: string; before: BinaryInfo; after: BinaryInfo;
  sections: { name: string; status: '新增' | '移除' | '变化' | '相同'; before?: PeSection; after?: PeSection }[];
}
export interface InstallerResult { pid: number; exitCode: number | null }
export interface InstallerPackage { id: string; name: string; size: number }
export interface WindowsApi {
  desktopApps(): Promise<DesktopApp[]>;
  desktopWindows(): Promise<DesktopWindow[]>;
  desktopCapture(target: DesktopWindow, controls?: boolean): Promise<Capture>;
  desktopInput(target: DesktopWindow, step: Step): Promise<Capture>;
  desktopRun(ids: number[], target: DesktopWindow, kind: Run['kind']): Promise<Run>;
  desktopStopRun(): Promise<void>;
  desktopScripts(): Promise<ScriptInfo[]>;
  desktopScript(id: string): Promise<string>;
  desktopScriptSave(id: string | undefined, name: string, yaml: string): Promise<ScriptInfo>;
  desktopScriptDelete(id: string): Promise<void>;
  desktopScriptUpload(id: string): Promise<ScriptInfo>;
  desktopScriptImport(): Promise<ScriptInfo | null>;
  desktopScriptExport(id: string): Promise<void>;
  desktopStartJob(input: DesktopJobInput): Promise<DesktopJob>;
  desktopJobs(mode: JobMode): Promise<DesktopJob[]>;
  desktopStopJob(id: string): Promise<void>;
  desktopJobReport(id: string): Promise<void>;
  desktopJobFolder(id: string): Promise<void>;
  desktopInstaller(): Promise<InstallerResult | null>;
  desktopChooseInstaller(): Promise<InstallerPackage | null>;
  desktopInstallSelected(id: string): Promise<InstallerResult>;
  desktopUninstall(id: string, verifyLaunch: boolean): Promise<UninstallReport | null>;
  desktopUninstallReports(): Promise<UninstallReport[]>;
  desktopRecheckUninstall(id: string): Promise<UninstallReport>;
  desktopUninstallReport(id: string): Promise<void>;
  desktopStartOnlineUpdate(input: OnlineUpdateInput): Promise<OnlineUpdateRun>;
  desktopOnlineUpdates(): Promise<OnlineUpdateRun[]>;
  desktopStopOnlineUpdate(id: string): Promise<void>;
  desktopOnlineUpdateReport(id: string): Promise<void>;
  desktopSecurity(supplement?: boolean): Promise<BinaryScan | null>;
  desktopTools(): Promise<ExternalToolState>;
  desktopChooseTool(tool: ExternalTool): Promise<ExternalToolState | null>;
  desktopDeepDiff(source: 'exe' | 'export'): Promise<DeepComparison | null>;
  desktopDeepLatest(): Promise<DeepComparison | null>;
  desktopDeepReport(id: string, raw?: boolean): Promise<void>;
  desktopSecurityList(): Promise<BinaryScan[]>;
  desktopBinaryDiff(): Promise<BinaryDiff | null>;
  desktopBinaryReport(id: string): Promise<void>;
  desktopVisualStart(link: string, caseId: number, target: DesktopWindow, useModel: boolean): Promise<VisualComparison>;
  desktopVisualImage(id: string, image: VisualImage): Promise<string | null>;
}
