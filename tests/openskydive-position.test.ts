import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProviderService } from '../server/providers/store.ts';
import { createServer } from './fixtures/server.ts';

async function home(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-skydive-pos-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'config.json');
}

test('the OpenSkydive position lives in the profile config, not in the page origin', async t => {
  const config = await home(t);
  const first = new ProviderService(config);
  assert.equal((await first.getUserSettings()).openSkydivePosition, undefined);
  await first.updateUserSettings({ openSkydivePosition: { x: 640.4, y: 88 } });

  // A relaunch on another loopback port reads the same profile config.
  const relaunched = new ProviderService(config);
  assert.deepEqual((await relaunched.getUserSettings()).openSkydivePosition, { x: 640, y: 88 });
  await relaunched.updateUserSettings({ defaultResolution: '1080p' });
  await relaunched.updateUserSettings({ theme: 'light' });
  assert.deepEqual((await relaunched.getUserSettings()).openSkydivePosition, { x: 640, y: 88 });

  for (const invalid of [{ x: 'a', y: 1 }, { x: Number.NaN, y: 1 }, { x: -5, y: 1 }, [1, 2], 'x', 3]) {
    await relaunched.updateUserSettings({ openSkydivePosition: invalid as never });
    assert.deepEqual((await relaunched.getUserSettings()).openSkydivePosition, { x: 640, y: 88 }, JSON.stringify(invalid));
  }
  // A reset is remembered, so an old per-origin cache cannot be migrated over it.
  await relaunched.updateUserSettings({ openSkydivePosition: null });
  assert.equal((await relaunched.getUserSettings()).openSkydivePosition, null);
  assert.equal(JSON.parse(await readFile(config, 'utf8')).settings.openSkydivePosition, null);
  await relaunched.updateUserSettings({ openSkydivePosition: { x: 1, y: 2 } }, { uiPreferenceSource: 'migrated' });
  assert.equal((await relaunched.getUserSettings()).openSkydivePosition, null);
  await relaunched.updateUserSettings({ openSkydivePosition: { x: 5, y: 6 } });
  assert.deepEqual((await relaunched.getUserSettings()).openSkydivePosition, { x: 5, y: 6 });
});

test('a migrated position only fills a profile that never had one and never rewrites a damaged config', async t => {
  const config = await home(t);
  const providers = new ProviderService(config);
  await providers.updateUserSettings({ openSkydivePosition: { x: 10, y: 20 } }, { uiPreferenceSource: 'migrated' });
  assert.deepEqual((await providers.getUserSettings()).openSkydivePosition, { x: 10, y: 20 });
  await providers.updateUserSettings({ openSkydivePosition: { x: 30, y: 40 } }, { uiPreferenceSource: 'migrated' });
  assert.deepEqual((await providers.getUserSettings()).openSkydivePosition, { x: 10, y: 20 });

  // Neither a backfill nor a drag or reset may replace a config that failed to parse.
  const damaged = '{"providers": [ { "id": "custom", "apiKey": "kept" ';
  await writeFile(config, damaged);
  await providers.updateUserSettings({ openSkydivePosition: { x: 30, y: 40 } }, { uiPreferenceSource: 'migrated' });
  await providers.updateUserSettings({ openSkydivePosition: { x: 30, y: 40 } });
  await providers.updateUserSettings({ openSkydivePosition: null });
  assert.equal(await readFile(config, 'utf8'), damaged);
});

test('orb moves keep legacy settings fields that a full settings rebuild would drop', async t => {
  const config = await home(t);
  const legacy = { settings: { theme: 'dark', openDesignWorkspaceByUser: { user: 'workspace' }, futureField: 1 } };
  await writeFile(config, JSON.stringify(legacy));
  const providers = new ProviderService(config);
  await providers.updateUserSettings({ openSkydivePosition: { x: 10, y: 20 } }, { uiPreferenceSource: 'migrated' });
  await providers.updateUserSettings({ openSkydivePosition: { x: 30, y: 40 } });
  await providers.updateUserSettings({ openSkydivePosition: null });
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')).settings, { ...legacy.settings, openSkydivePosition: null });
});

test('mixed settings patches apply an explicit move or reset and keep backfills to gaps', async t => {
  const config = await home(t);
  const providers = new ProviderService(config);
  // Only an explicit action may record a reset.
  await providers.updateUserSettings({ locale: 'en-US', openSkydivePosition: null }, { uiPreferenceSource: 'migrated' });
  assert.equal((await providers.getUserSettings()).openSkydivePosition, undefined);
  await providers.updateUserSettings({ theme: 'light', openSkydivePosition: { x: 1, y: 2 } });
  assert.deepEqual((await providers.getUserSettings()).openSkydivePosition, { x: 1, y: 2 });
  await providers.updateUserSettings({ theme: 'dark', openSkydivePosition: null });
  assert.equal((await providers.getUserSettings()).openSkydivePosition, null);
  await providers.updateUserSettings({ theme: 'light', openSkydivePosition: { x: 3, y: 4 } }, { uiPreferenceSource: 'migrated' });
  assert.equal((await providers.getUserSettings()).openSkydivePosition, null);
  await providers.updateUserSettings({ theme: 'dark', openSkydivePosition: 'bad' as never });
  assert.equal((await providers.getUserSettings()).openSkydivePosition, null);
});

test('older configs without a position and damaged positions keep loading', async t => {
  const config = await home(t);
  // A 0.1.2/0.1.3 profile: no position, other settings present.
  await writeFile(config, JSON.stringify({ settings: { theme: 'dark', defaultResolution: '1080p' } }));
  const providers = new ProviderService(config);
  const settings = await providers.getUserSettings();
  assert.equal(settings.openSkydivePosition, undefined);
  assert.equal(settings.theme, 'dark');
  await writeFile(config, JSON.stringify({ settings: { openSkydivePosition: { x: 1e9, y: 2 } } }));
  assert.equal((await providers.getUserSettings()).openSkydivePosition, undefined);
});

test('PATCH /api/settings saves and clears the position', async t => {
  const config = await home(t);
  const server = await createServer({
    projectsDir: path.join(path.dirname(config), 'projects'),
    configPath: config,
    templatesPath: path.join(path.dirname(config), 'templates.json'),
    enableWatcher: false,
    tracking: { spmA: null },
  });
  t.after(() => server.close());
  const patch = (body: unknown) => server.app.request('/api/settings', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const response = await patch({ openSkydivePosition: { x: 300, y: 40 } });
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.deepEqual(saved.settings.openSkydivePosition, { x: 300, y: 40 });
  const read = await (await server.app.request('/api/settings')).json();
  assert.deepEqual(read.settings.openSkydivePosition, { x: 300, y: 40 });
  const cleared = await (await patch({ openSkydivePosition: null })).json();
  assert.equal(cleared.settings.openSkydivePosition, null);
});
