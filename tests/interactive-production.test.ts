import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { createBlankStory } from '../shared/interactive-templates.ts';
import { STORY_STYLE_PRESETS, type InteractiveStoryDocument } from '../shared/interactive-types.ts';
import {
  batchGenerateStoryMedia, composeNodeGenerationPrompt, generateInteractiveNodeMedia,
  linkStoryNodeToCanvas, syncStoryNodeFromCanvas, type InteractiveMediaProviders,
} from '../server/interactive/production.ts';
import { registerInteractiveRoutes } from '../server/interactive/routes.ts';
import { InteractiveStoryService } from '../server/interactive/service.ts';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { MissingProviderCredentialsError } from '../server/providers/errors.ts';
import type { ImageGenerationRequest, VideoGenerationRequest } from '../server/providers/store.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const run = promisify(execFile);
function result(buffer = png, mimeType = 'image/png') {
  return { modelId: 'actual-model', providerId: 'mock', estimatedCostUsd: 0.25, outputs: [{ buffer, mimeType }] };
}

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'opentv-production-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project: { id: projectId, rootDir }, canvas } = await store.createProject({ name: '雨夜' });
  const story = createBlankStory({ projectId });
  const start = story.nodes[0];
  const child = { ...structuredClone(start), id: 'child', code: '02', title: '上车' };
  story.nodes.unshift(child);
  start.choices = [{ id: 'go', label: '走', targetNodeId: child.id }];
  start.choiceTrigger = { mode: 'at_time', triggerAtMs: 6500 };
  start.events = [{ id: 'event', kind: 'variable_adjust', triggerAtMs: 6000, endAtMs: 7000 }];
  start.media.sourceShotId = 'shot';
  story.production = { imageModel: 'ink', videoModel: 'film', generateAudio: true, defaultDurationSec: 7 };
  const images: ImageGenerationRequest[] = [];
  const videos: VideoGenerationRequest[] = [];
  const providers: InteractiveMediaProviders = {
    async generateImage(req) { images.push(req); return result(); },
    async generateVideo(req) { videos.push(req); return result(await readFile(path.join(root, 'clip.mp4')), 'video/mp4'); },
  };
  async function clip() {
    const { ffmpeg } = await resolveMediaBinaries();
    assert.ok(ffmpeg);
    const file = path.join(root, 'clip.mp4');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=64x64:r=20:d=1',
      '-vf', 'drawbox=color=white:t=fill:enable=gte(t\\,0.5)', '-c:v', 'mpeg4', '-threads', '1', file]);
    return readFile(file);
  }
  return { store, projectId, rootDir, canvas, story, providers, images, videos, start, child, clip };
}

test('prompt combines distinct styles, bound cast, shot priority and a short dialogue cue', () => {
  const story = createBlankStory({ projectId: 'project' });
  const preset = STORY_STYLE_PRESETS[0];
  story.production = { stylePreset: preset.id, stylePrompt: '雨夜' };
  story.cast = [{ id: 'a', name: '阿青', description: '红衣' }, { id: 'b', name: '路人' }];
  const node = { ...story.nodes[0], characterIds: ['a'], visualPrompt: '俯拍', dialogue: '再见'.repeat(500) };
  const prompt = composeNodeGenerationPrompt(story, node);
  for (const part of [preset.prompt, '雨夜', '阿青', '红衣', '俯拍', '再见']) assert.ok(prompt.includes(part));
  assert.ok(!prompt.includes('路人') && prompt.length < 500);
  story.production.stylePrompt = preset.prompt;
  const override = composeNodeGenerationPrompt(story, node, '  平视  ');
  assert.equal(override.split(preset.prompt).length, 2);
  assert.match(override, /平视/);
  assert.doesNotMatch(override, /俯拍/);
});

test('keyframes preserve interactions and use only safe local cast references', async t => {
  const ctx = await setup(t);
  const { store, projectId, story, start, images, rootDir } = ctx;
  const ref = await store.saveAssetBuffer(projectId, { filename: 'actor.png', buffer: png });
  const absolute = await store.resolveAssetAbsolutePath(projectId, ref.relativePath);
  await symlink(absolute, path.join(rootDir, 'assets', 'link.png'));
  story.cast = [ref.relativePath, 'assets/../actor.png', 'assets/missing.png', 'assets/link.png']
    .map((referenceAssetPath, i) => ({ id: String(i), name: '演员', referenceAssetPath }));
  start.characterIds = story.cast.map(item => item.id);
  const request = { nodeId: start.id, target: 'image', prompt: '  近景  ' } as const;
  const generated = await generateInteractiveNodeMedia({ ...ctx, request });
  assert.deepEqual(images[0].consistencyImagePaths, [absolute]);
  assert.equal(images[0].model, 'ink');
  const node = generated.story.nodes[1];
  assert.equal(node.visualPrompt, '近景');
  assert.equal(start.media.kind, 'placeholder');
  assert.equal(node.media.kind, 'image');
  assert.equal(node.media.sourceShotId, 'shot');
  assert.equal(node.generation?.stage, 'storyboard');
  assert.equal(generated.story.coverAssetPath, generated.assetPath);
  assert.deepEqual(await readFile(path.join(rootDir, generated.assetPath)), png);
  assert.deepEqual(node.choices, start.choices);
  assert.deepEqual(node.events, start.events);
  await generateInteractiveNodeMedia({ ...ctx, request: { ...request, useCastReferences: false } });
  assert.equal(images[1].consistencyImagePaths?.length ?? 0, 0);
  await assert.rejects(generateInteractiveNodeMedia({ ...ctx, request: { ...request, nodeId: 'missing' } }), { status: 404 });
  assert.equal(images.length, 2);
});

