import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { parse } from 'yaml';
import { REPO_ROOT } from '../server/paths.ts';
import type { RemakeSession } from '../shared/remake-types.ts';
import { eventBus } from '../server/events.ts';
import { detectRemakeShots, probeMedia, resolveMediaBinaries, stitchRemakeClips, videoEncoderArgs } from '../server/media/ffmpeg.ts';
import { exportProjectZip, importProjectZip } from '../server/projects/archive.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { pickClosestDuration } from '../shared/model-capabilities.ts';
import type { ImageGenerationRequest, ProviderService } from '../server/providers/store.ts';
import { OpenTvTracker } from '../server/tracking.ts';
import { registerRemakeRoutes } from '../server/remake/routes.ts';
import { downloadVideo, MAX_UPLOAD_BYTES, resolvePublicUrl } from '../server/remake/url-ingest.ts';
import { cyberChangan, neonRain } from '../web/src/data/standaloneExamplePreviews.ts';

const exec = promisify(execFile);
const dir = await mkdtemp(path.join(os.tmpdir(), 'remake-tests-'));
let ffmpeg: string;
let image: Buffer;
let video: Buffer;
let speech: Buffer;
before(async () => {
  ffmpeg = (await resolveMediaBinaries()).ffmpeg!;
  const encoder = await videoEncoderArgs(ffmpeg, 128, 96, 24);
  await exec(ffmpeg, [
    '-f', 'lavfi', '-i', 'color=c=blue:s=128x96:r=24:d=15',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=15',
    ...encoder, '-c:a', 'aac', path.join(dir, 'video.mp4'),
  ]);
  await exec(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', path.join(dir, 'voice.wav')]);
  await exec(ffmpeg, ['-f', 'lavfi', '-i', 'color=c=red:s=128x96', '-frames:v', '1', path.join(dir, 'ref.png')]);
  [image, video, speech] = await Promise.all(['ref.png', 'video.mp4', 'voice.wav'].map(f => readFile(path.join(dir, f))));
});
after(async () => { await rm(dir, { recursive: true, force: true }); });

const media = (buffer: Buffer, mimeType: string) => ({
  outputs: [{ buffer, mimeType }], modelId: 'test', providerId: 'mock', estimatedCostUsd: 0,
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(dir, 'projects-'));
  const store = new ProjectStore(root);
  const app = new Hono();
  const images: ImageGenerationRequest[] = [];
  const audio: string[] = [];
  let videos = 0;
  const models = ['image', 'video', 'audio'];
  const provider = {
    listModels: async ({ modality }: { modality: string }) => models.includes(modality) ? [{ id: 'test-' + modality, modality }] : [],
    generateImage: async (req: ImageGenerationRequest) => { images.push(req); return media(image, 'image/png'); },
    generateVideo: async () => { videos++; return media(video, 'video/mp4'); },
    generateAudio: async ({ prompt }: { prompt: string }) => { audio.push(prompt); return media(speech, 'audio/wav'); },
    generateText: async () => ({ content: '{"shots":[]}', estimatedCostUsd: 0 }),
  };
  const tracker = new OpenTvTracker({ spmA: null });
  const capture = t.mock.method(tracker, 'capture');
  const finished = () => capture.mock.calls.filter(c => c.arguments[0] === 'generation_finished').map(c => c.arguments[1]!);
  const service = registerRemakeRoutes(app, { store, tracker, providers: provider as unknown as ProviderService });
  const events: string[] = [];
  const unsubscribe = eventBus.subscribe(e => {
    if (e.type === 'job:progress') events.push(JSON.stringify(e.payload));
  });
  t.after(unsubscribe);
  async function request(route: string, body?: unknown, status = 200, method = body === undefined ? 'GET' : 'POST') {
    const response = await app.request('/api/remake/' + route, {
      method, headers: { host: 'localhost:3000', ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.ok(!text.includes(root));
    return JSON.parse(text);
  }
  async function create(fields: Record<string, string> = {}): Promise<RemakeSession> {
    const form = new FormData();
    form.append('video', new Blob([new Uint8Array(video)]), 'source.mp4');
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const result = await request('sessions', form, 201);
    assert.equal(result.job, null);
    if (result.session.rewriteSource === 'template') assert.match(result.warning, /template/);
    return result.session;
  }
  async function wait(id: string, status: string) {
    let session: RemakeSession;
    const deadline = Date.now() + 20000;
    do {
      await delay(20);
      session = await service.getSession(id);
      if (session.job?.status === status) return session;
      if (['completed', 'error', 'cancelled'].includes(session.job?.status || '')) break;
    } while (Date.now() < deadline);
    throw new Error(`Expected ${status}, got ${JSON.stringify(session.job)}`);
  }
  return { app, service, finished, request, create, wait, store, root, provider, models, images, audio, events, videos: () => videos };
}

test('URL validation rejects private, mixed DNS, mapped, link-local and non-HTTP destinations', async () => {
  for (const host of ['localhost.', '127.1', '127.54.22.1', '0x7f000001', '10.4.5.6', '172.31.2.3',
    '192.168.1.4', '169.254.169.254', '0.0.0.0', '[::]', '[::1]', '[::ffff:127.0.0.1]', '[fe80::1]', '[fc00::2]']) {
    await assert.rejects(resolvePublicUrl(`http://${host}/video.mp4`), /public HTTP/);
  }
  for (const url of ['ftp://example.com', 'file:///etc/passwd', 'https://localhost@8.8.8.8']) {
    await assert.rejects(resolvePublicUrl(url), /public HTTP/);
  }
  const mixed = async () => [{ address: '8.8.8.8', family: 4 }, { address: '192.168.0.1', family: 4 }];
  await assert.rejects(resolvePublicUrl('https://test.example/', mixed as unknown as typeof import('node:dns/promises').lookup));
  assert.equal((await resolvePublicUrl('https://8.8.8.8')).address, '8.8.8.8');
});

test('strict routes reject legacy paths, oversized bodies, disguised playlists and invalid uploads', async t => {
  const f = await fixture(t);
  for (const field of ['videoPath', 'actorPhotoPath']) {
    await f.request('sessions', { sampleId: 'sample-neon-rain', [field]: '/secret' }, 400);
    const form = new FormData();
    form.set(field, '/secret');
    await f.request('sessions/proj-fake/swap-actor', form, 400);
  }
  const response = await f.app.request('/api/remake/sessions', {
    method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': String(MAX_UPLOAD_BYTES + 1) }, body: '{}',
  });
  assert.equal(response.status, 413);
  for (const name of ['bad.mp4', 'bad.exe']) {
    const form = new FormData();
    form.append('video', new Blob(['#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1/test\n']), name);
    await f.request('sessions', form, 422);
  }
  const { capabilities } = await f.request('capabilities');
  assert.equal(capabilities.maxDurationSec, 300);
  assert.equal(capabilities.maxShots, 60);
  assert.equal(capabilities.ttsAvailable, true);
  assert.equal(capabilities.textRewriteAvailable, false);
  assert.equal((await f.store.listProjects()).length, 0);
});

test('180 second low-cut input keeps the whole timeline within 30 shots', async () => {
  const file = path.join(dir, 'long.mp4');
  await exec(ffmpeg, ['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=2:d=181',
    ...await videoEncoderArgs(ffmpeg, 64, 64, 2), file]);
  const detected = await detectRemakeShots(file);
  assert.equal(detected.durationSec, 180);
  assert.equal(detected.shots.length, 30);
  assert.equal(detected.shots.at(-1)?.endSec, 180);
  assert.ok(detected.shots.every(s => s.durationSec >= 1.2));
});

test('prompt locks one portrait, library copies it and portable canvas references match the asset index', async t => {
  const f = await fixture(t);
  const s = await f.create({ actorPrompt: 'An actor in a blue jacket', startSec: '1', endSec: '4' });
  assert.ok(Math.abs(s.durationSec - 3) < 0.1);
  assert.equal(f.images.length, 1);
  assert.match(f.images[0].prompt, /front-facing/);
  assert.equal(s.cast[0].source, 'generated');
  const id = s.cast[0].libraryItemId!;
  const list = await f.request('library?kind=character&q=jacket');
  assert.ok(list.items.some((item: { id: string }) => item.id === id));
  const imageResponse = await f.app.request(`/api/remake/library/${id}/image`);
  assert.equal(imageResponse.status, 200);
  assert.ok((await imageResponse.arrayBuffer()).byteLength);
  const second = await f.create({ libraryItemId: id, endSec: '2' });
  assert.equal(f.images.length, 1);
  assert.ok(second.actorPhotoUrl?.includes(second.projectId));
  const project = await f.store.getProject(second.projectId);
  const canvas = await f.store.getCanvas(second.projectId, second.canvasId);
  const raw = JSON.stringify(canvas);
  assert.ok(!raw.includes('/api/') && !raw.includes(f.root));
  const index = JSON.parse(await readFile(path.join(project.rootDir, 'assets-index.json'), 'utf8'));
  for (const node of canvas.nodes) {
    for (const ref of [...node.data.outputAssets ?? [], ...node.data.inputAssets ?? []]) {
      assert.match(ref.relativePath, /^assets\//);
      assert.ok(!ref.url || ref.url === ref.relativePath);
      assert.equal(ref.id, index[ref.relativePath].id);
    }
  }
  const state = JSON.parse(await readFile(path.join(project.rootDir, 'sessions/remake/remake.json'), 'utf8'));
  assert.equal(state.schemaVersion, 2);
  assert.equal(index[state.actorPhotoUrl].role, 'character');
  const managed = path.join(f.root, '.remake-library', id + '.png');
  await rm(managed);
  await symlink(path.join(dir, 'ref.png'), managed);
  await f.request(`library/${id}/image`, undefined, 404);
  assert.ok((await readFile(path.join(project.rootDir, state.actorPhotoUrl))).length);
});

test('Remake telemetry totals every pass and times saving the generated keyframe', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  const project = await f.store.getProject(projectId);
  const file = path.join(project.rootDir, 'sessions/remake/remake.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  record.cast = [{ id: 'actor', photoUrl: record.shots[0].origFrameUrl }];
  record.roles = Array.from({ length: 5 }, (_, i) => ({
    id: 'role' + i, label: 'role' + i, cropUrl: record.shots[0].origFrameUrl, shotIndices: [0], replacementCastId: 'actor', occurrences: [],
  }));
  await writeFile(file, JSON.stringify(record));
  f.provider.generateImage = async () => ({ ...media(image, 'image/png'), estimatedCostUsd: 0.1 });
  await f.request('sessions/' + projectId + '/keyframes', {}, 202);
  await f.wait(projectId, 'completed');
  const events = f.finished();
  assert.equal(events.length, 1);
  assert.equal(events[0].estimated_cost_usd, 0.2);
  assert.ok(Number(events[0].t5_ms) > 0);
});

test('Remake telemetry reports paid invalid keyframes and portraits as failures', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  f.provider.generateImage = async () => ({ ...media(Buffer.alloc(0), 'image/png'), estimatedCostUsd: 0.1 });
  await f.request('sessions/' + projectId + '/keyframes', {}, 202);
  await f.wait(projectId, 'error');
  await assert.rejects(f.service.generateCast({ description: 'A detective', imageModel: 'test-image' }));
  assert.deepEqual(f.finished().map(e => [e.outcome, e.estimated_cost_usd]), [['failure', 0.1], ['failure', 0.1]]);
});

test('failed keyframes and videos remain errors with no fallback or private diagnostics', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  const route = 'sessions/' + projectId;
  const imageOk = f.provider.generateImage;
  const fail = async (): Promise<never> => { throw new Error('secret /Users/private/.token'); };
  f.provider.generateImage = fail;
  await f.request(route + '/render-full', {}, 202);
  let s = await f.wait(projectId, 'error');
  assert.equal(s.shots[0].keyframeStatus, 'error');
  assert.equal(s.shots[0].cloneFrameUrl, null);
  assert.equal(f.videos(), 0);
  assert.ok(!JSON.stringify(s).includes('private'));
  f.provider.generateImage = imageOk;
  f.provider.generateVideo = fail;
  await f.request(route + '/render-full', {}, 202);
  s = await f.wait(projectId, 'error');
  assert.equal(s.shots[0].videoStatus, 'error');
  assert.equal(s.shots[0].cloneVideoUrl, null);
  assert.equal(s.finalVideoUrl, null);
  assert.ok(f.events.every(e => e.includes('remakeJob') && !e.includes('"job":') && !e.includes('private')));
  assert.ok(f.events.length >= 6);
});

test('pause drains work, resume continues and cancel interrupts the job', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  const base = 'sessions/' + projectId;
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  f.provider.generateImage = async () => {
    started.resolve();
    await gate.promise;
    return media(image, 'image/png');
  };
  const { job } = await f.request(base + '/keyframes', {}, 202);
  const control = base + '/jobs/' + job.id;
  await started.promise;
  await f.request(base + '/render-full', {}, 409);
  assert.equal((await f.request(control + '/pause', {})).job.status, 'pausing');
  gate.resolve();
  await f.wait(projectId, 'paused');
  assert.equal((await f.request(control + '/resume', {})).job.status, 'running');
  await f.wait(projectId, 'completed');
  f.provider.generateImage = async req => {
    await delay(30000, undefined, { signal: req.signal });
    return media(image, 'image/png');
  };
  const next = await f.request(base + '/keyframes', { force: true }, 202);
  await f.request(base + '/jobs/' + next.job.id + '/cancel', {});
  const cancelled = await f.wait(projectId, 'cancelled');
  assert.equal(cancelled.shots[0].keyframeStatus, 'idle');
});

test('parallel generation steps down after 429 and preserves every asset index entry', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create();
  let inFlight = 0;
  let peak = 0;
  let throttled = false;
  f.provider.generateImage = async () => {
    peak = Math.max(peak, ++inFlight);
    await delay(50);
    inFlight--;
    if (!throttled) { throttled = true; throw new Error('HTTP 429'); }
    return media(image, 'image/png');
  };
  await f.request('sessions/' + projectId + '/keyframes', {}, 202);
  const s = await f.wait(projectId, 'completed');
  assert.equal(peak, 3);
  assert.equal(s.job?.concurrency, 4);
  assert.equal(s.usage.imageCalls, 3);
  assert.equal((await f.store.listAssets(projectId, { kind: 'image' })).filter(a => a.model === 'test').length, 3);
});

async function audioFrequency(file: string, start: number) {
  const { stdout } = await exec(ffmpeg, ['-loglevel', 'error', '-ss', String(start), '-i', file,
    '-t', '0.5', '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { encoding: 'buffer' });
  assert.ok(stdout.length >= 7900);
  let crossings = 0;
  for (let i = 2; i < stdout.length; i += 2) {
    if (stdout.readInt16LE(i - 2) <= 0 && stdout.readInt16LE(i) > 0) crossings++;
  }
  return crossings * 2;
}

test('rewrite uses a structured template, validates LLM indices and replaces source audio in audition, final and comparison', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '10' });
  const base = 'sessions/' + projectId;
  const premise = { storyPremise: 'The last train disappears.' };
  const rewritten = await f.request(base + '/rewrite-story', premise);
  assert.equal(rewritten.source, 'template');
  assert.match(rewritten.warning, /template/);
  assert.ok(rewritten.session.shots[0].beatSummary.includes(premise.storyPremise));
  f.models.push('text');
  await f.request(base + '/rewrite-story', premise, 502);
  const beats = [1, 0].map(index => ({ index, beatSummary: 'Discovery', dialogue: index ? 'Later' : 'Where are we?',
    visualPrompt: 'Empty platform', cameraMood: 'Slow zoom' }));
  f.provider.generateText = async () => ({ content: JSON.stringify({ shots: beats }), estimatedCostUsd: 0 });
  const story = await f.request(base + '/rewrite-story', premise);
  assert.equal(story.source, 'llm');
  assert.equal(story.warning, undefined);
  assert.equal(story.session.shots[0].dialogue, 'Where are we?');
  await f.request(base + '/shots/1', { dialogue: '' }, 200, 'PATCH');
  await f.request(base + '/audition', { shotIndex: 0 }, 202);
  const audition = await f.wait(projectId, 'completed');
  assert.equal(audition.shots[0].ttsStatus, 'completed');
  assert.ok(audition.shots[0].ttsAudioUrl?.includes('/assets/file?path='));
  const local = (url: string) => f.store.resolveAssetAbsolutePath(projectId, new URL(url, 'http://unit.test').searchParams.get('path')!);
  assert.ok(Math.abs(await audioFrequency(await local(audition.shots[0].cloneVideoUrl!), 0.1) - 880) < 10);
  await f.request(base + '/render-full', {}, 202);
  const final = await f.wait(projectId, 'completed');
  assert.deepEqual(f.audio, ['Where are we?']);
  assert.equal(final.shots[0].ttsAudioUrl, audition.shots[0].ttsAudioUrl);
  for (const url of [final.finalVideoUrl, final.compareVideoUrl]) {
    const file = await local(url!);
    const info = await probeMedia(file);
    assert.ok(Math.abs(info.durationSec - 10) < 0.1);
    assert.ok(Math.abs(await audioFrequency(file, 0.1) - 880) < 10);
    assert.equal(await audioFrequency(file, 5.3), 0);
  }
  assert.equal(final.job?.completedUnits, final.job?.totalUnits);
  assert.equal(final.shots[1].ttsAudioUrl, null);
});

