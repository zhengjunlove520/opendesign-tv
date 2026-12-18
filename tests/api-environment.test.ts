import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { apiEnvironment, createStandaloneHost } from '../web/src/host.ts';

test('only a candidate preload exposes the Settings environment control', async () => {
  const release = createStandaloneHost({ __OPENTV_DESKTOP__: { platform: 'linux' } });
  assert.equal(release.available(apiEnvironment), false);
  assert.equal((await release.invoke(apiEnvironment, 'switchApiEnvironment', { environment: 'test' })).ok, false);
  const calls: string[] = [];
  const candidate = createStandaloneHost({ __OPENTV_DESKTOP__: {
    switchApiEnvironment: async environment => { calls.push(environment); },
  } });
  assert.equal(candidate.available(apiEnvironment), true);
  for (const environment of ['other', 'test', 'prod']) {
    await candidate.invoke(apiEnvironment, 'switchApiEnvironment', { environment });
  }
  assert.deepEqual(calls, ['test', 'prod']);
});

test('candidate restarts isolate Vela, workspace, catalogs and charge requests in both directions', {
  skip: process.platform === 'win32', // POSIX fixture connector
}, t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'opentv-env-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Fresh processes exercise startup selection and discard every in-memory cache.
  const run = (build: string, expected: string, next = '') => execFileSync(process.execPath, [
    '--experimental-strip-types', 'tests/fixtures/api-environment.ts', build, expected, next,
  ], {
    env: {
      HOME: home, PATH: process.env.PATH, TMPDIR: os.tmpdir(),
      OPENTV_API_ENV: build === 'source' ? expected : 'test',
      OPENTV_TEST_ENDPOINTS: JSON.stringify({
        api: 'https://api.qa.example.invalid', link: 'https://link.qa.example.invalid',
        web: 'https://web.qa.example.invalid', go: 'https://go.qa.example.invalid', prism: 'https://prism.qa.example.invalid',
      }),
      OPENTV_VELA_BIN: path.join(home, 'mock-vela'),
      AMR_HOME: path.join(home, build === 'source' ? 'dev' : build === 'test-feed' ? 'test-feed' : '.amr'),
      VELA_PROFILE: 'test', OPEN_DESIGN_AMR_PROFILE: 'test',
      VELA_API_URL: 'https://wrong.invalid', VELA_LINK_URL: 'https://wrong.invalid',
    },
    timeout: 30_000,
  });

  run('release', 'prod');
  run('test-feed', 'prod');
  run('candidate', 'test', 'prod');
  run('candidate', 'prod', 'test');
  run('candidate', 'test');
  run('source', 'test');
});

test('test builds require complete non-production origins and production builds exclude QA config', async () => {
  const { testEndpointDefine, parseTestEndpoints } = await import('../shared/test-endpoints.ts');
  const qa = { ...parseTestEndpoints(), api: 'https://qa.example.invalid' };
  const config = { OPENTV_TEST_ENDPOINTS: JSON.stringify(qa) };
  assert.throws(() => testEndpointDefine({ OPENTV_API_ENV: 'test' }), /require/);
  assert.doesNotMatch(testEndpointDefine(config).__OPENTV_TEST_ENDPOINTS__, /qa\.example/);
  // Vite and the desktop bundler evaluate this module before calling testEndpointDefine.
  execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e',
    "await import('./shared/test-endpoints.ts')"], {
    env: { OPENTV_API_ENV: 'prod', OPENTV_TEST_ENDPOINTS: 'invalid' },
  });
  const injected = testEndpointDefine({ ...config, OPENTV_API_ENV: 'test' });
  assert.deepEqual(JSON.parse(injected.__OPENTV_TEST_ENDPOINTS__), qa);
  for (const api of [undefined, 'http://example.org', 'https://x@y.com', 'https://example.org/path', 'https://amr-api.open-design.ai']) {
    assert.throws(() => parseTestEndpoints(JSON.stringify({ ...qa, api })), /HTTPS origin/);
  }
});
