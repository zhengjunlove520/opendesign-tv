import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = await mkdtemp(path.join(tmpdir(), 'studio 本地 '));
after(() => rm(home, { recursive: true, force: true }));
const testEnv = { HOME: home, OPENTV_HOME: home, OPENTV_CONFIG_PATH: path.join(home, 'config.json'), PATH: home };
const run = (code: string) => promisify(execFile)(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import { existsSync } from 'node:fs';
  const marker = ${JSON.stringify(marker)};
  ${code}
`], { env: testEnv });
const marker = path.join(home, 'invoked');
const fixture = async (bin: string) => {
  const file = path.join(home, bin);
  await writeFile(file, '#!/bin/sh\necho "$@" > "' + marker + '"\necho "1.2.3"\n', { mode: 0o700 });
  return file;
};

test('saving and refreshing a custom agent resolves the path without executing it', { skip: process.platform === 'win32' }, async () => {
  const bin = await fixture('custom agent');
  await run(`
  const { saveCustomAgent, inspectLocalAgent } = await import('./server/agents/discovery.ts');
  const bin = ${JSON.stringify(bin)};
  const agents = await saveCustomAgent({ id: 'example', bin, label: 'Example' });
  assert.equal(agents.find(a => a.id === 'example')?.installed, true);
  assert.equal(existsSync(marker), false);
  await inspectLocalAgent('example');
  `);
  assert.equal((await readFile(marker, 'utf8')).trim(), '--version');
  await rm(marker);
});

test('voice launch resolves only own aliases and never passes arbitrary names to open', { skip: process.platform === 'win32' }, async () => {
  await fixture('open');
  await run(String.raw`
  const { voiceCompanionRoutes } = await import('./server/voice-companion.ts');
  const routes = voiceCompanionRoutes();
  const launch = (appName) => routes.request('/system-action', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'os.openApp', appName }),
  });
  for (const name of ['Example', 'constructor', '__proto__', '-a', '/Applications/Example.app', 'C:\\apps\\example.exe']) {
    assert.equal((await launch(name)).status, 400);
  }
  assert.equal(existsSync(marker), false);
  assert.equal((await launch(' Google Chrome ')).status, 200);
  `);
  assert.equal((await readFile(marker, 'utf8')).trim(), '-a Google Chrome');
});
