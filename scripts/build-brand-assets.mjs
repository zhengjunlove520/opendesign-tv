import { BRAND, BRAND_HOST } from '../shared/brand.ts';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'web', 'public');
const DESKTOP_BUILD_DIR = path.join(REPO_ROOT, 'desktop', 'build');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error('Could not locate Chrome/Chromium executable. Set CHROME_PATH.');
}

// OpenDesign outer ring with centered video play triangle (matches OpenDesign's adaptive favicon.svg)
const OPENDESIGN_RING_PATH =
  'M145.5 0C225.857 0 291 65.1426 291 145.5C291 225.857 225.857 291 145.5 291H19.3581C8.64385 291 0.000681982 282.358 0.000616442 271.644C0.000417939 239.193 1.50624e-09 174.523 0 145.5C0 65.1426 65.1426 5.2069e-06 145.5 0ZM145.501 29.1004C81.2147 29.1004 29.1004 81.2147 29.1004 145.501C29.1005 209.786 81.2147 261.9 145.501 261.9C209.786 261.9 261.9 209.786 261.9 145.501C261.9 81.2147 209.786 29.1004 145.501 29.1004Z';
const VIDEO_PLAY_PATH =
  'M116.4 92L199.6 139.5Q210 145.5 199.6 151.5L116.4 199Q106 205 106 193V98Q106 86 116.4 92Z';

// Primary OpenTV favicon SVG (transparent background, dark/light adaptive matching OpenDesign)
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 323 323"><style>:root{color:#202020}@media(prefers-color-scheme:dark){:root{color:#f2f2f2}}</style><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="currentColor"/><path d="${VIDEO_PLAY_PATH}" fill="currentColor"/></svg>
`;

// Static dark-ink favicon SVG for transparent raster favicons (16x16, 32x32, .ico)
const RASTER_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 323 323"><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#202020"/><path d="${VIDEO_PLAY_PATH}" fill="#202020"/></svg>
`;

// App / touch icon SVG (clean OpenDesign off-white tile + dark mark for apple-touch-icon & PWA)
const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 360"><rect width="360" height="360" fill="#fafafa"/><g transform="translate(34.5 34.5)"><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#202020"/><path d="${VIDEO_PLAY_PATH}" fill="#202020"/></g></svg>
`;

// Desktop macOS/Windows squircle icon SVG
const DESKTOP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect x="28" y="28" width="456" height="456" rx="104" fill="#fafafa" stroke="#e4e4e7" stroke-width="4"/><g transform="translate(103 103) scale(1.0515)"><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#18181b"/><path d="${VIDEO_PLAY_PATH}" fill="#18181b"/></g></svg>
`;

// White-ink symbol for dark OG cards
const OG_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 323 323" width="40" height="40"><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#ffffff"/><path d="${VIDEO_PLAY_PATH}" fill="#ffffff"/></svg>`;

// Safari pinned-tab monochrome SVG (black fill only)
const MASK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 323 323"><path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#000"/><path d="${VIDEO_PLAY_PATH}" fill="#000"/></svg>
`;

/** Pack PNG buffers into a standard multi-size Windows/browser .ico container. */
function packPngIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;

  for (const { size, buffer } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // color palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.buffer)]);
}

