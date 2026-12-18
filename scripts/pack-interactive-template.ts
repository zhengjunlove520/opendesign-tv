import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isSafeRelativeAssetPath } from '../shared/asset-urls.ts';
import { BRAND } from '../shared/brand.ts';
import {
  buildInteractivePrismTags,
  encodeInteractiveTopologyWorkflow,
} from '../shared/interactive-cms.ts';
import { buildInteractiveStoryTopology } from '../shared/interactive-engine.ts';
import {
  INTERACTIVE_SCHEMA_VERSION,
  type BranchInteractionMode,
  type InteractiveStoryDocument,
  type InteractiveTemplateDifficulty,
  type InteractiveTemplateKind,
  type StoryMediaBinding,
} from '../shared/interactive-types.ts';
import { validateInteractiveStory } from '../shared/interactive-validator.ts';
import {
  MAX_TEMPLATE_BUNDLE_BYTES,
  OPENTV_PRISM_INTERACTIVE_PAGE_ID,
  OPENTV_R2_MEDIA_PREFIX,
  OPENTV_R2_PUBLIC_ORIGIN,
  r2TemplateBundleUrl,
  TEMPLATE_SLUG_PATTERN,
  type PrismTemplateRawCard,
  type TemplateBundleLock,
} from '../shared/prism-templates.ts';
import type { CanvasDocument, ProjectMetadata, WorkflowTemplate } from '../shared/types.ts';
import { storySchema } from '../server/interactive/service.ts';
import { PROJECT_SCHEMA_VERSION } from '../server/projects/schema.ts';
import { buildDeterministicZip } from './template-publication.ts';

const execFileAsync = promisify(execFile);
const FIXED_ISO = '2026-01-01T00:00:00.000Z';
const LOCAL_PATH_LEAK = /\/(?:Users|home|Volumes|private\/var|tmp)\/|[A-Za-z]:\\/;

export interface PackInteractiveTemplateOptions {
  projectDir: string;
  storyPath?: string;
  slug: string;
  outDir: string;
  titleZh?: string;
  titleEn?: string;
  descZh?: string;
  descEn?: string;
  tagsZh?: string[];
  tagsEn?: string[];
  badgeZh?: string;
  badgeEn?: string;
  genre?: string;
  difficulty?: InteractiveTemplateDifficulty;
  kind?: InteractiveTemplateKind;
  featured?: boolean;
  author?: string;
  crf?: number;
  maxShortSide?: number;
  r2Origin?: string;
}

