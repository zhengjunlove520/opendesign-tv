import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createServer } from '../server/index.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

async function openStudio(context: TestContext) {
  const executablePath = process.env.CHROME_PATH;
  const webDistDir = path.resolve(import.meta.dirname, '../web/dist');
  if (!executablePath || !existsSync(path.join(webDistDir, 'index.html'))) {
    context.skip('Requires CHROME_PATH and a built web UI');
    return;
  }
  const home = await mkdtemp(path.join(os.tmpdir(), 'remake-covers-'));
  const fixture = manageOpenDesignFixture(context, home);
  fixture.setEnvironment({
    HOME: home, USERPROFILE: home, AMR_HOME: home, PATH: '/usr/bin:/bin', OPENTV_TELEMETRY: '0',
    OPENTV_VELA_BIN: path.join(home, 'no-vela'),
  });
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const studio = await createServer({
    port: 0, host: '127.0.0.1', webDistDir, enableWatcher: false, writeRuntimeState: false,
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'),
  });
  fixture.trackStudio(studio);
  const { url } = await studio.listen();
  const browser = await fixture.launchBrowser({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setCacheEnabled(false);
  return { page, url };
}

test('remake shows both covers and keeps a sample selectable when only its cover fails', async context => {
  const studio = await openStudio(context);
  if (!studio) return;
  const { page, url } = studio;
  await page.setRequestInterception(true);
  let failCover = false;
  page.on('request', request => {
    if (failCover && request.url().endsWith('/sample-cyber-changan/cover')) {
      return void request.respond({ status: 404 });
    }
    if (request.url().startsWith(url + '/') || request.url().startsWith('data:')) return void request.continue();
    void request.abort();
  });
  const openSamples = async () => {
    await page.goto(url + '/remake?lang=zh', { waitUntil: 'domcontentloaded' });
    await page.locator('::-p-aria(内置样片[role="tab"])').click();
    await page.waitForFunction(failed => {
      const cards = [...document.querySelectorAll('.adp-sample')];
      return cards.length === 2 && cards.every((card, index) =>
        failed && index === 1 ? card.querySelector('.adp-sample-thumb svg') : card.querySelector('img')?.complete);
    }, {}, failCover);
  };
  await openSamples();
  assert.deepEqual(await page.$$eval('.adp-sample img', images =>
    images.map(image => (image as HTMLImageElement).naturalWidth > 0)), [true, true]);
  failCover = true;
  await openSamples();
  assert.equal(await page.$$eval('.adp-sample img', images => images.length), 1);
  await page.click('.adp-sample:last-child');
  assert.ok(await page.$('.adp-sample:last-child[aria-pressed="true"] .adp-sample-thumb svg'));
  assert.ok(await page.$('[data-testid="adapt-analyze-btn"]:enabled'));
});

test('remake keeps independent source drafts through navigation, failure and successful analysis', async context => {
  const studio = await openStudio(context);
  if (!studio) return;
  const { page, url } = studio;
  page.setDefaultTimeout(8000);
  let succeed = false;
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url().endsWith('/api/remake/adapt/analyze')) {
      const analysis = {
        id: 'draft-test', sourceKind: 'story', sourceTitle: 'Title', aspectRatio: '9:16',
        characters: [], relationships: [], beats: [], suggestions: [], viralFormula: {},
      };
      return void request.respond({
        status: succeed ? 200 : 500, contentType: 'application/json',
        body: JSON.stringify(succeed ? { analysis } : { error: 'analysis failed' }),
      });
    }
    if (request.url().startsWith(url + '/') || request.url().startsWith('data:')) return void request.continue();
    void request.abort();
  });
  const tab = (name: string) => page.locator('::-p-aria(' + name + '[role="tab"])').click();
  const value = (selector: string) => page.$eval(selector, el => (el as HTMLInputElement).value);
  const link = '[data-testid="adapt-link-input"]';
  const title = '.adp-story-title';
  const story = '[data-testid="adapt-story-input"]';
  const submit = '[data-testid="adapt-analyze-btn"]:enabled';
  const body = 'A lighthouse keeper finds a letter from tomorrow.';
  await page.goto(url + '/remake?lang=zh');
  await page.locator(link).fill('share https://example.org/movie');
  await tab('内置样片');
  await page.locator('.adp-sample:last-child').click();
  await tab('短篇故事');
  await page.locator(title).fill('Title');
  await page.locator(story).fill(body);
  await page.locator('a[href="/assets"]').click();
  await page.waitForFunction(() => location.pathname === '/assets');
  await page.goBack();
  await page.waitForSelector(story);
  assert.equal(await value(title), 'Title');
  assert.equal(await value(story), body);
  await Promise.all([
    page.waitForResponse(res => res.url().endsWith('/api/remake/adapt/analyze') && res.status() === 500),
    page.click(submit),
  ]);
  await page.waitForSelector(submit);
  await page.reload();
  await page.waitForSelector(story);
  assert.equal(await value(story), body);
  assert.equal(await value(title), 'Title');
  await page.click('[data-testid="adapt-clear-draft"]');
  await page.locator('[data-testid="adapt-clear-dialog-cancel"]').click();
  assert.equal(await value(story), body);
  succeed = true;
  await page.click(submit);
  await page.locator('[data-testid="adapt-back-to-hub"]').click();
  await page.waitForSelector(story);
  assert.equal(await value(title), '');
  assert.equal(await value(story), '');
  await tab('内置样片');
  await page.waitForSelector('.adp-sample:last-child[aria-pressed="true"]');
  await page.reload();
  await page.waitForSelector('.adp-sample:last-child[aria-pressed="true"]');
  await page.click('[data-testid="adapt-clear-draft"]');
  await page.locator('[data-testid="adapt-clear-dialog-confirm"]').click();
  await page.waitForSelector('.adp-sample:first-child[aria-pressed="true"]');
  await tab('视频链接');
  assert.equal(await value(link), 'share https://example.org/movie');
});

