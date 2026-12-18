import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from './fixtures/server.ts';
import puppeteer from 'puppeteer-core';
import { storagePrefix } from '../web/src/store/preferences.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { novelProgress, runNovelStep } from '../server/projects/novel.ts';
import { setLocalAgentTextRunnerForTests } from '../server/providers/local-agent-text.ts';
import { indexNovel, novelBatchEnd, NOVEL_TAG, type NovelSummary } from '../shared/novel.ts';
import { AUTODL_MODEL } from '../shared/autodl.ts';
import { CODEX_IMAGE_MODEL } from '../shared/local-agent-models.ts';
import { promptDuration } from '../shared/shot-timing.ts';
import { validateCanvasWorkflowInputs } from '../shared/node-validation.ts';
import { buildSrtFromShots } from '../server/media/ffmpeg.ts';

const manuscript = '第一章 破晓\n' + '甲'.repeat(4300) + '\n第二章 回家\n' + '乙'.repeat(4300);
const options = { seconds: 18, direction: '写实', h3: true,
  image: { model: CODEX_IMAGE_MODEL, providerId: 'local-agent' }, audio: { model: 'mock-tts', providerId: 'speech' } };
function plan(n: number) {
  return { world: '岛上的守塔人', entities: [
    { kind: 'character', name: '林青', description: '守塔人', visualPrompt: n === 1 ? 'green coat' : 'red coat' },
    { kind: 'scene', name: '灯塔', description: '海边', visualPrompt: 'lighthouse' },
    { kind: 'prop', name: '灯', description: '航灯', visualPrompt: 'lamp' },
  ], episodes: [{ start: n, end: n, title: '航灯' + n, outline: '守灯' + n }] };
}
function result(value: unknown) {
  return { content: JSON.stringify(value), modelId: 'local-agent/codex', providerId: 'local-agent',
    toolCalls: [], estimatedCostUsd: 0 };
}
const draft = { screenplay: '01 外景 灯塔 林青点灯。', recap: '航灯亮起', shots: [
  { title: '点灯', scene: '灯塔', characters: ['林青'], camera: '推近', visualPrompt: 'keeper',
    motionPrompt: 'An 18-second sequence. 0-9s: Light up. 9-18s: Pan to sea.', dialogue: '看！\n船来了。', durationSec: 18 },
] };

test('novel index retains prologue, chapter boundaries, Unicode and unheaded prose', () => {
  const text = '开篇\n第一回 海\n' + '风'.repeat(5993) + '🌊'.repeat(8) + '\nChapter 2 Arrival\n月光\n尾声\n完';
  const sections = indexNovel('\uFEFF' + text.replace(/\n/g, '\r\n'));
  assert.deepEqual(sections.map(s => s.chapter), [1, 2, 2, 3, 4]);
  assert.equal(sections.map(s => s.text).join(''), text);
  assert.ok(sections.every(s => s.text.length <= 6000 && !/[\uD800-\uDBFF]$/.test(s.text)));
  assert.equal(novelBatchEnd(indexNovel(manuscript), 0), 1);
  assert.equal(indexNovel('字'.repeat(3001) + '。' + '后'.repeat(4000))[0].text.length, 3002);
  assert.throws(() => indexNovel('短文'));
  assert.throws(() => indexNovel('字'.repeat(1_000_001)));
});

