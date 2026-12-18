import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import JSZip from 'jszip';
import { hostedApiPrefix, standaloneApiPrefix } from '../shared/api-prefix.ts';
import interactiveCopy from '../shared/interactive-copy.json' with { type: 'json' };
import {
  buildInteractivePrismTags,
  decodeInteractiveTopologyWorkflow,
  encodeInteractiveTopologyWorkflow,
  INTERACTIVE_STORY_TEMPLATE_TAG,
  isInteractiveWorkflowTemplate,
  workflowTemplateToInteractiveMeta,
} from '../shared/interactive-cms.ts';
import { buildInteractiveStoryTopology } from '../shared/interactive-engine.ts';
import { INTERACTIVE_TEMPLATES } from '../shared/interactive-templates.ts';
import { INTERACTIVE_SCHEMA_VERSION, type InteractiveStoryDocument } from '../shared/interactive-types.ts';
import { validateInteractiveStory } from '../shared/interactive-validator.ts';
import {
  DEFAULT_PRISM_INTERACTIVE_RESOURCE_ID,
  DEFAULT_PRISM_OPENTV_RESOURCE_ID,
  OPENTV_PRISM_INTERACTIVE_PAGE_ID,
  OPENTV_PRISM_PAGE_ID,
} from '../shared/prism-templates.ts';
import type { WorkflowTemplate } from '../shared/types.ts';
import { instantiateInteractiveTemplateBundle } from '../server/interactive/cms-bundles.ts';
import { exportInteractiveStory } from '../server/interactive/exporter.ts';
import { registerInteractiveRoutes } from '../server/interactive/routes.ts';
import { InteractiveStoryService } from '../server/interactive/service.ts';
import { exportProjectZip, importProjectZip } from '../server/projects/archive.ts';
import { PrismTemplateCatalog } from '../server/projects/prism-templates.ts';
import { PROJECT_SCHEMA_VERSION } from '../server/projects/schema.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { TemplateStore } from '../server/projects/templates.ts';
import { packInteractiveTemplate } from '../scripts/pack-interactive-template.ts';

