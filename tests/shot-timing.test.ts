import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { generateAutoDLVideo } from '../server/providers/autodl.ts';
import { AUTODL_MODEL } from '../shared/autodl.ts';
import { validateCanvasNodeInputs } from '../shared/node-validation.ts';
import { promptDuration, splitStoryboardShots } from '../shared/shot-timing.ts';
import type { ScriptShot } from '../shared/types.ts';

const shot = (index: number, durationSec: number, motionPrompt: string): ScriptShot => ({
  id: 'beat-' + index, index, durationSec, motionPrompt, title: 'Beat ' + index, scene: 'Coast', visualPrompt: 'Wide harbor',
});
const story = [
  { ...shot(1, 12, 'Create an 18-second cinematic sequence. 0-4s: Rift. 4-9s: Land. 9-13s: Roar. 13-18s: Sprint. Preserve the markings.'),
    dialogue: 'Line A\nLine B' },
  shot(2, 20, '20-second sequence. 0-5s: Take off. 5-9s: Fly. 9-14s: Dive. 14-18s: Turn. 18-20s: Zoom.'),
  shot(3, 22, '22-second finale. 0-5s: Bridge. 5-10s: Charge. 10-14s: Chase. 14-18s: Fall. 18-20s: Fly. 20-22s: Black.'),
];

test('timed storyboards split at action boundaries and rebase each prompt without losing time or dialogue', () => {
  const shots = splitStoryboardShots(story);
  assert.deepEqual(shots.map(s => s.durationSec), [9, 9, 9, 11, 10, 12]);
  assert.equal(shots.reduce((sum, s) => sum + s.durationSec, 0), 60);
  assert.deepEqual(shots.map(s => s.index), [1, 2, 3, 4, 5, 6]);
  assert.equal(new Set(shots.map(s => s.id)).size, 6);
  assert.match(shots[0].motionPrompt!, /0-4s: Rift.*4-9s: Land/s);
  assert.doesNotMatch(shots[0].motionPrompt!, /Sprint|18-second/);
  assert.match(shots[1].motionPrompt!, /0-4s: Roar.*4-9s: Sprint/s);
  assert.match(shots[0].motionPrompt!, /Preserve the markings/);
  assert.deepEqual(shots.map(s => s.dialogue).filter(Boolean), ['Line A', 'Line B']);
  for (const s of shots) assert.equal(promptDuration(s.motionPrompt!), s.durationSec);
  assert.deepEqual(splitStoryboardShots(shots), shots);
});

test('timing handles Chinese, untimed motion, single long action and ordinary numbers', () => {
  assert.equal(promptDuration('16:9, 24fps, a 20-year-old in 2026, 5-10 meters'), undefined);
  assert.equal(promptDuration('时长18秒，0至9秒：升空。9–18秒：落地。'), 18);
  assert.equal(promptDuration('A woman in her 20s, walking through Paris in the 1980s.'), undefined);
  const clips = splitStoryboardShots([shot(1, 5, '0-8秒：海浪。8-18秒：远景。')]);
  assert.deepEqual(clips.map(s => s.durationSec), [8, 10]);
  assert.equal(promptDuration(clips[1].motionPrompt!), 10);
  for (const text of ['Push in. Pan left. Zoom out.', '0-34s: Push in.']) {
    const parts = splitStoryboardShots([shot(1, 34, text)]);
    assert.equal(parts.reduce((seconds, part) => seconds + part.durationSec, 0), 34);
    assert.ok(parts.every(part => part.durationSec <= 15 && (promptDuration(part.motionPrompt!) ?? 0) <= 15));
  }
  const short = shot(1, 15, '0-15s: Move.');
  assert.deepEqual(splitStoryboardShots([short]), [short]);
});