test('original visual reuse requires explicit keepOriginal and rewrite never restores the source soundtrack', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  const base = 'sessions/' + projectId;
  await f.request(base + '/shots/0', { keepOriginal: true }, 200, 'PATCH');
  for (const mode of ['swap_actor', 'rewrite_story']) {
    if (mode === 'rewrite_story') await f.request(base + '/rewrite-story', { storyPremise: 'Silence' });
    await f.request(base + '/render-full', {}, 202);
    const s = await f.wait(projectId, 'completed');
    assert.equal(s.usage.reusedOriginalShots, 1);
    const rel = new URL(s.finalVideoUrl!, 'http://unit.test').searchParams.get('path')!;
    const hz = await audioFrequency(await f.store.resolveAssetAbsolutePath(projectId, rel), 0.1);
    assert.ok(Math.abs(hz - (mode === 'swap_actor' ? 330 : 0)) < 10);
  }
  assert.equal(f.images.length + f.audio.length + f.videos(), 0);
});

test('full rewrite synthesizes uncached dialogue and fails honestly on a speech provider error', async t => {
  const f = await fixture(t);
  const s = await f.create({ endSec: '2', mode: 'rewrite_story', storyPremise: 'A mystery' });
  const base = 'sessions/' + s.projectId;
  const generate = f.provider.generateAudio;
  f.provider.generateAudio = async () => { throw new Error('unavailable'); };
  await f.request(base + '/render-full', {}, 202);
  const failed = await f.wait(s.projectId, 'error');
  assert.equal(failed.shots[0].ttsStatus, 'error');
  assert.equal(failed.finalVideoUrl, null);
  f.provider.generateAudio = generate;
  await f.request(base + '/render-full', {}, 202);
  const finished = await f.wait(s.projectId, 'completed');
  assert.equal(finished.usage.audioCalls, 1);
  assert.deepEqual(f.audio, [s.shots[0].dialogue]);
});

