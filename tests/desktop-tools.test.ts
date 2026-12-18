import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { searchDirs } from '../server/toolchain.ts';
import { startDesktopTools } from '../server/desktop-tools.ts';

const desktop = { OPENTV_DESKTOP_APP: '1', OPENTV_PARENT_PID: '123' };

test('the supervised sidecar fails closed when the native directory ACL is denied', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'private sidecar '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Both the native binding and the platform check are process-wide. Exercise
  // the actual loader in isolation, including sidecars with an empty PATH.
  execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readdir } from 'node:fs/promises';
    import path from 'node:path';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const { startDesktopTools } = await import('./server/desktop-tools.ts');
    const { preparePrivateDirectory, writePrivateConfig } = await import('./server/providers/private-config.ts');
    const dir = process.argv[1];
    const calls = [];
    let allowed = false;
    process.dlopen = binding => {
      binding.exports = { jobBound: true, restrictDirectory(directory) {
        calls.push(directory);
        return allowed;
      } };
    };
    startDesktopTools({ OPENTV_DESKTOP_APP: '1', OPENTV_PARENT_PID: String(process.ppid), PATH: '' }, 'win32');
    await assert.rejects(writePrivateConfig(path.join(dir, 'config.json'), '{}'), /Cannot restrict access/);
    assert.deepEqual(await readdir(dir), []);
    allowed = true;
    await preparePrivateDirectory(dir);
    assert.deepEqual(calls, [path.toNamespacedPath(dir), path.toNamespacedPath(dir)]);
  `, dir], { cwd: path.resolve(import.meta.dirname, '..') });
});

test('Windows binds before startup and refreshes the two registry paths on lookup only in the sidecar', () => {
  const home = 'C:\\Users\\a b';
  const env = { ...desktop, USERPROFILE: home, PATH: 'C:\\Existing;C:\\Tools', HTTPS_PROXY: 'http://proxy' };
  let registry = 'c:\\tools;C:\\Machine;"C:\\新 工具";relative;\\\\remote\\share;C:\\%missing%';
  let bound = false;
  startDesktopTools(env, 'win32', () => {
    bound = true;
    return () => registry;
  });
  assert.ok(bound);
  const dirs = () => searchDirs(env, 'win32', home);
  assert.deepEqual(dirs().slice(0, 4), ['C:\\Existing', 'C:\\Tools', 'C:\\Machine', 'C:\\新 工具']);
  assert.equal(env.PATH, 'C:\\Existing;C:\\Tools;C:\\Machine;C:\\新 工具');
  registry = 'C:\\Machine;C:\\New CLI';
  assert.ok(dirs().includes('C:\\New CLI'));
  assert.equal(env.PATH, 'C:\\Existing;C:\\Tools;C:\\Machine;C:\\New CLI');
  assert.equal(env.HTTPS_PROXY, 'http://proxy');
  const external = { PATH: 'C:\\MCP' };
  startDesktopTools(external, 'win32', assert.fail);
  assert.ok(!searchDirs(external, 'win32', home).includes('C:\\New CLI'));
});

test('Windows restrictive jobs keep the inherited environment and empty PATH stays disabled', () => {
  const env = { ...desktop, PATH: 'C:\\Tools' };
  startDesktopTools(env, 'win32', () => { throw new Error('access denied'); });
  assert.equal(env.PATH, 'C:\\Tools');
  const isolated = { ...desktop, PATH: '' };
  startDesktopTools(isolated, 'win32', () => assert.fail);
  searchDirs(isolated, 'win32');
  assert.equal(isolated.PATH, '');
});

test('login shell asynchronously adds only absolute PATH entries, ignoring banners and unrelated exports', {
  skip: process.platform === 'win32',
}, async t => {
  const home = await mkdtemp(path.join(tmpdir(), '工具 path '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const shell = path.join(home, 'zsh');
  await writeFile(shell, `#!/bin/sh
