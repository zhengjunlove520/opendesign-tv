import { execFileSync } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, missing, platform } from './fixture.mjs';

test.use({ nativeShell: true });

async function capture(page, name) {
  await page.screenshot({ path: test.info().outputPath(platform + '-' + name + '.png'), animations: 'disabled' });
}

async function workspace(page, origin, runtime) {
  const headers = runtime.apiToken ? { 'X-OpenTV-Token': runtime.apiToken } : {};
  const response = await page.request.post(origin + '/api/projects', { headers, data: { name: 'Preview' } });
  const { project, canvas } = await response.json();
  return {
    assets: join(project.rootDir, 'assets'),
    async open(nodes = []) {
      const base = origin + '/projects/' + project.id;
      const saved = await page.request.put(origin + '/api/projects/' + project.id + '/canvases/' + canvas.id,
        { headers, data: { nodes, edges: [] } });
      expect(saved.ok()).toBe(true);
      await page.goto(base + '/canvas/' + canvas.id);
      await page.locator('.otv-rail').waitFor();
    },
  };
}

test('OPEND-7216: inspect original assets without inserting nodes', async ({ desktop }) => {
  // This case asserts the full Downloads path. Leave the video profiles without that folder.
  if (platform === 'windows') await mkdir(join(desktop.home, 'Downloads'));
  const { app, page, origin, runtime } = await desktop.start();
  const { assets, open } = await workspace(page, origin, runtime);
  for (const [name, width, height] of [['portrait', 720, 1280], ['landscape', 1280, 720]]) {
    const png = await page.evaluate(([w, h]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#254659';
      ctx.fillRect(0, 0, w, h);
      ['red', 'lime', 'blue', 'yellow'].forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(i % 2 ? w - 150 : 0, i < 2 ? 0 : h - 150, 150, 150);
      });
      return canvas.toDataURL().split(',')[1];
    }, [width, height]);
    await writeFile(join(assets, name + '.png'), Buffer.from(png, 'base64'));
  }
  await open();
  await page.locator('.otv-rail').getByRole('button', { name: 'Assets' }).click();
  const tile = page.locator('.otv-asset-tile').filter({ hasText: 'portrait' });
  await expect(tile.locator('img')).toHaveJSProperty('complete', true);
  await capture(page, 'assets');
  await tile.click();
  const image = page.locator('.otv-lightbox-media');
  await expect(image).toHaveJSProperty('naturalHeight', 1280);
  await capture(page, 'portrait');
  await expect(image).toHaveJSProperty('naturalWidth', 720);
  await expect(image).toHaveCSS('object-fit', 'contain');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  const dest = join(desktop.home, 'saved.png');
  const save = page.locator('.otv-lightbox-bar').getByRole('button', { name: 'PNG' });
  const dialogs = await app.evaluateHandle(({ dialog }, dest) => {
    const paths = [];
    dialog.showSaveDialog = async (_, options) => {
      paths.push(options);
      if (paths.length === 1) return { canceled: true };
      return { canceled: false, filePath: paths.length === 2 ? dest + '/invalid.png' : dest };
    };
    return paths;
  }, dest);
  expect(await page.evaluate(() => window.__OPENTV_DESKTOP__.saveMedia(
    'https://example.invalid/api/projects/id/assets/file?path=portrait.png', 'untrusted'))).toBe(false);
  await save.click();
  await expect.poll(() => dialogs.evaluate(paths => paths.length)).toBe(1);
  await expect(save).toBeEnabled();
  await expect(page.locator('.otv-toast-stack')).toHaveCount(0);
  expect((await dialogs.jsonValue())[0]).toMatchObject({
    defaultPath: join(await app.evaluate(({ app }) => app.getPath('downloads')), 'portrait.png'),
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  await save.click();
  await expect(page.locator('.otv-toast-stack')).toContainText('Could not save');
  await capture(page, 'save-error');
  await save.click();
  await expect(page.locator('.otv-toast-stack')).toContainText('saved.png');
  expect(await readFile(dest)).toEqual(await readFile(join(assets, 'portrait.png')));
  await capture(page, 'portrait-saved');
  await page.locator('.otv-lightbox-bar').getByRole('button', { name: 'Close' }).click();
  await expect(image).toHaveCount(0);
  const preview = tile.locator('.otv-asset-tile-preview');
  await expect(preview).toHaveJSProperty('draggable', true);
  await expect(preview).toHaveCSS('cursor', 'grab');
  await preview.dragTo(page.locator('.otv-flow-wrap'), { targetPosition: { x: 485, y: 68 } });
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await expect(image).toHaveCount(0);
  await capture(page, 'dragged');
  await tile.getByRole('button', { name: 'Add to canvas' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test.describe('Native save', () => {
  for (const type of ['video', 'editor']) {
    test('OPEND-7398/7507: save and close a portrait ' + type + ' preview', async ({ desktop }) => {
      test.skip(missing, 'Requires FFmpeg');
      const { app, page, origin, health, runtime } = await desktop.start();
      const { assets, open } = await workspace(page, origin, runtime);
      const src = join(assets, 'cut.mp4');
      execFileSync(health.ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=360x640:r=24:d=1',
        '-c:v', 'libopenh264', '-pix_fmt', 'yuv420p', src]);
      const dest = join(desktop.home, 'saved.mp4');
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async (_, { filters }) => {
          if (filters?.[0].extensions[0] !== 'mp4') throw new Error('Missing MP4 filter');
          return { canceled: false, filePath };
        };
      }, dest);
      await open([{ id: 'cut', type, position: { x: 320, y: 130 }, data: {
        nodeType: type, status: 'completed', label: 'Cut', aspectRatio: '9:16',
        outputAssets: [{ id: 'clip', kind: 'video', relativePath: 'assets/cut.mp4', name: 'cut.mp4' }],
      } }]);
      await page.locator('.react-flow__node').hover();
      if (type === 'video') await page.getByRole('button', { name: 'Expand preview' }).click();
      else {
        await page.getByTestId('open-video-editor-btn').click();
        await page.getByText('Preview Cut', { exact: true }).click();
      }
      const bar = page.locator('.otv-lightbox-bar');
      await expect(bar).toBeVisible();
      await capture(page, type);
      await expect(bar).toHaveCSS('-webkit-app-region', 'no-drag');
      for (const button of await bar.getByRole('button').all()) {
        await expect(button).toHaveCSS('-webkit-app-region', 'no-drag');
      }
      await bar.getByText('MP4').click();
      await expect(page.locator('.otv-toast-stack')).toContainText('saved.mp4', { timeout: 5000 });
      expect(await readFile(dest)).toEqual(await readFile(src));
      if (platform === 'linux') {
        const reference = join(desktop.home, 'default-mode');
        await writeFile(reference, '');
        expect((await stat(dest)).mode & 0o777).toBe((await stat(reference)).mode & 0o777);
      }
      await capture(page, type + '-saved');
      await bar.getByRole('button', { name: 'Close' }).click();
      await expect(bar).toHaveCount(0);
    });
  }
});