test('video uses a keyframe first, real clip timing and a separate poster outside the image library', async t => {
  const ctx = await setup(t);
  await ctx.clip();
  const { start, store, projectId, videos, rootDir } = ctx;
  const frame = await generateInteractiveNodeMedia({ ...ctx, request: { nodeId: start.id, target: 'image' } });
  const video = await generateInteractiveNodeMedia({ ...ctx, story: frame.story,
    request: { nodeId: start.id, target: 'video', generateAudio: false, inheritParentLastFrame: true } });
  assert.equal(videos[0].image, await store.resolveAssetAbsolutePath(projectId, frame.assetPath));
  assert.equal(videos[0].mode, 'image-to-video');
  assert.equal(videos[0].duration, 7);
  assert.equal(videos[0].generateAudio, false);
  assert.equal(video.usedParentLastFrame, false);
  const node = video.story.nodes[1];
  assert.equal(node.media.durationMs, 1000);
  assert.equal(node.media.previousMedia?.assetPath, frame.assetPath);
  assert.equal(node.events[0].triggerAtMs, 500);
  assert.equal(node.events[0].endAtMs, 1000);
  assert.equal(node.choiceTrigger?.triggerAtMs, 500);
  assert.equal(video.report.outOfBoundsEvents.length, 1);
  assert.ok(video.posterPath?.startsWith('assets/interactive/'));
  assert.equal((await readFile(path.join(rootDir, video.posterPath!))).readUInt16BE(), 0xffd8);
  assert.equal((await store.listProjectAssets(projectId, { kind: 'image' })).length, 1);
});

test('batch generates parent first, inherits its white final scene, persists each node and skips completed videos', async t => {
  const ctx = await setup(t);
  await ctx.clip();
  const { start, child, videos } = ctx;
  const versions: InteractiveStoryDocument[] = [];
  const request = { target: 'video', inheritParentLastFrame: true, onlyMissing: true } as const;
  const batch = await batchGenerateStoryMedia({ ...ctx, request, onNodePersisted: async story => { versions.push(story); } });
  assert.deepEqual(batch.failedNodes, []);
  assert.deepEqual(batch.generatedNodeIds, [start.id, child.id]);
  assert.equal(batch.totalEstimatedCostUsd, 0.5);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].nodes[0].media.kind, 'placeholder');
  assert.equal(versions[1].nodes[0].generation?.usedParentLastFrame, true);
  assert.equal(videos[0].mode, 'text-to-video');
  assert.equal(videos[1].mode, 'image-to-video');
  assert.ok(Buffer.isBuffer(videos[1].image));
  const { ffmpeg } = await resolveMediaBinaries();
  assert.ok(ffmpeg);
  const frame = path.join(ctx.rootDir, 'frame.jpg');
  await writeFile(frame, videos[1].image);
  const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', frame, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
  assert.ok(stdout[0] > 230);
  const again = await batchGenerateStoryMedia({ ...ctx, story: batch.story, request });
  assert.deepEqual(again.skippedNodeIds, [start.id, child.id]);
  assert.equal(videos.length, 2);
});

test('batch keeps partial progress, continues after isolated failures and stops on credentials or HTTP errors', async t => {
  const ctx = await setup(t);
  const request = { target: 'image' } as const;
  const { providers, start, child } = ctx;
  let calls = 0;
  providers.generateImage = async () => ++calls === 1 ? { ...result(), outputs: [] } : result();
  const partial = await batchGenerateStoryMedia({ ...ctx, request });
  assert.deepEqual(partial.generatedNodeIds, [child.id]);
  assert.equal(partial.failedNodes[0].nodeId, start.id);
  for (const error of [new MissingProviderCredentialsError('missing'), new Error('submit HTTP 401')]) {
    calls = 0;
    providers.generateImage = async () => { calls++; throw error; };
    const failed = await batchGenerateStoryMedia({ ...ctx, request });
    assert.equal(failed.failedNodes.length, 1);
    assert.equal(calls, 1);
  }
});

