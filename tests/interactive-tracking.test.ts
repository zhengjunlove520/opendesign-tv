import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTrackingPage } from '../shared/tracking-config.ts';
import { UI_CLICK_REGISTRY } from '../shared/tracking-registry.ts';

test('interactive routes and click tiers match the tracking registry', () => {
  assert.equal(resolveTrackingPage('/interactive'), 'interactive');
  assert.equal(resolveTrackingPage('/projects/proj-12345678/interactive/c1'), 'interactive');
  assert.ok(UI_CLICK_REGISTRY.interactive.create_story.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.import_canvas.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.switch_mode.tier === 'navigation');
  assert.ok(UI_CLICK_REGISTRY.interactive.play_story.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.swap_media.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.generate_media.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.canvas_sync.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.run_simulation.tier === 'core');
  assert.ok(UI_CLICK_REGISTRY.interactive.export_story.tier === 'core');
});
