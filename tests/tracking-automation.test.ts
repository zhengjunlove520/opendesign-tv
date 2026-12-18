import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';
import { OpenTvTracker } from '../server/tracking.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const execFileAsync = promisify(execFile);

it('keeps automation out of production even with explicit tracker overrides', async t => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'opentv-automation-'));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  for (const env of [{ CI: 'true' }, { NODE_TEST_CONTEXT: 'child-v8' }, { OPENTV_DEV_MODE: '1' },
    { OPENTV_DESKTOP_PACKAGED: '0' }, { TEST_WORKER_INDEX: '0' }]) {
    const tracker = new OpenTvTracker({
      env: { ...env, OPENTV_TRACERT_ENV: 'production' }, execArgv: [], configDir,
      spmA: 9, forceAllowInTests: true, endpoint: 'http://127.0.0.1:9',
    });
    assert.equal(tracker.isActive(), false, Object.keys(env)[0]);
    assert.equal(tracker.getBrowserRuntimeConfig().tracert, null);
    tracker.trackAccountSignInFinished({ outcome: 'failure', error: 'runtime', durationMs: 1 });
    await tracker.shutdown();
  }
  assert.equal(existsSync(path.join(configDir, 'tracking-identity.json')), false);
});

it('locks the Test API environment even with production tracking overrides', async () => {
  await execFileAsync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { OpenTvTracker } from './server/tracking.ts';
    globalThis.__OPENTV_UPDATE_CHANNEL__ = 'test';
    const tracker = new OpenTvTracker({ spmA: 9, environment: 'prod', forceAllowInTests: true });
    assert.equal(new OpenTvTracker().getBrowserRuntimeConfig().locked, true);
    assert.equal(tracker.isActive('diagnostics'), false);
    assert.equal(tracker.isActive(), false);
    assert.deepEqual(tracker.getBrowserRuntimeConfig(), {
      enabled: false, locked: true, reason: 'environment', tracert: null,
    });
  `], { cwd: REPO_ROOT, env: { OPENTV_API_ENV: 'test', OPENTV_TELEMETRY: '1' } });
});

it('derives build provenance from the bundled update channel, never the client surface or version', async () => {
  await execFileAsync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { OpenTvTracker } from './server/tracking.ts';
    import { parseBrowserTrackingRuntimeConfig } from './shared/tracking-config.ts';
    for (const [channel, packaged, expected] of [
      [undefined, undefined, 'source'], ['stable', '0', 'source'], ['stable', '1', 'stable'],
      ['test', '1', 'candidate'], ['none', undefined, 'candidate'], ['stable', undefined, 'stable'],
    ]) {
      globalThis.__OPENTV_UPDATE_CHANNEL__ = channel;
      const tracker = new OpenTvTracker({
        env: { OPENTV_DESKTOP_PACKAGED: packaged }, environment: 'test', appVersion: '0.1.0',
        endpoint: 'http://127.0.0.1:9',
      });
      const config = tracker.getBrowserRuntimeConfig();
      assert.equal(config.tracert.buildChannel, expected);
      assert.equal(parseBrowserTrackingRuntimeConfig(config).tracert.buildChannel, expected);
      await tracker.shutdown();
    }
    const legacy = { enabled: true, tracert: { spmA: 9, environment: 'test', endpoint: '/events' } };
    for (const buildChannel of [undefined, 'PRIVATE_VALUE']) {
      const cfg = parseBrowserTrackingRuntimeConfig({ ...legacy, tracert: { ...legacy.tracert, buildChannel } });
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.tracert.buildChannel, undefined);
    }
  `], { cwd: REPO_ROOT, env: {} });
});