test('a ZIP copy with a new project ID keeps its own assets and editable session', async t => {
  const f = await fixture(t);
  const s = await f.create({ endSec: '2', actorPrompt: 'A stage manager' });
  const { buffer } = await exportProjectZip(f.store, s.projectId);
  const { project } = await importProjectZip(f.store, buffer);
  assert.notEqual(project.id, s.projectId);
  const { session, shot } = await f.request(`sessions/${project.id}/shots/0`, { visualPrompt: 'Late dusk' }, 200, 'PATCH');
  assert.equal(shot.visualPrompt, 'Late dusk');
  assert.equal(session.projectId, project.id);
  assert.ok(session.actorPhotoUrl.includes(project.id));
  assert.equal((await f.request('sessions/' + s.projectId)).session.shots[0].visualPrompt, '');
  await f.request(`sessions/${project.id}/keyframes`, {}, 202);
  const completed = await f.wait(project.id, 'completed');
  assert.equal(completed.shots[0].keyframeStatus, 'completed');
  const refs = f.images.at(-1)?.referenceImages;
  assert.equal(refs?.length, 2);
  assert.ok(refs?.every(file => String(file).startsWith(project.rootDir + path.sep)));
});

test('cast route registers a reusable material and swapping from another project copies the portrait', async t => {
  const f = await fixture(t);
  const cast = await f.request('cast/generate', { description: 'A detective', name: 'Inspector' }, 201);
  assert.equal(cast.member.libraryItemId, cast.item.id);
  assert.equal(cast.modelUsed, 'test');
  assert.ok((await f.store.listMaterials()).some(m => m.id === cast.item.materialId));
  const s = await f.create({ endSec: '1' });
  const asset = await f.store.saveAssetBuffer(s.projectId, { filename: 'inspector.png', buffer: image, category: 'character' });
  const library = await f.request('library?kind=character&q=inspector');
  const entry = library.items.find((i: { assetId: string }) => i.assetId === asset.id);
  const target = await f.create({ endSec: '1' });
  const { session } = await f.request(`sessions/${target.projectId}/swap-actor`, { libraryItemId: entry.id });
  assert.equal(session.cast[0].source, 'library');
  const rel = new URL(session.actorPhotoUrl, 'http://unit.test').searchParams.get('path')!;
  assert.notEqual(rel, asset.relativePath);
  assert.deepEqual(await readFile(await f.store.resolveAssetAbsolutePath(target.projectId, rel)), image);
  assert.equal(f.images.length, 1);
});