[ "$1" = -ilc ] || exit 1
echo 'PATH=/spoof'
export PATH="$HOME/bin:/usr/bin:/usr/bin:relative:."
export HTTPS_PROXY=changed
export NODE_OPTIONS=changed
eval "$2"
echo logout
`);
  await chmod(shell, 0o755);
  const env = { ...desktop, PATH: '/usr/bin', SHELL: shell, HOME: home, HTTPS_PROXY: 'http://proxy' };
  const pending = startDesktopTools(env, 'darwin', assert.fail);
  assert.equal(env.PATH, '/usr/bin');
  await pending;
  assert.deepEqual(env, { ...desktop, PATH: '/usr/bin:' + home + '/bin', SHELL: shell, HOME: home, HTTPS_PROXY: 'http://proxy' });
});

test('login probe skips disabled or untrusted shells and keeps static paths on timeout', async () => {
  for (const shell of ['bash', '/bin/other', '/bin/zsh']) {
    const env = { ...desktop, SHELL: shell, PATH: shell === '/bin/zsh' ? '' : '/bin' };
    await startDesktopTools(env, 'linux', assert.fail, assert.fail);
  }
  const env = { ...desktop, SHELL: '/bin/bash', PATH: '/bin', HOME: '/home/user' };
  const calls: unknown[] = [];
  await startDesktopTools(env, 'linux', assert.fail, async (command, args, opts) => {
    calls.push(command, args[0], opts.timeout, opts.killSignal, opts.cwd, opts.env?.OPENTV_PARENT_PID);
    throw new Error('timed out');
  });
  assert.deepEqual(calls, ['/bin/bash', '-ilc', 4000, 'SIGKILL', env.HOME, undefined]);
  assert.equal(env.PATH, '/bin');
});

test('direct tool lookup sees Windows registry changes without an intervening agent scan', async t => {
  const { pathCandidates } = await import('../server/executables.ts');
  const env = { ...desktop, PATH: 'C:\\Tools' };
  t.mock.property(process, 'env', env);
  let registry = '';
  startDesktopTools(env, 'win32', () => () => registry);
  registry = 'C:\\New Tools';
  assert.deepEqual(pathCandidates(['ffmpeg.exe'], undefined, 'win32'),
    ['C:\\Tools\\ffmpeg.exe', 'C:\\New Tools\\ffmpeg.exe']);
  assert.deepEqual(pathCandidates(['tool.exe'], 'D:\\Override', 'win32'), ['D:\\Override\\tool.exe']);
});

test('agent snapshots taken before a login PATH change are discarded without executing the CLI', {
  skip: process.platform === 'win32',
}, async t => {
  const { discoverLocalAgents, clearAgentDiscoveryCache } = await import('../server/agents/discovery.ts');
  const home = await mkdtemp(path.join(tmpdir(), 'profile '));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(clearAgentDiscoveryCache);
  const env = { ...desktop, HOME: home, PATH: '/usr/bin', SHELL: '/bin/bash', OPENTV_CONFIG_PATH: path.join(home, 'config.json') };
  t.mock.property(process, 'env', env);
  // Simulate a Codex installation in a fallback outside the inherited PATH.
  const globalBin = path.join(home, '.local', 'bin');
  await mkdir(globalBin, { recursive: true });
  await writeFile(path.join(globalBin, 'codex'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  const id = 'otv-test-' + randomUUID();
  await writeFile(env.OPENTV_CONFIG_PATH, JSON.stringify({ customAgents: [{ id, label: id, bin: id }] }));
  const binary = path.join(home, id);
  await writeFile(binary, '#!/bin/sh\nexit 42\n', { mode: 0o755 });
  assert.equal((await discoverLocalAgents()).find(agent => agent.id === 'codex')?.installed, true);
  const fixture = async () => (await discoverLocalAgents()).find(agent => agent.id === id);
  assert.equal((await fixture())?.installed, false);
  await startDesktopTools(env, 'linux', assert.fail, async () => ({ stdout: '\0' + home + '\0' }));
  assert.equal((await fixture())?.bin, binary);
  assert.equal((await fixture())?.probeState, 'unchecked');
});

test('Windows registry changes expire cached snapshots even when no new binary lookup runs', async t => {
  const { discoverLocalAgents, clearAgentDiscoveryCache } = await import('../server/agents/discovery.ts');
  const { watchDesktopParent } = await import('../server/desktop-watchdog.ts');
  const home = await mkdtemp(path.join(tmpdir(), 'cached '));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(clearAgentDiscoveryCache);
  const env = { ...desktop, OPENTV_PARENT_PID: String(process.pid), HOME: home, USERPROFILE: home,
    PATH: 'C:\\Tools', OPENTV_CONFIG_PATH: path.join(home, 'config.json') };
  t.mock.property(process, 'env', env);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let registry = '';
  startDesktopTools(env, 'win32', () => () => registry);
  watchDesktopParent(assert.fail);
  const before = await discoverLocalAgents();
  t.mock.timers.tick(3000);
  assert.equal(await discoverLocalAgents(), before);
  registry = 'D:\\Agent';
  t.mock.timers.tick(3000);
  assert.equal(env.PATH, 'C:\\Tools;D:\\Agent');
  assert.notEqual(await discoverLocalAgents(), before);
});

test('registry variables expand once against the original PATH across install and uninstall', () => {
  const env = { ...desktop, PATH: 'C:\\Tools', LOCALAPPDATA: 'D:\\User Data' };
  let registry = '%Path%;%LOCALAPPDATA%\\CLI;C:\\New';
  startDesktopTools(env, 'win32', () => () => registry);
  assert.equal(env.PATH, 'C:\\Tools;D:\\User Data\\CLI;C:\\New');
  registry = '%PATH%';
  searchDirs(env, 'win32');
  assert.equal(env.PATH, 'C:\\Tools');
});

test('media lookup refreshes cached misses and hits after the desktop PATH changes', async t => {
  const { resolveMediaBinaries } = await import('../server/media/ffmpeg.ts');
  const home = await mkdtemp(path.join(tmpdir(), 'media tools '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const win = process.platform === 'win32';
  const env = { ...desktop, HOME: home, SHELL: '/bin/bash', PATH: path.join(home, 'empty') };
  t.mock.property(process, 'env', env);
  // Isolate standard system locations even on hosts with Homebrew/apt FFmpeg.
  const stat = fs.stat;
  const mock = t.mock.method(fs, 'stat', (file: string) => {
    if (!file.startsWith(home + path.sep)) throw new Error('outside fixture');
    return stat(file);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const ffmpeg = path.join(home, win ? 'ffmpeg.exe' : 'ffmpeg');
  const ffprobe = path.join(home, win ? 'ffprobe.exe' : 'ffprobe');
  for (const file of [ffmpeg, ffprobe]) await writeFile(file, '', { mode: 0o755 });
  let registry = '';
  if (win) startDesktopTools(env, 'win32', () => () => registry);
  assert.deepEqual(await resolveMediaBinaries(), { ffmpeg: undefined, ffprobe: undefined });
  if (win) registry = home;
  else await startDesktopTools(env, 'linux', assert.fail, async () => ({ stdout: '\0' + home + '\0' }));
  assert.deepEqual(await resolveMediaBinaries(), { ffmpeg, ffprobe });
  if (win) registry = '';
  else env.PATH = path.join(home, 'empty');
  assert.deepEqual(await resolveMediaBinaries(), { ffmpeg: undefined, ffprobe: undefined });
});

test('a denied Windows job leaves registry refresh available and reports the failure once', t => {
  const env = { ...desktop, PATH: 'C:\\Inherited' };
  const warn = t.mock.method(console, 'warn', () => {});
  let registry = 'D:\\New CLI';
  t.mock.method(process, 'dlopen', (binding: { exports: unknown }) => {
    binding.exports = { jobBound: false, registryPath: () => registry };
  });
  startDesktopTools(env, 'win32');
  assert.equal(env.PATH, 'C:\\Inherited;D:\\New CLI');
  registry = 'D:\\Updated CLI';
  assert.ok(searchDirs(env, 'win32').includes('D:\\Updated CLI'));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /job/i);
});

test('a failed registry read keeps the Windows job and retries on the next lookup', t => {
  const env = { ...desktop, PATH: 'C:\\Inherited' };
  const warn = t.mock.method(console, 'warn', () => {});
  let reads = 0;
  const load = t.mock.method(process, 'dlopen', (binding: { exports: unknown }) => {
    binding.exports = { jobBound: true, registryPath() {
      if (++reads === 1) throw new Error('registry unavailable');
      if (reads === 3) return undefined;
      if (reads === 4) return '';
      return 'D:\\Recovered';
    } };
  });
  startDesktopTools(env, 'win32');
  assert.equal(env.PATH, 'C:\\Inherited');
  assert.ok(searchDirs(env, 'win32').includes('D:\\Recovered'));
  assert.ok(searchDirs(env, 'win32').includes('D:\\Recovered'));
  assert.equal(env.PATH, 'C:\\Inherited;D:\\Recovered');
  assert.ok(!searchDirs(env, 'win32').includes('D:\\Recovered'));
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(load.mock.callCount(), 1);
});

test('registry PATH follows newly installed and changed tool roots without importing other variables', t => {
  const env = { ...desktop, PATH: 'C:\\Base', LOCALAPPDATA: 'D:\\User', OLD_HOME: 'C:\\Stale' };
  let root = '';
  const names: string[] = [];
  t.mock.method(process, 'dlopen', (binding: { exports: unknown }) => {
    binding.exports = {
      jobBound: true,
      registryPath: () => '%Path%;%Tool_Home%\\bin;%OLD_HOME%\\cli;%LocalAppData%\\local',
      registryVariable(name: string) {
        names.push(name);
        return name === 'Tool_Home' ? root : name === 'OLD_HOME' ? 'E:\\Updated' : '';
      },
    };
  });
  startDesktopTools(env, 'win32');
  assert.equal(env.PATH, 'C:\\Base;E:\\Updated\\cli;D:\\User\\local');
  assert.deepEqual(names, ['Tool_Home', 'OLD_HOME', 'LocalAppData']);
  root = 'D:\\新 工具';
  assert.ok(searchDirs(env, 'win32').includes(root + '\\bin'));
  root = '%LOCALAPPDATA%\\Newer';
  assert.ok(searchDirs(env, 'win32').includes('D:\\User\\Newer\\bin'));
  assert.deepEqual(env, { ...desktop, PATH: 'C:\\Base;D:\\User\\Newer\\bin;E:\\Updated\\cli;D:\\User\\local',
    LOCALAPPDATA: 'D:\\User', OLD_HOME: 'C:\\Stale' });
});

test('nested registry roots use fresh values and cycles do not block unrelated tools', t => {
  const env = { ...desktop, PATH: 'C:\\Base', SDK_ROOT: 'C:\\Stale' };
  const roots: Record<string, string> = {
    TOOL_HOME: '%SDK_ROOT%\\Tools', SDK_ROOT: 'D:\\New SDK', A: '%B%', B: '%a%',
  };
  t.mock.method(process, 'dlopen', (binding: { exports: unknown }) => {
    binding.exports = {
      jobBound: true, registryPath: () => '%A%\\bad;%TOOL_HOME%\\bin;%Path%;C:\\Extra',
      registryVariable: (name: string) => roots[name.toUpperCase()] ?? '',
    };
  });
  startDesktopTools(env, 'win32');
  assert.equal(env.PATH, 'C:\\Base;D:\\New SDK\\Tools\\bin;C:\\Extra');
  roots.SDK_ROOT = 'E:\\Updated';
  assert.ok(searchDirs(env, 'win32').includes('E:\\Updated\\Tools\\bin'));
  roots.SDK_ROOT = '%L0%';
  for (let i = 0; i < 20; i++) roots['L' + i] = '%L' + (i + 1) + '%';
  roots.L20 = 'F:\\Too deep';
  searchDirs(env, 'win32');
  assert.equal(env.PATH, 'C:\\Base;C:\\Extra');
});