async function fileToDataUri(filePath, mime) {
  const buf = await readFile(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function buildOgHtml({ locale, canvasPreviewUri, neonThumbUri, changanThumbUri }) {
  const isZh = locale === 'zh';
  const badgeText = isZh
    ? `Higgsfield &amp; LibTV 开源替代 · ${BRAND_HOST}`
    : `Open-Source Higgsfield &amp; LibTV Alternative · ${BRAND_HOST}`;
  const headline = isZh
    ? '让推理 Agent 导演每一帧<br><span class="accent">1/10 成本</span>做出生产级短剧与漫剧'
    : 'Code-to-Everything AI Video Studio<br><span class="accent">1/10-Cost</span> Short Dramas &amp; Motion Comics';
  const subcopy = isZh
    ? '无限画布与故事板双视图 · GPT 6.3 Astra / Codex / Antigravity 编排 MiniMax H3、HappyWan 与 MAGI-2，本地文件夹即工程，一键合成带 SRT 字幕的成品 MP4。'
    : 'Infinite Canvas ↔ Storyboard Studio · Pair GPT 6.3 Astra, Codex &amp; Antigravity with MiniMax H3 ($0.015/s), HappyWan &amp; MAGI-2. Local-first projects, built-in MCP tools &amp; FFmpeg SRT export.';
  const pills = isZh
    ? ['MiniMax H3 $0.015/s', 'HappyWan $0.045/s', 'MAGI-2', '内置 MCP 工具']
    : ['MiniMax H3 $0.015/s', 'HappyWan $0.045/s', 'MAGI-2', 'Built-in MCP Tools'];
  const stat1Label = isZh ? '实测视频降本' : 'Verified Video Savings';
  const stat1Val = isZh ? '最高省 76%' : 'Up to 76% Less';
  const stat2Label = isZh ? '单集 60s 预算' : '60s Episode Cost';
  const stat2Val = '~$1.50 – $3.50';
  const caption1 = isZh ? '霓虹雨夜 · 9:16 短剧 ($0.338)' : 'Neon Rain · 9:16 Drama ($0.338)';
  const caption2 = isZh ? '赛博长安 · 16:9 漫剧 (Codex)' : 'Cyber Chang’an · Comic (Codex)';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px;
    height: 630px;
    overflow: hidden;
    background: #0a0a0f;
    color: #f4f4f8;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Inter", "Segoe UI", sans-serif;
  }
  .card {
    position: relative;
    width: 1200px;
    height: 630px;
    padding: 44px 48px;
    display: grid;
    grid-template-columns: 1.05fr 0.95fr;
    gap: 34px;
    align-items: center;
    background:
      radial-gradient(640px 420px at 14% 12%, rgba(110, 86, 207, 0.28), transparent 70%),
      radial-gradient(540px 380px at 88% 84%, rgba(34, 211, 238, 0.16), transparent 72%),
      linear-gradient(145deg, #0b0b11 0%, #12121b 100%);
  }
  .grid-dots {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255,255,255,0.08) 1px, transparent 1px);
    background-size: 22px 22px;
    opacity: 0.45;
    pointer-events: none;
  }
  .left {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .logo-box {
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .brand-name {
    font-size: 22px;
    font-weight: 800;
    letter-spacing: -0.4px;
    color: #ffffff;
  }
  .brand-name span { color: #9c88ff; }
  .pill-top {
    display: inline-flex;
    align-items: center;
    padding: 5px 12px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    color: #c8beff;
    background: rgba(110, 86, 207, 0.2);
    border: 1px solid rgba(139, 117, 255, 0.38);
  }
  h1 {
    font-size: ${isZh ? '37px' : '31.5px'};
    line-height: 1.24;
    font-weight: 800;
    letter-spacing: -0.6px;
    color: #ffffff;
  }
  h1 .accent {
    background: linear-gradient(90deg, #a794ff 0%, #38e1f5 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  .sub {
    font-size: 15.5px;
    line-height: 1.55;
    color: #b4b6c5;
    max-width: 560px;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .tag {
    padding: 6px 11px;
    border-radius: 8px;
    font-size: 12.5px;
    font-weight: 600;
    color: #e4e6f2;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
  }
  .stats {
    display: flex;
    gap: 14px;
    margin-top: 4px;
  }
  .stat {
    flex: 1;
    padding: 12px 14px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.09);
  }
  .stat-label {
    font-size: 11.5px;
    color: #9397ab;
    margin-bottom: 4px;
  }
  .stat-val {
    font-size: 18px;
    font-weight: 800;
    color: #4ade80;
  }
  .stat:nth-child(2) .stat-val { color: #38e1f5; }
  .right {
    position: relative;
    z-index: 2;
    height: 540px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .studio-frame {
    position: relative;
    width: 100%;
    border-radius: 16px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 28px 70px rgba(0, 0, 0, 0.68);
    background: #14141b;
  }
  .studio-bar {
    height: 24px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    gap: 6px;
    background: #1a1a24;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; }
  .dot-r { background: #ff5f57; }
  .dot-y { background: #febc2e; }
  .dot-g { background: #28c840; }
  .studio-img {
    display: block;
    width: 100%;
    height: 325px;
    object-fit: cover;
    object-position: left top;
  }
  .thumbs-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 14px;
  }
  .thumb-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px;
    border-radius: 12px;
    background: rgba(20, 20, 29, 0.94);
    border: 1px solid rgba(255, 255, 255, 0.12);
  }
  .thumb-card img {
    width: 58px;
    height: 58px;
    border-radius: 8px;
    object-fit: cover;
    flex-shrink: 0;
  }
  .thumb-meta {
    font-size: 12px;
    font-weight: 700;
    color: #f4f4f8;
    line-height: 1.35;
  }
  .thumb-sub {
    font-size: 11px;
    color: #969ab0;
    margin-top: 2px;
    font-weight: 500;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="grid-dots"></div>
    <div class="left">
      <div class="brand-row">
        <div class="logo-box">${OG_MARK_SVG}</div>
        <div class="brand-name">Open<span>TV</span></div>
        <div class="pill-top">${badgeText}</div>
      </div>
      <h1>${headline}</h1>
      <p class="sub">${subcopy}</p>
      <div class="tags">
        ${pills.map((p) => `<span class="tag">${p}</span>`).join('')}
      </div>
      <div class="stats">
        <div class="stat">
          <div class="stat-label">${stat1Label}</div>
          <div class="stat-val">${stat1Val}</div>
        </div>
        <div class="stat">
          <div class="stat-label">${stat2Label}</div>
          <div class="stat-val">${stat2Val}</div>
        </div>
      </div>
    </div>
    <div class="right">
      <div class="studio-frame">
        <div class="studio-bar">
          <span class="dot dot-r"></span>
          <span class="dot dot-y"></span>
          <span class="dot dot-g"></span>
        </div>
        <img class="studio-img" src="${canvasPreviewUri}" />
      </div>
      <div class="thumbs-row">
        <div class="thumb-card">
          <img src="${neonThumbUri}" />
          <div>
            <div class="thumb-meta">${caption1}</div>
            <div class="thumb-sub">Nano Banana 3 + H3 + HappyWan</div>
          </div>
        </div>
        <div class="thumb-card">
          <img src="${changanThumbUri}" />
          <div>
            <div class="thumb-meta">${caption2}</div>
            <div class="thumb-sub">GPT Image 2.5 + H3 + MAGI-2</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function main() {
  await mkdir(PUBLIC_DIR, { recursive: true });
  await mkdir(DESKTOP_BUILD_DIR, { recursive: true });

  await writeFile(path.join(PUBLIC_DIR, 'favicon.svg'), FAVICON_SVG, 'utf8');
  await writeFile(path.join(PUBLIC_DIR, 'mask-icon.svg'), MASK_ICON_SVG, 'utf8');

  const chromePath = findChrome();
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  });

  try {
    const page = await browser.newPage();

    const renderSvgToPng = async (svgMarkup, size, destPath) => {
      const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;">${svgMarkup.replace('<svg ', '<svg style="width:100%;height:100%;display:block;" ')}</body></html>`;
      await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.screenshot({ path: destPath, omitBackground: true });
    };

    const p16 = path.join(PUBLIC_DIR, 'favicon-16x16.png');
    const p32 = path.join(PUBLIC_DIR, 'favicon-32x32.png');
    const p180 = path.join(PUBLIC_DIR, 'apple-touch-icon.png');
    const p192 = path.join(PUBLIC_DIR, 'icon-192.png');
    const p512 = path.join(PUBLIC_DIR, 'icon-512.png');
    const p1024 = path.join(DESKTOP_BUILD_DIR, 'icon.png');

    await renderSvgToPng(RASTER_FAVICON_SVG, 16, p16);
    await renderSvgToPng(RASTER_FAVICON_SVG, 32, p32);
    await renderSvgToPng(APP_ICON_SVG, 180, p180);
    await renderSvgToPng(APP_ICON_SVG, 192, p192);
    await renderSvgToPng(APP_ICON_SVG, 512, p512);
    await renderSvgToPng(DESKTOP_ICON_SVG, 1024, p1024);

    // Pack favicon.ico (16x16 + 32x32)
    const icoBuffer = packPngIco([
      { size: 16, buffer: await readFile(p16) },
      { size: 32, buffer: await readFile(p32) },
    ]);
    await writeFile(path.join(PUBLIC_DIR, 'favicon.ico'), icoBuffer);

    // Build macOS .icns if iconutil is available
    if (process.platform === 'darwin') {
      const iconsetTmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-iconset-'));
      const iconsetDir = path.join(iconsetTmp, 'icon.iconset');
      await mkdir(iconsetDir, { recursive: true });
      const iconsetSizes = [
        [16, 'icon_16x16.png'],
        [32, 'icon_16x16@2x.png'],
        [32, 'icon_32x32.png'],
        [64, 'icon_32x32@2x.png'],
        [128, 'icon_128x128.png'],
        [256, 'icon_128x128@2x.png'],
        [256, 'icon_256x256.png'],
        [512, 'icon_256x256@2x.png'],
        [512, 'icon_512x512.png'],
        [1024, 'icon_512x512@2x.png'],
      ];
      for (const [sz, name] of iconsetSizes) {
        await renderSvgToPng(DESKTOP_ICON_SVG, sz, path.join(iconsetDir, name));
      }
      try {
        await execFileAsync('iconutil', [
          '-c',
          'icns',
          iconsetDir,
          '-o',
          path.join(DESKTOP_BUILD_DIR, 'icon.icns'),
        ]);
      } catch (err) {
        console.warn('iconutil skipped:', err?.message || err);
      } finally {
        await rm(iconsetTmp, { recursive: true, force: true });
      }
    }

    // Render 1200x630 OG images (zh-CN + en-US)
    const canvasPreviewUri = await fileToDataUri(
      path.join(REPO_ROOT, 'docs', 'assets', 'canvas-workspace.png'),
      'image/png',
    );
    const neonThumbUri = await fileToDataUri(
      path.join(REPO_ROOT, 'examples', 'short-drama-neon-rain', 'thumb-1.png'),
      'image/png',
    );
    const changanThumbUri = await fileToDataUri(
      path.join(REPO_ROOT, 'examples', 'comic-drama-cyber-changan', 'thumb-1.png'),
      'image/png',
    );

    await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
    await page.setContent(
      buildOgHtml({ locale: 'zh', canvasPreviewUri, neonThumbUri, changanThumbUri }),
      { waitUntil: 'load' },
    );
    await page.screenshot({ path: path.join(PUBLIC_DIR, 'og-image.png') });

    await page.setContent(
      buildOgHtml({ locale: 'en', canvasPreviewUri, neonThumbUri, changanThumbUri }),
      { waitUntil: 'load' },
    );
    await page.screenshot({ path: path.join(PUBLIC_DIR, 'og-image-en.png') });

    console.log(`Generated ${BRAND.displayName} icons & OG cards in web/public/ and desktop/build/.`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