export interface PackInteractiveTemplateResult {
  slug: string;
  outSlugDir: string;
  bundleDir: string;
  zipPath: string;
  coverPath: string;
  templateJsonPath: string;
  lockPath: string;
  prismCardsPath: string;
  sha256: string;
  bytes: number;
  coverSha256: string;
  coverBytes: number;
  nodeCount: number;
  endingCount: number;
  interactionCount: number;
  assetCount: number;
  template: WorkflowTemplate;
  lock: TemplateBundleLock;
  prismCards: Record<'zh-CN' | 'en-US', PrismTemplateRawCard>;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function safeFileSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

async function resolveStoryFile(projectDir: string, explicitPath?: string): Promise<string> {
  if (explicitPath) {
    return path.isAbsolute(explicitPath) ? explicitPath : path.resolve(projectDir, explicitPath);
  }
  const interactiveDir = path.join(projectDir, 'interactive');
  assert(existsSync(interactiveDir), `Missing interactive/ directory in project: ${projectDir}`);
  const files = (await readdir(interactiveDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  assert(files.length > 0, `No story JSON found in ${interactiveDir}`);
  return path.join(interactiveDir, files[0]);
}

function isLocalBundleAssetPath(rel: unknown): rel is string {
  return typeof rel === 'string' && isSafeRelativeAssetPath(rel) && rel.startsWith('assets/');
}

function resolveProjectMediaPath(projectDir: string, relPath: string): string {
  const root = path.resolve(projectDir);
  const full = path.resolve(root, relPath);
  assert(full.startsWith(root + path.sep), `Refused asset path outside project root: ${relPath}`);
  assert(existsSync(full), `Referenced media file not found: ${relPath} (${full})`);
  return full;
}

async function transcodeVideo(
  inputPath: string,
  outputPath: string,
  aspectRatio: '16:9' | '9:16',
  crf: number,
  maxShortSide: number,
): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const scaleExpr = aspectRatio === '9:16'
    ? `scale='min(${maxShortSide},iw)':-2`
    : `scale=-2:'min(${maxShortSide},ih)'`;
  await execFileAsync('ffmpeg', [
    '-y',
    '-v', 'error',
    '-i', inputPath,
    '-map', '0:v:0',
    '-map', '0:a?',
    '-vf', `${scaleExpr},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ac', '2',
    outputPath,
  ], { maxBuffer: 16 * 1024 * 1024 });
}

async function encodeStillImage(
  inputPath: string,
  outputBasePath: string,
  maxWidth: number,
  quality: number,
): Promise<string> {
  await mkdir(path.dirname(outputBasePath), { recursive: true });
  const tmpPng = `${outputBasePath}.tmp-${process.pid}-${Date.now()}.png`;
  const webpPath = `${outputBasePath}.webp`;
  const jpgPath = `${outputBasePath}.jpg`;
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-v', 'error',
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', `scale='min(${maxWidth},iw)':-2`,
      tmpPng,
    ], { maxBuffer: 16 * 1024 * 1024 });

    try {
      await execFileAsync('cwebp', [
        '-quiet',
        '-q', String(quality),
        tmpPng,
        '-o', webpPath,
      ], { maxBuffer: 16 * 1024 * 1024 });
      return webpPath;
    } catch {
      // fail-open: cwebp may be unavailable; try ffmpeg libwebp next.
    }

    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-v', 'error',
        '-i', tmpPng,
        '-frames:v', '1',
        '-c:v', 'libwebp',
        '-quality', String(quality),
        webpPath,
      ], { maxBuffer: 16 * 1024 * 1024 });
      return webpPath;
    } catch {
      // fail-open: minimal ffmpeg builds without libwebp fall back to high-quality JPEG.
    }

    await execFileAsync('ffmpeg', [
      '-y',
      '-v', 'error',
      '-i', tmpPng,
      '-frames:v', '1',
      '-q:v', '3',
      jpgPath,
    ], { maxBuffer: 16 * 1024 * 1024 });
    return jpgPath;
  } finally {
    await rm(tmpPng, { force: true }).catch(() => {
      // fail-open: ignore temp cleanup failure.
      return undefined;
    });
  }
}

async function copyAudioFile(inputPath: string, outputPath: string): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await copyFile(inputPath, outputPath);
}

function countStoryInteractions(story: InteractiveStoryDocument): number {
  let count = 0;
  for (const node of story.nodes) {
    if (node.choices.length > 0) count += 1;
    for (const event of node.events) {
      if (event.kind === 'qte' || event.kind === 'hotspot') count += 1;
    }
  }
  return count;
}

function collectBranchModes(story: InteractiveStoryDocument): BranchInteractionMode[] {
  const modes = new Set<BranchInteractionMode>();
  for (const node of story.nodes) {
    if (node.branchInteraction?.mode) {
      modes.add(node.branchInteraction.mode);
    } else if (node.choices.length > 0 && story.defaultBranchMode) {
      modes.add(story.defaultBranchMode);
    }
  }
  return [...modes];
}

export async function packInteractiveTemplate(
  opts: PackInteractiveTemplateOptions,
): Promise<PackInteractiveTemplateResult> {
  assert(TEMPLATE_SLUG_PATTERN.test(opts.slug), `Invalid template slug: ${opts.slug}`);
  const projectDir = path.resolve(opts.projectDir);
  const storyFile = await resolveStoryFile(projectDir, opts.storyPath);
  const rawSource = JSON.parse(await readFile(storyFile, 'utf8'));
  const sourceStory = storySchema.parse(rawSource);
  const sourceValidation = validateInteractiveStory(sourceStory, { strictMedia: true });
  const sourceErrors = sourceValidation.issues.filter((i) => i.severity === 'error');
  assert.equal(
    sourceErrors.length,
    0,
    `Source story has ${sourceErrors.length} validation error(s): ${sourceErrors.map((e) => e.message).join('; ')}`,
  );

  const crf = opts.crf ?? 24;
  const maxShortSide = opts.maxShortSide ?? 720;
  const r2Origin = (opts.r2Origin ?? OPENTV_R2_PUBLIC_ORIGIN).replace(/\/+$/, '');
  const outSlugDir = path.resolve(opts.outDir, opts.slug);
  const bundleDir = path.join(outSlugDir, 'bundle');

  await rm(outSlugDir, { recursive: true, force: true });
  await mkdir(path.join(bundleDir, 'assets'), { recursive: true });
  await mkdir(path.join(bundleDir, 'canvases'), { recursive: true });
  await mkdir(path.join(bundleDir, 'interactive'), { recursive: true });

  const processed = new Map<string, string>();
  const usedDestKeys = new Set<string>();
  let assetCount = 0;

  function allocateDestBase(dir: string, rawKey: string, fallback: string): string {
    const seg = safeFileSegment(rawKey, fallback);
    let candidate = `${dir}/${seg}`;
    if (!usedDestKeys.has(candidate.toLowerCase())) {
      usedDestKeys.add(candidate.toLowerCase());
      return candidate;
    }
    const shortHash = sha256Hex(Buffer.from(rawKey, 'utf8')).slice(0, 6);
    candidate = `${dir}/${seg}-${shortHash}`;
    let counter = 2;
    while (usedDestKeys.has(candidate.toLowerCase())) {
      candidate = `${dir}/${seg}-${shortHash}-${counter}`;
      counter += 1;
    }
    usedDestKeys.add(candidate.toLowerCase());
    return candidate;
  }

  async function packVideo(relPath: string, key: string): Promise<string> {
    const cacheKey = `video:${relPath}`;
    const existing = processed.get(cacheKey);
    if (existing) return existing;
    const srcAbs = resolveProjectMediaPath(projectDir, relPath);
    const destRel = `${allocateDestBase('assets/videos', key, 'clip')}.mp4`;
    await transcodeVideo(srcAbs, path.join(bundleDir, destRel), sourceStory.aspectRatio, crf, maxShortSide);
    processed.set(cacheKey, destRel);
    assetCount += 1;
    return destRel;
  }

  async function packImage(
    relPath: string,
    dir: string,
    rawKey: string,
    fallback: string,
    maxWidth: number,
    quality: number,
  ): Promise<string> {
    const cacheKey = `img:${maxWidth}:${quality}:${relPath}`;
    const existing = processed.get(cacheKey);
    if (existing) return existing;
    const srcAbs = resolveProjectMediaPath(projectDir, relPath);
    const destBaseRel = allocateDestBase(dir, rawKey, fallback);
    const outAbs = await encodeStillImage(srcAbs, path.join(bundleDir, destBaseRel), maxWidth, quality);
    const destRel = path.relative(bundleDir, outAbs).replaceAll('\\', '/');
    processed.set(cacheKey, destRel);
    assetCount += 1;
    return destRel;
  }

  async function packAudio(relPath: string, key: string): Promise<string> {
    const cacheKey = `audio:${relPath}`;
    const existing = processed.get(cacheKey);
    if (existing) return existing;
    const srcAbs = resolveProjectMediaPath(projectDir, relPath);
    const ext = path.extname(srcAbs).toLowerCase() || '.mp3';
    const destRel = `${allocateDestBase('assets/audio', key, 'audio')}${ext}`;
    await copyAudioFile(srcAbs, path.join(bundleDir, destRel));
    processed.set(cacheKey, destRel);
    assetCount += 1;
    return destRel;
  }

  const packedCast = [];
  for (const member of sourceStory.cast ?? []) {
    let referenceAssetPath: string | undefined;
    if (isLocalBundleAssetPath(member.referenceAssetPath)) {
      referenceAssetPath = await packImage(
        member.referenceAssetPath,
        'assets/cast',
        member.id,
        'cast',
        512,
        82,
      );
    }
    packedCast.push({
      id: member.id,
      name: member.name,
      ...(member.description ? { description: member.description } : {}),
      ...(referenceAssetPath ? { referenceAssetPath } : {}),
    });
  }

  const packedNodes = [];
  for (const node of sourceStory.nodes) {
    const media = node.media;
    let assetPath: string | undefined;
    let posterPath: string | undefined;
    let audioPath: string | undefined;

    if (media.kind === 'video' && isLocalBundleAssetPath(media.assetPath)) {
      assetPath = await packVideo(media.assetPath, node.id);
    } else if ((media.kind === 'image' || media.kind === 'storyboard') && isLocalBundleAssetPath(media.assetPath)) {
      assetPath = await packImage(
        media.assetPath,
        'assets/frames',
        node.id,
        'frame',
        960,
        84,
      );
    }

    if (isLocalBundleAssetPath(media.posterPath)) {
      posterPath = await packImage(
        media.posterPath,
        'assets/posters',
        node.id,
        'poster',
        720,
        80,
      );
    } else if (media.kind === 'video' && isLocalBundleAssetPath(media.assetPath)) {
      const srcAbs = resolveProjectMediaPath(projectDir, media.assetPath);
      const posterBaseRel = allocateDestBase('assets/posters', node.id, 'poster');
      const outAbs = await encodeStillImage(
        srcAbs,
        path.join(bundleDir, posterBaseRel),
        720,
        80,
      );
      posterPath = path.relative(bundleDir, outAbs).replaceAll('\\', '/');
      assetCount += 1;
    }

    if (isLocalBundleAssetPath(media.audioPath)) {
      audioPath = await packAudio(media.audioPath, node.id);
    }

    const fallbackDataUrl = !assetPath
      ? (media.url?.startsWith('data:image/')
        ? media.url
        : media.assetPath?.startsWith('data:image/')
          ? media.assetPath
          : undefined)
      : undefined;

    const nextMedia: StoryMediaBinding = {
      kind: media.kind,
      ...(assetPath ? { assetPath } : {}),
      ...(posterPath ? { posterPath } : {}),
      ...(audioPath ? { audioPath } : {}),
      ...(fallbackDataUrl ? { url: fallbackDataUrl } : {}),
      durationMs: media.durationMs,
      ...(media.trimStartMs !== undefined ? { trimStartMs: media.trimStartMs } : {}),
      ...(media.trimEndMs !== undefined ? { trimEndMs: media.trimEndMs } : {}),
      ...(media.placeholderConfirmed ? { placeholderConfirmed: true } : {}),
    };

    packedNodes.push({
      ...node,
      media: nextMedia,
    });
  }

  const startNode = sourceStory.nodes.find((n) => n.id === sourceStory.startNodeId);
  const coverCandidates: Array<string | undefined> = [
    sourceStory.coverAssetPath,
    startNode?.media.posterPath,
    startNode?.media.assetPath,
    ...sourceStory.nodes.flatMap((n) => [n.media.posterPath, n.media.assetPath]),
  ];
  const coverSourceRel = coverCandidates.find((candidate): candidate is string => isLocalBundleAssetPath(candidate));
  assert(coverSourceRel, 'Cannot derive a local cover image from the source story');

  const coverSrcAbs = resolveProjectMediaPath(projectDir, coverSourceRel);
  const coverOutAbs = await encodeStillImage(coverSrcAbs, path.join(bundleDir, 'assets/cover'), 960, 84);
  const coverDestRel = path.relative(bundleDir, coverOutAbs).replaceAll('\\', '/');
  const coverExt = path.extname(coverOutAbs) || '.webp';
  assetCount += 1;

  const standaloneCoverPath = path.join(outSlugDir, `cover${coverExt}`);
  await copyFile(coverOutAbs, standaloneCoverPath);
  const coverBuf = await readFile(standaloneCoverPath);
  const coverSha256 = sha256Hex(coverBuf);

  const titleZh = opts.titleZh?.trim() || sourceStory.title;
  const titleEn = opts.titleEn?.trim() || titleZh;
  const descZh = opts.descZh?.trim() || sourceStory.description || '';
  const descEn = opts.descEn?.trim() || descZh;

  const packedStory: InteractiveStoryDocument = storySchema.parse({
    ...sourceStory,
    schemaVersion: INTERACTIVE_SCHEMA_VERSION,
    storyVersion: 1,
    id: 'story',
    projectId: 'proj-template',
    sourceCanvasId: undefined,
    title: titleZh,
    description: descZh,
    coverAssetPath: coverDestRel,
    coverUrl: undefined,
    cast: packedCast.length ? packedCast : undefined,
    nodes: packedNodes,
    sourceKind: 'template',
    templateId: opts.slug,
    revision: undefined,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  });

  const packedValidation = validateInteractiveStory(packedStory, { strictMedia: true });
  const packedErrors = packedValidation.issues.filter((i) => i.severity === 'error');
  assert.equal(
    packedErrors.length,
    0,
    `Packed story failed strict validation: ${packedErrors.map((e) => e.message).join('; ')}`,
  );

  const canvasDoc: CanvasDocument = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'canvas-1',
    projectId: 'proj-template',
    name: titleZh,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const projectMeta: ProjectMetadata = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'proj-template',
    name: titleZh,
    description: descZh,
    rootDir: '.',
    kind: 'short-drama',
    aspectRatio: packedStory.aspectRatio,
    coverAssetPath: coverDestRel,
    tags: opts.tagsZh ?? [],
    totalCostUsd: 0,
    activeCanvasId: 'canvas-1',
    canvases: [
      {
        id: 'canvas-1',
        name: titleZh,
        file: 'canvases/canvas-1.canvas.json',
        order: 0,
        nodeCount: 0,
        updatedAt: FIXED_ISO,
      },
    ],
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const storyJsonText = `${JSON.stringify(packedStory, null, 2)}\n`;
  const canvasJsonText = `${JSON.stringify(canvasDoc, null, 2)}\n`;
  const projectJsonText = `${JSON.stringify(projectMeta, null, 2)}\n`;

  for (const [label, jsonText] of [
    ['interactive/story.json', storyJsonText],
    ['canvases/canvas-1.canvas.json', canvasJsonText],
    ['project.json', projectJsonText],
  ] as const) {
    assert(!LOCAL_PATH_LEAK.test(jsonText), `Local path leak detected in packed ${label}`);
    if (sourceStory.projectId && sourceStory.projectId !== 'proj-template') {
      assert(!jsonText.includes(sourceStory.projectId), `Source projectId leaked into packed ${label}`);
    }
  }

  await writeFile(path.join(bundleDir, 'interactive', 'story.json'), storyJsonText, 'utf8');
  await writeFile(path.join(bundleDir, 'canvases', 'canvas-1.canvas.json'), canvasJsonText, 'utf8');
  await writeFile(path.join(bundleDir, 'project.json'), projectJsonText, 'utf8');

  const zipBytes = await buildDeterministicZip(bundleDir);
  assert(
    zipBytes.length <= MAX_TEMPLATE_BUNDLE_BYTES,
    `Packed bundle ${opts.slug} exceeds 50 MiB limit (${zipBytes.length} bytes)`,
  );

  const zipSha256 = sha256Hex(zipBytes);
  const zipPath = path.join(outSlugDir, `${zipSha256}.zip`);
  await writeFile(zipPath, zipBytes);

  const endingCount = packedStory.nodes.filter((n) => n.role === 'ending' || Boolean(n.ending)).length;
  const interactionCount = countStoryInteractions(packedStory);
  const modes = collectBranchModes(packedStory);
  const kind: InteractiveTemplateKind = opts.kind ?? 'playable';
  const difficulty: InteractiveTemplateDifficulty = opts.difficulty ?? 'intermediate';
  const author = opts.author?.trim() || BRAND.displayName;

  const tagsZh = buildInteractivePrismTags({
    genre: opts.genre,
    difficulty,
    kind,
    endings: endingCount,
    interactions: interactionCount,
    modes,
    displayTags: opts.tagsZh,
  });
  const tagsEn = buildInteractivePrismTags({
    genre: opts.genre,
    difficulty,
    kind,
    endings: endingCount,
    interactions: interactionCount,
    modes,
    displayTags: opts.tagsEn,
  });

  const bundleUrl = r2TemplateBundleUrl(zipSha256, r2Origin);
  const coverUrl = `${r2Origin}/${OPENTV_R2_MEDIA_PREFIX}${opts.slug}-${coverSha256.slice(0, 12)}-cover${coverExt}`;

  const lock: TemplateBundleLock = {
    sha256: zipSha256,
    bytes: zipBytes.length,
    url: bundleUrl,
    coverSha256,
    coverUrl,
  };

  const topology = buildInteractiveStoryTopology(packedStory);
  const topologyWorkflow = encodeInteractiveTopologyWorkflow(topology);

  const template: WorkflowTemplate = {
    id: opts.slug,
    name: titleZh,
    description: descZh,
    category: 'short-drama',
    kind: 'short-drama',
    aspectRatio: packedStory.aspectRatio,
    tags: tagsZh,
    builtin: true,
    source: 'repository',
    author,
    ...(opts.badgeZh ? { badge: opts.badgeZh } : {}),
    nodeCount: packedStory.nodes.length,
    canvasCount: 1,
    coverImageUrl: coverUrl,
    ...(opts.featured ? { featured: true } : {}),
    bundleUrl,
    bundleSha256: zipSha256,
    bundleBytes: zipBytes.length,
    i18n: {
      'zh-CN': {
        name: titleZh,
        description: descZh,
        ...(opts.badgeZh ? { badge: opts.badgeZh } : {}),
        tags: tagsZh,
      },
      'en-US': {
        name: titleEn,
        description: descEn,
        ...(opts.badgeEn ? { badge: opts.badgeEn } : {}),
        tags: tagsEn,
      },
    },
    nodes: topologyWorkflow.nodes,
    edges: topologyWorkflow.edges,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };

  const makePrismCard = (
    name: string,
    summary: string,
    tags: string[],
    badge?: string,
  ): PrismTemplateRawCard => ({
    id: opts.slug,
    isVisible: true,
    name,
    summary,
    ...(badge ? { badge } : {}),
    category: 'short-drama',
    kind: 'short-drama',
    aspectRatio: packedStory.aspectRatio,
    author,
    nodeCount: packedStory.nodes.length,
    canvasCount: 1,
    tags,
    coverImageUrl: coverUrl,
    source: 'git',
    bundleUrl,
    bundleSha256: zipSha256,
    bundleBytes: zipBytes.length,
    ...(opts.featured ? { featured: true } : {}),
    workflow: topologyWorkflow,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  });

  const prismCards: Record<'zh-CN' | 'en-US', PrismTemplateRawCard> = {
    'zh-CN': makePrismCard(titleZh, descZh, tagsZh, opts.badgeZh),
    'en-US': makePrismCard(titleEn, descEn, tagsEn, opts.badgeEn),
  };

  const templateJsonPath = path.join(outSlugDir, 'template.json');
  const lockPath = path.join(outSlugDir, 'workflow-download-lock.json');
  const prismCardsPath = path.join(outSlugDir, 'prism-cards.json');
  const prismContentPath = path.join(outSlugDir, 'prism-page-content.json');

  await writeFile(templateJsonPath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
  await writeFile(lockPath, `${JSON.stringify({ [opts.slug]: lock }, null, 2)}\n`, 'utf8');
  await writeFile(prismCardsPath, `${JSON.stringify(prismCards, null, 2)}\n`, 'utf8');
  await writeFile(prismContentPath, `${JSON.stringify({
    'zh-CN': { pageId: OPENTV_PRISM_INTERACTIVE_PAGE_ID, templates: [prismCards['zh-CN']] },
    'en-US': { pageId: OPENTV_PRISM_INTERACTIVE_PAGE_ID, templates: [prismCards['en-US']] },
  }, null, 2)}\n`, 'utf8');

  return {
    slug: opts.slug,
    outSlugDir,
    bundleDir,
    zipPath,
    coverPath: standaloneCoverPath,
    templateJsonPath,
    lockPath,
    prismCardsPath,
    sha256: zipSha256,
    bytes: zipBytes.length,
    coverSha256,
    coverBytes: coverBuf.length,
    nodeCount: packedStory.nodes.length,
    endingCount,
    interactionCount,
    assetCount,
    template,
    lock,
    prismCards,
  };
}

function parseCliArgs(argv: string[]): PackInteractiveTemplateOptions {
  const args = new Map<string, string>();
  let featured = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--featured') {
      featured = true;
      continue;
    }
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1];
      assert(val !== undefined && !val.startsWith('--'), `Missing value for --${key}`);
      args.set(key, val);
      i += 1;
    }
  }
  const projectDir = args.get('project');
  const slug = args.get('slug');
  const outDir = args.get('out');
  assert(projectDir && slug && outDir, 'Usage: pack-interactive-template.ts --project <dir> --slug <slug> --out <dir> [options]');
  const splitCsv = (raw?: string) => raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const parseNum = (raw?: string) => raw ? Number.parseInt(raw, 10) : undefined;
  return {
    projectDir,
    storyPath: args.get('story'),
    slug,
    outDir,
    titleZh: args.get('title-zh'),
    titleEn: args.get('title-en'),
    descZh: args.get('desc-zh'),
    descEn: args.get('desc-en'),
    tagsZh: splitCsv(args.get('tags-zh')),
    tagsEn: splitCsv(args.get('tags-en')),
    badgeZh: args.get('badge-zh'),
    badgeEn: args.get('badge-en'),
    genre: args.get('genre'),
    difficulty: args.get('difficulty') as InteractiveTemplateDifficulty | undefined,
    kind: args.get('kind') as InteractiveTemplateKind | undefined,
    featured,
    author: args.get('author'),
    crf: parseNum(args.get('crf')),
    maxShortSide: parseNum(args.get('max-short-side')),
    r2Origin: args.get('r2-origin'),
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const options = parseCliArgs(process.argv.slice(2));
  const result = await packInteractiveTemplate(options);
  console.log(JSON.stringify({
    slug: result.slug,
    zipPath: result.zipPath,
    coverPath: result.coverPath,
    templateJsonPath: result.templateJsonPath,
    prismCardsPath: result.prismCardsPath,
    sha256: result.sha256,
    bytes: result.bytes,
    mb: Number((result.bytes / (1024 * 1024)).toFixed(2)),
    coverBytes: result.coverBytes,
    nodeCount: result.nodeCount,
    endingCount: result.endingCount,
    interactionCount: result.interactionCount,
    assetCount: result.assetCount,
  }, null, 2));
}