it('never submits local package or source launch or session events to prod when test flags are absent', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'opentv-candidate-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await execFileAsync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
    import { join } from 'node:path';
    const home = process.argv[1];
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('Unexpected telemetry'); };
    const { createDesktopTracker } = await import('./desktop/src/desktopTracking.ts');
    const { createSessionHealth } = await import('./desktop/src/sessionHealth.ts');
    for (const channel of ['none', undefined]) {
      globalThis.__OPENTV_UPDATE_CHANNEL__ = channel;
      const tracker = createDesktopTracker(home, '0.4.0');
      for (const end of [true, false, true]) {
        const launch = createSessionHealth(tracker, home, '0.4.0', 'candidate');
        launch.electronReady();
        launch.sidecarReady();
        launch.windowRevealed();
        launch.loaded();
        if (end) launch.end();
      }
      assert.equal(tracker.isActive(), false, String(channel));
      assert.equal(tracker.getBrowserRuntimeConfig().tracert, null);
      assert.equal(existsSync(join(home, 'desktop-session.json')), false);
      assert.equal(existsSync(join(home, 'tracking-identity.json')), false);
      assert.equal(tracker.isActive('diagnostics'), channel !== undefined);
      writeFileSync(join(home, 'config.json'), '{"settings":{"telemetryEnabled":false}}');
      assert.equal(tracker.isActive('diagnostics'), false);
      unlinkSync(join(home, 'config.json'));
      await tracker.shutdown();
      assert.equal(requests, 0);
    }
    globalThis.__OPENTV_UPDATE_CHANNEL__ = 'stable';
    const stable = createDesktopTracker(home, '0.1.3');
    assert.equal(stable.isActive(), true);
    assert.equal(stable.getBrowserRuntimeConfig().tracert.environment, 'prod');
    await stable.shutdown();
  `, home], { cwd: REPO_ROOT, env: { HOME: home, OPENTV_CONFIG_PATH: path.join(home, 'config.json') } });
});

it('keeps test overrides and development processes silent even without runner variables', async () => {
  for (const options of [
    { env: {}, forceAllowInTests: true },
    { env: { NODE_ENV: 'development' } },
    { env: { OPENTV_DESKTOP_APP: '1' } },
    { env: { OPENTV_DESKTOP_PACKAGED: '0' } },
  ]) {
    const tracker = new OpenTvTracker({ ...options, argv: [], execArgv: [] });
    assert.equal(tracker.isActive(), false);
    assert.equal(tracker.getBrowserRuntimeConfig().enabled, false);
    await tracker.shutdown();
  }
});

for (const [channel, role, nodeEnv] of [
  ['test', 'desktop', 'production'],
  ['stable', 'managed MCP', 'production'],
  ['test', 'desktop', 'development'],
  ['stable', 'desktop', 'development'],
] as const) {
  it(`keeps ${channel} ${role} telemetry on Prod API with NODE_ENV=${nodeEnv}`, async t => {
    const home = await mkdtemp(path.join(tmpdir(), 'opentv-packaged-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    await execFileAsync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { randomUUID } from 'node:crypto';
      import { writeFileSync } from 'node:fs';
      const [home, channel, role] = process.argv.slice(1);
      globalThis.__OPENTV_UPDATE_CHANNEL__ = channel;
      const events = [];
      globalThis.fetch = async (url, init) => {
        const { batch } = await new Request(url, init).json();
        events.push(...batch);
        return Response.json({ schema_version: 1, request_id: randomUUID(),
          results: batch.map(({ id }, index) => ({ id, index, status: 'accepted' })) });
      };
      const { OpenTvTracker } = await import('./server/tracking.ts');
      const { createDesktopTracker } = await import('./desktop/src/desktopTracking.ts');
      const { createSessionHealth } = await import('./desktop/src/sessionHealth.ts');
      const mcp = role === 'managed MCP';
      const version = channel === 'test' ? '0.1.3-test.3' : '0.1.2';
      const build = channel === 'test' ? 'candidate' : 'stable';
      // Existing managed launchers only set DESKTOP_APP and APP_VERSION.
      const tracker = mcp ? new OpenTvTracker({
        sdkName: 'tracert-mcp-stdio', configDir: home, configFilePath: process.env.OPENTV_CONFIG_PATH,
        endpoint: process.env.OPENTV_TRACERT_ENDPOINT,
        env: { OPENTV_DESKTOP_APP: '1', OPENTV_APP_VERSION: version },
      }) : createDesktopTracker(home, version);
      const unpackaged = new OpenTvTracker({ env: { OPENTV_DESKTOP_APP: '1', OPENTV_DESKTOP_PACKAGED: '0' } });
      assert.equal(unpackaged.isActive(), false);
      assert.equal(unpackaged.getBrowserRuntimeConfig().tracert, null);
      await unpackaged.shutdown();
      assert.equal(tracker.isActive('diagnostics'), true, 'Sentry consent gate');
      assert.equal(tracker.isActive(), true, 'Tracert');
      assert.equal(tracker.getBrowserRuntimeConfig().tracert.environment, 'prod');
      if (mcp) {
        tracker.capture('tool_call_finished', { outcome: 'success' });
      } else {
        for (let i = 0; i < 2; i++) {
          const launch = createSessionHealth(tracker, home, version, build);
          launch.electronReady();
          launch.sidecarReady();
          launch.windowRevealed();
          launch.loaded();
          launch.end();
        }
      }
      await tracker.flush();
      assert.deepEqual(events.map(e => e.event).sort(), mcp ? ['tool_call_finished'] :
        ['desktop_launch_finished', 'desktop_launch_finished', 'desktop_session_ended']);
      for (const { context, properties } of events) {
        assert.equal(context.environment, 'prod');
        assert.equal(context.sdk.name, mcp ? 'tracert-mcp-stdio' : 'tracert-node');
        assert.equal(properties.build_channel, build);
        assert.equal(properties.is_packaged, true);
        assert.equal(context.app_version, version);
        if (!mcp) assert.equal(properties.current_version, version);
      }
      writeFileSync(process.env.OPENTV_CONFIG_PATH, '{"settings":{"telemetryEnabled":false}}');
      assert.equal(tracker.isActive('diagnostics'), false);
      assert.equal(tracker.isActive(), false);
      await tracker.shutdown();
    `, home, channel, role], { cwd: REPO_ROOT, env: {
      HOME: home, NODE_ENV: nodeEnv, OPENTV_CONFIG_PATH: path.join(home, 'config.json'),
      OPENTV_TRACERT_ENDPOINT: 'http://127.0.0.1:9/events',
    } });
  });
}

it('keeps only bounded official test versions in desktop health, never in release targets', async () => {
  const { desktopVersion, releaseVersion } = await import('../desktop/src/desktopTracking.ts');
  assert.equal(desktopVersion('v0.1.3-test.4'), '0.1.3-test.4');
  assert.equal(releaseVersion('0.1.3-test.4'), undefined);
  for (const invalid of ['0.1.3-test.', '0.1.3-test.1234567890', '0.1.3-test.4+local', '0.1.3-dev']) {
    assert.equal(desktopVersion(invalid), undefined);
  }
});