test('canvas linking is idempotent and sync ignores inputs, then prefers active video over image output', async t => {
  const ctx = await setup(t);
  const { start, store, projectId, canvas } = ctx;
  const request = { nodeId: start.id };
  const image = await generateInteractiveNodeMedia({ ...ctx, request: { ...request, target: 'image' } });
  const linked = await linkStoryNodeToCanvas({ ...ctx, story: image.story, request });
  assert.equal(linked.created, true);
  const opts = { ...ctx, story: linked.story, request };
  assert.equal((await linkStoryNodeToCanvas(opts)).created, false);
  const nodes = (await store.getCanvas(projectId, canvas.id)).nodes;
  assert.equal(nodes.filter(node => node.id === linked.canvasNodeId).length, 1);
  assert.equal(nodes.find(node => node.id === linked.canvasNodeId)?.data.inputAssets?.[0].relativePath, image.assetPath);
  assert.equal((await syncStoryNodeFromCanvas(opts)).reason, 'no_output_yet');
  const video = await store.saveAssetBuffer(projectId, { filename: 'take.mp4', buffer: await ctx.clip() });
  const still = await store.saveAssetBuffer(projectId, { filename: 'still.png', buffer: png });
  await store.updateNode(projectId, canvas.id, linked.canvasNodeId, { data: {
    outputAssets: [still], activeTakeIndex: 0,
    takeHistory: [{ id: 'take', createdAt: video.createdAt, prompt: 'rain', outputAssets: [video], modelId: 'film' }],
  } });
  const synced = await syncStoryNodeFromCanvas(opts);
  assert.equal(synced.synced, true);
  const node = synced.story.nodes[1];
  assert.equal(node.media.assetPath, video.relativePath);
  assert.equal(node.media.durationMs, 1000);
  assert.equal(node.media.sourceCanvasNodeId, linked.canvasNodeId);
  assert.equal(node.generation?.stage, 'video');
  assert.deepEqual(node.choices, start.choices);
});

test('an explicit parent supplies a local still, and a missing parent fails before dispatch', async t => {
  const ctx = await setup(t);
  const { start, child, images, projectId, store } = ctx;
  const parent = await generateInteractiveNodeMedia({ ...ctx, request: { nodeId: start.id, target: 'image' } });
  const request = { nodeId: child.id, target: 'image', inheritParentLastFrame: true, parentNodeId: start.id } as const;
  const next = await generateInteractiveNodeMedia({ ...ctx, story: parent.story, request });
  assert.equal(next.parentNodeId, start.id);
  assert.equal(next.usedParentLastFrame, true);
  assert.deepEqual(images[1].referenceImages, [await store.resolveAssetAbsolutePath(projectId, parent.assetPath)]);
  await assert.rejects(generateInteractiveNodeMedia({ ...ctx, request: { ...request, parentNodeId: 'absent' } }), { status: 404 });
  assert.equal(images.length, 2);
});

test('failed persistence stops dispatch and a filtered batch leaves other nodes alone', async t => {
  const ctx = await setup(t);
  const request = { target: 'image' } as const;
  await assert.rejects(batchGenerateStoryMedia({ ...ctx, request,
    onNodePersisted: async () => { throw new Error('disk full'); },
  }), /disk full/);
  assert.equal(ctx.images.length, 1);
  const batch = await batchGenerateStoryMedia({ ...ctx, request: { ...request, nodeIds: [ctx.child.id] } });
  assert.deepEqual(batch.generatedNodeIds, [ctx.child.id]);
  assert.equal(batch.story.nodes[1].media.kind, 'placeholder');
  const again = await batchGenerateStoryMedia({ ...ctx, story: batch.story, request });
  assert.deepEqual(again.skippedNodeIds, [ctx.child.id]);
  assert.deepEqual(again.generatedNodeIds, [ctx.start.id]);
});

test('canvas sync rejects broken links and ignores foreign outputs even if their path exists locally', async t => {
  const ctx = await setup(t);
  const { store, projectId, canvas, start } = ctx;
  const request = { nodeId: start.id };
  await assert.rejects(syncStoryNodeFromCanvas({ ...ctx, request }), { status: 400 });
  start.media.sourceCanvasNodeId = 'removed';
  await assert.rejects(syncStoryNodeFromCanvas({ ...ctx, request }), { status: 404 });
  const link = await linkStoryNodeToCanvas({ ...ctx, request });
  const opts = { ...ctx, request, story: link.story };
  const still = await store.saveAssetBuffer(projectId, { filename: 'scene.png', buffer: png });
  await store.updateNode(projectId, canvas.id, link.canvasNodeId, { data: {
    outputAssets: [{ ...still, sourceProjectId: 'other' }],
  } });
  assert.equal((await syncStoryNodeFromCanvas(opts)).reason, 'no_output_yet');
  await store.updateNode(projectId, canvas.id, link.canvasNodeId, { data: { outputAssets: [still] } });
  assert.equal((await syncStoryNodeFromCanvas(opts)).story.nodes[1].media.assetPath, still.relativePath);
});

