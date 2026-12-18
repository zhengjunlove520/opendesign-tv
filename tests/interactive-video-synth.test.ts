import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { importExternalStoryManifest } from '../server/interactive/importers.ts';
import { synthesizeStoryVideos } from '../server/interactive/video-synth.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { createStoryFromTemplate } from '../shared/interactive-templates.ts';
import type { StoryNode } from '../shared/interactive-types.ts';
import { validateInteractiveStory } from '../shared/interactive-validator.ts';

const run = promisify(execFile);
const projectId = 'test-project';

async function project(context: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'opentv-synth-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function checkClip(projectDir: string, node: StoryNode, width: number, height: number) {
  const { ffprobe, ffmpeg } = await resolveMediaBinaries();
  assert.ok(ffprobe && ffmpeg);
  const { media } = node;
  assert.equal(media.kind, 'video');
  assert.ok(media.assetPath && media.posterPath);
  const clip = path.join(projectDir, media.assetPath);
  const data = await readFile(clip);
  assert.ok(data.indexOf('moov') > 0 && data.indexOf('moov') < data.indexOf('mdat'));
  assert.equal((await readFile(path.join(projectDir, media.posterPath))).readUInt16BE(), 0xffd8);
  const { stdout } = await run(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', clip]);
  const [video, audio] = JSON.parse(stdout).streams;
  assert.deepEqual([video.codec_name, video.pix_fmt, video.width, video.height, video.avg_frame_rate],
    ['h264', 'yuv420p', width, height, '24/1']);
  assert.equal(audio.codec_name, 'aac');
  assert.ok(Math.abs(Number(video.duration) * 1000 - media.durationMs) < 50);
  assert.ok(media.durationMs >= 4000 && media.durationMs <= 5500);
  const frame = async (time: number) => (await run(ffmpeg, ['-v', 'error', '-ss', String(time), '-i', clip,
    '-frames:v', '1', '-vf', 'scale=160:90', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer' })).stdout;
  const before = await frame(0.5);
  const after = await frame(2.5);
  assert.equal(before.length, 160 * 90);
  assert.equal(after.length, before.length);
  assert.ok(before.filter((pixel, index) => Math.abs(pixel - after[index]) > 8).length > 150);
}

test('station renders only requested shots with real motion, playable timings and reusable local clips', async context => {
  const projectDir = await project(context);
  const story = createStoryFromTemplate('midnight-station', { projectId });
  const nodeIds = ['key', 'arrival'];
  const result = await synthesizeStoryVideos({ projectDir, story, nodeIds });
  assert.equal(result.engine, 'procedural_animatic');
  assert.deepEqual(result.renderedNodeIds, nodeIds);
  assert.deepEqual(result.skippedNodeIds, []);
  for (const id of nodeIds) {
    const node = result.story.nodes.find(item => item.id === id)!;
    assert.equal(node.media.assetPath, `assets/interactive/${story.id}/${id}.mp4`);
    assert.equal(node.media.previousMedia?.kind, 'storyboard');
    await checkClip(projectDir, node, 640, 360);
  }
  assert.ok(validateInteractiveStory(result.story).valid);
  const repeat = await synthesizeStoryVideos({ projectDir, story: result.story, nodeIds });
  assert.deepEqual(repeat.renderedNodeIds, []);
  assert.deepEqual(repeat.skippedNodeIds, nodeIds);
  assert.equal((await readdir(path.join(projectDir, 'assets', 'interactive', story.id))).length, 4);
});

test('neon rain cuts portrait footage and supplies an audio track for the silent second shot', async context => {
  const projectDir = await project(context);
  const story = createStoryFromTemplate('neon-rain-drama', { projectId });
  const result = await synthesizeStoryVideos({ projectDir, story, nodeIds: [story.nodes[1].id, story.nodes[3].id] });
  assert.equal(result.engine, 'example_ai_video');
  await checkClip(projectDir, result.story.nodes[1], 720, 1280);
  await checkClip(projectDir, result.story.nodes[3], 720, 1280);
});

test('local stills and inline storyboards render together without writing outside the asset directory', async context => {
  const projectDir = await project(context);
  const { ffmpeg } = await resolveMediaBinaries();
  assert.ok(ffmpeg);
  const story = createStoryFromTemplate('palace-reborn-vertical', { projectId });
  delete story.templateId;
  story.nodes = story.nodes.slice(0, 2);
  story.nodes[0].media = { kind: 'image', assetPath: 'assets/frame.png', durationMs: 4500 };
  story.nodes[1].media.durationMs = 4500;
  story.nodes[1].id = '../outside';
  const assets = path.join(projectDir, 'assets');
  await mkdir(assets);
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640', '-frames:v', '1', path.join(assets, 'frame.png')]);
  const result = await synthesizeStoryVideos({ projectDir, story });
  assert.equal(result.engine, 'mixed');
  for (const node of result.story.nodes) await checkClip(projectDir, node, 360, 640);
  assert.deepEqual(await readdir(path.join(assets, 'interactive')), [story.id]);
  const nodeIds = [story.nodes[0].id];
  const forced = await synthesizeStoryVideos({ projectDir, story: result.story, nodeIds, force: true });
  assert.equal(forced.engine, 'ken_burns_still');
  assert.deepEqual(forced.renderedNodeIds, nodeIds);
  assert.deepEqual(forced.story.nodes[0].media.previousMedia, story.nodes[0].media);
  await writeFile(path.join(assets, 'frame.png'), 'invalid image');
  await assert.rejects(synthesizeStoryVideos({ projectDir, story, nodeIds }), { status: 400 });
  assert.equal((await readdir(path.join(assets, 'interactive', story.id))).length, 4);
  const otherId = 'unsafe-directory';
  await symlink(projectDir, path.join(assets, 'interactive', otherId), 'dir');
  await assert.rejects(synthesizeStoryVideos({ projectDir, story: { ...story, id: otherId } }), { status: 400 });
});

test('kubeeIVTree imports video trims, timed dialogue, branches and terminal outcomes', () => {
  const video = { kind: 'video', url: 'https://media.example.org/scene.mp4', mediaIn: 1, mediaOut: 11 };
  const sheet = { duration: 10, objectBindings: { video } };
  const rawManifest = {
    format: 'kubeeIVTree', schemaVersion: 1, title: '雨夜', synopsis: '车站', entryNodeId: '1.1',
    nodes: {
      '1.1': { id: '1.1', title: '序', media: { url: 'covers/start.jpg' } },
      ask: { id: 'ask', title: '选择', media: { url: 'https://media.example.org/ask.jpg' } },
      stay: { id: 'stay', title: '好结局：留下' }, go: { id: 'go', title: '离去' },
    },
    edges: [
      { from: '1.1', to: 'ask', event: 'continue' },
      { from: 'ask', to: 'stay', event: 'choose.A', meta: { choiceLabel: '留' } },
      { from: 'ask', to: 'go', event: 'choose.B', meta: { choiceLabel: '走' } },
    ],
    sheets: { '1.1': sheet, stay: sheet, go: sheet, ask: { duration: 10, objectBindings: {
      video, line: { kind: 'subtitle', props: { text: '等我' }, timing: { start: 1, end: 4 } },
      reply: { kind: 'subtitle', text: '好', timing: { start: 5, end: 12 } },
      prompt: { kind: 'qte', component: 'choice', timing: { start: 8, end: 10 } },
    } } },
  };
  const story = importExternalStoryManifest({ projectId, rawManifest, previewDurationCapMs: 5000,
    localCoverMap: { 'covers/start.jpg': 'assets/start.jpg' } });
  const [start, ask, stay, go] = story.nodes;
  assert.equal(story.sourceKind, 'import');
  assert.equal(story.defaultBranchMode, 'drama_buttons');
  assert.equal(start.nextNodeId, ask.id);
  assert.equal(start.media.posterPath, 'assets/start.jpg');
  assert.equal(ask.media.posterUrl, rawManifest.nodes.ask.media.url);
  assert.equal(ask.media.url, video.url);
  assert.deepEqual([ask.media.kind, ask.media.durationMs, ask.media.trimStartMs, ask.media.trimEndMs],
    ['video', 5000, 1000, 11000]);
  assert.deepEqual(ask.subtitles?.map(line => [line.text, line.startMs, line.endMs]), [['等我', 500, 2000], ['好', 2500, 5000]]);
  assert.deepEqual(ask.choiceTrigger, { mode: 'at_time', triggerAtMs: 4000, pauseOnPrompt: false });
  assert.deepEqual(ask.choices.map(choice => [choice.label, choice.hotkey, choice.targetNodeId]),
    [['留', '1', stay.id], ['走', '2', go.id]]);
  assert.deepEqual([stay.ending?.kind, go.ending?.kind], ['good', 'bad']);
  assert.deepEqual(validateInteractiveStory(story).issues.filter(issue => issue.severity === 'error'), []);
  const imported = importExternalStoryManifest({ projectId: 'another', rawManifest: story });
  assert.notEqual(imported.id, story.id);
  assert.equal(imported.projectId, 'another');
  assert.deepEqual(imported.nodes, story.nodes);
  video.url = 'http://insecure.example/clip.mp4';
  assert.throws(() => importExternalStoryManifest({ projectId, rawManifest }), { status: 400 });
  video.url = 'file:///private/clip.mp4';
  for (const invalid of [rawManifest, null, {}, { ...story, nodes: [{}] }]) {
    assert.throws(() => importExternalStoryManifest({ projectId, rawManifest: invalid }), { status: 400 });
  }
  // P0 regression: duplicate choice events on the same node must receive unique choice IDs.
  video.url = 'https://cdn.example/clip.mp4';
  rawManifest.edges[2].event = 'choose.A';
  const deduped = importExternalStoryManifest({ projectId, rawManifest });
  const dedupedAsk = deduped.nodes.find(node => node.id === 'ask')!;
  assert.equal(new Set(dedupedAsk.choices.map(c => c.id)).size, 2);
});
