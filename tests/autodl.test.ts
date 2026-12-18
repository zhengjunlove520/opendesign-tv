import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { generateAutoDLVideo, checkAutoDLReferences } from '../server/providers/autodl.ts';
import { makeValidJpeg, VALID_MP4_BUFFER, VALID_PNG_BUFFER, VALID_WAV_BUFFER } from './fixtures/media.ts';
import { createServer } from './fixtures/server.ts';
import { canvasPortMode, getNodeInputPorts } from '../shared/canvas-ports.ts';
import { validateCanvasNodeInputs } from '../shared/node-validation.ts';
import type { CanvasNode } from '../shared/types.ts';
import { ProviderService, createWorkflowProviderAdapter } from '../server/providers/store.ts';

const model = 'autodl:minimax_h3_zm_u24';
const root = 'https://www.autodl.art/api/v1/comfyui/comfyui_workflow';
const endpoint = root + '/minimax_h3_zm_u24';
const image = 'https://assets.example.org/first.png';
const audio = 'https://assets.example.org/ref.mp3';
const legacy = { id: 'autodl', kind: 'local-video', name: 'autodl', baseUrl: endpoint, enabled: true, apiKey: 'test-secret' };

async function fixture(t: TestContext, provider = legacy) {
  const dir = await mkdtemp(path.join(tmpdir(), 'opentv-autodl-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ providers: [provider] }));
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request'); });
  return new ProviderService(config);
}

test('AutoDL migrates only the exact legacy target and tests the configuration offline', async t => {
  const service = await fixture(t);
  const provider = (await service.listProviders()).find(p => p.id === 'autodl')!;
  assert.equal(provider.kind, 'autodl');
  assert.equal(provider.hasApiKey, true);
  assert.equal(provider.apiKey, undefined);
  const result = await service.testProvider('autodl');
  assert.ok(result.ok);
  assert.match(result.message, /untested/i);
  assert.equal(result.models?.[0].id, model);
  assert.equal((await service.listModels({ providerId: 'autodl', modality: 'video' }))[0]?.id, model);
  assert.equal((await service.listModels({ providerId: 'autodl', modality: 'image' })).length, 0);
  await service.upsertProvider({ id: 'autodl', enabled: false, expectedKind: 'autodl', expectedBaseUrl: endpoint });
  await assert.rejects(service.resolveModel(model, 'video'));
  const other = await fixture(t, { ...legacy, baseUrl: 'http://127.0.0.1:8188' });
  assert.equal((await other.listProviders()).find(p => p.id === 'autodl')?.kind, 'local-video');
});

test('AutoDL dispatches once with raw auth, polls and downloads without credentials', async t => {
  const service = await fixture(t);
  const trace: string[] = [];
  const video = 'https://output.example.org/clip.mp4?signature=temporary';
  const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    trace.push(String(url));
    const auth = new Headers(init.headers).get('Authorization');
    if (String(url) === video) {
      assert.equal(auth, null);
      return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    }
    assert.equal(auth, legacy.apiKey);
    if (init.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), {
        prompt: 'test', duration: 5, resolution: '768p竖', seed: 0,
        ref_image_0: image, ref_image_1: image + '?n=2', ref_audio_0: audio, ref_audio_1: audio + '?n=2',
      });
      return Response.json({ code: 'Success', data: { status: 'QUEUED', task_id: 'job-1' } });
    }
    return Response.json({ code: 'Success', data: { status: 'completed', results: [{ type: 'video', url: video }] } });
  });
  const result = await createWorkflowProviderAdapter(service).generateVideo({
    model, providerId: 'autodl', mode: 'reference-to-video', prompt: 'test', seed: 0,
    referenceImagePaths: [image, image + '?n=2'], referenceAudioPaths: [audio, audio + '?n=2'],
    beforeDispatch: async () => { trace.push('dispatch'); },
  });
  assert.deepEqual(trace, ['dispatch', endpoint, root + '/result/job-1', video]);
  assert.deepEqual(result.outputs[0].buffer, mp4);
  assert.equal(result.providerId, 'autodl');
});

test('AutoDL refuses invalid or conflicting inputs before billing', async t => {
  const service = await fixture(t);
  const req = { prompt: 'test', model, referenceImages: [image] };
  let dispatched = false;
  for (const patch of [
    { duration: 16 }, { resolution: '1080p' }, { aspectRatio: '4:3' },
    { referenceImages: [] }, { referenceImages: Array(10).fill(image) },
    { referenceAudios: Array(4).fill(audio) }, { lastImage: image },
    { providerId: 'atlascloud' }, { mode: 'text-to-video' },
  ]) {
    await assert.rejects(service.generateVideo({ ...req, ...patch, beforeDispatch: async () => { dispatched = true; } }));
  }
  assert.equal(dispatched, false);
  await assert.rejects(service.upsertProvider({ id: 'autodl', apiKey: 'x', baseUrl: 'https://autodl.art.example.org' }));
});

