import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { consumeSoftwareRendering } from '../desktop/src/diagnostics.ts';
import { graphicsRecovery } from '../desktop/src/graphics-recovery.ts';

test('three GPU failures in a minute offer one optional software-rendered launch', async t => {
  const logs = await mkdtemp(path.join(os.tmpdir(), 'Open TV GPU '));
  t.after(() => rm(logs, { recursive: true, force: true }));
  let prompts = 0;
  let now = 0;
  const crash = graphicsRecovery(logs, async () => { prompts++; return true; }, () => now);
  assert.equal(consumeSoftwareRendering(logs), false);
  await crash();
  now = 61000;
  await crash();
  await crash();
  assert.equal(prompts, 0);
  await Promise.all([crash(), crash()]);
  assert.equal(prompts, 1);
  assert.equal(consumeSoftwareRendering(logs), true);
  assert.equal(consumeSoftwareRendering(logs), false);
  const decline = graphicsRecovery(logs, async () => false);
  for (let i = 0; i < 3; i++) await decline();
  assert.equal(consumeSoftwareRendering(logs), false);
});
