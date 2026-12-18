import { BRAND, BRAND_HOST, BRAND_KEYWORDS, DISPLAY_NAMES, LEGACY_STORAGE_PREFIXES, resolveGitHubRepository } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { glob, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startTestViteProxy } from './helpers/vite-loader.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { createServer } from '../server/index.ts';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

test('MCP copy in both locales avoids fixed tool totals and numeric fallbacks', async () => {
  const fixedTotal = /\d+\+?[\s-]*(?:个\s*)?(?:(?:atomic|headless|built-in|原子|内置|opentv_\*)\s*)?(?:MCP\s*)?(?:tools?\b|工具)/i;
  const fixedFallback = /(?:toolCount|tools\??\.length)\s*(?:\?\?|\|\|)\s*[1-9]\d*/i;
  for await (const file of glob([
    'web/src/**/*.{ts,tsx}', 'web/index.html', 'scripts/build-brand-assets.mjs',
    'integrations/dsh/plugin/package.json', 'server/mcp/tools.ts',
    '.claude-plugin/*.json', '.codex-plugin/*.json', '.cursor-plugin/*.json',
  ], { cwd: REPO_ROOT })) {
    const source = await readFile(path.join(REPO_ROOT, file), 'utf8');
    for (const [index, line] of source.split('\n').entries()) {
      const location = `${file}:${index + 1}`;
      if (/mcp|opentv_/i.test(line)) {
        assert.doesNotMatch(line, fixedTotal, location);
      }
      if (file.endsWith('McpView.tsx') || /mcpConfig|verification|probe/i.test(line)) {
        assert.doesNotMatch(line, fixedFallback, location);
      }
    }
  }
});

async function checkCrawlerUrls(server: string, origin: string) {
  const robots = await (await fetch(new URL('/robots.txt', server))).text();
  assert.equal(robots.match(/^Sitemap: (.+)$/m)?.[1], origin + '/sitemap.xml');
  const xml = await (await fetch(new URL('/sitemap.xml', server))).text();
  assert.equal(xml.match(/<loc>([^<]+)<\/loc>/)?.[1], origin + '/');
  assert.deepEqual(Array.from(xml.matchAll(/<xhtml:link [^>]*href="([^"]+)"/g), m => m[1]), [
    origin + '/?lang=zh', origin + '/?lang=en', origin + '/',
  ]);
}

test('Vite dev serves the committed brand manifest and boot metadata', async t => {
  const vite = await startTestViteProxy(t);
  const origin = vite.resolvedUrls!.local[0];
  const response = await fetch(new URL('/site.webmanifest', origin));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).short_name, BRAND.shortName);
  await checkCrawlerUrls(origin, BRAND.websiteUrl);
  const html = await (await fetch(origin)).text();
  assert.ok(html.includes(`<title>${BRAND.displayName}`));
  for (const prefix of LEGACY_STORAGE_PREFIXES) assert.ok(html.includes(prefix + 'theme'));
});

