import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'vite';
import { VALID_MP4_BUFFER } from './fixtures/media.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

test('idle viewport, editor playback and hidden UI work', { timeout: 120_000 }, async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath) return t.skip('Requires Chrome');
  // Count actual Three renders and component executions in the test bundle only.
  const counters = [
    ['GlbViewport', 'glb'], ['Director3DViewport', 'director'],
    ['VideoEditorWorkbench', 'editor'], ['EditorTimeline', 'timeline'], ['EditorPreviewMonitor', 'preview'],
  ];
  const result = await build({
    logLevel: 'error', configFile: false,
    resolve: { alias: { '@': path.resolve('web/src'), '@shared': path.resolve('shared') } },
    esbuild: { jsx: 'automatic' },
    plugins: [{ name: 'render-counters', enforce: 'pre', transform(code, id) {
      const match = counters.find(([name]) => id.endsWith('/' + name + '.tsx'));
      if (!match) return;
      const [name, key] = match;
      if (name.endsWith('Viewport')) {
        return code.replace('renderer.setPixelRatio', `
          const draw = renderer.render.bind(renderer);
          renderer.render = (...args) => { window.counts.${key}++; draw(...args); };
          renderer.setPixelRatio`);
      }
      return code.replace(new RegExp('export const ' + name + '[^]*?=> \\{'), '$& window.counts.' + key + '++;');
    } }],
    build: {
      write: false, cssCodeSplit: false,
      rollupOptions: { input: 'tests/fixtures/render-performance.tsx', output: { entryFileNames: 'entry.js' } },
    },
  });
  assert.ok('output' in result);
  const files = new Map(result.output.map(asset => [
    '/' + asset.fileName, asset.type === 'chunk' ? asset.code : asset.source,
  ]));
  const css = [...files.keys()].find(name => name.endsWith('.css'));
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.setRequestInterception(true);
  page.on('request', req => {
    const name = new URL(req.url()).pathname;
    if (name === '/') return req.respond({ contentType: 'text/html', body:
      `<!doctype html><link rel="stylesheet" href="${css}"><main class="otv-app" data-theme="dark"></main>
      <script type="module" src="/entry.js"></script>` });
    if (name === '/clip.mp4') return req.respond({ contentType: 'video/mp4', body: VALID_MP4_BUFFER });
    if (name.endsWith('/assets/file')) return req.respond({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="teal"/></svg>' });
    const body = files.get(name);
    return body ? req.respond({ contentType: name === css ? 'text/css' : 'text/javascript', body }) : req.abort();
  });
  await page.goto('http://127.0.0.1/');
  assert.deepEqual(errors, []);
  const other = await browser.newPage();
  const hide = async (hidden: boolean) => {
    await (hidden ? other : page).bringToFront();
    assert.equal(await page.evaluate(() => document.hidden), hidden);
  };
  await hide(false);
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration')!.value;
  async function measure(label: string) {
    const before = await cpu();
    await page.evaluate('for (const key in counts) counts[key] = 0');
    await delay(1500);
    const counts = await page.evaluate('window.counts') as Record<string, number>;
    t.diagnostic(`${label} 1500ms CPU ${((await cpu() - before) * 1000).toFixed(1)}ms ${JSON.stringify(counts)}`);
    return counts;
  }
  await t.test('both canvases sleep, wake on edits and release contexts', async () => {
    await page.evaluate('stage()');
    await page.waitForFunction('counts.glb && counts.director');
    await delay(500);
    const idle = await measure('idle');
    assert.equal(idle.glb + idle.director, 0);
    // ResizeObserver runs after rAF. Inspect the drawing buffer as soon as
    // the canvas width changes, before Chromium can present a cleared frame.
    const resized = await page.evaluate(() => Promise.all(
      [...document.querySelectorAll('canvas')].map(canvas => new Promise<boolean>(resolve => {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          const gl = canvas.getContext('webgl2')!;
          const pixel = new Uint8Array(4);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          resolve(pixel[0] + pixel[1] + pixel[2] > 0);
        });
        observer.observe(canvas, { attributes: true, attributeFilter: ['width'] });
        canvas.parentElement!.style.width = '400px';
      })),
    ));
    assert.deepEqual(resized, [true, true]);
    await hide(true);
    await page.evaluate('counts.glb = counts.director = 0; stage(false)');
    await delay(150);
    assert.equal(await page.evaluate('counts.glb + counts.director'), 0);
    await hide(false);
    await page.waitForFunction('counts.glb && counts.director');
    await page.evaluate('move()');
    await page.waitForFunction('counts.glb > 2 && counts.director > 2');
    await page.evaluate('window.contexts = [...document.querySelectorAll("canvas")].map(c => c.getContext("webgl2")); edit()');
    assert.equal(await page.evaluate('contexts.length'), 2);
    await page.waitForFunction('contexts.every(gl => gl.isContextLost())');
  });
  await t.test('the cursor moves while the workbench and timeline stay idle', async () => {
    await page.evaluate('edit()');
    await page.waitForSelector('.otv-ve-timecode-now');
    await delay(300);
    assert.ok(await page.evaluate('counts.editor > 0 && counts.timeline > 0'));
    await page.keyboard.press('Space');
    await page.waitForFunction('document.querySelector(".otv-ve-timecode-now").textContent > "00:00.06"');
    const left = () => page.$eval('.otv-ve-playhead-line', el => el.getBoundingClientRect().left);
    const initial = await left();
    const playback = await measure('playback');
    assert.ok(await left() > initial);
    assert.ok(playback.preview > 1);
    assert.equal(playback.editor + playback.timeline, 0);
    await page.keyboard.press('s');
    await page.waitForFunction('document.querySelectorAll(".otv-ve-clip-video").length === 41');
    await page.keyboard.press('Space');
  });
  await t.test('offscreen videos release media and visible rows retain their layout', async () => {
    await page.evaluate('media()');
    await page.waitForFunction('document.querySelector(".otv-asset-tile video")?.readyState >= 1');
    await page.$eval('video', el => el.style.transform = 'translateY(2000px)');
    // Chromium retains the last currentSrc string even after the decoder was released.
    await page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>('.otv-asset-tile video')!;
      return video.networkState === video.NETWORK_EMPTY && video.readyState === video.HAVE_NOTHING;
    });
    assert.equal(await page.$('.otv-asset-tile video[src]'), null);
    await page.$eval('video', el => el.style.transform = '');
    await page.waitForFunction('document.querySelector(".otv-asset-tile video")?.readyState >= 1');
  });
  await t.test('an eager canvas thumbnail can finish metadata before offscreen release', async () => {
    await page.waitForSelector('video.eager[data-loaded]');
    await page.waitForFunction('!document.querySelector("video.eager[src]")');
  });
  await t.test('the browser can skip layout for distant drawer rows', async () => {
    for (const selector of ['.otv-list-row', '.otv-asset-tile']) {
      assert.equal(await page.$eval(selector, el => getComputedStyle(el).contentVisibility), 'auto');
    }
  });
  await t.test('elapsed display sleeps when hidden and immediately catches up', async () => {
    const elapsed = () => page.$eval('[role=timer]', el => el.textContent);
    await hide(true);
    const initial = await elapsed();
    await delay(1300);
    assert.equal(await elapsed(), initial);
    await hide(false);
    await delay(100);
    assert.notEqual(await elapsed(), initial);
  });
  assert.deepEqual(errors, []);
});