test('duration labels, partial beats and absolute time ranges keep the intended action and local time', () => {
  assert.equal(promptDuration('Duration: 18s. Push in.'), 18);
  assert.equal(promptDuration('制作18秒电影片段'), 18);
  const label = splitStoryboardShots([shot(1, 18, '18-second clip. Fly. Land.')]);
  assert.match(label[0].motionPrompt!, /9-second clip. Fly/);
  assert.match(label[1].motionPrompt!, /9-second clip. Land/);
  assert.equal(splitStoryboardShots([shot(1, 12, 'Hold for 2 seconds. Pull away.')])[0].durationSec, 12);
  const absolute = splitStoryboardShots([shot(1, 10, '20-26s: Run. 26-30s: Stop.')]);
  assert.equal(absolute.length, 1);
  assert.equal(absolute[0].motionPrompt, '0-6s: Run. 6-10s: Stop.');
  assert.equal(absolute[0].durationSec, 10);
});

test('a Codex director builds six AutoDL reference nodes with matching durations and no media dispatch', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'opentv-timing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Shots', kind: 'video' });
  const { node } = await store.addNode(project.id, canvas.id, {
    type: 'director', data: { prompt: 'One minute', model: 'local-agent/codex', providerId: 'local-agent',
      autoCreateWorkflow: true, autoDLStoryboard: true, aspectRatio: '16:9' },
  });
  const executor = new WorkflowExecutor(store, {
    async generateText(input) {
      assert.equal(input.model, 'local-agent/codex');
      assert.match(input.prompt, /15 秒/);
      assert.doesNotMatch(input.prompt, /拆解为 3 个/);
      return { text: JSON.stringify({ shots: story }), model: 'local-agent/codex' };
    },
    async generateVideo() { throw new Error('Unexpected video generation'); },
    async generateImage() { throw new Error('Unexpected image generation'); },
    async generateAudio() { throw new Error('Unexpected audio generation'); },
  });
  const res = await executor.runNode(project.id, canvas.id, node.id);
  const videos = res.canvas.nodes.filter(n => n.type === 'video');
  assert.deepEqual(videos.map(v => v.data.durationSec), [9, 9, 9, 11, 10, 12]);
  for (const [i, v] of videos.entries()) {
    assert.equal(v.data.model, AUTODL_MODEL);
    assert.equal(v.data.providerId, 'autodl');
    assert.equal(v.data.aspectRatio, '16:9');
    assert.equal(v.data.resolution, '768p');
    assert.equal(v.data.mode, 'reference-to-video');
    assert.equal(promptDuration(v.data.prompt!), v.data.durationSec);
    const s = res.node.data.scriptShots![i];
    assert.equal(s.videoNodeId, v.id);
    assert.ok(res.canvas.edges.some(e => e.source === s.imageNodeId && e.target === v.id && e.targetHandle === 'ref_image'));
  }
  const stale = { ...videos[0], data: { ...videos[0].data, prompt: story[0].motionPrompt, autoDLImageUrls: 'https://example.org/a.png' } };
  assert.match(validateCanvasNodeInputs(res.canvas, stale)?.message ?? '', /15 秒/);
  const short = { ...stale, data: { ...stale.data, prompt: '0-12s: Walk.' } };
  assert.equal(validateCanvasNodeInputs(res.canvas, short)?.code, 'video_autodl_duration');
  assert.equal(validateCanvasNodeInputs(res.canvas, { ...short, data: { ...short.data, durationSec: 12 } }), null);
  const { node: script } = await store.addNode(project.id, canvas.id, {
    type: 'script', data: { prompt: 'One minute', model: 'local-agent/codex', providerId: 'local-agent' },
  });
  const parsed = await executor.runNode(project.id, canvas.id, script.id);
  assert.deepEqual(parsed.node.data.scriptShots?.map(s => s.durationSec), [9, 9, 9, 11, 10, 12]);
});

test('AutoDL refuses overlong or mismatched timelines before uploads or paid submission', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  const provider = { id: 'autodl', kind: 'autodl' as const, name: 'AutoDL', enabled: true, apiKey: 'mock' };
  for (const prompt of [story[0].motionPrompt!, '0-9s: Move forward.']) {
    await assert.rejects(generateAutoDLVideo({ prompt, duration: 5, referenceImages: ['https://example.org/ref.png'] }, provider), /时长|15 秒/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