test('direct URLs stream media by MIME, reject private redirects and enforce size before saving', async t => {
  const root = await mkdtemp(path.join(dir, 'download-'));
  let calls = 0;
  t.mock.method(http, 'get', (url: URL, _opts: unknown, respond: (response: unknown) => void) => {
    calls++;
    const body = new PassThrough();
    respond(Object.assign(body, url.pathname === '/redirect' ? {
      statusCode: 302, headers: { location: 'https://127.0.0.1/secret.mp4' },
    } : { statusCode: 200, headers: { 'content-type': 'video/mp4',
      'content-length': String(url.pathname === '/large' ? MAX_UPLOAD_BYTES + 1 : video.length) } }));
    body.end(video);
    return body;
  });
  await assert.rejects(downloadVideo('http://8.8.8.8/redirect', root), { code: 'UNSAFE_URL' });
  assert.equal(calls, 1);
  await assert.rejects(downloadVideo('http://8.8.8.8/large', root), { status: 413 });
  const file = await downloadVideo('http://8.8.8.8/download?token=private', root);
  assert.deepEqual(await readFile(file), video);
});

test('short generated media loops to cover long shots without cumulative A/V drift', async () => {
  const file = path.join(dir, 'short.mp4');
  const output = path.join(dir, 'loop.mp4');
  await exec(ffmpeg, ['-i', path.join(dir, 'video.mp4'), '-t', '4', '-c', 'copy', file]);
  await stitchRemakeClips({
    clips: [6.325, 1.75, 7.1].map(durationSec => ({ file, durationSec })),
    width: 128, height: 96, output,
  });
  assert.ok(Math.abs((await probeMedia(output)).durationSec - 15.175) < 0.05);
  assert.equal(await audioFrequency(output, 5), 0);
});

