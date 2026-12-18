import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { createServer } from './fixtures/server.ts';
import { buildWorkspacePath } from '../web/src/router/paths.ts';

test('desktop accessibility and connection feedback', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Build web and set CHROME_PATH');
  const root = await mkdtemp(join(tmpdir(), 'native UX '));
  const studio = await createServer({
    projectsDir: join(root, 'projects'), configPath: join(root, 'config.json'),
    templatesPath: join(root, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
  });
  const { project, canvas } = await studio.store.createProject({
    name: 'Project A',
    initialNodes: [{
      id: 'story', type: 'text', position: { x: 0, y: 0 },
      data: { nodeType: 'text', status: 'idle', label: 'Story', prompt: 'helo' },
    }],
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox'] });
  t.after(async () => {
    await browser.close();
    await studio.close();
    await rm(root, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 840 });
  await page.evaluateOnNewDocument(() => {
    const connection = Object.assign(new EventTarget(), { effectiveType: '4g' });
    const overlay = Object.assign(new EventTarget(), {
      visible: true, inset: 176, height: 40,
      getTitlebarAreaRect() { return new DOMRect(0, 0, innerWidth - this.inset, this.height); },
    });
    Object.defineProperty(navigator, 'connection', { value: connection });
    Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay });
    Object.assign(window, {
      __OPENTV_DESKTOP__: {
        platform: 'win32',
        subscribeMenuActions(callback: (action: string) => void) {
          Object.assign(window, { openFolder: () => callback('link-folder') });
          return () => Reflect.deleteProperty(window, 'openFolder');
        },
      },
    });
  });
  await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id));
  await page.waitForSelector('.otv-tab-pill');
  const fire = (type: string) => page.evaluate(name => document.body.dispatchEvent(new Event(name, { bubbles: true })), type);
  await t.test('forced colors show the keyboard focus ring before any dialog loads', async () => {
    const cdp = await page.createCDPSession();
    const features = [{ name: 'forced-colors', value: 'active' }];
    try {
      await cdp.send('Emulation.setEmulatedMedia', { features });
      await page.focus('.otv-tab-pill');
      assert.deepEqual(await page.$eval('.otv-tab-pill', el => {
        const style = getComputedStyle(el);
        return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
      }), ['solid', '2px', '-2px']);
    } finally {
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await cdp.detach();
    }
  });
  const setNetwork = (type: string) => page.evaluate(value => {
    const connection = Reflect.get(navigator, 'connection');
    connection.effectiveType = value;
    connection.dispatchEvent(new Event('change'));
  }, type);
  const settle = (ms: number) => page.evaluate(delay => new Promise(resolve => setTimeout(resolve, delay)), ms);
  await t.test('brief drops and proxy-like 3g estimates do not announce outages', async () => {
    await fire('offline');
    await settle(200);
    const flash = await page.$('[data-connection]');
    await fire('online');
    await setNetwork('2g');
    await settle(200);
    const briefSlow = await page.$('[data-connection]');
    await setNetwork('3g');
    await settle(2100);
    const proxy = await page.$('[data-connection]');
    await setNetwork('4g');
    assert.deepEqual([!!flash, !!briefSlow, !!proxy], [false, false, false]);
  });
  await t.test('weak network hints are dismissible, non-blocking and temporary', async () => {
    await setNetwork('slow-2g');
    try {
      await page.waitForSelector('[data-connection="slow"]');
      const close = '[data-connection="slow"] button[aria-label]';
      assert.equal(await page.$eval('.otv-connection', el => getComputedStyle(el).pointerEvents), 'none');
      assert.equal(await page.$eval(close, el => getComputedStyle(el).pointerEvents), 'auto');
      await page.click(close);
      await page.waitForSelector('[data-connection]', { hidden: true });
      await setNetwork('2g');
      await settle(2100);
      assert.equal(await page.$('[data-connection]'), null);
      await setNetwork('4g');
      await setNetwork('2g');
      await page.waitForSelector('[data-connection="slow"]');
      await page.waitForSelector('[data-connection]', { hidden: true, timeout: 12000 });
    } finally {
      await setNetwork('4g');
    }
  });
  await t.test('node editors retain the native menu and node surfaces keep the canvas menu', async () => {
    const field = '.react-flow__node textarea.otv-node-clean-textarea';
    await page.waitForSelector(field);
    const allowed = await page.$eval(field, el => {
      const menu = (target: Element) => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const node = el.closest('.react-flow__node')!;
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      editor.innerHTML = '<span>Text</span>';
      const input = document.createElement('input');
      node.append(editor, input);
      const result = [menu(el), menu(editor.firstElementChild!), menu(input), menu(node)];
      editor.remove();
      input.remove();
      return result;
    });
    await page.waitForSelector('.otv-ctx-menu');
    await page.keyboard.press('Escape');
    assert.deepEqual(allowed, [true, true, true, false]);
  });
  await t.test('overlay geometry responds to scaling', async () => {
    const padding = () => page.evaluate(() => document.querySelector<HTMLElement>('.otv-announcement, .otv-row1')?.style.paddingRight);
    assert.equal(await padding(), '176px');
    await page.evaluate(() => {
      const overlay = Reflect.get(navigator, 'windowControlsOverlay');
      overlay.inset = 116;
      overlay.height = 80;
      overlay.dispatchEvent(new Event('geometrychange'));
    });
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.otv-announcement, .otv-row1')?.style.paddingRight === '116px', { timeout: 2000 });
    assert.ok(await page.$eval('.otv-announcement, .otv-row1', el => el.getBoundingClientRect().height >= 80));
    await fire('offline');
    await page.waitForSelector('[data-connection="offline"]');
    const belowTabs = () => page.evaluate(() => document.querySelector('.otv-connection')!.getBoundingClientRect().top >
      document.querySelector('.otv-row1')!.getBoundingClientRect().bottom);
    assert.ok(await belowTabs());
    if (await page.$('[data-testid="dismiss-banner"]')) {
      await page.click('[data-testid="dismiss-banner"]');
      await page.waitForSelector('.otv-announcement', { hidden: true });
      assert.ok(await page.$eval('.otv-row1', el => el.getBoundingClientRect().height >= 80));
      assert.ok(await belowTabs());
    }
    await fire('online');
  });
  await t.test('project tabs have a name and keyboard activation', async () => {
    assert.deepEqual(await page.$eval('.otv-tab-pill', el => [(el as HTMLElement).tabIndex, el.getAttribute('aria-label')]), [0, 'Project A']);
    await page.focus('.otv-tab-pill');
    await page.evaluate(() => document.activeElement?.addEventListener('click', () => document.body.dataset.activated = 'yes'));
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.body.dataset.activated), 'yes');
  });
  await t.test('network changes preserve the higher priority service state', async () => {
    const wait = (state: string) => page.waitForFunction(value =>
      (document.querySelector('[role="status"][data-connection]')?.getAttribute('data-connection') ?? '') === value,
    { timeout: 2500 }, state);
    await page.evaluate(() => {
      const connection = Reflect.get(navigator, 'connection');
      connection.effectiveType = '2g';
      connection.dispatchEvent(new Event('change'));
    });
    await wait('slow');
    await fire('offline');
    await wait('offline');
    await fire('opentv:service-offline');
    await fire('online');
    await wait('service');
    await fire('opentv:service-recovered');
    await wait('slow');
    await page.evaluate(() => {
      const connection = Reflect.get(navigator, 'connection');
      connection.effectiveType = '4g';
      connection.dispatchEvent(new Event('change'));
    });
    await wait('');
  });
  await t.test('folder dialog labels controls, traps Tab and restores focus on Escape', async () => {
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible');
    await page.focus('[data-testid="project-title-input"]');
    await page.evaluate(() => Reflect.get(window, 'openFolder')());
    const modal = '[data-testid="link-folder-modal"]';
    await page.waitForSelector(modal);
    await page.waitForSelector(modal + ' [role="dialog"][aria-modal="true"][aria-labelledby]:focus-within', { timeout: 2500 });
    assert.deepEqual(await page.$$eval(modal + ' input', inputs => inputs.map(input => (input as HTMLInputElement).labels?.length)), [1, 1]);
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('Tab');
      // Base UI passes through a focus guard before wrapping to the first control.
      assert.equal(await page.$('#root :focus'), null);
      await page.waitForSelector(modal + ' [role="dialog"] :focus', { timeout: 1500 });
      assert.ok(await page.$(modal + ' :focus'));
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector(modal, { hidden: true });
    await page.waitForSelector('[data-testid="project-title-input"]:focus', { timeout: 2500 });
  });
});