test('local novel jobs persist across batches, keep cast, split long H3 shots and bind the editor', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-novel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network access'); });
  const projectsDir = path.join(dir, 'projects');
  const handle = await createServer({ projectsDir, configPath: path.join(dir, 'config.json'),
    templatesPath: path.join(dir, 'templates.json'), enableWatcher: false });
  t.after(async () => { setLocalAgentTextRunnerForTests(null); await handle.close(); });
  let calls = 0;
  setLocalAgentTextRunnerForTests(async req => {
    calls++;
    assert.equal(req.agentId, 'codex');
    assert.equal(req.responseFormat?.type, 'json_object');
    const data = JSON.parse(String(req.messages[1].content));
    if (!data.episode) {
      assert.equal(data.source.length, 1);
      assert.equal(data.source[0].index, calls);
      if (calls === 2) assert.equal(data.established[0].name, '林青');
      return result(plan(calls));
    }
    if (data.number === 1) assert.equal(data.episode.outline, '先点灯');
    else assert.deepEqual(data.history, [draft.recap]);
    return result(data.number === 1 ? draft : { ...draft, shots: [{ ...draft.shots[0], dialogue: '' }] });
  });
  async function post(route: string, input: object) {
    const res = await handle.app.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input) });
    const body = await res.text();
    assert.equal(res.status, route === '/api/projects' ? 201 : 200, body.slice(0, 300));
    return JSON.parse(body);
  }
  const { project } = await post('/api/projects', { name: '灯塔', kind: 'short-drama', aspectRatio: '9:16', tags: [NOVEL_TAG] });
  const step = (input: object): Promise<NovelSummary> => post('/api/projects/' + project.id + '/novel?wait=1', input);
  let book = await step({ action: 'import', text: manuscript, options });
  assert.equal(calls, 0);
  assert.equal(book.sections.length, 2);
  assert.ok(!('text' in book.sections[0]));
  book = await step({ action: 'plan', revision: book.revision });
  const reopened = new ProjectStore(projectsDir);
  const root = await reopened.getCanvas(project.id, 'canvas-1');
  assert.equal(root.novel, undefined);
  assert.equal((await novelProgress(reopened, project.id))?.nextSection, 1);
  assert.equal(root.revision, book.revision);
  root.nodes.find(n => n.id === 'novel-outline')!.data.prompt = '手动笔记';
  root.nodes.find(n => n.id === book.entities[0].refNodeId)!.data.outputAssets = [{
    kind: 'image', id: 'reference', relativePath: 'assets/hero.png', name: 'hero.png', createdAt: new Date().toISOString(),
  }];
  const edited = await reopened.updateCanvas(project.id, root.id, { nodes: root.nodes });
  book = await step({ action: 'plan', revision: edited.revision });
  assert.equal(book.entities.length, 3);
  assert.equal(book.episodes.length, 2);
  assert.equal((await reopened.getProject(project.id)).entities?.length, 3);
  book = await step({ action: 'write', revision: book.revision, outline: '先点灯' });
  assert.equal(book.episodes[0].duration, 18);
  assert.equal(book.episodes[0].shots, 2);
  assert.equal(book.episodes[0].outline, '先点灯');
  assert.equal(book.episodes[1].canvasId, undefined);
  const canvas = await reopened.getCanvas(project.id, book.episodes[0].canvasId!);
  assert.equal(validateCanvasWorkflowInputs(canvas), null);
  const progress = await (await handle.app.request('/api/projects/' + project.id + '/novel')).json();
  assert.deepEqual(progress.book, book);
  const graph = await (await handle.app.request('/api/projects/' + project.id + '/canvases/canvas-1')).json();
  assert.equal(graph.canvas.revision, book.revision);
  assert.equal(graph.canvas.novel, undefined);
  const node = (id?: string) => canvas.nodes.find(n => n.id === id)!.data;
  assert.equal(node('novel-screenplay').prompt, draft.screenplay);
  assert.equal(node('novel-editor').burnSubtitles, true);
  for (const shot of node('novel-script').scriptShots!) {
    const video = node(shot.videoNodeId);
    assert.equal(video.durationSec, 9);
    assert.equal(promptDuration(video.prompt!), 9);
    assert.equal(video.model, AUTODL_MODEL);
    assert.equal(video.inputAssets?.[0].id, 'reference');
    assert.equal(node(shot.imageNodeId).model, CODEX_IMAGE_MODEL);
    assert.match(node(shot.imageNodeId).prompt!, /green coat/);
    assert.equal(node(shot.audioNodeId).model, 'mock-tts');
    assert.equal(node(shot.audioNodeId).prompt, shot.dialogue);
    assert.ok(canvas.edges.some(e => e.source === shot.imageNodeId && e.target === shot.videoNodeId && e.targetHandle === 'ref_image'));
    for (const source of [shot.videoNodeId, shot.audioNodeId]) assert.ok(canvas.edges.some(e => e.source === source && e.target === 'novel-editor'));
  }
  book = await step({ action: 'write', revision: book.revision });
  const silent = await reopened.getCanvas(project.id, book.episodes[1].canvasId!);
  assert.equal(silent.nodes.some(n => n.type === 'audio'), false);
  assert.equal(buildSrtFromShots(silent.nodes.find(n => n.type === 'script')!.data.scriptShots!), '');
  assert.equal(calls, 4);
  assert.equal((await reopened.getProject(project.id)).canvases.length, 3);
  assert.equal((await reopened.getCanvas(project.id, root.id)).nodes[0].data.prompt, '手动笔记');
  await reopened.deleteCanvas(project.id, silent.id);
  assert.equal((await novelProgress(reopened, project.id))?.episodes[1].canvasId, undefined);
  book = await step({ action: 'write', revision: book.revision });
  assert.equal(book.episodes[1].canvasId, silent.id);
  assert.equal(calls, 5);
});

