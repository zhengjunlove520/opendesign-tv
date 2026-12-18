import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { Stage3DActor } from '../shared/types.ts';
import { getTranslations } from '../web/src/i18n/index.ts';
import { createStageActor, resolveStageActors } from '../web/src/utils/stage3dActors.ts';
import { createServer } from './fixtures/server.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

function assertOnStage(actors: Stage3DActor[], [x, y, z]: Stage3DActor['position'], minDistance = 0.8) {
  assert.ok(Math.abs(x) <= 2.3 && y === 0 && z >= -1.9 && z <= 1.2, `off stage: ${x}, ${y}, ${z}`);
  for (const { position } of actors) {
    assert.ok(Math.hypot(position[0] - x, position[2] - z) >= minDistance);
  }
}

test('all eight actors fit inside the default room, even when every other slot is occupied', () => {
  for (const cast of [resolveStageActors([], 'Actor'), [] as Stage3DActor[]]) {
    const minDistance = cast.length ? 0.8 : 1.6;
    while (cast.length < 8) {
      const actor = createStageActor(cast, 'Actor', 0)!;
      assertOnStage(cast, actor.position, minDistance);
      cast.push(actor);
    }
    assert.equal(createStageActor(cast, 'Actor', 0), null);
  }
});

test('custom blocking cannot push the next actor behind the back wall', () => {
  const cast = Array.from({ length: 7 }, (_, i): Stage3DActor => ({
    id: String(i), label: String(i), color: '#fff',
    position: [i % 2 ? 1.15 : -0.575, 0, -1.05 - Math.floor(i / 2) * 1.8],
  }));
  assertOnStage(cast, createStageActor(cast, 'Figure', 0)!.position);
});

test('malformed legacy coordinates are ignored when choosing a free position', () => {
  const actor = createStageActor([], 'Actor', 0)!;
  const [x, , z] = actor.position;
  for (const position of [undefined, null, [], [x, 0], [NaN, 0, z], [x, NaN, z], [x, 0, Infinity]]) {
    const legacy = { ...actor, position } as Stage3DActor;
    assert.deepEqual(createStageActor([legacy], 'Actor', 0)?.position, actor.position);
  }
});

test('removing a middle actor frees its letter across the dock and director', () => {
  const [a, b] = resolveStageActors([], 'Actor');
  const c = createStageActor([a, b], 'Figure', 0)!;
  assert.equal(c.label, 'Figure C');
  assert.equal(createStageActor([a, c], 'Figure', 0)?.label, 'Figure B');
});

test('legacy casts over the limit are preserved and cannot grow', () => {
  const cast = Array.from({ length: 9 }, (_, i) => ({ ...resolveStageActors([], 'Actor')[0], id: String(i) }));
  assert.equal(resolveStageActors(cast, 'Actor'), cast);
  assert.equal(createStageActor(cast, 'Actor', 0), null);
  assert.equal(cast.length, 9);
});

test('each locale has stage actions and keeps the credential recovery copy', () => {
  for (const [locale, actor, figure] of [
    ['zh-CN', '角色', '人偶'], ['en-US', 'Actor', 'Figure'],
    ['ja-JP', 'キャラクター', '人形'], ['ko-KR', '캐릭터', '인형'],
  ] as const) {
    const { stageActors: copy, settings } = getTranslations(locale);
    assert.equal(copy.actor, actor);
    assert.equal(copy.figure, figure);
    assert.match(copy.hint, /1\.7m/);
    assert.match(copy.added, /3D 导演台|3D Director Desk/);
    assert.match(copy.limit(8), /8/);
    assert.ok(settings.keyUnreadable);
  }
});

test('mixed additions respect custom positions and reuse a vacated slot', () => {
  const actors = resolveStageActors([], 'Actor');
  const first = createStageActor(actors, 'Figure', 0)!;
  actors[0].position = first.position;
  const next = createStageActor(actors, 'Actor', -Math.PI / 2)!;
  assert.notDeepEqual(next.position, first.position);
  const remaining = [actors[1], next];
  assert.equal(resolveStageActors(remaining, 'Actor'), remaining);
  assert.deepEqual(createStageActor(remaining, 'Figure', 0)?.position, first.position);
});

test('3D stage dock and director share blocking actors', async (t) => {
  const chrome = resolveChromeBinary();
  const webDistDir = resolve(import.meta.dirname, '../web/dist');
  if (!chrome || !existsSync(join(webDistDir, 'index.html'))) return t.skip('Requires Chrome and web/dist');

  const root = await mkdtemp(join(tmpdir(), 'opentv-stage-actors-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await createServer({
    projectsDir: join(root, 'projects'), configPath: join(root, 'config.json'),
    templatesPath: join(root, 'templates.json'), webDistDir,
    enableWatcher: false, tracking: { spmA: null }, prismCatalog: { env: 'off' },
  });
  t.after(() => server.close());
  const { port } = await server.listen(0);
  const { store } = server;
  const { project, canvas } = await store.createProject({ name: 'Stage' });
  await store.addNode(project.id, canvas.id, {
    type: 'stage3d', position: { x: 150, y: 120 }, data: { label: '3D Stage' },
  });
  const browser = await launchBrowser(t, {
    executablePath: chrome, args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 920 });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'languages', { value: ['zh-CN'] });
  });
  await page.goto(`http://127.0.0.1:${port}/projects/${project.id}/canvas/${canvas.id}`);
  await page.locator('.otv-stage3d-stats-row').click();
  const add = '[data-testid="stage3d-param-dock"] button[title*="1.7m"]';
  await page.waitForSelector(add);
  const counter = () => page.$eval(add, el => el.textContent);
  await t.test('OPEND-7288 counts both default actors before the first addition', async () => {
    assert.match(await counter(), /\(2\)/);
  });

  await page.click(add);
  await t.test('OPEND-7288 directs users to the current editor', async () => {
    const toast = await page.$eval('.otv-toast', el => el.textContent);
    assert.match(toast, /3D 导演台/);
    assert.doesNotMatch(toast, /抽屉/);
  });
  for (let i = 0; i < 6; i++) await page.click(add);
  const limitNotice = await page.$eval('.otv-toast-stack', el => el.textContent);
  await page.waitForSelector('.otv-subbar-sync-pill[aria-label="已同步"]');
  const actors = (await store.getCanvas(project.id, canvas.id)).nodes[0].data.stage3d!.actors;
  await t.test('OPEND-7244 saves distinct positions for all additions', () => {
    assert.equal(new Set(actors.map(actor => actor.position.join(','))).size, actors.length);
  });
  await t.test('OPEND-7288 preserves the defaults and stops at eight in both editors', async () => {
    assert.equal(actors.length, 8);
    assert.deepEqual(actors.slice(0, 2).map(actor => actor.id), ['actor-a', 'actor-b']);
    assert.match(await counter(), /\(8\)/);
    assert.match(limitNotice, /最多支持 8/);
    await page.reload();
    await page.locator('[data-testid="open-director-3d-btn"]').click();
    await page.locator('button[aria-label="新增角色"]').click();
    assert.match(await page.$eval('.otv-toast', el => el.textContent), /8/);
    assert.match(await page.$eval('.otv-d3d-tree-group-title', el => el.textContent), /\(8\)/);
  });
});