test('service merge preserves concurrent edits and earlier node updates during batch generation (P0 #1 & P1 #2)', async t => {
  const ctx = await setup(t);
  const { store, projectId, story, start, child } = ctx;
  start.visualPrompt = '原始提示词';
  let callIndex = 0;
  const service = new InteractiveStoryService(store, {
    async generateImage() {
      callIndex++;
      if (callIndex === 1) {
        // Simulate concurrent user edit on start node while generating node 1
        const disk = (await service.getStory(projectId, story.id)).story;
        const target = disk.nodes.find(n => n.id === start.id)!;
        target.visualPrompt = '并发新提示词';
        target.media.audioPath = 'assets/audio/voice.mp3';
        await service.saveStory(projectId, disk);
      } else if (callIndex === 2) {
        // Simulate concurrent update on start node while batch is generating node 2
        const disk = (await service.getStory(projectId, story.id)).story;
        const target = disk.nodes.find(n => n.id === start.id)!;
        target.title = '节点1并发新标题';
        await service.saveStory(projectId, disk);
      }
      return result();
    },
    async generateVideo() { return result(); },
  });
  await service.saveStory(projectId, story);
  const batch = await service.batchGenerateMedia(projectId, story.id, { target: 'image', onlyMissing: true });
  assert.deepEqual(batch.generatedNodeIds, [start.id, child.id]);
  const finalStory = (await service.getStory(projectId, story.id)).story;
  const finalStart = finalStory.nodes.find(n => n.id === start.id)!;
  const finalChild = finalStory.nodes.find(n => n.id === child.id)!;
  assert.equal(finalStart.visualPrompt, '并发新提示词');
  assert.equal(finalStart.media.audioPath, 'assets/audio/voice.mp3');
  assert.equal(finalStart.title, '节点1并发新标题');
  assert.equal(finalStart.generation?.stage, 'storyboard');
  assert.equal(finalChild.generation?.stage, 'storyboard');
});

test('corrupt provider buffers are rejected before saving, and stale sourceCanvasId falls back to active canvas (P1 #3 & P1 #5)', async t => {
  const ctx = await setup(t);
  const { store, projectId, story, start, canvas } = ctx;
  const beforeCount = (await store.listProjectAssets(projectId)).length;
  await assert.rejects(generateInteractiveNodeMedia({
    ...ctx,
    providers: {
      async generateImage() { return result(Buffer.from('<html>502 Bad Gateway</html>'), 'image/png'); },
      async generateVideo() { return result(Buffer.from('not-a-video'), 'video/mp4'); },
    },
    request: { nodeId: start.id, target: 'image' },
  }));
  assert.equal((await store.listProjectAssets(projectId)).length, beforeCount);

  story.sourceCanvasId = 'deleted-canvas-id';
  const linked = await linkStoryNodeToCanvas({ ...ctx, story, request: { nodeId: start.id } });
  assert.equal(linked.created, true);
  assert.equal(linked.canvasId, canvas.id);
  assert.equal(linked.story.sourceCanvasId, canvas.id);
});

test('routes forward sanitized provider 400 and 401 errors clearly (P1 #7)', async t => {
  const ctx = await setup(t);
  const { store, projectId, story, start } = ctx;
  const app = new Hono();
  const service = registerInteractiveRoutes(app, {
    store,
    providers: {
      async generateImage() {
        throw Object.assign(new Error('Model does not support 8s duration.'), { status: 400 });
      },
      async generateVideo() {
        throw Object.assign(new Error('Unauthorized: Bearer sk-secret-12345 at /Users/alice/private/key.txt'), { status: 401 });
      },
    },
  });
  await service.saveStory(projectId, story);

  const res400 = await app.request(`/api/projects/${projectId}/interactive/${story.id}/generate-node`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId: start.id, target: 'image' }),
  });
  assert.equal(res400.status, 400);
  const body400 = await res400.json() as { error: string };
  assert.match(body400.error, /8s duration/);

  const res401 = await app.request(`/api/projects/${projectId}/interactive/${story.id}/generate-node`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId: start.id, target: 'video' }),
  });
  assert.equal(res401.status, 401);
  const body401 = await res401.json() as { error: string };
  assert.ok(!body401.error.includes('sk-secret-12345'));
  assert.ok(!body401.error.includes('/Users/alice'));
});