test('invalid plan, concurrent steps, stale revisions and cancellation cannot advance the book', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-novel-guard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ProjectStore(dir);
  const { project } = await store.createProject({ name: 'test', tags: [NOVEL_TAG] });
  const abort = new AbortController();
  const provider = { generateText: async () => result(plan(2)) };
  const { revision } = await runNovelStep(store, provider, project.id, { action: 'import', options, text: manuscript }, abort.signal);
  const run = () => runNovelStep(store, provider, project.id, { action: 'plan', revision }, abort.signal);
  await assert.rejects(run(), /顺序/);
  await assert.rejects(runNovelStep(store, provider, project.id, { action: 'write', revision }, abort.signal), /先完成/);
  provider.generateText = async () => {
    await assert.rejects(run(), /正在处理/);
    return result(plan(1));
  };
  const next = await run();
  await assert.rejects(run(), /已有更新/);
  provider.generateText = async () => { abort.abort(); return result(plan(2)); };
  await assert.rejects(runNovelStep(store, provider, project.id, { action: 'plan', revision: next.revision }, abort.signal), /aborted/i);
  const unchanged = await store.getCanvas(project.id, 'canvas-1');
  assert.equal(unchanged.revision, next.revision);
  assert.equal((await novelProgress(store, project.id))?.nextSection, 1);
});

test('novel studio plans, reopens and writes an episode from the projects page', async t => {
  const executablePath = process.env.CHROME_PATH;
  if (!executablePath) return t.skip('Requires CHROME_PATH and npm run build');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otv-novel-ui-'));
  const handle = await createServer({ projectsDir: path.join(dir, 'projects'), configPath: path.join(dir, 'config.json'),
    templatesPath: path.join(dir, 'templates.json'), enableWatcher: false, webDistDir: path.resolve('web/dist'),
    tracking: { spmA: null } });
  let calls = 0;
  setLocalAgentTextRunnerForTests(async () => result(++calls === 1 ? plan(1) : draft));
  try {
    const addr = await handle.listen(0);
    const base = 'http://127.0.0.1:' + addr.port;
    const browser = await puppeteer.launch({ executablePath, headless: true, timeout: 12000,
      args: ['--disable-gpu', '--disable-extensions', '--disable-background-networking'] });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(12000);
      await page.setViewport({ width: 1280, height: 768 });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (req.url().startsWith(base + '/') || req.url().startsWith('data:')) void req.continue();
        else void req.abort();
      });
      await page.evaluateOnNewDocument(prefix => localStorage.setItem(prefix + 'locale', 'zh-CN'), storagePrefix);
      await page.goto(base + '/projects', { waitUntil: 'domcontentloaded' });
      const click = async (selector: string) => {
        await page.waitForSelector(selector, { visible: true });
        await page.click(selector);
      };
      await click('.otv-project-header-actions button:first-child');
      await click('.otv-novel textarea');
      await page.keyboard.type('第一章 归来\n守塔人林青看见一条船驶来，赶紧点亮了航灯。');
      await click('.otv-novel footer button:enabled');
      await page.waitForSelector('.otv-novel-episode textarea:enabled');
      await click('.otv-novel header button');
      await click('.otv-novel-manage');
      await page.waitForSelector('.otv-novel-episode textarea:enabled');
      await click('.otv-novel footer button:nth-last-child(2)');
      await click('.otv-novel-episode button:enabled');
      await page.waitForSelector('.react-flow__node[data-id="novel-script"]');
      assert.match(page.url(), /novel-episode-1/);
      assert.equal(calls, 2);
    } finally { await browser.close(); }
  } finally {
    setLocalAgentTextRunnerForTests(null);
    await handle.close();
    await rm(dir, { recursive: true, force: true });
  }
});