test('mutations require a loopback host, local origin and a valid JSON or upload body', async t => {
  const f = await fixture(t);
  async function reject(headers: Record<string, string>, status: number, code: string,
    route = 'sessions', method = 'POST', body = '{}') {
    const response = await f.app.request('/api/remake/' + route, {
      method, body, headers: { host: '127.0.0.1:3000', 'content-type': 'application/json; charset=utf-8', ...headers },
    });
    assert.equal(response.status, status, JSON.stringify(headers));
    assert.equal((await response.json()).code, code);
  }
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    await reject({ host: 'localhost.example.com:8000' }, 403, 'FORBIDDEN_HOST', 'sessions/example', method);
  }
  await reject({ host: '' }, 403, 'FORBIDDEN_HOST');
  await reject({ host: '[::1]:4000', origin: 'https://example.com' }, 403, 'FORBIDDEN_ORIGIN');
  await reject({ origin: 'null' }, 403, 'FORBIDDEN_ORIGIN');
  await reject({ origin: 'https://localhost:8080', 'sec-fetch-site': 'cross-site' }, 403, 'FORBIDDEN_ORIGIN');
  for (const route of ['sessions', 'sessions/x/swap-actor', 'cast/generate', 'sessions/x/jobs/j/cancel']) {
    await reject({ 'content-type': 'text/plain' }, 415, 'UNSUPPORTED_MEDIA_TYPE', route);
  }
  await reject({ 'content-type': 'multipart/form-data' }, 415, 'UNSUPPORTED_MEDIA_TYPE', 'sessions/x/render-full');
  await reject({ 'content-type': 'multipart/form-data; boundary=foo' }, 400, 'INVALID_INPUT');
  await reject({ host: 'localhost', origin: 'http://[::1]:3900' }, 400, 'INVALID_INPUT', 'sessions', 'POST', '{');
  await reject({ origin: 'http://127.0.0.1' }, 400, 'INVALID_INPUT', 'sessions/x/jobs/j/pause', 'POST', '{');
  assert.equal(f.images.length, 0);
  assert.deepEqual(await f.store.listProjects(), []);
});

