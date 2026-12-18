import { BRAND } from '../shared/brand.ts';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error('Could not locate Chrome/Chromium executable. Set CHROME_PATH.');
}

async function fileToDataUri(relPath, mime) {
  const buf = await readFile(path.join(REPO_ROOT, relPath));
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function extractAgentIconUri(relPath) {
  const svg = await readFile(path.join(REPO_ROOT, relPath), 'utf8');
  const match = svg.match(/(?:xlink:href|href)="(data:[^"]+)"/);
  if (match) return match[1];
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

const OPENDESIGN_RING_PATH =
  'M145.5 0C225.857 0 291 65.1426 291 145.5C291 225.857 225.857 291 145.5 291H19.3581C8.64385 291 0.000681982 282.358 0.000616442 271.644C0.000417939 239.193 1.50624e-09 174.523 0 145.5C0 65.1426 65.1426 5.2069e-06 145.5 0ZM145.501 29.1004C81.2147 29.1004 29.1004 81.2147 29.1004 145.501C29.1005 209.786 81.2147 261.9 145.501 261.9C209.786 261.9 261.9 209.786 261.9 145.501C261.9 81.2147 209.786 29.1004 145.501 29.1004Z';
const VIDEO_PLAY_PATH =
  'M116.4 92L199.6 139.5Q210 145.5 199.6 151.5L116.4 199Q106 205 106 193V98Q106 86 116.4 92Z';

function buildHtml(assets) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1600px;
    height: 900px;
    overflow: hidden;
    background: #07090e;
    color: #f3f5fa;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .board {
    position: relative;
    width: 1600px;
    height: 900px;
    padding: 32px 38px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background:
      radial-gradient(680px 440px at 14% 16%, rgba(124, 92, 255, 0.17), transparent 72%),
      radial-gradient(660px 500px at 49% 48%, rgba(52, 211, 153, 0.12), transparent 74%),
      radial-gradient(620px 440px at 88% 22%, rgba(245, 196, 81, 0.13), transparent 72%),
      radial-gradient(560px 380px at 84% 86%, rgba(56, 189, 248, 0.11), transparent 72%),
      linear-gradient(160deg, #080a10 0%, #0d1018 52%, #090c13 100%);
  }

  .dot-grid {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255, 255, 255, 0.085) 1px, transparent 1px);
    background-size: 24px 24px;
    opacity: 0.42;
    pointer-events: none;
  }

  .frame-border {
    position: absolute;
    inset: 0;
    border: 1px solid rgba(255, 255, 255, 0.08);
    pointer-events: none;
  }

  /* HEADER */
  .header {
    position: relative;
    z-index: 5;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 20px;
  }

  .header-left {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .eyebrow-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .brand-mark {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px 4px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.12);
    font-size: 12px;
    font-weight: 750;
    color: #ffffff;
    letter-spacing: -0.1px;
  }
  .brand-mark span { color: #a794ff; }

  .eyebrow {
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 1.55px;
    text-transform: uppercase;
    color: #8f99b2;
  }

  .title {
    font-size: 29.5px;
    font-weight: 800;
    letter-spacing: -0.8px;
    line-height: 1.12;
    color: #ffffff;
    white-space: nowrap;
  }

  .title .gold {
    background: linear-gradient(92deg, #f7d06b 0%, #f59e0b 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .title .mint {
    background: linear-gradient(92deg, #5eead4 0%, #34d399 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .header-pills {
    display: flex;
    align-items: center;
    gap: 9px;
    padding-bottom: 3px;
    flex-shrink: 0;
  }

  .hpill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 13px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 650;
    color: #e4e8f4;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.11);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .hpill .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .hpill.violet .dot { background: #a78bfa; box-shadow: 0 0 8px #a78bfa; }
  .hpill.emerald .dot { background: #34d399; box-shadow: 0 0 8px #34d399; }
  .hpill.gold .dot { background: #fbbf24; box-shadow: 0 0 8px #fbbf24; }

  /* MAIN PIPELINE GRID: total width = 1524px (1600 - 76) */
  /* Columns: 306 + 468 + 362 + 286 = 1422; 3 gaps * 34 = 102 -> 1524px exact */
  .pipeline-wrap {
    position: relative;
    z-index: 4;
    flex: 1;
    display: grid;
    grid-template-columns: 306px 468px 362px 286px;
    gap: 34px;
    align-items: stretch;
    margin: 20px 0 16px;
  }

  .flow-overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 20;
    overflow: visible;
  }

  /* STAGE CARD BASE */
  .stage {
    position: relative;
    border-radius: 20px;
    padding: 18px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: linear-gradient(180deg, rgba(22, 26, 38, 0.88) 0%, rgba(13, 16, 25, 0.94) 100%);
    border: 1px solid rgba(255, 255, 255, 0.1);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  }

  .stage.hero {
    background: linear-gradient(180deg, rgba(17, 29, 34, 0.94) 0%, rgba(10, 16, 24, 0.98) 100%);
    border: 1px solid rgba(52, 211, 153, 0.36);
    box-shadow:
      0 28px 70px rgba(0, 0, 0, 0.58),
      0 0 46px rgba(52, 211, 153, 0.1),
      inset 0 1px 0 rgba(52, 211, 153, 0.24);
  }

  .stage-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 13px;
  }

  .stage-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .step-num {
    width: 26px;
    height: 26px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.3px;
    flex-shrink: 0;
  }
  .step-1 { background: rgba(139, 117, 255, 0.18); color: #c4b5fd; border: 1px solid rgba(167, 139, 250, 0.35); }
  .step-2 { background: rgba(52, 211, 153, 0.18); color: #6ee7b7; border: 1px solid rgba(52, 211, 153, 0.4); }
  .step-3 { background: rgba(251, 191, 36, 0.16); color: #fcd34d; border: 1px solid rgba(251, 191, 36, 0.36); }
  .step-4 { background: rgba(56, 189, 248, 0.16); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.36); }

  .stage-name {
    font-size: 16px;
    font-weight: 800;
    letter-spacing: -0.3px;
    color: #ffffff;
    white-space: nowrap;
  }
  .stage-sub {
    font-size: 11px;
    font-weight: 600;
    color: #8892ab;
    margin-top: 2px;
    white-space: nowrap;
  }

  .stage-tag {
    padding: 4px 8.5px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 750;
    letter-spacing: 0.45px;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tag-violet { background: rgba(139, 117, 255, 0.14); color: #c4b5fd; border: 1px solid rgba(139, 117, 255, 0.28); }
  .tag-emerald { background: rgba(52, 211, 153, 0.15); color: #6ee7b7; border: 1px solid rgba(52, 211, 153, 0.32); }
  .tag-gold { background: rgba(251, 191, 36, 0.14); color: #fcd34d; border: 1px solid rgba(251, 191, 36, 0.3); }
  .tag-cyan { background: rgba(56, 189, 248, 0.14); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.3); }

  /* STAGE 1: CODING AGENTS */
  .terminal-box {
    border-radius: 13px;
    background: #0a0c12;
    border: 1px solid rgba(255, 255, 255, 0.1);
    overflow: hidden;
    margin-bottom: 14px;
  }
  .term-bar {
    height: 24px;
    padding: 0 10px;
    background: rgba(255, 255, 255, 0.04);
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .term-dots { display: flex; gap: 5px; }
  .term-dots span { width: 7px; height: 7px; border-radius: 50%; }
  .td-r { background: #ff5f57; }
  .td-y { background: #febc2e; }
  .td-g { background: #28c840; }
  .term-label {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 10px;
    color: #7c859e;
  }
  .term-body {
    padding: 12px 13px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 11px;
    line-height: 1.56;
    color: #d6dcf0;
  }
  .term-prompt { color: #a78bfa; font-weight: 700; }
  .term-hl { color: #6ee7b7; }
  .term-gold { color: #fcd34d; }
  .term-cmd {
    margin-top: 9px;
    padding-top: 9px;
    border-top: 1px dashed rgba(255, 255, 255, 0.09);
    font-size: 10.2px;
    color: #8b96b0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .term-cmd b { color: #38bdf8; font-weight: 650; }

  .agent-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 14px;
  }
  .agent-chip {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7.5px 9px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.085);
    font-size: 11.2px;
    font-weight: 650;
    color: #e6ebf7;
    white-space: nowrap;
  }
  .agent-chip img {
    width: 17px;
    height: 17px;
    border-radius: 4px;
    object-fit: contain;
    flex-shrink: 0;
  }
  .agent-chip img.invert-icon {
    filter: invert(1) brightness(1.15);
  }
  .agent-chip.more {
    justify-content: center;
    color: #c4b5fd;
    background: rgba(139, 117, 255, 0.12);
    border: 1px dashed rgba(167, 139, 250, 0.38);
  }

  .s1-footer {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .mini-feature {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8.5px 11px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.038);
    border: 1px solid rgba(255, 255, 255, 0.075);
    font-size: 11.3px;
    color: #cbd3e6;
    font-weight: 600;
  }
  .mini-feature .k {
    font-size: 10px;
    font-weight: 750;
    color: #c4b5fd;
    background: rgba(139, 117, 255, 0.15);
    padding: 2.5px 7px;
    border-radius: 6px;
    white-space: nowrap;
  }

  /* STAGE 2: INFINITE CANVAS VISUAL NODE GRAPH */
  .canvas-viewport {
    position: relative;
    flex: 1;
    border-radius: 14px;
    background:
      radial-gradient(circle at 50% 45%, rgba(52, 211, 153, 0.08), transparent 65%),
      #090c12;
    border: 1px solid rgba(255, 255, 255, 0.11);
    overflow: hidden;
    margin-bottom: 12px;
  }
  .canvas-dots {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255, 255, 255, 0.13) 1px, transparent 1px);
    background-size: 16px 16px;
    opacity: 0.38;
  }
  .canvas-topbar {
    position: relative;
    z-index: 3;
    height: 28px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: rgba(255, 255, 255, 0.035);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    font-size: 10.5px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    color: #93a1bd;
  }
  .canvas-topbar .live {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: #6ee7b7;
    font-weight: 750;
  }
  .canvas-topbar .live i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #34d399;
    box-shadow: 0 0 8px #34d399;
    display: inline-block;
  }

  /* Canvas inner area: 430px wide x 506px tall */
  .canvas-nodes {
    position: relative;
    z-index: 3;
    height: calc(100% - 28px);
  }

  .node-card {
    position: absolute;
    border-radius: 11px;
    background: rgba(17, 21, 31, 0.97);
    border: 1px solid rgba(255, 255, 255, 0.15);
    box-shadow: 0 14px 32px rgba(0, 0, 0, 0.58);
    overflow: hidden;
  }
  .node-card.n-entity {
    top: 18px;
    left: 14px;
    width: 174px;
    border-color: rgba(167, 139, 250, 0.48);
  }
  .node-card.n-3d {
    top: 264px;
    left: 14px;
    width: 174px;
    border-color: rgba(56, 189, 248, 0.48);
  }
  .node-card.n-shot {
    top: 28px;
    right: 14px;
    width: 204px;
    border-color: rgba(52, 211, 153, 0.56);
  }
  .node-card.n-ab {
    top: 344px;
    right: 14px;
    width: 204px;
    border-color: rgba(251, 191, 36, 0.45);
  }

  .node-hdr {
    padding: 6.5px 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    font-weight: 750;
    color: #eef2fb;
    background: rgba(255, 255, 255, 0.045);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    white-space: nowrap;
  }
  .node-pill {
    font-size: 8.8px;
    font-weight: 800;
    padding: 1.5px 5.5px;
    border-radius: 5px;
    letter-spacing: 0.25px;
  }
  .np-violet { background: rgba(167, 139, 250, 0.22); color: #c4b5fd; }
  .np-cyan { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; }
  .np-mint { background: rgba(52, 211, 153, 0.22); color: #6ee7b7; }
  .np-gold { background: rgba(251, 191, 36, 0.22); color: #fcd34d; }

  .node-img {
    width: 100%;
    height: 162px;
    background-size: cover;
    background-position: center;
    position: relative;
  }
  .node-img.tall {
    height: 206px;
  }
  .node-img.sculta-whitebox {
    background-size: 250% auto;
    background-position: 6% 45%;
  }
  .node-img.sculta-cinema {
    background-size: 250% auto;
    background-position: 95% 44%;
  }
  .node-img.entity-crop {
    background-size: 140% auto;
    background-position: 54% 16%;
  }

  .node-caption {
    padding: 6.5px 9px;
    font-size: 9.8px;
    color: #a6b0c7;
    display: flex;
    align-items: center;
    justify-content: space-between;
    white-space: nowrap;
  }
  .node-caption b { color: #e9eefb; font-weight: 700; }

  .ab-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    padding: 9px;
  }
  .ab-cell {
    border-radius: 8px;
    padding: 7px 7px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.085);
  }
  .ab-cell .m { font-size: 10px; font-weight: 750; color: #ffffff; white-space: nowrap; }
  .ab-cell .p { font-size: 10px; font-weight: 750; color: #34d399; margin-top: 3px; white-space: nowrap; }
  .ab-cell.alt .p { color: #fcd34d; }
  .ab-sub {
    padding: 0 9px 8px;
    font-size: 9.5px;
    color: #93a0b8;
    display: flex;
    justify-content: space-between;
  }
  .ab-sub b { color: #fcd34d; }

  .canvas-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 5;
  }

  .s2-chips {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 7px;
  }
  .s2-chip {
    padding: 7.5px 6px;
    border-radius: 9px;
    text-align: center;
    background: rgba(52, 211, 153, 0.075);
    border: 1px solid rgba(52, 211, 153, 0.2);
  }
  .s2-chip .v { font-size: 12px; font-weight: 800; color: #ecfdf5; }
  .s2-chip .l { font-size: 9.5px; color: #8cb8a8; margin-top: 1.5px; font-weight: 600; }

  /* STAGE 3: 1/10-COST MODEL ROUTER */
  .lane-local {
    border-radius: 14px;
    padding: 13px 14px;
    background: linear-gradient(135deg, rgba(16, 185, 129, 0.18) 0%, rgba(6, 78, 59, 0.24) 100%);
    border: 1px solid rgba(52, 211, 153, 0.45);
    box-shadow: 0 0 28px rgba(52, 211, 153, 0.1);
    margin-bottom: 12px;
  }
  .lane-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 5px;
  }
  .lane-badge {
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    color: #6ee7b7;
  }
  .price-zero {
    font-size: 20px;
    font-weight: 900;
    letter-spacing: -0.5px;
    color: #34d399;
  }
  .lane-title {
    font-size: 15px;
    font-weight: 800;
    color: #ffffff;
  }
  .lane-desc {
    font-size: 11px;
    color: #a7f3d0;
    margin-top: 3px;
    opacity: 0.88;
  }

  .lane-cloud {
    border-radius: 14px;
    padding: 14px;
    background: rgba(255, 255, 255, 0.032);
    border: 1px solid rgba(255, 255, 255, 0.095);
    display: flex;
    flex-direction: column;
    gap: 11px;
    margin-bottom: 12px;
  }
  .cloud-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .cloud-head .t { font-size: 12.5px; font-weight: 800; color: #f8fafc; white-space: nowrap; }
  .cloud-head .s {
    font-size: 10px;
    font-weight: 750;
    color: #fcd34d;
    background: rgba(251, 191, 36, 0.12);
    border: 1px solid rgba(251, 191, 36, 0.25);
    padding: 2.5px 7.5px;
    border-radius: 6px;
    white-space: nowrap;
  }

  .model-group {
    display: flex;
    flex-direction: column;
    gap: 5.5px;
  }
  .mg-label {
    font-size: 9.5px;
    font-weight: 750;
    letter-spacing: 0.85px;
    text-transform: uppercase;
    color: #7d87a1;
  }
  .mg-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 5.5px;
  }
  .mpill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 8.5px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.055);
    border: 1px solid rgba(255, 255, 255, 0.095);
    font-size: 10.8px;
    font-weight: 650;
    color: #e9eef9;
    white-space: nowrap;
  }
  .mpill .pr {
    font-size: 10px;
    font-weight: 800;
    color: #fcd34d;
  }
  .mpill.mint .pr { color: #6ee7b7; }
  .mpill.cyan .pr { color: #7dd3fc; }

  .provider-strip {
    padding-top: 9px;
    border-top: 1px dashed rgba(255, 255, 255, 0.09);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10.5px;
    color: #9aa5bf;
    font-weight: 600;
  }
  .provider-strip b { color: #e2e8f0; }

  .cost-card {
    border-radius: 13px;
    padding: 13px 14px;
    background: rgba(10, 12, 18, 0.88);
    border: 1px solid rgba(251, 191, 36, 0.28);
  }
  .cost-hdr {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  .cost-hdr .l { font-size: 11px; font-weight: 700; color: #cbd5e1; }
  .cost-hdr .badge {
    padding: 2.5px 8px;
    border-radius: 999px;
    background: linear-gradient(90deg, #f59e0b, #fbbf24);
    color: #090b10;
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.3px;
  }
  .bar-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bar-item {
    display: flex;
    flex-direction: column;
    gap: 3.5px;
  }
  .bar-meta {
    display: flex;
    justify-content: space-between;
    font-size: 10.8px;
    font-weight: 650;
  }
  .bar-meta.dim { color: #8c95ad; }
  .bar-meta.win { color: #ffffff; }
  .bar-meta.win b { color: #34d399; }
  .bar-track {
    height: 8.5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.06);
    overflow: hidden;
  }
  .bar-fill-saas {
    width: 92%;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, rgba(248, 113, 113, 0.45), rgba(239, 68, 68, 0.72));
  }
  .bar-fill-opentv {
    width: 14%;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #34d399, #fbbf24);
    box-shadow: 0 0 12px rgba(52, 211, 153, 0.65);
  }

  /* STAGE 4: BROADCAST MASTER */
  .phone-frame {
    position: relative;
    flex: 1;
    border-radius: 16px;
    overflow: hidden;
    border: 1.5px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65);
    background: #080a10;
    margin-bottom: 12px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .phone-bg {
    position: absolute;
    inset: 0;
    background-size: cover;
    background-position: center 22%;
  }
  .phone-grad {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(7, 9, 14, 0.55) 0%, rgba(7, 9, 14, 0.05) 36%, rgba(7, 9, 14, 0.25) 62%, rgba(7, 9, 14, 0.94) 100%);
  }
  .phone-top {
    position: relative;
    z-index: 2;
    padding: 10px 11px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .ptag {
    padding: 3.5px 8px;
    border-radius: 999px;
    background: rgba(9, 11, 16, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.18);
    font-size: 9.5px;
    font-weight: 800;
    color: #f8fafc;
    letter-spacing: 0.3px;
  }
  .ptag.green {
    color: #6ee7b7;
    border-color: rgba(52, 211, 153, 0.45);
  }
  .play-orb {
    position: relative;
    z-index: 2;
    align-self: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    background: rgba(10, 12, 18, 0.68);
    border: 1.5px solid rgba(255, 255, 255, 0.38);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  }
  .phone-bottom {
    position: relative;
    z-index: 2;
    padding: 11px 12px 12px;
  }
  .srt-pill {
    text-align: center;
    padding: 5.5px 8px;
    border-radius: 7px;
    background: rgba(7, 9, 14, 0.82);
    border: 1px solid rgba(251, 191, 36, 0.35);
    font-size: 11px;
    font-weight: 700;
    color: #fef3c7;
    margin-bottom: 9px;
  }
  .waveform {
    display: flex;
    align-items: center;
    gap: 3px;
    height: 18px;
    margin-bottom: 6px;
  }
  .waveform span {
    flex: 1;
    border-radius: 2px;
    background: linear-gradient(180deg, #38bdf8, #34d399);
    opacity: 0.88;
  }
  .ffmpeg-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    color: #93c5fd;
    font-weight: 700;
  }

  .deliverables {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .deliv-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7.5px 10px;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.038);
    border: 1px solid rgba(255, 255, 255, 0.085);
    font-size: 11px;
    font-weight: 700;
    color: #edf2ff;
  }
  .deliv-row span {
    font-size: 10px;
    font-weight: 600;
    color: #7dd3fc;
  }

  /* BOTTOM FOUNDATION BAR */
  .foundation {
    position: relative;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 18px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.032);
    border: 1px solid rgba(255, 255, 255, 0.085);
  }
  .found-left {
    display: flex;
    align-items: center;
    gap: 18px;
    font-size: 12px;
    font-weight: 650;
    color: #c7d0e4;
  }
  .found-item {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .found-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #34d399;
  }
  .found-dot.v { background: #a78bfa; }
  .found-dot.g { background: #fbbf24; }

  .family {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 11.5px;
    color: #828ca6;
    font-weight: 600;
  }
  .fam-pill {
    padding: 3px 9px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #9ba5be;
    font-size: 11px;
    font-weight: 650;
  }
  .fam-pill.active {
    background: rgba(139, 117, 255, 0.18);
    border-color: rgba(167, 139, 250, 0.45);
    color: #ffffff;
    font-weight: 750;
  }
</style>
</head>
<body>
  <div class="board">
    <div class="dot-grid"></div>
    <div class="frame-border"></div>

    <!-- HEADER -->
    <div class="header">
      <div class="header-left">
        <div class="eyebrow-row">
          <div class="brand-mark">
            <svg viewBox="-16 -16 323 323" width="15" height="15">
              <path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING_PATH}" fill="#ffffff"/>
              <path d="${VIDEO_PLAY_PATH}" fill="#ffffff"/>
            </svg>
            Open<span>TV</span>
          </div>
          <div class="eyebrow">Local-First Code-to-Cinema Architecture</div>
        </div>
        <div class="title">
          Your Coding Agent Directs. ${BRAND.displayName} Renders <span class="gold">10× Cheaper</span>, <span class="mint">100% Local</span>.
        </div>
      </div>
      <div class="header-pills">
        <div class="hpill violet"><span class="dot"></span>22 Agents · 32 MCP</div>
        <div class="hpill emerald"><span class="dot"></span>$0/s Local H3 + 631+</div>
        <div class="hpill gold"><span class="dot"></span>Apache-2.0</div>
      </div>
    </div>

    <!-- 4-STAGE PIPELINE -->
    <div class="pipeline-wrap">
      <!-- Glowing inter-stage connectors aligned to exact 1524px grid gaps:
           Gap 1: x = 306..340 (mid 323)
           Gap 2: x = 808..842 (mid 825)
           Gap 3: x = 1204..1238 (mid 1221) -->
      <svg class="flow-overlay" viewBox="0 0 1524 700" preserveAspectRatio="none">
        <defs>
          <linearGradient id="g12" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#a78bfa"/>
            <stop offset="100%" stop-color="#34d399"/>
          </linearGradient>
          <linearGradient id="g23" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#34d399"/>
            <stop offset="100%" stop-color="#fbbf24"/>
          </linearGradient>
          <linearGradient id="g34" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#fbbf24"/>
            <stop offset="100%" stop-color="#38bdf8"/>
          </linearGradient>
          <filter id="glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3" result="blur"/>
            <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>

        <!-- Gap 1 (306 -> 340, mid 323) -->
        <line x1="306" y1="350" x2="333" y2="350" stroke="url(#g12)" stroke-width="3" filter="url(#glow)"/>
        <polygon points="330,343 341,350 330,357" fill="#34d399" filter="url(#glow)"/>
        <rect x="295" y="309" width="56" height="22" rx="11" fill="#0d1018" stroke="rgba(167,139,250,0.65)" stroke-width="1.2"/>
        <text x="323" y="324" text-anchor="middle" fill="#c4b5fd" font-size="10" font-weight="800" font-family="SF Mono, ui-monospace, monospace">MCP</text>

        <!-- Gap 2 (808 -> 842, mid 825) -->
        <line x1="808" y1="350" x2="835" y2="350" stroke="url(#g23)" stroke-width="3" filter="url(#glow)"/>
        <polygon points="832,343 843,350 832,357" fill="#fbbf24" filter="url(#glow)"/>
        <rect x="797" y="309" width="56" height="22" rx="11" fill="#0d1018" stroke="rgba(52,211,153,0.65)" stroke-width="1.2"/>
        <text x="825" y="324" text-anchor="middle" fill="#6ee7b7" font-size="10" font-weight="800" font-family="SF Mono, ui-monospace, monospace">DAG</text>

        <!-- Gap 3 (1204 -> 1238, mid 1221) -->
        <line x1="1204" y1="350" x2="1231" y2="350" stroke="url(#g34)" stroke-width="3" filter="url(#glow)"/>
        <polygon points="1228,343 1239,350 1228,357" fill="#38bdf8" filter="url(#glow)"/>
        <rect x="1188" y="309" width="66" height="22" rx="11" fill="#0d1018" stroke="rgba(56,189,248,0.65)" stroke-width="1.2"/>
        <text x="1221" y="324" text-anchor="middle" fill="#7dd3fc" font-size="9.5" font-weight="800" font-family="SF Mono, ui-monospace, monospace">FFmpeg</text>
      </svg>

      <!-- STAGE 01: BYOA CODING AGENTS -->
      <div class="stage">
        <div>
          <div class="stage-head">
            <div class="stage-title-group">
              <div class="step-num step-1">01</div>
              <div>
                <div class="stage-name">Direct with Your Agent</div>
                <div class="stage-sub">22 local coding agents · BYOA</div>
              </div>
            </div>
            <div class="stage-tag tag-violet">BYOA</div>
          </div>

          <div class="terminal-box">
            <div class="term-bar">
              <div class="term-dots"><span class="td-r"></span><span class="td-y"></span><span class="td-g"></span></div>
              <div class="term-label">local-agent · mcp</div>
            </div>
            <div class="term-body">
              <span class="term-prompt">&gt;</span> Direct a <span class="term-hl">9:16 cyber rain</span> drama.<br/>
              Lock lead cast, block alley in <span class="term-gold">3D</span>,<br/>
              render shots &amp; export SRT master.
              <div class="term-cmd">
                <span>→ <b>opentv_extract_entities</b> (4 locked)</span>
                <span>→ <b>opentv_sculta_3d_build</b> (38ms)</span>
                <span>→ <b>opentv_run_dag</b> (parallel · no 429)</span>
              </div>
            </div>
          </div>

          <div class="agent-grid">
            <div class="agent-chip"><img src="${assets.codex}" />Codex CLI</div>
            <div class="agent-chip"><img src="${assets.claude}" />Claude Code</div>
            <div class="agent-chip"><img src="${assets.deepseek}" />DeepSeek DSH</div>
            <div class="agent-chip"><img src="${assets.antigravity}" />Antigravity</div>
            <div class="agent-chip"><img class="invert-icon" src="${assets.cursor}" />Cursor</div>
            <div class="agent-chip"><img class="invert-icon" src="${assets.opencode}" />OpenCode</div>
            <div class="agent-chip"><img src="${assets.gemini}" />Gemini CLI</div>
            <div class="agent-chip more">+15 More</div>
          </div>
        </div>

        <div class="s1-footer">
          <div class="mini-feature">
            <span>4 Built-In Director Skills</span>
            <span class="k">MCP Resources</span>
          </div>
          <div class="mini-feature">
            <span>Agent Model Switcher</span>
            <span class="k">1-Click Sync</span>
          </div>
          <div class="mini-feature">
            <span>Native DSH Split-Pane</span>
            <span class="k">HTTP / Stdio</span>
          </div>
        </div>
      </div>

      <!-- STAGE 02: OPENTV INFINITE CANVAS (HERO CENTERPIECE) -->
      <div class="stage hero">
        <div class="stage-head">
          <div class="stage-title-group">
            <div class="step-num step-2">02</div>
            <div>
              <div class="stage-name">${BRAND.displayName} Studio Canvas</div>
              <div class="stage-sub">8-node DAG · Rust Sculta 3D · Cast Lock</div>
            </div>
          </div>
          <div class="stage-tag tag-emerald">LOCAL CORE</div>
        </div>

        <div class="canvas-viewport">
          <div class="canvas-dots"></div>
          <div class="canvas-topbar">
            <span>neon-rain/canvases/ep01.canvas.json</span>
            <span class="live"><i></i>LIVE MCP SYNC</span>
          </div>

          <div class="canvas-nodes">
            <!-- Internal glowing Bezier edges + port dots (viewport 430 x 536) -->
            <svg class="canvas-svg" viewBox="0 0 430 536" preserveAspectRatio="none">
              <defs>
                <linearGradient id="e1" gradientUnits="userSpaceOnUse" x1="188" y1="126" x2="212" y2="126">
                  <stop offset="0%" stop-color="#a78bfa"/>
                  <stop offset="100%" stop-color="#34d399"/>
                </linearGradient>
                <linearGradient id="e2" gradientUnits="userSpaceOnUse" x1="188" y1="382" x2="212" y2="210">
                  <stop offset="0%" stop-color="#38bdf8"/>
                  <stop offset="100%" stop-color="#34d399"/>
                </linearGradient>
                <linearGradient id="e3" gradientUnits="userSpaceOnUse" x1="314" y1="289" x2="314" y2="344">
                  <stop offset="0%" stop-color="#34d399"/>
                  <stop offset="100%" stop-color="#fbbf24"/>
                </linearGradient>
              </defs>

              <!-- Entity Lock (right x=188, y=126) -> Cinema Shot (left x=212, y=126) -->
              <path d="M 188 126 C 200 126, 200 126, 212 126" fill="none" stroke="url(#e1)" stroke-width="2.6"/>
              <circle cx="188" cy="126" r="4" fill="#a78bfa" stroke="#090c12" stroke-width="1.5"/>
              <circle cx="212" cy="126" r="4" fill="#34d399" stroke="#090c12" stroke-width="1.5"/>

              <!-- Stage3D (right x=188, y=382) -> Cinema Shot (left x=212, y=210) -->
              <path d="M 188 382 C 207 382, 194 210, 212 210" fill="none" stroke="url(#e2)" stroke-width="2.6"/>
              <circle cx="188" cy="382" r="4" fill="#38bdf8" stroke="#090c12" stroke-width="1.5"/>
              <circle cx="212" cy="210" r="4" fill="#34d399" stroke="#090c12" stroke-width="1.5"/>

              <!-- Cinema Shot (bottom x=314, y=289) -> A/B Shootout (top x=314, y=344) -->
              <path d="M 314 289 L 314 344" fill="none" stroke="url(#e3)" stroke-width="2.6" stroke-dasharray="4 3"/>
              <circle cx="314" cy="289" r="4" fill="#34d399" stroke="#090c12" stroke-width="1.5"/>
              <circle cx="314" cy="344" r="4" fill="#fbbf24" stroke="#090c12" stroke-width="1.5"/>
            </svg>

            <!-- Node 1: Entity & Style Lock -->
            <div class="node-card n-entity">
              <div class="node-hdr">
                <span>Entity &amp; Style Lock</span>
                <span class="node-pill np-violet">LOCKED</span>
              </div>
              <div class="node-img entity-crop" style="background-image:url('${assets.neonRain}');"></div>
              <div class="node-caption">
                <span><b>Lead Cast</b> · Palette</span>
                <span>Auto-Inject</span>
              </div>
            </div>

            <!-- Node 2: Pure-Rust Sculta 3D -->
            <div class="node-card n-3d">
              <div class="node-hdr">
                <span>Stage3D · Rust Sculta</span>
                <span class="node-pill np-cyan">38ms</span>
              </div>
              <div class="node-img sculta-whitebox" style="background-image:url('${assets.sculta}');"></div>
              <div class="node-caption">
                <span><b>Zero-GPU</b> .glb Set</span>
                <span>Quad Views</span>
              </div>
            </div>

            <!-- Node 3: Camera-Matched Cinema Shot -->
            <div class="node-card n-shot">
              <div class="node-hdr">
                <span>Shot 01 · 1:1 Cinema</span>
                <span class="node-pill np-mint">3D MATCHED</span>
              </div>
              <div class="node-img tall sculta-cinema" style="background-image:url('${assets.sculta}');"></div>
              <div class="node-caption">
                <span><b>NB3 → H3 / HappyWan</b></span>
                <span>v1 / v2 Takes</span>
              </div>
            </div>

            <!-- Node 4: Parallel A/B Branching -->
            <div class="node-card n-ab">
              <div class="node-hdr">
                <span>Parallel A/B Shootout</span>
                <span class="node-pill np-gold">NO 429</span>
              </div>
              <div class="ab-row">
                <div class="ab-cell">
                  <div class="m">Branch A · H3</div>
                  <div class="p">$0 / $0.015s</div>
                </div>
                <div class="ab-cell alt">
                  <div class="m">Branch B · Wan</div>
                  <div class="p">$0.045 / sec</div>
                </div>
              </div>
              <div class="ab-sub">
                <span>Live motion vs. dollar</span>
                <b>Pick Winner →</b>
              </div>
            </div>
          </div>
        </div>

        <div class="s2-chips">
          <div class="s2-chip"><div class="v">8 Nodes</div><div class="l">Script → Edit</div></div>
          <div class="s2-chip"><div class="v">50-Step</div><div class="l">Undo / Redo</div></div>
          <div class="s2-chip"><div class="v">SHA-256</div><div class="l">Safe Concurrency</div></div>
          <div class="s2-chip"><div class="v">Plain Dir</div><div class="l">100% Local Files</div></div>
        </div>
      </div>

      <!-- STAGE 03: 1/10-COST MODEL ROUTER -->
      <div class="stage">
        <div>
          <div class="stage-head">
            <div class="stage-title-group">
              <div class="step-num step-3">03</div>
              <div>
                <div class="stage-name">1/10-Cost Model Router</div>
                <div class="stage-sub">Local GPU + 631+ Cloud Models</div>
              </div>
            </div>
            <div class="stage-tag tag-gold">HYBRID</div>
          </div>

          <!-- Local $0 Lane -->
          <div class="lane-local">
            <div class="lane-top">
              <div class="lane-badge">● Local GPU Lane · 1-Click Setup</div>
              <div class="price-zero">$0 / sec</div>
            </div>
            <div class="lane-title">Local MiniMax H3</div>
            <div class="lane-desc">Unlimited offline renders · FreeVideo / h3.c / ComfyUI</div>
          </div>

          <!-- Cloud 631+ Lane -->
          <div class="lane-cloud">
            <div class="cloud-head">
              <span class="t">631+ Cloud Models</span>
              <span class="s">Login-Free BYOK or Go</span>
            </div>

            <div class="model-group">
              <div class="mg-label">Video Generation</div>
              <div class="mg-pills">
                <div class="mpill mint">MiniMax H3 <span class="pr">$0.015/s</span></div>
                <div class="mpill">HappyWan <span class="pr">$0.045/s</span></div>
                <div class="mpill">MAGI-2 <span class="pr">$0.08/s</span></div>
              </div>
            </div>

            <div class="model-group">
              <div class="mg-label">Keyframes &amp; Image Editing</div>
              <div class="mg-pills">
                <div class="mpill cyan">Nano Banana 3 <span class="pr">$0.017</span></div>
                <div class="mpill">GPT Image 2.5</div>
                <div class="mpill">Seedream · FLUX</div>
              </div>
            </div>

            <div class="model-group">
              <div class="mg-label">Voice, Lip-Sync &amp; Audio</div>
              <div class="mg-pills">
                <div class="mpill cyan">Gemini TTS <span class="pr">$0.004</span></div>
                <div class="mpill">VEED Lip-Sync</div>
                <div class="mpill">ElevenLabs · Suno</div>
              </div>
            </div>

            <div class="provider-strip">
              <span>Routing:</span>
              <b>AtlasCloud · Fal · WaveSpeed · Go</b>
            </div>
          </div>
        </div>

        <!-- Visual 10x Cost Savings Bar -->
        <div class="cost-card">
          <div class="cost-hdr">
            <span class="l">60-Second Episode Cost</span>
            <span class="badge">10× CHEAPER</span>
          </div>
          <div class="bar-row">
            <div class="bar-item">
              <div class="bar-meta dim"><span>Closed Video SaaS</span><span>$15 – $50+</span></div>
              <div class="bar-track"><div class="bar-fill-saas"></div></div>
            </div>
            <div class="bar-item">
              <div class="bar-meta win"><span>${BRAND.displayName} (Local H3 + Cloud)</span><b>~$1.50 – $3.50</b></div>
              <div class="bar-track"><div class="bar-fill-opentv"></div></div>
            </div>
          </div>
        </div>
      </div>

      <!-- STAGE 04: BROADCAST MASTERS -->
      <div class="stage">
        <div class="stage-head">
          <div class="stage-title-group">
            <div class="step-num step-4">04</div>
            <div>
              <div class="stage-name">Broadcast Master</div>
              <div class="stage-sub">Local FFmpeg · 9:16 &amp; 16:9</div>
            </div>
          </div>
          <div class="stage-tag tag-cyan">1080P</div>
        </div>

        <div class="phone-frame">
          <div class="phone-bg" style="background-image:url('${assets.neonRain}');"></div>
          <div class="phone-grad"></div>

          <div class="phone-top">
            <span class="ptag">9:16 &amp; 16:9</span>
            <span class="ptag green">$0.338 / EP</span>
          </div>

          <div class="play-orb">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M4.5 3L13 8L4.5 13V3Z" fill="#ffffff"/>
            </svg>
          </div>

          <div class="phone-bottom">
            <div class="srt-pill">“The chip was never lost.”</div>
            <div class="waveform">
              <span style="height:40%"></span><span style="height:85%"></span><span style="height:55%"></span>
              <span style="height:95%"></span><span style="height:60%"></span><span style="height:35%"></span>
              <span style="height:80%"></span><span style="height:100%"></span><span style="height:70%"></span>
              <span style="height:45%"></span><span style="height:90%"></span><span style="height:50%"></span>
              <span style="height:75%"></span><span style="height:40%"></span><span style="height:65%"></span>
            </div>
            <div class="ffmpeg-bar">
              <span>H.264 + AAC + SRT</span>
              <span>$0 LOCAL</span>
            </div>
          </div>
        </div>

        <div class="deliverables">
          <div class="deliv-row">final.mp4 + .srt <span>TikTok · Reels · Shorts</span></div>
          <div class="deliv-row">cost-report.json <span>Auditable Ledger</span></div>
          <div class="deliv-row">.opentv.zip <span>Git &amp; Portable Share</span></div>
        </div>
      </div>
    </div>

    <!-- BOTTOM FOUNDATION BAR -->
    <div class="foundation">
      <div class="found-left">
        <div class="found-item"><span class="found-dot"></span>Electron Desktop App (macOS · Win · Linux)</div>
        <div class="found-item"><span class="found-dot v"></span>Uncapped Parallel Local DAG</div>
        <div class="found-item"><span class="found-dot g"></span>Zero Lock-In · Plain Local Folders</div>
      </div>
      <div class="family">
        <span>OpenDesign Family:</span>
        <span class="fam-pill">OpenDesign</span>
        <span class="fam-pill">OpenMotion</span>
        <span class="fam-pill">OpenGame</span>
        <span class="fam-pill active">${BRAND.displayName} · Video &amp; Dramas</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function main() {
  const assets = {
    sculta: await fileToDataUri('docs/assets/readme/showcase/sculta-3d-to-cinema.webp', 'image/webp'),
    neonRain: await fileToDataUri('web/public/covers/neon-rain.jpg', 'image/jpeg'),
    codex: await extractAgentIconUri('docs/assets/readme/agents/codex-badge.svg'),
    claude: await extractAgentIconUri('docs/assets/readme/agents/claude-code-badge.svg'),
    deepseek: await extractAgentIconUri('docs/assets/readme/agents/deepseek-badge.svg'),
    antigravity: await extractAgentIconUri('docs/assets/readme/agents/antigravity-badge.svg'),
    cursor: await extractAgentIconUri('docs/assets/readme/agents/cursor-badge.svg'),
    opencode: await extractAgentIconUri('docs/assets/readme/agents/opencode-badge.svg'),
    gemini: await extractAgentIconUri('docs/assets/readme/agents/gemini-badge.svg'),
  };

  const html = buildHtml(assets);
  const chromePath = findChrome();
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  });

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-arch-'));
  const tmpPng = path.join(tmpDir, 'architecture-flow.png');
  const outWebp = path.join(REPO_ROOT, 'docs/assets/readme/architecture-flow.webp');

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'networkidle0' });
    await page.screenshot({ path: tmpPng, type: 'png' });

    await execFileAsync('cwebp', ['-q', '92', '-m', '6', tmpPng, '-o', outWebp]);
    console.log(`Generated ${outWebp}`);
  } finally {
    await browser.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