test('AutoDL canvas accepts reference links, submits the workflow and saves a local video', async t => {
  const service = await fixture(t);
  const dir = path.dirname(service.configPath);
  const handle = await createServer({ projectsDir: path.join(dir, 'projects'), configPath: service.configPath,
    templatesPath: path.join(dir, 'templates.json'), enableWatcher: false });
  t.after(() => handle.close());
  const { project, canvas } = await handle.store.createProject({ name: 'AutoDL offline' });
  const node: CanvasNode = {
    id: 'shot', type: 'video', position: { x: 0, y: 0 },
    data: { label: 'Shot', nodeType: 'video', status: 'idle', model, providerId: 'autodl',
      mode: 'reference-to-video', prompt: 'A kite', aspectRatio: '1:1', resolution: '480p', durationSec: 3,
      autoDLImageUrls: image, autoDLAudioUrls: audio },
  };
  const ports = getNodeInputPorts('video', canvasPortMode(node));
  assert.ok(ports.some(port => port.channel === 'audio' && port.multiple));
  assert.equal(validateCanvasNodeInputs(canvas, node), null);
  assert.ok(validateCanvasNodeInputs(canvas, { ...node, data: { ...node.data, autoDLImageUrls: '' } }));
  const uri = '/api/projects/' + project.id + '/canvases/' + canvas.id + '/nodes/shot/run?wait=1';
  const run = () => handle.app.request(uri, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await handle.store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  let submitted: Record<string, unknown> | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url) === endpoint) {
      submitted = JSON.parse(String(init.body));
      return Response.json({ code: 'Success', data: { task_id: 't1' } });
    }
    if (String(url) === root + '/result/t1') return Response.json({ code: 'Success',
      data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://output.example.org/result.mp4' }] } });
    if (String(url) === 'https://output.example.org/result.mp4') {
      return new Response(Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'));
    }
    throw new Error('Unexpected network request');
  });
  const response = await run();
  assert.equal(response.status, 200, (await response.text()).slice(0, 450));
  assert.equal(submitted?.resolution, '480p(1:1)');
  assert.equal(submitted?.ref_audio_0, audio);
  assert.equal(submitted?.ref_image_0, image);
  const saved = await handle.store.getCanvas(project.id, canvas.id);
  assert.equal(saved.nodes[0].data.outputAssets?.[0].kind, 'video');
  assert.equal(saved.nodes[0].data.takeHistory?.[0].providerId, 'autodl');
});

test('AutoDL never retries a failed paid submission and keeps server response secrets private', async t => {
  const service = await fixture(t);
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    posts++;
    return new Response('sensitive failure', { status: 401 });
  });
  await assert.rejects(service.generateVideo({ model, prompt: 'test', referenceImages: [image] }), (error: Error) => {
    assert.match(error.message, /401/);
    assert.doesNotMatch(error.message, /sensitive|test-secret/);
    return true;
  });
  assert.equal(posts, 1);
});

function withoutUploader(t: TestContext) {
  const keys = ['AUTODL_MEDIA_UPLOAD_URL', 'AUTODL_MEDIA_UPLOAD_TOKEN', 'AUTODL_MEDIA_UPLOAD_PRESET'];
  for (const key of keys) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    delete process.env[key];
  }
}

test('AutoDL embeds project assets and connected images directly, matching the H3 picture order', async t => {
  const service = await fixture(t);
  withoutUploader(t);
  const dir = path.dirname(service.configPath);
  const handle = await createServer({ projectsDir: path.join(dir, 'projects'), configPath: service.configPath,
    templatesPath: path.join(dir, 'templates.json'), enableWatcher: false });
  t.after(() => handle.close());
  const { project, canvas } = await handle.store.createProject({ name: 'Local references' });
  const asset = (filename: string, buffer: Buffer) => handle.store.saveAssetBuffer(project.id, { filename, buffer });
  const png = await asset('puppy.png', VALID_PNG_BUFFER);
  const jpg = await asset('street.jpg', makeValidJpeg());
  const wav = await asset('voice.wav', VALID_WAV_BUFFER);
  const inputs: CanvasNode[] = [
    { id: 'scene', type: 'image', position: { x: 0, y: 0 },
      data: { nodeType: 'image', label: '背景', status: 'completed', outputAssets: [jpg] } },
    { id: 'shot', type: 'video', position: { x: 400, y: 0 },
      data: { nodeType: 'video', label: 'Shot', status: 'idle', mode: 'reference-to-video',
        prompt: '@[' + png.name + '] 在 @[背景] 里滑滑板', model, providerId: 'autodl',
        inputAssets: [png, wav], resolution: '480p', aspectRatio: '9:16', durationSec: 5 } },
  ];
  await handle.store.updateCanvas(project.id, canvas.id, { nodes: inputs,
    edges: [{ id: 'ref', source: 'scene', target: 'shot', targetHandle: 'ref_image' }] });
  let submitted: Record<string, unknown> | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url) === endpoint) {
      submitted = JSON.parse(String(init.body));
      return Response.json({ code: 'Success', data: { task_id: 'direct' } });
    }
    if (String(url) === root + '/result/direct') return Response.json({ code: 'Success',
      data: { status: 'SUCCESS', results: [{ type: 'video', url: 'https://output.example.org/test.mp4' }] } });
    if (String(url) === 'https://output.example.org/test.mp4') return new Response(VALID_MP4_BUFFER);
    throw new Error('Unexpected network request');
  });
  const uri = '/api/projects/' + project.id + '/canvases/' + canvas.id + '/nodes/shot/run?wait=1';
  const response = await handle.app.request(uri, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 200, (await response.text()).slice(0, 350));
  assert.equal(submitted?.ref_image_0, 'data:image/jpeg;base64,' + makeValidJpeg().toString('base64'));
  assert.equal(submitted?.ref_image_1, 'data:image/png;base64,' + VALID_PNG_BUFFER.toString('base64'));
  assert.equal(submitted?.ref_audio_0, 'data:audio/wav;base64,' + VALID_WAV_BUFFER.toString('base64'));
  assert.match(String(submitted?.prompt), /<Picture 2> 在 <Picture 1> 里滑滑板/);
  const saved = await handle.store.getCanvas(project.id, canvas.id);
  assert.doesNotMatch(JSON.stringify(saved), /;base64,/);
  assert.equal(saved.nodes.find(n => n.id === 'shot')?.data.outputAssets?.[0].kind, 'video');
});

