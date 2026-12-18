import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';
import { monitorStability } from '../desktop/src/stability.ts';
import { OpenTvTracker } from '../server/tracking.ts';
import { startMockCollector } from './helpers/tracking-collector.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const execFileAsync = promisify(execFile);

it('delivers bounded desktop stall and outage facts through Tracert only during usage consent', async t => {
  const collector = await startMockCollector();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-stall-'));
  const configFilePath = path.join(dir, 'config.json');
  const tracker = new OpenTvTracker({
    configFilePath, endpoint: collector.url, environment: 'test', env: {}, forceAllowInTests: true,
  });
  const monitor = monitorStability({ tracker, diagnosticsAllowed: () => false, report: assert.fail, log() {} });
  t.after(async () => {
    monitor.stop();
    await tracker.shutdown();
    await collector.close();
    await rm(dir, { recursive: true, force: true });
  });
  monitor.stall('renderer', 10000, Date.now() - 10000);
  monitor.health('down');
  monitor.health('recovered');
  await tracker.flush(3000);
  assert.deepEqual(collector.events.map(item => item.event), ['desktop_stall', 'desktop_sidecar_health', 'desktop_sidecar_health']);
  assert.partialDeepStrictEqual(collector.events[0].properties, {
    product: 'opentv', surface: 'desktop', process_role: 'renderer', duration_ms: 10000,
    stall_reason: 'unresponsive', platform: process.platform, arch: process.arch,
  });
  for (const [index, state] of ['down', 'recovered'].entries()) {
    assert.partialDeepStrictEqual(collector.events[index + 1].properties, {
      state, outages_5m: 1, flapping: false, platform: process.platform, arch: process.arch,
    });
  }
  await writeFile(configFilePath, '{"settings":{"telemetryEnabled":false,"diagnosticsEnabled":true}}');
  monitor.health('down');
  monitor.stall('sidecar', 3000, Date.now() - 30000);
  await tracker.flush(3000);
  assert.equal(collector.events.length, 3);
});

it('resolves desktop attribution from the selected profile, environment and packaged markers in order', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-desktop-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await execFileAsync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    import { createDesktopTracker } from './desktop/src/desktopTracking.ts';
    const root = path.join(process.argv[1], 'app-server');
    const candidate = path.join(process.argv[1], 'candidate');
    mkdirSync(path.join(root, 'shared'), { recursive: true });
    mkdirSync(candidate);
    const source = home => createDesktopTracker(root, '0.1.0', home).getInstallUtmReadOnly()?.utm_source;
    writeFileSync(path.join(process.argv[1], 'install-attribution.json'), '{"utm_source":"resources"}');
    assert.equal(source(), 'resources');
    writeFileSync(path.join(root, 'shared', 'install-attribution.json'), '{"utm_source":"shared"}');
    assert.equal(source(), 'shared');
    writeFileSync(path.join(root, '.env'), 'OPENTV_UTM_SOURCE=env');
    writeFileSync(path.join(root, '.env.local'), 'OPENTV_UTM_SOURCE=local');
    assert.equal(source(), 'local');
    process.env.OPENTV_UTM_SOURCE = 'process';
    assert.equal(source(), 'process');
    writeFileSync(path.join(candidate, 'tracking-identity.json'), JSON.stringify({
      installation_id: crypto.randomUUID(), utm_source: 'candidate',
    }));
    assert.equal(source(candidate), 'candidate');
  `, dir], { cwd: REPO_ROOT, env: { OPENTV_CONFIG_PATH: 'data/config.json', OPENTV_TELEMETRY: '0' } });
});