test('Studio SEO TDK, OG tags, Structured Data, and Icon Assets', async () => {
  const indexPath = path.join(WEB_DIST_DIR, 'index.html');
  assert.ok(existsSync(indexPath), 'web/dist/index.html must exist (run npm run build)');
  const html = await readFile(indexPath, 'utf8');
  const manifest = JSON.parse(await readFile(path.join(WEB_DIST_DIR, 'site.webmanifest'), 'utf8'));
  assert.ok(manifest.name.startsWith(BRAND.displayName + ' — '));
  assert.equal(manifest.short_name, BRAND.shortName);

  // Core TDK & canonical/alternates
  assert.ok(html.match(/<title>([^<]*)<\/title>/i)?.[1].includes(BRAND.displayName));
  assert.match(html, /<meta\s+name="description"\s+content="[^"]{40,}"/i);
  assert.ok(html.match(/<meta\s+name="keywords"\s+content="([^"]*)"/i)?.[1].startsWith(BRAND_KEYWORDS + ','));
  assert.ok(html.includes(`<link rel="canonical" href="${BRAND.websiteUrl}/"`));
  assert.match(html, /hreflang="zh-CN"/i);
  assert.match(html, /hreflang="en"/i);

  // Open Graph & Twitter Cards
  assert.match(html, /property="og:title"/i);
  assert.match(html, /property="og:description"/i);
  assert.ok(html.includes(`property="og:image" content="${BRAND.websiteUrl}/og-image.png"`));
  assert.match(html, /property="og:image:width"\s+content="1200"/i);
  assert.match(html, /property="og:image:height"\s+content="630"/i);
  assert.match(html, /name="twitter:card"\s+content="summary_large_image"/i);
  assert.ok(html.includes(`name="twitter:image" content="${BRAND.websiteUrl}/og-image-en.png"`));

  // JSON-LD SoftwareApplication
  const jsonLd = html.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  assert.ok(jsonLd, 'Expected application/ld+json in the built HTML');
  const application = JSON.parse(jsonLd[1]);
  assert.equal(application['@type'], 'SoftwareApplication');
  assert.equal(application.name, BRAND.displayName);
  assert.deepEqual(application.alternateName, [...DISPLAY_NAMES.slice(1), BRAND_HOST]);

  // Favicons & Manifest links
  for (const href of [
    '/favicon.svg',
    '/favicon-32x32.png',
    '/favicon-16x16.png',
    '/favicon.ico',
    '/apple-touch-icon.png',
    '/mask-icon.svg',
    '/site.webmanifest',
  ]) {
    assert.ok(html.includes(`href="${href}"`), `Expected link href="${href}" in web/dist/index.html`);
  }

  // Desktop Electron icon assets exist
  assert.ok(existsSync(path.join(REPO_ROOT, 'desktop', 'build', 'icon.png')));
  if (process.platform === 'darwin') {
    assert.ok(existsSync(path.join(REPO_ROOT, 'desktop', 'build', 'icon.icns')));
  }

  // Serve built assets over HTTP and verify MIME types & non-empty payloads
  const tmpProjects = await mkdtemp(path.join(os.tmpdir(), 'opentv-seo-proj-'));
  const tmpCfg = await mkdtemp(path.join(os.tmpdir(), 'opentv-seo-cfg-'));
  const prevOrigin = process.env.OPENTV_PUBLIC_ORIGIN;
  process.env.OPENTV_PUBLIC_ORIGIN = 'https://tv.example.com';

  const handle = await createServer({
    port: 0,
    host: '127.0.0.1',
    projectsDir: tmpProjects,
    configPath: path.join(tmpCfg, 'config.json'),
    webDistDir: WEB_DIST_DIR,
    enableWatcher: false,
  });

  try {
    const { url } = await handle.listen(0, '127.0.0.1');

    await checkCrawlerUrls(url, 'https://tv.example.com');
    const rootRes = await fetch(url);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.includes('https://tv.example.com/og-image.png'), 'OPENTV_PUBLIC_ORIGIN should rewrite canonical/OG URLs');

    const assetChecks: Array<[string, string, number]> = [
      ['/favicon.svg', 'image/svg+xml', 200],
      ['/mask-icon.svg', 'image/svg+xml', 150],
      ['/favicon-16x16.png', 'image/png', 100],
      ['/favicon-32x32.png', 'image/png', 200],
      ['/favicon.ico', 'image/x-icon', 500],
      ['/apple-touch-icon.png', 'image/png', 1000],
      ['/icon-192.png', 'image/png', 1000],
      ['/icon-512.png', 'image/png', 2000],
      ['/og-image.png', 'image/png', 50_000],
      ['/og-image-en.png', 'image/png', 50_000],
      ['/site.webmanifest', 'application/manifest+json', 100],
      ['/robots.txt', 'text/plain', 30],
      ['/sitemap.xml', 'application/xml', 100],
    ];

    for (const [assetPath, expectedMime, minBytes] of assetChecks) {
      const res = await fetch(`${url}${assetPath}`);
      assert.equal(res.status, 200, `Expected HTTP 200 for ${assetPath}`);
      const contentType = res.headers.get('content-type') || '';
      assert.ok(contentType.includes(expectedMime), `Expected ${expectedMime} for ${assetPath}, got ${contentType}`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.ok(buf.byteLength >= minBytes, `${assetPath} too small: ${buf.byteLength} bytes`);
    }
  } finally {
    if (prevOrigin === undefined) delete process.env.OPENTV_PUBLIC_ORIGIN;
    else process.env.OPENTV_PUBLIC_ORIGIN = prevOrigin;
    await handle.close();
    await rm(tmpProjects, { recursive: true, force: true });
    await rm(tmpCfg, { recursive: true, force: true });
  }
});

