export const uninstallChecks = {
  registry: '卸载注册表项',
  files: '安装目录和文件',
  services: 'Windows 服务',
  processes: '应用进程',
  launch: '主程序启动'
};

export const uninstallCheckStates = { clear: '未发现残留', remaining: '发现残留', unknown: '待确认', skipped: '未执行' };
export const uninstallRunStates = { running: '进行中', clean: '检查通过', remaining: '发现残留', review: '待确认', failed: '卸载出错' };
export const uninstallPhases = { baseline: '采集卸载前信息', uninstall: '等待卸载程序结束', verify: '复核卸载结果' };

export interface UninstallCheck {
  kind: keyof typeof uninstallChecks;
  status: keyof typeof uninstallCheckStates;
  message: string;
  evidence: string[];
}

export interface UninstallReport {
  id: string;
  app: { name: string; version?: string };
  started: string;
  checked?: string;
  status: keyof typeof uninstallRunStates;
  phase: keyof typeof uninstallPhases;
  checks: UninstallCheck[];
  exitCode?: number;
  issue?: string;
  canRecheck: boolean;
}