test('standalone home streams the remake videos and uses compressed posters', async context => {
  const { service } = await fixture(context);
  for (const [id, preview] of [['sample-neon-rain', neonRain], ['sample-cyber-changan', cyberChangan]] as const) {
    assert.equal(preview.video, service.listSamples().find(sample => sample.id === id)?.videoUrl);
    const poster = await readFile(new URL(preview.poster));
    assert.equal(poster.toString('ascii', 8, 12), 'WEBP');
    assert.ok(poster.length < 200_000);
  }
});

test('desktop ships only the cover and analysis video resolved for each built-in sample', async context => {
  const { app, service } = await fixture(context);
  const samples = service.listSamples();
  assert.deepEqual(samples.map(sample => sample.id).sort(), ['sample-cyber-changan', 'sample-neon-rain']);
  const files: string[] = [];
  for (const sample of samples) {
    for (const kind of ['cover', 'video'] as const) {
      const { absPath } = service.resolveSampleMediaPath(sample.id, kind);
      const relative = path.relative(path.join(REPO_ROOT, 'examples'), absPath).split(path.sep).join('/');
      assert.match(relative, kind === 'cover' ? /^[\w-]+\/thumb-1\.webp$/ : /^[\w-]+\/final\.mp4$/);
      files.push(relative);
      const response = await app.request(kind === 'cover' ? sample.coverUrl : sample.videoUrl, {
        headers: { range: 'bytes=0-15' },
      });
      assert.equal(response.status, 206, relative);
      assert.equal(response.headers.get('content-type'), kind === 'cover' ? 'image/webp' : 'video/mp4');
      const header = Buffer.from(await response.arrayBuffer());
      if (kind === 'cover') assert.equal(header.toString('ascii', 8, 12), 'WEBP');
      else assert.equal(header.toString('ascii', 4, 8), 'ftyp');
    }
  }
  const config = parse(await readFile(path.join(REPO_ROOT, 'desktop/electron-builder.yml'), 'utf8'));
  const resources = config.extraResources.filter((entry: { from: string }) => entry.from === '../examples');
  assert.equal(resources.length, 1);
  assert.equal(resources[0].to, 'app-server/examples');
  assert.deepEqual(resources[0].filter.sort(), files.sort());
});

