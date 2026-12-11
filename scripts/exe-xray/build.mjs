import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const requirements = fileURLToPath(new URL('requirements.txt', import.meta.url));
const entry = fileURLToPath(new URL('cli.py', import.meta.url));
const lock = await readFile(requirements, 'utf8');
const pins = new Map(lock.trim().split(/\r?\n/).map(line => line.split(' ')[0].split('==')));
const version = pins.get('exe-xray');

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('构建内置 exe-xray 需要 Windows x64 和 x64 Node.js。');
}

const cachePath = path.join(root, '.electron-cache', 'exe-xray');
await mkdir(cachePath, { recursive: true });
const cache = await realpath(cachePath);
const bundle = path.join(cache, 'bundle');
const wheelhouse = path.join(cache, 'wheels');
const env = {
  ...process.env,
  PIP_CACHE_DIR: path.join(cache, 'pip-cache'),
  PIP_DISABLE_PIP_VERSION_CHECK: '1',
  PYTHONUTF8: '1'
};

async function info(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function moveDirectory(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await delay((attempt + 1) * 150);
    }
  }
}

const fingerprint = createHash('sha256').update(lock).update(await readFile(entry)).update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
const stamp = path.join(bundle, 'build-id.txt');
if ((await info(stamp))?.isFile() && (await readFile(stamp, 'utf8')).trim() === fingerprint &&
  (await info(path.join(bundle, 'exe-xray.exe')))?.isFile() &&
  (await info(path.join(bundle, '_internal', 'python313.dll')))?.isFile() &&
  (await info(path.join(bundle, 'licenses', 'exe-xray.txt')))?.isFile()) {
  console.log('复用已构建的 exe-xray ' + version + ' Windows x64 目录。');
  process.exit(0);
}

const cachedPython = path.join(cache, 'build-python', 'tools', 'python.exe');
const candidates = process.env.WINDOWSER_BUILD_PYTHON
  ? [[process.env.WINDOWSER_BUILD_PYTHON, []]]
  : [[cachedPython, []], ['py.exe', ['-3.13']], ['python.exe', []]];
let python;
for (const [program, prefix] of candidates) {
  try {
    const output = execFileSync(program, [...prefix, '-I', '-c',
      'import json,struct,sys; print(json.dumps([sys.executable, sys.base_prefix, list(sys.version_info[:2]), struct.calcsize("P")]))'],
    { env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const [exe, base, [major, minor], pointer] = JSON.parse(output);
    if (major === 3 && minor === 13 && pointer === 8) { python = { exe, base }; break; }
  } catch { /* Try the next local interpreter. */ }
}
if (!python) throw new Error('请使用 Windows x64 Python 3.13 构建，或用 WINDOWSER_BUILD_PYTHON 指定其 python.exe。');

const stage = await mkdtemp(path.join(cache, 'build-'));
if (path.dirname(await realpath(stage)) !== cache) throw new Error('exe-xray 构建目录超出项目缓存。');
function run(exe, args, capture = false) {
  return execFileSync(exe, args, { cwd: stage, windowsHide: true, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
}

let keepStage = false;
try {
  const venv = path.join(stage, 'venv');
  run(python.exe, ['-I', '-m', 'venv', venv]);
  const isolatedPython = path.join(venv, 'Scripts', 'python.exe');
  const wheels = (await info(wheelhouse))?.isDirectory() ? await readdir(wheelhouse) : [];
  const offline = [...pins].every(([name, pin]) => wheels.some(file => file.startsWith(name.replaceAll('-', '_') + '-' + pin + '-') && file.endsWith('.whl')));
  run(isolatedPython, ['-I', '-m', 'pip', 'install', '--only-binary=:all:', '--require-hashes', '-r', requirements,
    ...(offline ? ['--no-index', '--find-links', wheelhouse] : [])]);
  const output = path.join(stage, 'out');
  run(isolatedPython, ['-I', '-m', 'PyInstaller', '--onedir', '--console', '--noupx',
    '--name', 'exe-xray', '--copy-metadata', 'exe-xray', '--distpath', output, entry]);

  const staged = path.join(output, 'exe-xray');
  const exe = path.join(staged, 'exe-xray.exe');
  const sample = python.exe;
  const expectedHash = createHash('sha256').update(await readFile(sample)).digest('hex');
  const report = JSON.parse(run(exe, [sample, '--json', '--max-strings', '3'], true));
  if (report.tool?.name !== 'exe-xray' || report.tool?.version !== version || report.file?.sha256 !== expectedHash) {
    throw new Error('内置 exe-xray 自检未返回匹配的扫描报告。');
  }

  const licenses = path.join(staged, 'licenses');
  const site = path.join(venv, 'Lib', 'site-packages');
  await mkdir(licenses);
  await Promise.all([
    copyFile(path.join(site, 'exe_xray-' + version + '.dist-info', 'licenses', 'LICENSE'), path.join(licenses, 'exe-xray.txt')),
    copyFile(path.join(site, 'pyinstaller-' + pins.get('pyinstaller') + '.dist-info', 'licenses', 'COPYING.txt'), path.join(licenses, 'PyInstaller.txt')),
    copyFile(path.join(python.base, 'LICENSE.txt'), path.join(licenses, 'Python.txt'))
  ]);
  await writeFile(path.join(staged, 'build-id.txt'), fingerprint + '\n', 'utf8');

  const previous = path.join(stage, 'previous-bundle');
  const current = await info(bundle);
  if (current) {
    if (!current.isDirectory() || current.isSymbolicLink() || await realpath(bundle) !== bundle) {
      throw new Error('现有 exe-xray 包路径不是项目缓存中的常规目录。');
    }
    await moveDirectory(bundle, previous);
  }
  try { await moveDirectory(staged, bundle); }
  catch (error) {
    if (current && !await info(bundle)) {
      try { await moveDirectory(previous, bundle); }
      catch (restoreError) {
        keepStage = true;
        throw new AggregateError([error, restoreError], '无法发布内置工具，旧版本已保存在 ' + previous);
      }
    }
    throw error;
  }
  console.log('已生成 exe-xray ' + version + ' Windows x64 目录并通过本机扫描自检。');
} finally {
  if (!keepStage) await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
}
