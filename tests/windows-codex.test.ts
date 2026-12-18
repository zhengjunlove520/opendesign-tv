import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCliBinary } from '../server/agents/discovery.ts';
import { searchDirs } from '../server/toolchain.ts';
import { findBundledCodex } from '../server/agents/windows-codex.ts';

test('an existing PowerShell session can find the per-user Codex CLI without an updated PATH', () => {
  const local = 'C:\\Users\\Dev\\AppData\\Local';
  const folders = searchDirs({ LOCALAPPDATA: local, PATH: 'C:\\custom' }, 'win32', 'C:\\Users\\Dev');
  assert.equal(folders[0], 'C:\\custom');
  assert.ok(folders.includes(local + '\\Programs\\OpenAI\\Codex\\bin'));
});

test('Codex desktop lookup validates the actual executable and tolerates a missing package', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-codex-app-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const location = path.join(root, 'WindowsApps', 'OpenAI.Codex_1.2.3.0_x64__2p2nqsd0c76g0');
  const bin = path.join(location, 'app', 'resources', 'codex.exe');
  assert.equal(await findBundledCodex(async () => location), null);
  await mkdir(path.dirname(bin), { recursive: true });
  await writeFile(bin, 'fixture only', { mode: 0o755 });
  assert.equal(await findBundledCodex(async () => location + '\r\n'), bin);
  assert.equal(await findBundledCodex(async () => ''), null);
  assert.equal(await findBundledCodex(async () => 'relative'), null);
  assert.equal(await findBundledCodex(async () => { throw new Error('Appx unavailable'); }), null);
});

test('an explicit CODEX_BIN and a CLI on PATH take priority over the desktop app', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-codex-path-'));
  const original = { CODEX_BIN: process.env.CODEX_BIN, PATH: process.env.PATH };
  t.after(async () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { force: true, recursive: true });
  });
  const cli = path.join(root, process.platform === 'win32' ? 'codex.exe' : 'codex');
  await writeFile(cli, 'fixture only', { mode: 0o755 });
  process.env.PATH = root;
  process.env.CODEX_BIN = process.execPath;
  assert.equal(await resolveCliBinary('codex'), process.execPath);
  delete process.env.CODEX_BIN;
  assert.equal(await resolveCliBinary('codex'), cli);
});