test('missing sample files return 404 on streaming and creation', async t => {
  const f = await fixture(t);
  t.mock.method(f.service, 'resolveSampleMediaPath', () => ({
    absPath: path.join(f.root, 'missing.mp4'), mimeType: 'video/mp4',
  }));
  await f.request('sample-media/sample-neon-rain/video', undefined, 404);
  await f.request('sessions', { sampleId: 'sample-neon-rain' }, 404);
  const failure = await f.request('adapt/analyze', { sampleId: 'sample-neon-rain' }, 422);
  assert.equal(failure.code, 'INVALID_MEDIA');
  assert.match(failure.error, /内置样片.*本地视频/);
});

test('invalid library entries fail before allocation and failed initialization removes imported files', async t => {
  const f = await fixture(t);
  const created = t.mock.method(f.store, 'createProject');
  const form = new FormData();
  form.set('video', new Blob([new Uint8Array(video)]), 'source.mp4');
  form.set('endSec', '2');
  form.set('libraryItemId', 'does-not-exist');
  await f.request('sessions', form, 404);
  assert.equal(created.mock.callCount(), 0);
  form.delete('libraryItemId');
  form.set('actorPrompt', 'A young detective');
  f.provider.generateImage = async () => { throw new Error('offline'); };
  await f.request('sessions', form, 502);
  form.delete('actorPrompt');
  form.set('mode', 'rewrite_story');
  form.set('storyPremise', 'Mystery');
  f.models.push('text');
  await f.request('sessions', form, 502);
  assert.equal(created.mock.callCount(), 2);
  assert.deepEqual(await f.store.listProjects(), []);
  assert.deepEqual((await readdir(f.root)).filter(name => !name.startsWith('.')), []);
});

test('CDN ports pass only for public HTTP destinations', async () => {
  for (const port of [80, 443, 1024, 8082, 65535]) {
    assert.equal((await resolvePublicUrl('https://8.8.8.8:' + port + '/stream')).address, '8.8.8.8');
    await assert.rejects(resolvePublicUrl('http://192.168.1.2:' + port), { code: 'UNSAFE_URL' });
  }
  for (const port of [0, 22, 25, 1023, 65536]) {
    await assert.rejects(resolvePublicUrl('http://8.8.8.8:' + port), { code: 'UNSAFE_URL' });
  }
});

test('detected cuts bound evenly subdivided long takes', async () => {
  const file = path.join(dir, 'scenes.mp4');
  await exec(ffmpeg, ['-f', 'lavfi', '-i',
    'color=black:s=64x64:r=8:d=2[a];color=white:s=64x64:r=8:d=12[b];color=black:s=64x64:r=8:d=2[c];[a][b][c]concat=n=3:v=1:a=0',
    ...await videoEncoderArgs(ffmpeg, 64, 64, 8), file]);
  const { shots } = await detectRemakeShots(file);
  assert.deepEqual(shots.map(s => s.endSec), [2, 6, 10, 14, 16]);
  assert.ok(shots.every(s => s.durationSec <= 5.5));
});

test('a session poll during the final canvas commit sees the completed remake job', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  let duringCommit: Promise<RemakeSession> | undefined;
  t.after(eventBus.subscribe(event => {
    if (event.type === 'canvas:updated' && event.projectId === projectId) {
      duringCommit ??= f.service.getSession(projectId);
    }
  }));

  const { job } = await f.request('sessions/' + projectId + '/keyframes', {}, 202);
  const final = await f.wait(projectId, 'completed');
  assert.ok(duringCommit);
  const polled = await duringCommit;
  assert.equal(polled.job?.id, job.id);
  assert.equal(polled.job?.status, 'completed');
  assert.equal(polled.revision, final.revision);
});