test('AutoDL rejects oversized and unsupported inline references before submitting', async t => {
  withoutUploader(t);
  const provider = { ...legacy, kind: 'autodl' as const };
  const req = { prompt: 'test', referenceImages: [VALID_PNG_BUFFER] };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('Unexpected network request'); });
  await assert.rejects(generateAutoDLVideo({ ...req, referenceAudios: [Buffer.alloc(50 * 1024 * 1024)] }, provider), /50 MB/);
  await assert.rejects(generateAutoDLVideo({ ...req, referenceAudios: [VALID_PNG_BUFFER] }, provider), /MP3/);
  assert.equal(calls, 0);
});

test('AutoDL preserves explicitly configured upload services and isolates credentials', async t => {
  withoutUploader(t);
  const provider = { ...legacy, kind: 'autodl' as const };
  const req = { prompt: 'test', referenceImages: [Buffer.from('mock image')], referenceAudios: [Buffer.from('mock audio')] };
  assert.throws(() => checkAutoDLReferences([path.resolve('package.json')], false), /HTTPS/);
  assert.throws(() => checkAutoDLReferences(['https://127.0.0.1/private'], false), /HTTPS/);
  const uploader = 'https://uploads.example.org/media';
  process.env.AUTODL_MEDIA_UPLOAD_URL = uploader;
  process.env.AUTODL_MEDIA_UPLOAD_TOKEN = 'upload-only';
  process.env.AUTODL_MEDIA_UPLOAD_PRESET = 'test-preset';
  const files: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const authorization = new Headers(init.headers).get('Authorization');
    if (url === uploader) {
      assert.equal(authorization, 'Bearer upload-only');
      assert.equal(init.redirect, 'error');
      const form = init.body as FormData;
      assert.equal(form.get('upload_preset'), 'test-preset');
      const file = form.get('file') as File;
      files.push(file.name);
      return Response.json({ secure_url: file.type === 'image/png' ? image : audio });
    }
    assert.equal(authorization, legacy.apiKey);
    if (url === endpoint) {
      const payload = JSON.parse(String(init.body));
      assert.equal(payload.ref_image_0, image);
      assert.equal(payload.ref_audio_0, audio);
      return Response.json({ code: 'Success', data: { task_id: 'job2' } });
    }
    assert.equal(url, root + '/result/job2');
    return Response.json({ code: 'Success', data: { status: 'FAILED' } });
  });
  await assert.rejects(generateAutoDLVideo(req, provider), /job2/);
  assert.deepEqual(files, ['reference.png', 'reference.mp3']);
});

test('AutoDL aborts polling without submitting again', async t => {
  const service = await fixture(t);
  const controller = new AbortController();
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ code: 'Success', data: { task_id: 'job3', status: 'RUNNING' } });
  });
  await assert.rejects(service.generateVideo({ model, prompt: 'test', referenceImages: [image],
    signal: controller.signal, onProgress: () => controller.abort() }), { name: 'AbortError' });
  assert.deepEqual(calls, [endpoint, root + '/result/job3']);
});

test('AutoDL is configurable on a fresh install, preserves its route and reconciles canvas defaults', async t => {
  const service = await fixture(t, { ...legacy, id: 'another', baseUrl: 'http://localhost:8188' });
  await service.upsertProvider({ id: 'autodl', apiKey: 'sample', enabled: true });
  const binding = await service.resolveNodeModelBinding({
    nodeType: 'video', model, mode: 'reference-to-video', resolution: '720p', durationSec: 5,
  });
  assert.equal(binding.providerId, 'autodl');
  assert.equal(binding.reconciledParams?.resolution, '768p');
  assert.equal((await service.resolveModel(model, 'video')).provider.baseUrl, endpoint.replace('www.', ''));
  await assert.rejects(service.resolveModel(model, 'image'));
  await assert.rejects(service.resolveModel('other-model', 'video', 'autodl'));
});
