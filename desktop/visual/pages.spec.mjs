import { BRAND } from '../../shared/brand.ts';
import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const origin = 'http://127.0.0.1:4173';
const dist = new URL('../../web/dist/', import.meta.url);
const date = '2026-01-01T12:00:00.000Z';
const canvas = {
  id: 'scene', projectId: 'film', name: 'Scene 1', schemaVersion: 1, revision: '1',
  nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 }, createdAt: date, updatedAt: date,
};
const project = {
  id: 'film', name: 'The Last Train', kind: 'video', schemaVersion: 1, rootDir: '/projects/film',
  createdAt: date, updatedAt: date, activeCanvasId: canvas.id, aspectRatio: '16:9',
  canvases: [{ id: canvas.id, name: canvas.name, file: 'scene.json', nodeCount: 0 }],
  tags: [], totalCostUsd: 0, linkedExternal: false,
};

async function offlineStudio(page, theme) {
  const responses = {
    '/tracking/config': { spmA: null, enabled: false },
    '/assets': { assets: [] },
    '/projects/film/assets': { assets: [] },
    '/health': { ok: true, version: '0.0.0', projectsDir: '/projects' },
    '/settings': { settings: {
      theme, locale: 'en-US', telemetryEnabled: false, defaultModels: {}, defaultAgent: { agentId: 'local' },
      defaultAspectRatio: '16:9', defaultResolution: '720p', customAgentModels: {},
    } },
    '/account/status': { account: { signedIn: false } },
    '/projects': { projects: [project] },
    '/projects/film': { project, activeCanvas: canvas, canvases: [canvas] },
    '/projects/film/canvases/scene': { canvas },
    '/projects/film/agent/sessions': { sessions: [] },
    '/jobs': { jobs: [] },
    '/github-stars': { repository: BRAND.repositorySlug, stars: 12345, fetchedAt: date },
    '/providers': { providers: [] },
    '/models': { models: [], warnings: [] },
    '/templates': { templates: [] },
    '/agent/tasks': { tasks: [] },
    '/agents': { agents: [] },
    '/mcp/config': { newHosts: [] },
  };
  await page.emulateMedia({ colorScheme: theme });
  await page.clock.setFixedTime(new Date('2026-01-02T12:00:00Z'));
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.slice(4);
      if (path === '/events') return route.fulfill({ status: 204 });
      if (!Object.hasOwn(responses, path)) {
        throw new Error('Missing visual fixture for ' + path);
      }
      return route.fulfill({ json: responses[path] });
    }
    const file = request.isNavigationRequest() ? 'index.html' : url.pathname.slice(1);
    const asset = new URL(file, dist);
    if (!asset.href.startsWith(dist.href)) return route.abort();
    return route.fulfill({ path: fileURLToPath(asset) });
  });
}

for (const [name, path, selector, theme] of [
  ['home', '/', '[data-testid="new-canvas-card"]', 'light'],
  ['projects', '/projects', '[data-testid="project-card-film"]', 'dark'],
  ['about', '/settings/about', '.otv-sc-about-hero', 'light'],
  ['help', '/settings/help', '.otv-sc-page-title', 'dark'],
  ['canvas', '/projects/film/canvas/scene', '.otv-rail', 'dark'],
]) {
  test(name + ' in ' + theme + ' mode', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await offlineStudio(page, theme);
    await page.goto(origin + path);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator(selector)).toBeVisible();
    if (name === 'home') {
      // The launcher loads in its own Suspense boundary after the home cards.
      await expect(page.getByTestId('voice-companion-hud').locator('.otv-sk-mini-orb')).toBeVisible();
      await expect(page.getByTestId('github-stars-link')).toHaveText('12.3K');
      await expect(page.locator('.otv-featured-cover img').first()).toBeVisible();
    }
    if (name === 'home' || name === 'projects') {
      // Wait for the project returned by /api/projects, then decode artwork in
      // the screenshot area. Offscreen lazy images may never start loading.
      const card = name === 'home' ? page.locator('.otv-recent-project') : page.getByTestId('project-card-film');
      await expect(card).toContainText(project.name);
      await expect(card.locator('img')).toBeVisible();
      await page.locator('img:visible').evaluateAll(async images => {
        await Promise.all(images.filter(image => {
          const { bottom, top, left, right } = image.getBoundingClientRect();
          return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
        }).map(image => image.decode()));
      });
    }
    if (name === 'canvas') {
      // The rail renders before either lazy workspace pane has loaded.
      await expect(page.locator('.otv-empty-canvas-box')).toBeVisible();
      await expect(page.getByTestId('agent-empty-state')).toBeVisible();
    }
    if (name === 'about') {
      // The version mask must keep the same bounds across release channels.
      await page.addStyleTag({ content: '.otv-sc-about-hero .otv-sc-pill { width: 144px; overflow: hidden; }' });
    }
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(name + '-' + theme + '.png', {
      mask: [page.locator('.otv-sc-about-hero .otv-sc-pill')],
    });
    expect(errors).toEqual([]);
  });
}