test('unchanged edits and reruns reuse paid media, audio edits only replace speech', async t => {
  const f = await fixture(t);
  const actorPrompt = 'A detective in a trench coat';
  const s = await f.create({ actorPrompt, endSec: '2', mode: 'rewrite_story', storyPremise: 'The missing key' });
  const base = 'sessions/' + s.projectId;
  const run = async (action: string, body = {}) => {
    await f.request(base + '/' + action, body, 202);
    return f.wait(s.projectId, 'completed');
  };
  const first = await run('audition');
  const second = await run('audition');
  const rendered = await run('render-full');
  const final = await run('render-full');
  for (const result of [second, rendered, final]) {
    assert.equal(result.shots[0].ttsAudioUrl, first.shots[0].ttsAudioUrl);
    assert.equal(result.shots[0].cloneVideoUrl, first.shots[0].cloneVideoUrl);
    assert.equal(result.estimate.audioCalls, 0);
  }
  const renamed = (await f.request(base, { title: 'Renamed', actorPrompt }, 200, 'PATCH')).session;
  assert.equal(renamed.title, 'Renamed');
  assert.equal(renamed.actorPhotoUrl, s.actorPhotoUrl);
  assert.equal(renamed.finalVideoUrl, final.finalVideoUrl);
  assert.equal(renamed.compareVideoUrl, final.compareVideoUrl);
  assert.equal(renamed.cast.length, 1);
  const repeated = await f.request(base + '/rewrite-story', { storyPremise: s.storyPremise });
  assert.equal(repeated.session.finalVideoUrl, final.finalVideoUrl);
  assert.equal(repeated.session.shots[0].ttsAudioUrl, first.shots[0].ttsAudioUrl);
  assert.equal(f.images.length, 2);
  assert.equal(f.audio.length, 1);
  const shot = final.shots[0];
  const edited = (await f.request(base + '/shots/0', {
    dialogue: 'Look again.', visualPrompt: shot.visualPrompt, cameraMood: shot.cameraMood,
  }, 200, 'PATCH')).session;
  assert.equal(edited.finalVideoUrl, null);
  assert.equal(edited.compareVideoUrl, null);
  assert.equal(edited.shots[0].ttsAudioUrl, null);
  assert.equal(edited.shots[0].videoStatus, 'completed');
  assert.equal(edited.shots[0].cloneVideoUrl, shot.cloneVideoUrl);
  const dubbed = await run('audition');
  const changed = (await f.request(base, { voiceId: 'second-voice' }, 200, 'PATCH')).session;
  assert.equal(changed.shots[0].cloneVideoUrl, dubbed.shots[0].cloneVideoUrl);
  assert.equal(changed.shots[0].ttsAudioUrl, null);
  const redubbed = await run('render-full');
  assert.deepEqual(f.audio, [shot.dialogue, 'Look again.', 'Look again.']);
  assert.equal(redubbed.usage.videoCalls, 1);
  assert.equal(f.videos(), 1);
  assert.equal(f.images.length, 2);
  const forced = await run('audition', { force: true });
  assert.equal(f.audio.length, 4);
  const cleared = (await f.request(base + '/shots/0', { dialogue: '' }, 200, 'PATCH')).session;
  assert.equal(cleared.shots[0].cloneVideoUrl, forced.shots[0].cloneVideoUrl);
  const silent = await run('audition');
  const rel = new URL(silent.shots[0].cloneVideoUrl!, 'http://unit.test').searchParams.get('path')!;
  assert.equal(await audioFrequency(await f.store.resolveAssetAbsolutePath(s.projectId, rel), 0.1), 0);
  assert.equal(f.audio.length, 4);
  assert.equal(f.videos(), 2);
});

test('cancel saves an already paid response and stops subsequent phases', async t => {
  const f = await fixture(t);
  const { projectId } = await f.create({ endSec: '2' });
  const base = 'sessions/' + projectId;
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  f.provider.generateImage = async () => {
    started.resolve();
    await gate.promise;
    return { ...media(image, 'image/png'), estimatedCostUsd: 0.25 };
  };
  const { job } = await f.request(base + '/render-full', {}, 202);
  await started.promise;
  await f.request(base + '/jobs/' + job.id + '/cancel', {});
  gate.resolve();
  const s = await f.wait(projectId, 'cancelled');
  assert.equal(s.shots[0].keyframeStatus, 'completed');
  assert.ok(s.shots[0].cloneFrameUrl);
  assert.equal(s.usage.imageCalls, 1);
  assert.equal(s.usage.knownEstimatedUsd, 0.25);
  assert.equal(f.videos(), 0);
});

test('OpenDesign keeps longer durations unless the model advertises a restriction', () => {
  assert.equal(pickClosestDuration([], 12), 12);
  assert.equal(pickClosestDuration([], undefined, 10), 10);
  assert.equal(pickClosestDuration([4, 5, 10], 9), 10);
  assert.equal(pickClosestDuration([4, 5], 12), 5);
  assert.equal(pickClosestDuration([4, 5], 2), 4);
});