test('examples protect user drafts and restore paired story fields', async context => {
  const studio = await openStudio(context);
  if (!studio) return;
  const { page, url } = studio;
  page.setDefaultTimeout(6000);
  const value = (selector: string) => page.$eval(selector, el => (el as HTMLInputElement).value);
  const home = '[data-testid="home-composer-input"]';
  const pills = '.otv-composer-query-pill[aria-pressed]';
  const pill = async (i: number) => {
    await page.waitForSelector(pills);
    await (await page.$$(pills))[i].click();
  };
  const click = (text: string) => page.locator('::-p-text(' + text + ')').click();
  const undo = async () => {
    await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
    await page.keyboard.press('z');
    await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
  };
  await page.goto(url + '/?lang=zh');
  await pill(0);
  const sample = await value(home);
  assert.ok(sample.length);
  await pill(1);
  assert.notEqual(await value(home), sample);
  await page.locator(home).fill('My draft');
  await pill(0);
  await page.waitForSelector('[role="menu"]');
  await page.keyboard.press('Escape');
  assert.equal(await value(home), 'My draft');
  await pill(0);
  await click('追加到末尾');
  assert.equal(await value(home), 'My draft\n' + sample);
  await click('撤销追加');
  await pill(0);
  await click('替换内容');
  await pill(1);
  await page.focus(home);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await undo();
  assert.notEqual(await value(home), 'My draft');
  await undo();
  assert.equal(await value(home), 'My draft');
  await page.goto(url + '/remake?lang=zh');
  await page.locator('::-p-aria(短篇故事[role="tab"])').click();
  const title = '.adp-story-title';
  const body = '.adp-story-text';
  await page.locator(title).fill('Title only');
  await pill(0);
  await page.waitForSelector('[data-testid="adapt-example-preview"]');
  await page.keyboard.press('Escape');
  assert.equal(await value(title), 'Title only');
  assert.equal(await value(body), '');
  await page.locator(body).fill('Original story');
  await pill(0);
  await page.locator('[data-testid="adapt-example-preview-confirm"]').click();
  const firstStory = await value(body);
  await pill(1);
  assert.notEqual(await value(body), firstStory);
  assert.ok(await value(body));
  assert.equal(await page.$('::-p-aria(撤销替换[role="button"])'), null);
  await page.focus(body);
  await undo();
  assert.equal(await value(title), 'Title only');
  assert.equal(await value(body), 'Original story');
  await page.reload();
  await page.waitForSelector(title);
  assert.equal(await value(body), 'Original story');
});