const execFileAsync = promisify(execFile);

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeSampleStory(projectId: string, overrides: Partial<InteractiveStoryDocument> = {}): InteractiveStoryDocument {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    schemaVersion: INTERACTIVE_SCHEMA_VERSION,
    storyVersion: 1,
    id: 'story-cms-demo',
    projectId,
    title: 'Neon Gala CMS Demo',
    description: 'Two-node playable video story for CMS bundle verification.',
    aspectRatio: '16:9',
    coverAssetPath: 'assets/cover.webp',
    startNodeId: 'intro',
    variables: [],
    cast: [
      {
        id: 'lead',
        name: 'Lead Actor',
        referenceAssetPath: 'assets/cast/lead.webp',
      },
    ],
    nodes: [
      {
        id: 'intro',
        code: '01',
        title: 'Opening Scene',
        role: 'main',
        position: { x: 0, y: 0 },
        media: {
          kind: 'video',
          assetPath: 'assets/videos/intro.mp4',
          posterPath: 'assets/posters/intro.webp',
          durationMs: 2000,
        },
        choices: [
          { id: 'go_end', label: 'Proceed', targetNodeId: 'finale' },
        ],
        choiceTrigger: { mode: 'at_end' },
        events: [],
      },
      {
        id: 'finale',
        code: '02',
        title: 'True Ending',
        role: 'ending',
        position: { x: 360, y: 0 },
        media: {
          kind: 'video',
          assetPath: 'assets/videos/finale.mp4',
          posterPath: 'assets/posters/finale.webp',
          durationMs: 2000,
        },
        choices: [],
        events: [],
        ending: { id: 'end-true', title: 'True Ending', kind: 'true' },
      },
    ],
    sourceKind: 'template',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function buildBundleZip(story: InteractiveStoryDocument, extraFiles: Record<string, Buffer> = {}): Promise<Buffer> {
  const zip = new JSZip();
  const now = '2026-01-01T00:00:00.000Z';
  zip.file('project.json', JSON.stringify({
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'proj-template',
    name: story.title,
    rootDir: '.',
    kind: 'short-drama',
    aspectRatio: story.aspectRatio,
    tags: [],
    totalCostUsd: 0,
    activeCanvasId: 'canvas-1',
    canvases: [{ id: 'canvas-1', name: 'Canvas 1', file: 'canvases/canvas-1.canvas.json', order: 0, nodeCount: 0, updatedAt: now }],
    createdAt: now,
    updatedAt: now,
  }));
  zip.file('canvases/canvas-1.canvas.json', JSON.stringify({
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: 'canvas-1',
    projectId: 'proj-template',
    name: 'Canvas 1',
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    createdAt: now,
    updatedAt: now,
  }));
  zip.file('interactive/story.json', JSON.stringify(story));
  zip.file('assets/cover.webp', Buffer.from('RIFF-cover'));
  zip.file('assets/cast/lead.webp', Buffer.from('RIFF-cast'));
  zip.file('assets/videos/intro.mp4', Buffer.from('ftypmp42-intro'));
  zip.file('assets/posters/intro.webp', Buffer.from('RIFF-poster-intro'));
  zip.file('assets/videos/finale.mp4', Buffer.from('ftypmp42-finale'));
  zip.file('assets/posters/finale.webp', Buffer.from('RIFF-poster-finale'));
  for (const [name, data] of Object.entries(extraFiles)) {
    zip.file(name, data);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function startMockServer(handler: (url: string) => { status: number; contentType: string; body: Buffer | string }) {
  const server: Server = createServer((req, res) => {
    const reply = handler(req.url ?? '/');
    res.writeHead(reply.status, { 'Content-Type': reply.contentType });
    res.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('interactive CMS tag contract parses structured metadata and strips internal prefixes', () => {
  const tags = buildInteractivePrismTags({
    genre: 'romance',
    difficulty: 'intermediate',
    kind: 'playable',
    endings: 5,
    interactions: 3,
    modes: ['drama_buttons', 'prop_drag'],
    displayTags: ['AI Video', 'Affection HUD', INTERACTIVE_STORY_TEMPLATE_TAG, 'ig-ignored'],
  });
  const card: WorkflowTemplate = {
    id: 'ig-gala-demo',
    name: 'Three Heirs Gala',
    description: 'Playable AI video romance.',
    category: 'short-drama',
    kind: 'short-drama',
    aspectRatio: '16:9',
    tags,
    builtin: true,
    source: 'prism',
    author: 'OpenDesign TV',
    badge: 'Flagship',
    nodeCount: 11,
    coverImageUrl: 'https://releases.open-design.ai/open-tv/templates/media/gala.webp',
    bundleSha256: 'a'.repeat(64),
    bundleBytes: 12_345_678,
    featured: true,
    nodes: [],
    edges: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  assert.equal(isInteractiveWorkflowTemplate(card), true);
  assert.equal(isInteractiveWorkflowTemplate({ id: 'normal-tpl', tags: ['short-drama'] }), false);

  const zhMeta = workflowTemplateToInteractiveMeta(card, 'zh-CN');
  assert.equal(zhMeta.id, 'ig-gala-demo');
  assert.equal(zhMeta.category, interactiveCopy.genres.romance.zh);
  assert.equal(zhMeta.difficulty, 'intermediate');
  assert.equal(zhMeta.kind, 'playable');
  assert.equal(zhMeta.nodeCount, 11);
  assert.equal(zhMeta.endingCount, 5);
  assert.equal(zhMeta.interactionCount, 3);
  assert.equal(zhMeta.hasRealVideo, true);
  assert.equal(zhMeta.source, 'prism');
  assert.equal(zhMeta.coverUrl, card.coverImageUrl);
  assert.deepEqual(zhMeta.tags, ['AI Video', 'Affection HUD']);

  const enMeta = workflowTemplateToInteractiveMeta(card, 'en-US');
  assert.equal(enMeta.category, interactiveCopy.genres.romance.en);

  // Topology workflow round-trip preserves roles, choice flags, and conditional dashed edges.
  const storyWithHidden = makeSampleStory('proj-topo', {
    nodes: [
      {
        ...makeSampleStory('proj-topo').nodes[0],
        choices: [
          { id: 'c1', label: 'Normal', targetNodeId: 'finale' },
          {
            id: 'c2',
            label: 'Secret',
            targetNodeId: 'secret',
            condition: { mode: 'all', clauses: [{ variableId: 'trust', op: 'gte', value: 2 }] },
          },
        ],
      },
      makeSampleStory('proj-topo').nodes[1],
      {
        ...makeSampleStory('proj-topo').nodes[1],
        id: 'secret',
        code: '03',
        title: 'Secret Ending',
      },
    ],
  });
  const topology = buildInteractiveStoryTopology(storyWithHidden);
  const encoded = encodeInteractiveTopologyWorkflow(topology);
  const decoded = decodeInteractiveTopologyWorkflow(encoded.nodes, encoded.edges);
  assert.deepEqual(decoded, topology);
  const metaWithTopology = workflowTemplateToInteractiveMeta({ ...card, ...encoded }, 'zh-CN');
  assert.equal(metaWithTopology.topology?.nodes.length, 3);
  assert.equal(metaWithTopology.topology?.nodes[0].hasChoice, true);
  assert.equal(metaWithTopology.topology?.edges.find((e) => e.to === 'secret')?.dashed, true);
  assert.equal(metaWithTopology.topology?.edges.find((e) => e.to === 'finale')?.dashed, undefined);
});

test('project archive export/import preserves interactive stories, dot-prefixed posters, and strips stale API URLs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otv-ig-archive-'));
  try {
    const store = new ProjectStore(root);
    const { project } = await store.createProject({ name: 'Archive Interactive' });
    await mkdir(path.join(project.rootDir, 'assets', 'videos'), { recursive: true });
    await mkdir(path.join(project.rootDir, 'assets', 'posters'), { recursive: true });
    await mkdir(path.join(project.rootDir, 'assets', 'cast'), { recursive: true });
    await mkdir(path.join(project.rootDir, 'assets', 'interactive', 'story-cms-demo'), { recursive: true });
    await writeFile(path.join(project.rootDir, 'assets', 'interactive', 'story-cms-demo', '.intro-poster.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await writeFile(path.join(project.rootDir, 'assets', 'cast', 'lead.webp'), 'lead');
    await writeFile(path.join(project.rootDir, 'assets', 'videos', 'intro.mp4'), 'video-1');
    await writeFile(path.join(project.rootDir, 'assets', 'videos', 'finale.mp4'), 'video-2');
    await writeFile(path.join(project.rootDir, 'assets', 'posters', 'finale.webp'), 'poster-2');
    await writeFile(path.join(project.rootDir, 'assets', 'unused.bin'), 'unused-payload');

    const service = new InteractiveStoryService(store);
    const sample = makeSampleStory(project.id, {
      coverAssetPath: 'assets/interactive/story-cms-demo/.intro-poster.jpg',
    });
    sample.nodes[0].media.posterPath = 'assets/interactive/story-cms-demo/.intro-poster.jpg';
    const created = await service.saveStory(project.id, sample);
    assert.ok(created.story.nodes[0].media.url?.includes(project.id));

    const { buffer } = await exportProjectZip(store, project.id, { mode: 'lightweight' });
    const imported = await importProjectZip(store, buffer, { name: 'Restored Project' });
    assert.notEqual(imported.project.id, project.id);

    const restored = await service.getStory(imported.project.id, created.story.id);
    assert.equal(restored.story.projectId, imported.project.id);
    assert.equal(restored.story.nodes.length, 2);
    assert.ok(restored.story.nodes[0].media.url?.includes(imported.project.id));
    assert.equal(existsSync(path.join(imported.project.rootDir, 'assets', 'videos', 'intro.mp4')), true);
    assert.equal(existsSync(path.join(imported.project.rootDir, 'assets', 'interactive', 'story-cms-demo', '.intro-poster.jpg')), true);
    assert.equal(existsSync(path.join(imported.project.rootDir, 'assets', 'unused.bin')), false);

    // Offline export must succeed after archive roundtrip (dot-prefixed poster preserved).
    const exported = await exportInteractiveStory(store, restored.story, { format: 'html' });
    assert.ok(exported.buffer.length > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Dedicated interactive Prism resource stays physically isolated from canvas catalog, verifies SHA-256, and degrades offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otv-ig-cms-'));
  let serveCorruptBundle = false;
  let serveOffline = false;
  let canvasCatalogHits = 0;
  const bundleBytes = await buildBundleZip(makeSampleStory('proj-template'));
  const bundleSha = sha256Hex(bundleBytes);
  let server: Awaited<ReturnType<typeof startMockServer>> | undefined;

  try {
    const canvasResourceId = DEFAULT_PRISM_OPENTV_RESOURCE_ID;
    const interactiveResourceId = '9b6e2c44-8a11-4d7c-9c12-1e8f7b5a3d01';
    const canvasChannelPath = `/resources/${canvasResourceId}/channels/default`;
    const interactiveChannelPath = `/resources/${interactiveResourceId}/channels/default`;

    server = await startMockServer((reqUrl) => {
      if (serveOffline) {
        return { status: 503, contentType: 'text/plain', body: 'offline' };
      }
      if (reqUrl.startsWith(canvasChannelPath)) {
        canvasCatalogHits += 1;
        if (reqUrl === `${canvasChannelPath}/manifest.json`) {
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              resourceId: canvasResourceId,
              environment: 'prod',
              channel: 'default',
              publicationId: 'pub-canvas-1',
              defaultLocale: 'zh-CN',
            }),
          };
        }
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            resourceId: canvasResourceId,
            environment: 'prod',
            channel: 'default',
            publicationId: 'pub-canvas-1',
            defaultLocale: 'zh-CN',
            content: {
              'zh-CN': {
                pageId: OPENTV_PRISM_PAGE_ID,
                templates: [
                  {
                    id: 'canvas-only-card',
                    isVisible: true,
                    name: 'Regular Canvas Card',
                    summary: 'Not interactive',
                    category: 'short-drama',
                    aspectRatio: '9:16',
                    tags: ['short-drama'],
                    workflow: { nodes: [], edges: [] },
                  },
                ],
              },
            },
          }),
        };
      }
      if (reqUrl === `${interactiveChannelPath}/manifest.json`) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            resourceId: interactiveResourceId,
            environment: 'prod',
            channel: 'default',
            publicationId: 'pub-ig-test-1',
            defaultLocale: 'zh-CN',
          }),
        };
      }
      if (reqUrl === `${interactiveChannelPath}/main.json`) {
        const origin = server!.origin;
        const zhTags = buildInteractivePrismTags({
          genre: 'suspense',
          difficulty: 'intermediate',
          kind: 'playable',
          endings: 5,
          interactions: 3,
          displayTags: ['AI Real Video'],
        });
        const enTags = buildInteractivePrismTags({
          genre: 'suspense',
          difficulty: 'intermediate',
          kind: 'playable',
          endings: 5,
          interactions: 3,
          displayTags: ['Real Video'],
        });
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            resourceId: interactiveResourceId,
            environment: 'prod',
            channel: 'default',
            publicationId: 'pub-ig-test-1',
            defaultLocale: 'zh-CN',
            content: {
              'zh-CN': {
                pageId: OPENTV_PRISM_INTERACTIVE_PAGE_ID,
                templates: [
                  {
                    id: 'ig-wedding-cms',
                    isVisible: true,
                    name: 'Silent Wedding CMS ZH',
                    summary: 'Folk suspense interactive video template.',
                    badge: 'AI Video',
                    category: 'short-drama',
                    kind: 'short-drama',
                    aspectRatio: '9:16',
                    nodeCount: 9,
                    tags: zhTags,
                    coverImageUrl: `${origin}/media/ig-wedding.webp`,
                    bundleUrl: `${origin}/open-tv/templates/objects/${bundleSha}.zip`,
                    bundleSha256: bundleSha,
                    bundleBytes: bundleBytes.length,
                    featured: true,
                  },
                ],
              },
              'en-US': {
                pageId: OPENTV_PRISM_INTERACTIVE_PAGE_ID,
                templates: [
                  {
                    id: 'ig-wedding-cms',
                    isVisible: true,
                    name: 'Silent Wedding CMS EN',
                    summary: 'English interactive video template.',
                    badge: 'AI Video',
                    category: 'short-drama',
                    kind: 'short-drama',
                    aspectRatio: '9:16',
                    nodeCount: 9,
                    tags: enTags,
                    coverImageUrl: `${origin}/media/ig-wedding.webp`,
                    bundleUrl: `${origin}/open-tv/templates/objects/${bundleSha}.zip`,
                    bundleSha256: bundleSha,
                    bundleBytes: bundleBytes.length,
                    featured: true,
                  },
                ],
              },
            },
          }),
        };
      }
      if (reqUrl === `/open-tv/templates/objects/${bundleSha}.zip`) {
        const payload = serveCorruptBundle ? Buffer.from('corrupt-zip-bytes') : bundleBytes;
        return { status: 200, contentType: 'application/zip', body: payload };
      }
      return { status: 404, contentType: 'text/plain', body: 'not found' };
    });

    const store = new ProjectStore(path.join(root, 'projects'));
    const cacheDir = path.join(root, 'cache');
    const canvasCatalog = new PrismTemplateCatalog({
      env: 'prod',
      resourceId: canvasResourceId,
      cacheDir,
      repoRoot: path.join(root, 'empty-repo'),
      channelBaseUrlOverride: `${server.origin}${canvasChannelPath}/`,
      extraAllowedOrigins: [server.origin],
    });
    const templateStore = new TemplateStore(path.join(root, 'templates.json'), canvasCatalog, {
      env: 'prod',
      resourceId: interactiveResourceId,
      channelBaseUrlOverride: `${server.origin}${interactiveChannelPath}/`,
      extraAllowedOrigins: [server.origin],
    });

    // 0. Default interactive Resource UUID is dedicated and distinct from canvas Resource UUID;
    // test runners (NODE_TEST_CONTEXT / OPENTV_TEST_MODE=1) and sandboxed channelBaseUrlOverride catalogs fail closed without leaking live network calls.
    assert.notEqual(DEFAULT_PRISM_INTERACTIVE_RESOURCE_ID, DEFAULT_PRISM_OPENTV_RESOURCE_ID);
    const defaultTestStore = new TemplateStore(path.join(root, 'templates-test-default.json'), {
      cacheDir,
      repoRoot: path.join(root, 'empty-repo'),
      envVars: { OPENTV_TEST_MODE: '1' },
    });
    assert.equal(defaultTestStore.prismCatalog.mode, 'off');
    assert.equal(defaultTestStore.interactivePrismCatalog, null);
    const sandboxedCanvasStore = new TemplateStore(path.join(root, 'templates-sandboxed.json'), canvasCatalog);
    assert.equal(sandboxedCanvasStore.interactivePrismCatalog, null);
    assert.deepEqual(await sandboxedCanvasStore.listInteractiveTemplates({ locale: 'zh-CN', refresh: true }), []);
    const disabledCatalog = new PrismTemplateCatalog({
      env: 'prod',
      resourceId: canvasResourceId,
      cacheDir,
      repoRoot: path.join(root, 'empty-repo'),
      envVars: { OPENTV_PRISM_INTERACTIVE_RESOURCE_ID: '' },
    });
    const unconfiguredStore = new TemplateStore(path.join(root, 'templates-unconfigured.json'), disabledCatalog);
    assert.equal(unconfiguredStore.interactivePrismCatalog, null);
    assert.equal(canvasCatalogHits, 0);

    // Dev envVars + custom fetcher propagate cleanly to interactivePrismCatalog without duplicating cacheDir.
    const devSeen: string[] = [];
    const devBase = new PrismTemplateCatalog({
      env: 'dev',
      cacheDir,
      repoRoot: path.join(root, 'empty-repo'),
      envVars: { OPENTV_PRISM_DEV_ORIGIN: 'https://preview.example.invalid' },
      fetcher: async (url) => {
        devSeen.push(String(url));
        return new Response(null, { status: 404 });
      },
    });
    const devStore = new TemplateStore(path.join(root, 'templates-dev.json'), devBase);
    assert.ok(devStore.interactivePrismCatalog);
    assert.equal(devStore.interactivePrismCatalog.cacheDir, devBase.cacheDir);
    await devStore.interactivePrismCatalog.sync(true);
    assert.ok(devSeen.some((u) => u.startsWith(`https://preview.example.invalid/resources/${DEFAULT_PRISM_INTERACTIVE_RESOURCE_ID}/`)));

    // 1. Canvas template list only sees canvas resource; interactive resource never leaks into canvas wall or getTemplate.
    const canvasTemplates = await templateStore.listTemplates(undefined, { locale: 'zh-CN', refresh: true });
    assert.deepEqual(canvasTemplates.map((t) => t.id), ['canvas-only-card']);
    assert.equal(await templateStore.getTemplate('ig-wedding-cms'), undefined);

    // 2. Interactive HTTP routes list dedicated interactive Prism card first + 7 built-ins, localized cleanly.
    const app = new Hono();
    const { project } = await store.createProject({ name: 'Target Project' });
    const { project: forbiddenProject } = await store.createProject({ name: 'Other Account Project' });
    registerInteractiveRoutes(app, {
      store,
      templateStore,
      canAccessProject: (_c, id) => id === project.id,
    });

    const zhRes = await app.request(`${standaloneApiPrefix}/interactive/templates?locale=zh-CN&refresh=1`);
    assert.equal(zhRes.status, 200);
    const zhBody = await zhRes.json() as { templates: Array<{ id: string; title: string; category?: string; hasRealVideo?: boolean; source?: string }> };
    assert.equal(zhBody.templates[0].id, 'ig-wedding-cms');
    assert.equal(zhBody.templates[0].title, 'Silent Wedding CMS ZH');
    assert.equal(zhBody.templates[0].category, interactiveCopy.genres.suspense.zh);
    assert.equal(zhBody.templates[0].hasRealVideo, true);
    assert.equal(zhBody.templates[0].source, 'prism');
    assert.equal(zhBody.templates.length, INTERACTIVE_TEMPLATES.length + 1);

    const enRes = await app.request(`${hostedApiPrefix}/interactive/templates?locale=en-US`);
    assert.equal(enRes.status, 200);
    const enBody = await enRes.json() as { templates: Array<{ id: string; title: string; category?: string }> };
    assert.equal(enBody.templates[0].title, 'Silent Wedding CMS EN');
    assert.equal(enBody.templates[0].category, interactiveCopy.genres.suspense.en);

    // 3. Tampered bundle fails closed on SHA-256 verification.
    serveCorruptBundle = true;
    const tamperRes = await app.request(`${standaloneApiPrefix}/projects/${project.id}/interactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'template', templateId: 'ig-wedding-cms' }),
    });
    assert.notEqual(tamperRes.status, 201);
    serveCorruptBundle = false;

    // 4. Unauthorized project still gets 404 before downloading bundle.
    const deniedRes = await app.request(`${hostedApiPrefix}/projects/${forbiddenProject.id}/interactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'template', templateId: 'ig-wedding-cms' }),
    });
    assert.equal(deniedRes.status, 404);

    // 5. Valid bundle instantiates under hosted prefix without clobbering existing project assets.
    await mkdir(path.join(project.rootDir, 'assets'), { recursive: true });
    await writeFile(path.join(project.rootDir, 'assets', 'existing.txt'), 'keep-me');
    const createRes = await app.request(`${hostedApiPrefix}/projects/${project.id}/interactive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'template', templateId: 'ig-wedding-cms' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json() as { story: InteractiveStoryDocument; validation: ReturnType<typeof validateInteractiveStory> };
    assert.equal(created.story.templateId, 'ig-wedding-cms');
    assert.equal(created.story.sourceKind, 'template');
    assert.equal(created.validation.valid, true);
    assert.ok(created.story.nodes[0].media.assetPath?.startsWith('assets/interactive-templates/ig-wedding-cms-'));
    assert.ok(created.story.nodes[0].media.url?.startsWith(`${hostedApiPrefix}/projects/${project.id}/assets/file`));
    assert.equal(await readFile(path.join(project.rootDir, 'assets', 'existing.txt'), 'utf8'), 'keep-me');
    const extractedVideoAbs = await store.resolveAssetAbsolutePath(project.id, created.story.nodes[0].media.assetPath!);
    assert.equal(await readFile(extractedVideoAbs, 'utf8'), 'ftypmp42-intro');

    // 6. Unreachable dedicated interactive Prism degrades cleanly to built-in 7 templates while reporting syncError + no-store on refresh.
    serveOffline = true;
    const offlineTemplateStore = new TemplateStore(
      path.join(root, 't2.json'),
      { env: 'off', repoRoot: path.join(root, 'empty-repo'), cacheDir: path.join(root, 'empty-cache') },
      {
        env: 'prod',
        resourceId: interactiveResourceId,
        cacheDir: path.join(root, 'empty-cache'),
        repoRoot: path.join(root, 'empty-repo'),
        channelBaseUrlOverride: `${server.origin}${interactiveChannelPath}/`,
      },
    );
    const offlineApp = new Hono();
    registerInteractiveRoutes(offlineApp, {
      store,
      templateStore: offlineTemplateStore,
    });
    const offlineRes = await offlineApp.request(`${standaloneApiPrefix}/interactive/templates?locale=zh-CN&refresh=1`);
    assert.equal(offlineRes.status, 200);
    assert.equal(offlineRes.headers.get('cache-control'), 'no-store');
    const offlineBody = await offlineRes.json() as { templates: unknown[]; syncError?: string };
    assert.equal(offlineBody.templates.length, INTERACTIVE_TEMPLATES.length);
    assert.ok(typeof offlineBody.syncError === 'string' && offlineBody.syncError.length > 0);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('instantiateInteractiveTemplateBundle rejects unsafe paths, strips external URLs, and cleans up on rollback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otv-ig-unsafe-'));
  try {
    const store = new ProjectStore(root);
    const { project } = await store.createProject({ name: 'Safety Target' });
    const evilStory = makeSampleStory('proj-template', {
      coverAssetPath: 'assets/../../etc/passwd',
    });
    const zipBytes = await buildBundleZip(evilStory);
    await assert.rejects(
      () => instantiateInteractiveTemplateBundle(store, project.id, zipBytes, {
        templateId: 'evil-tpl',
        storyId: 'story-evil',
      }),
      /Unsafe asset path/i,
    );

    const externalUrlStory = makeSampleStory('proj-template', {
      coverAssetPath: undefined,
      coverUrl: 'https://evil.example/tracker.png',
      cast: [{ id: 'c1', name: 'Cast', referenceUrl: 'https://user:pass@releases.open-design.ai/leak.png' }],
    });
    const extZip = await buildBundleZip(externalUrlStory);
    const unpacked = await instantiateInteractiveTemplateBundle(store, project.id, extZip, {
      templateId: 'strip-ext',
      storyId: 'story-strip-ext',
    });
    assert.equal(unpacked.story.coverUrl, undefined);
    assert.equal(unpacked.story.cast?.[0].referenceUrl, undefined);
    const extractedVideo = await store.resolveAssetAbsolutePath(project.id, unpacked.story.nodes[0].media.assetPath!);
    assert.equal(existsSync(extractedVideo), true);
    await unpacked.cleanup();
    assert.equal(existsSync(extractedVideo), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('packInteractiveTemplate transcodes real MP4/WebP assets into a verified CMS bundle', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'otv-ig-pack-'));
  try {
    const srcProject = path.join(root, 'src-project');
    await mkdir(path.join(srcProject, 'assets', 'videos'), { recursive: true });
    await mkdir(path.join(srcProject, 'assets', 'images'), { recursive: true });
    await mkdir(path.join(srcProject, 'assets', 'interactive', 'story-src'), { recursive: true });
    await mkdir(path.join(srcProject, 'interactive'), { recursive: true });

    const video1 = path.join(srcProject, 'assets', 'videos', 'clip1.mp4');
    const video2 = path.join(srcProject, 'assets', 'videos', 'clip2.mp4');
    const poster1 = path.join(srcProject, 'assets', 'interactive', 'story-src', '.clip1-poster.jpg');
    const castImg = path.join(srcProject, 'assets', 'images', 'cast.png');

    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=640x360:d=1:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      video1,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x7c2d12:s=640x360:d=1:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      video2,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x334155:s=640x360:d=1',
      '-frames:v', '1',
      poster1,
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x0f766e:s=320x320:d=1',
      '-frames:v', '1',
      castImg,
    ]);

    const srcStory = makeSampleStory('proj-source-1234', {
      coverAssetPath: 'assets/interactive/story-src/.clip1-poster.jpg',
      coverUrl: `${standaloneApiPrefix}/projects/proj-source-1234/assets/file?path=cover`,
      cast: [{
        id: 'hero',
        name: 'Hero',
        referenceAssetPath: 'assets/images/cast.png',
        referenceUrl: `${standaloneApiPrefix}/projects/proj-source-1234/assets/file?path=cast`,
      }],
      startNodeId: 'scene.one',
      nodes: [
        {
          id: 'scene.one',
          code: '01',
          title: 'Intro',
          role: 'main',
          position: { x: 0, y: 0 },
          media: {
            kind: 'video',
            assetPath: 'assets/videos/clip1.mp4',
            posterPath: 'assets/interactive/story-src/.clip1-poster.jpg',
            durationMs: 1000,
            previousMedia: { kind: 'image', assetPath: 'assets/images/cast.png', durationMs: 1000 },
          },
          choices: [{ id: 'next', label: 'Next', targetNodeId: 'scene-one' }],
          choiceTrigger: { mode: 'at_end' },
          events: [],
        },
        {
          id: 'scene-one',
          code: '02',
          title: 'Finale',
          role: 'ending',
          position: { x: 320, y: 0 },
          media: {
            kind: 'video',
            assetPath: 'assets/videos/clip2.mp4',
            durationMs: 1000,
          },
          choices: [],
          events: [],
          ending: { id: 'end-1', title: 'Done', kind: 'true' },
        },
      ],
    });
    await writeFile(path.join(srcProject, 'interactive', 'story-src.json'), JSON.stringify(srcStory, null, 2));

    const packed = await packInteractiveTemplate({
      projectDir: srcProject,
      slug: 'ig-packed-unit',
      outDir: path.join(root, 'out'),
      titleZh: 'Packed Demo ZH',
      titleEn: 'Packed Demo EN',
      descZh: 'Desc ZH',
      descEn: 'Desc EN',
      genre: 'romance',
      difficulty: 'intermediate',
      tagsZh: ['AI Video'],
      tagsEn: ['AI Video'],
      featured: true,
    });

    assert.equal(existsSync(packed.zipPath), true);
    assert.equal(existsSync(packed.coverPath), true);
    assert.equal(packed.nodeCount, 2);
    assert.equal(packed.endingCount, 1);
    assert.equal(packed.interactionCount, 1);
    assert.equal(packed.template.bundleSha256, packed.sha256);
    assert.equal(isInteractiveWorkflowTemplate(packed.template), true);
    assert.equal(packed.template.nodes.length, 2);
    assert.equal(packed.template.edges.length, 1);
    assert.equal(packed.prismCards['zh-CN'].workflow?.nodes?.length, 2);
    assert.equal(packed.prismCards['en-US'].workflow?.edges?.length, 1);
    const packedMeta = workflowTemplateToInteractiveMeta(packed.template, 'zh-CN');
    assert.equal(packedMeta.topology?.nodes.length, 2);
    assert.equal(packedMeta.topology?.nodes[1].role, 'ending');

    // Roundtrip: instantiate the packed zip directly into a clean project and validate strictly.
    const store = new ProjectStore(path.join(root, 'target-projects'));
    const { project } = await store.createProject({ name: 'Roundtrip Project' });
    const zipBytes = await readFile(packed.zipPath);
    const { story: instantiated } = await instantiateInteractiveTemplateBundle(store, project.id, zipBytes, {
      templateId: packed.slug,
      storyId: 'story-roundtrip',
    });
    assert.notEqual(instantiated.nodes[0].media.assetPath, instantiated.nodes[1].media.assetPath);
    assert.equal(instantiated.nodes[0].media.previousMedia, undefined);
    assert.equal(instantiated.nodes[0].media.posterPath?.includes('/.'), false);
    const report = validateInteractiveStory(instantiated, { strictMedia: true });
    assert.equal(report.valid, true);
    const videoFile = await store.resolveAssetAbsolutePath(project.id, instantiated.nodes[0].media.assetPath!);
    assert.equal(existsSync(videoFile), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