test('Studio runtime SEO TDK, ?lang=en switch, theme-color, and Settings title in headless Chrome', async (t) => {
  const chromePath = resolveChromeBinary();
  if (!chromePath) {
    t.skip('No Chrome/Chromium binary found on host');
    return;
  }

  const tmpProjects = await mkdtemp(path.join(os.tmpdir(), 'opentv-seo-rt-proj-'));
  const tmpCfg = await mkdtemp(path.join(os.tmpdir(), 'opentv-seo-rt-cfg-'));
  const handle = await createServer({
    port: 0,
    host: '127.0.0.1',
    projectsDir: tmpProjects,
    configPath: path.join(tmpCfg, 'config.json'),
    webDistDir: WEB_DIST_DIR,
    enableWatcher: false,
  });

  const browser = await launchBrowser(t, {
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  });

  t.after(async () => {
    await handle.close();
    await rm(tmpProjects, { recursive: true, force: true });
    await rm(tmpCfg, { recursive: true, force: true });
  });
  {
    const { url } = await handle.listen(0, '127.0.0.1');
    const page = await browser.newPage();
    const repository = resolveGitHubRepository(process.env);
    // Keep the settings and metadata checks independent of GitHub availability.
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.url() === `https://api.github.com/repos/${repository}`) {
        void request.respond({
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ stargazers_count: 42 }),
        });
      } else if (request.url().startsWith('https://api.github.com/')) {
        void request.abort();
      } else {
        void request.continue();
      }
    });
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const http500s: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });
    page.on('response', (res) => {
      if (res.status() >= 500) http500s.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(`${url}/?lang=zh`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('[data-testid="home-view"]', { timeout: 15_000 });

    assert.equal(await page.$eval('[data-testid="github-stars-link"]', link => link.getAttribute('href')),
      `https://github.com/${repository}`);

    const zhMeta = await page.evaluate(() => {
      const getMeta = (attr: 'name' | 'property', key: string) =>
        document.querySelector(`meta[${attr}="${key}"]`)?.getAttribute('content') ?? '';
      const ldRaw = document.querySelector('script[type="application/ld+json"]')?.textContent ?? '';
      let ldType = '';
      try {
        ldType = String((JSON.parse(ldRaw) as { '@type'?: string })['@type'] ?? '');
      } catch {
        ldType = '';
      }
      return {
        title: document.title,
        lang: document.documentElement.getAttribute('lang'),
        description: getMeta('name', 'description'),
        keywords: getMeta('name', 'keywords'),
        ogImage: getMeta('property', 'og:image'),
        twitterCard: getMeta('name', 'twitter:card'),
        themeColor: getMeta('name', 'theme-color'),
        faviconSvgHref: document.querySelector('link[rel="icon"][type="image/svg+xml"]')?.getAttribute('href') ?? '',
        ldType,
      };
    });

    assert.ok(zhMeta.title.includes(BRAND.displayName), `Unexpected zh title: ${zhMeta.title}`);
    assert.ok(
      zhMeta.title.includes('Open-Source Alternative to Higgsfield & LibTV'),
      `Unexpected zh title: ${zhMeta.title}`,
    );
    assert.ok(!zhMeta.description.includes('开源版'), `zh description should say 开源替代, got: ${zhMeta.description}`);
    assert.equal(zhMeta.lang, 'zh-CN');
    assert.ok(zhMeta.keywords.startsWith(BRAND_KEYWORDS + ','));
    assert.ok(zhMeta.description.length >= 40);
    assert.ok(zhMeta.ogImage.endsWith('/og-image.png'), `Unexpected og:image: ${zhMeta.ogImage}`);
    assert.equal(zhMeta.twitterCard, 'summary_large_image');
    assert.equal(zhMeta.faviconSvgHref, '/favicon.svg');
    assert.equal(zhMeta.ldType, 'SoftwareApplication');

    // Theme toggle in bottom-left user popover syncs meta[name="theme-color"]
    await page.click('[data-testid="sidebar-user-btn"]');
    await page.waitForSelector('[data-slot="dark-mode-option"][data-mode="light"]', { timeout: 5_000 });
    await page.click('[data-slot="dark-mode-option"][data-mode="light"]');
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'light',
      { timeout: 5_000 },
    );
    const lightThemeColor = await page.evaluate(
      () => document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? '',
    );
    assert.notEqual(lightThemeColor, zhMeta.themeColor);
    assert.equal(lightThemeColor, '#f7f8fa');
    await page.click('[data-slot="dark-mode-option"][data-mode="dark"]');

    // Settings center updates document.title
    await page.click('[data-testid="sidebar-settings-btn"]');
    await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
    await page.waitForFunction(() => document.title.includes('设置中心'), { timeout: 5_000 });

    // ?lang=en switches TDK + OG locale/image cleanly
    await page.goto(`${url}/?lang=en`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('[data-testid="home-view"]', { timeout: 15_000 });
    await page.waitForFunction(
      () => document.documentElement.getAttribute('lang') === 'en',
      { timeout: 5_000 },
    );
    const enMeta = await page.evaluate(() => {
      const getMeta = (attr: 'name' | 'property', key: string) =>
        document.querySelector(`meta[${attr}="${key}"]`)?.getAttribute('content') ?? '';
      return {
        title: document.title,
        lang: document.documentElement.getAttribute('lang'),
        ogLocale: getMeta('property', 'og:locale'),
        keywords: getMeta('name', 'keywords'),
        ogImage: getMeta('property', 'og:image'),
      };
    });
    assert.equal(enMeta.lang, 'en');
    assert.ok(enMeta.keywords.startsWith(BRAND_KEYWORDS + ','));
    assert.ok(
      enMeta.title.includes('Open-Source Alternative to Higgsfield & LibTV'),
      `Unexpected en title: ${enMeta.title}`,
    );
    assert.equal(enMeta.ogLocale, 'en_US');
    assert.ok(enMeta.ogImage.endsWith('/og-image-en.png'), `Unexpected en og:image: ${enMeta.ogImage}`);

    assert.equal(consoleErrors.length, 0, `Console errors:\n${consoleErrors.join('\n')}`);
    assert.equal(pageErrors.length, 0, `Page errors:\n${pageErrors.join('\n')}`);
    assert.equal(http500s.length, 0, `HTTP >= 500 errors:\n${http500s.join('\n')}`);
  }
});
