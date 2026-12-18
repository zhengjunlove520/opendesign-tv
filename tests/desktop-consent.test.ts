import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { OpenTvTracker } from '../server/tracking.ts';

it('separates desktop diagnostics from analytics and preserves legacy opt-outs across settings writes', async t => {
  const { ProviderService } = await import('../server/providers/store.ts');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-consent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configFilePath = path.join(dir, 'config.json');
  const settings = new ProviderService(configFilePath);
  const opts = { configFilePath, env: {}, environment: 'test' as const, forceAllowInTests: true };
  const tracker = new OpenTvTracker(opts);
  t.after(() => tracker.shutdown());
  for (const enabled of [true, false]) {
    await writeFile(configFilePath, JSON.stringify({ settings: { telemetryEnabled: enabled } }));
    assert.equal((await settings.getUserSettings()).diagnosticsEnabled, enabled);
    assert.equal(tracker.isDiagnosticsActive(), enabled);
    assert.equal((await settings.updateUserSettings({ theme: 'dark' })).diagnosticsEnabled, enabled);
  }
  await settings.updateUserSettings({ diagnosticsEnabled: true });
  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.isDiagnosticsActive(), true);
  assert.equal(existsSync(path.join(dir, 'tracking-identity.json')), false);
  for (const env of [{ OPENTV_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }]) {
    assert.equal(new OpenTvTracker({ ...opts, env }).isDiagnosticsActive(), false);
  }
  await settings.updateUserSettings({ telemetryEnabled: false });
  assert.equal(tracker.isDiagnosticsActive(), false);
  await settings.updateUserSettings({ telemetryEnabled: true, diagnosticsEnabled: false });
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.isDiagnosticsActive(), false);
  for (const corrupt of ['{', '{"settings":{"diagnosticsEnabled":"yes"}}', '{"settings":{"telemetryEnabled":null,"diagnosticsEnabled":true}}', '{"settings":[]}']) {
    await writeFile(configFilePath, corrupt);
    assert.equal(tracker.isDiagnosticsActive(), false);
    assert.equal(tracker.isActive(), false);
    assert.equal((await settings.getUserSettings()).telemetryEnabled, false);
    assert.equal((await settings.getUserSettings()).diagnosticsEnabled, false);
  }
});

it('a usage-only patch preserves the latest diagnostics choice from another window', async t => {
  const { ProviderService } = await import('../server/providers/store.ts');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-windows-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = new ProviderService(path.join(dir, 'config.json'));
  const usageOnly = { telemetryEnabled: false, usageOnly: true };
  assert.equal((await settings.updateUserSettings(usageOnly)).diagnosticsEnabled, true);
  await settings.updateUserSettings({ diagnosticsEnabled: false });
  assert.equal((await settings.updateUserSettings({ ...usageOnly, telemetryEnabled: true })).diagnosticsEnabled, false);
  assert.equal((await settings.updateUserSettings(usageOnly)).diagnosticsEnabled, false);
});

it('browser DNT pauses usage while keeping the desktop diagnostic preference revocable', async t => {
  const { launchBrowser, resolveChromeBinary } = await import('./helpers/browser.ts');
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Needs Chrome and a built renderer');
  const { createServer } = await import('../server/index.ts');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-dnt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = await createServer({
    port: 0, host: '127.0.0.1', projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
    templatesPath: path.join(dir, 'templates.json'), webDistDir: path.resolve('web/dist'), enableWatcher: false,
    tracking: { spmA: 99, endpoint: 'http://127.0.0.1:1/t/events', environment: 'test', forceAllowInTests: true },
  });
  t.after(() => server.close());
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'doNotTrack', { value: '1' }));
  await page.goto(url + '/settings/privacy');
  const basic = '[data-testid="diagnostics-toggle"]';
  await page.waitForSelector(basic);
  assert.equal(await page.$eval('[data-testid="telemetry-toggle"]', el => el.hasAttribute('disabled')), true);
  assert.equal(await page.$eval(basic, el => el.getAttribute('aria-checked')), 'true');
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method() === 'PATCH'), page.click(basic)]);
  assert.equal(server.tracker.isDiagnosticsActive(), false);
});

it('malformed consent PATCH values disable both channels before any defaults are applied', async t => {
  const { ProviderService } = await import('../server/providers/store.ts');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-bad-patch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = new ProviderService(path.join(dir, 'config.json'));
  for (const patch of [{ telemetryEnabled: null }, { telemetryEnabled: 'false' }, { diagnosticsEnabled: 0 }]) {
    await service.updateUserSettings({ telemetryEnabled: true, diagnosticsEnabled: true });
    await service.updateUserSettings(JSON.parse(JSON.stringify(patch)));
    assert.partialDeepStrictEqual(await service.getUserSettings(), { telemetryEnabled: false, diagnosticsEnabled: false });
  }
});
