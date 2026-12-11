import type { DesktopWindow } from './windows';

export interface OnlineUpdateInput {
  target: DesktopWindow;
  scriptId: string;
  versionSource: 'file' | 'control';
  oldVersion: string;
  newVersion: string;
  accountControl: string;
  recordControl: string;
  updatedPath?: string;
  updatedTitle?: string;
  seconds: number;
  downloadControl?: string;
  downloadScriptId?: string;
}

export const updateStages = {
  baseline: '旧版、登录状态和测试记录',
  trigger: '触发应用内更新',
  interrupt: '下载中断',
  recover: '重启并检查旧版',
  retry: '重新触发应用内更新',
  restart: '新版进程启动',
  version: '新版版本',
  account: '登录状态保留',
  record: '测试记录保留'
};

export const updateStatusLabels = { running: '验收中', passed: '通过', failed: '失败', stopped: '已停止' };
export const updateCheckLabels = { pending: '未执行', ...updateStatusLabels };

export interface OnlineUpdateCheck {
  stage: keyof typeof updateStages;
  status: keyof typeof updateCheckLabels;
  detail?: string;
}

export interface OnlineUpdateRun {
  id: string;
  started: string;
  ended?: string;
  target: DesktopWindow;
  script: string;
  oldVersion: string;
  newVersion: string;
  status: keyof typeof updateStatusLabels;
  checks: OnlineUpdateCheck[];
  error?: string;
}
