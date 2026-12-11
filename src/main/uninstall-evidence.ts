import fs from 'node:fs/promises';
import path from 'node:path';
import type { UninstallAudit, UninstallRegistration } from './desktop';

const windows = path.win32;
const canonical = (value: string) => windows.normalize(value).replace(/\\+$/, '').toLowerCase();
const inside = (root: string, value: string) => canonical(value).startsWith(canonical(root) + '\\');
const sampleLimit = 40;
const scanLimit = 4000;

export interface UninstallScope {
  key: string;
  root?: string;
  executable?: string;
  launchable?: boolean;
}

interface FileIdentity { size: number; mtimeMs: number; ino: number; dev: number }
export interface FileEvidence {
  directory: boolean | null;
  files: number;
  samples: string[];
  issues: string[];
  executable?: FileIdentity;
  executableKnown: boolean;
}

function localPath(value?: string) {
  if (!value) return undefined;
  const normalized = value.trim().replace(/^"(.*)"$/, '$1').replace(/^(?:\\\\\?\\|\\\?\?\\)/, '');
  return /^[a-z]:[\\/]/i.test(normalized) ? windows.normalize(normalized) : undefined;
}

function binary(command: string) {
  const quoted = command.trim().match(/^"([^"]+)"(?:\s|$|,)/)?.[1];
  const unquoted = command.trim().match(/^(.+?\.(?:exe|dll))(?=\s|$|,)/i)?.[1];
  return localPath(quoted || unquoted);
}

export function uninstallScope(item: UninstallRegistration): UninstallScope {
  const system = process.env.SystemRoot || 'C:\\Windows';
  const shared = [windows.parse(system).root, system, process.env.USERPROFILE, process.env.PUBLIC,
    process.env.ProgramData, process.env.APPDATA, process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
    process.env.CommonProgramFiles, process.env['CommonProgramFiles(x86)'],
    process.env.LOCALAPPDATA && windows.join(process.env.LOCALAPPDATA, 'Programs'),
    process.env.LOCALAPPDATA && windows.join(process.env.LOCALAPPDATA, 'Packages')].filter((value): value is string => Boolean(value));
  const location = localPath(item.location);
  const executable = localPath(item.path);
  const root = location && canonical(location) !== canonical(windows.parse(location).root) &&
    !inside(system, location) && !shared.some(value => canonical(value) === canonical(location) || inside(location, value))
    ? location : undefined;
  const program = executable && !inside(system, executable) && windows.extname(executable).toLowerCase() === '.exe'
    ? executable : undefined;
  const uninstaller = binary(item.command);
  return { key: item.key, root, executable: program, launchable: Boolean(program &&
    (!uninstaller || canonical(uninstaller) !== canonical(program)) && !/^(?:unins|uninstall|setup|update)/i.test(windows.basename(program))) };
}

function missing(error: unknown) {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '');
}

export async function inspectFiles(scope: UninstallScope, signal: AbortSignal): Promise<FileEvidence> {
  const result: FileEvidence = { directory: scope.root ? false : null, files: 0, samples: [], issues: [], executableKnown: false };
  const issue = (message: string) => { if (result.issues.length < 8 && !result.issues.includes(message)) result.issues.push(message); };
  if (scope.executable) {
    try {
      const info = await fs.lstat(scope.executable);
      if (info.isFile() && canonical(await fs.realpath(scope.executable)) === canonical(scope.executable)) {
        const { size, mtimeMs, ino, dev } = info;
        result.executable = { size, mtimeMs, ino, dev };
        result.executableKnown = true;
      } else issue('主程序路径已变更或指向重解析位置。');
    } catch (error) {
      if (missing(error)) result.executableKnown = true;
      else issue('无法读取主程序路径。');
    }
  }
  const root = scope.root;
  const includesExecutable = root && scope.executable && inside(root, scope.executable);
  if (result.executable && !includesExecutable) {
    result.files = 1;
    result.samples.push(scope.executable!);
  }
  if (!root) return result;
  let visited = 0;
  async function scan(directory: string) {
    if (visited >= scanLimit) { issue('安装目录超过扫描上限，已保留部分明细。'); return; }
    try {
      for await (const item of await fs.opendir(directory)) {
        signal.throwIfAborted();
        if (++visited > scanLimit) { issue('安装目录超过扫描上限，已保留部分明细。'); return; }
        const file = windows.join(directory, item.name);
        if (item.isDirectory() && !item.isSymbolicLink()) {
          if (canonical(await fs.realpath(file)) === canonical(file)) await scan(file);
          else issue('跳过安装目录中的重解析路径。');
        } else {
          if (item.isSymbolicLink()) issue('保留重解析入口本身，未跟随其目标。');
          result.files++;
          if (result.samples.length < sampleLimit) result.samples.push(file);
        }
        if (visited > scanLimit) return;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!missing(error)) issue('无法读取部分目录 · ' + directory);
    }
  }
  try {
    const info = await fs.lstat(root);
    result.directory = true;
    if (!info.isDirectory() || info.isSymbolicLink() || canonical(await fs.realpath(root)) !== canonical(root)) {
      issue('安装目录路径已变更或指向重解析位置。');
    } else await scan(root);
  } catch (error) {
    signal.throwIfAborted();
    if (!missing(error)) { result.directory = null; issue('无法读取安装目录。'); }
  }
  return result;
}

function matches(scope: UninstallScope, file?: string) {
  return Boolean(file && (scope.executable && canonical(file) === canonical(scope.executable) || scope.root && inside(scope.root, file)));
}

export function relatedServices(scope: UninstallScope, audit: UninstallAudit, prior: string[] = []) {
  const earlier = new Set(prior.map(name => name.toLowerCase()));
  return (audit.services ?? []).flatMap(service => {
    const dll = binary(service.serviceDll);
    const exe = binary(service.image);
    if (!earlier.has(service.name.toLowerCase()) && !matches(scope, exe) && !matches(scope, dll)) return [];
    return [{ name: service.name, file: matches(scope, dll) ? dll : exe || dll }];
  });
}

export function relatedProcesses(scope: UninstallScope, audit: UninstallAudit) {
  return (audit.processes ?? []).filter(process => matches(scope, localPath(process.path)));
}

export function hiddenProcesses(scope: UninstallScope, audit: UninstallAudit) {
  return scope.executable ? (audit.processes ?? []).filter(process =>
    !process.path && process.name.toLowerCase() === windows.basename(scope.executable!).toLowerCase()) : [];
}

export function sameFile(before: FileEvidence, after: FileEvidence) {
  const a = before.executable;
  const b = after.executable;
  return Boolean(a && b && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.dev === b.dev);
}
