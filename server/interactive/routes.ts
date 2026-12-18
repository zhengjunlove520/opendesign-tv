import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { hostedApiPrefix, standaloneApiPrefix } from '../../shared/api-prefix.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import { sanitizeProviderErrorMessage } from '../../shared/provider-errors.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { TemplateStore } from '../projects/templates.ts';
import { MissingProviderCredentialsError } from '../providers/errors.ts';
import { exportInteractiveStory } from './exporter.ts';
import type { InteractiveMediaProviders } from './production.ts';
import {
  batchGenerateSchema, canvasLinkSchema, canvasSyncSchema, createSchema, exportSchema, generateNodeSchema,
  importManifestSchema, importSchema, InteractiveStoryService, mediaSchema,
  projectIdSchema, renderVideosSchema, simulationSchema, storyIdSchema, storySchema, validationSchema,
} from './service.ts';

const params = z.object({ projectId: projectIdSchema, storyId: storyIdSchema });
const node = z.strictObject({ nodeId: z.string().min(1) });
const swap = node.extend({ media: mediaSchema });
const saved = z.union([z.strictObject({ story: storySchema }).transform(input => input.story), storySchema]);

async function body(context: Context) {
  if (!context.req.raw.body) return {};
  if (context.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new SyntaxError('Expected application/json.');
  }
  return context.req.json();
}

function rewriteHostedUrls<T>(value: T, context: Context): T {
  const prefix = context.req.path.startsWith(`${hostedApiPrefix}/`) ? hostedApiPrefix : standaloneApiPrefix;
  if (prefix === standaloneApiPrefix) return value;
  const rewrite = (raw?: string) =>
    raw && raw.startsWith(`${standaloneApiPrefix}/`) ? `${prefix}${raw.slice(standaloneApiPrefix.length)}` : raw;
  const walk = (item: unknown): unknown => {
    if (!item || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map(walk);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if ((k === 'url' || k === 'posterUrl' || k === 'audioUrl' || k === 'coverUrl' || k === 'referenceUrl' || k === 'previewVideoUrl') && typeof v === 'string') {
        out[k] = rewrite(v);
      } else {
        out[k] = walk(v);
      }
    }
    return out;
  };
  return walk(value) as T;
}

export type RegisterInteractiveRoutesOptions = {
  store: ProjectStore;
  providers?: InteractiveMediaProviders;
  templateStore?: TemplateStore;
  service?: InteractiveStoryService;
  canAccessProject?: (c: Context, projectId: string) => boolean;
};

export function registerInteractiveRoutes(app: Hono, opts: RegisterInteractiveRoutesOptions): InteractiveStoryService {
  const service = opts.service ?? new InteractiveStoryService(opts.store, opts.providers, opts.templateStore);
  const api = new Hono();
  const collection = '/projects/:projectId/interactive';
  const item = `${collection}/:storyId`;
  if (opts.canAccessProject) {
    const check = opts.canAccessProject;
    const scope = (context: Context, next: () => Promise<void>) =>
      opts.store.withProjectAccess(id => check(context, id), next);
    api.use('/interactive/*', scope);
    api.use('/projects/:projectId/interactive', async (context, next) => {
      if (!check(context, context.req.param('projectId'))) return context.notFound();
      await scope(context, next);
    });
    api.use('/projects/:projectId/interactive/*', async (context, next) => {
      if (!check(context, context.req.param('projectId'))) return context.notFound();
      await scope(context, next);
    });
  }
  api.onError((error, context) => {
    const detail = error as Error & { status?: number; code?: string; validation?: unknown };
    if (detail.code === 'EXPORT_BLOCKED') {
      return context.json({ error: error.message, code: detail.code, validation: detail.validation }, 422);
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return context.json({ error: 'Invalid interactive story request.', code: 'INVALID_INPUT' }, 400);
    }
    if (detail.code === 'ENOENT' || detail.status === 404) {
      return context.json({ error: 'Project, canvas, story or node not found.', code: 'NOT_FOUND' }, 404);
    }
    if (error instanceof MissingProviderCredentialsError) {
      return context.json({ error: sanitizeProviderErrorMessage(error.message), code: 'MISSING_CREDENTIALS' }, 400);
    }
    if (error instanceof NodeValidationError || detail.status === 400) {
      return context.json({ error: sanitizeProviderErrorMessage(error.message) || 'Invalid interactive story request.', code: 'INVALID_INPUT' }, 400);
    }
    if (detail.status === 422) return context.json({ error: error.message, code: 'INVALID_STORY' }, 422);
    if (detail.status === 503) return context.json({ error: error.message, code: 'PROVIDER_UNAVAILABLE' }, 503);
    if (detail.status === 401 || detail.status === 402 || detail.status === 403 || detail.status === 429) {
      return context.json({ error: sanitizeProviderErrorMessage(error.message), code: 'PROVIDER_REJECTED' }, detail.status);
    }
    const safeMsg = error instanceof Error ? sanitizeProviderErrorMessage(error.message) : '';
    return context.json({
      error: safeMsg || 'Could not complete the interactive story operation.',
      code: 'INTERACTIVE_FAILED',
    }, 500);
  });
  api.get('/interactive/templates', async context => {
    const locale = context.req.query('locale') || undefined;
    const refresh = context.req.query('refresh') === '1' || context.req.query('refresh') === 'true';
    const { templates, syncError } = await service.listTemplatesWithStatus({ locale, refresh });
    if (refresh) context.header('Cache-Control', 'no-store');
    return context.json(rewriteHostedUrls({
      templates,
      ...(syncError ? { syncError } : {}),
    }, context));
  });
  api.get('/interactive/stories', async context => context.json(rewriteHostedUrls({ stories: await service.listAllStories() }, context)));
  api.get(collection, async context => context.json(rewriteHostedUrls({
    stories: await service.listProjectStories(projectIdSchema.parse(context.req.param('projectId'))),
  }, context)));
  api.post(collection, async context => context.json(rewriteHostedUrls(await service.createStory(
    projectIdSchema.parse(context.req.param('projectId')),
    createSchema.strict().parse(await body(context)),
    context.req.raw.signal,
  ), context), 201));
  api.post(`${collection}/import-canvas`, async context => context.json(rewriteHostedUrls(await service.importFromCanvas(
    projectIdSchema.parse(context.req.param('projectId')), importSchema.strict().parse(await body(context)),
  ), context), 201));
  api.post(`${collection}/import-manifest`, async context => context.json(rewriteHostedUrls(await service.importManifest(
    projectIdSchema.parse(context.req.param('projectId')), importManifestSchema.strict().parse(await body(context)),
  ), context), 201));
  api.get(item, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    return context.json(rewriteHostedUrls(await service.getStory(projectId, storyId), context));
  });
  api.put(item, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const story = saved.parse(await body(context));
    if (story.id !== storyId) return context.json({ error: 'Story ID mismatch.', code: 'INVALID_INPUT' }, 400);
    return context.json(rewriteHostedUrls(await service.saveStory(projectId, story), context));
  });
  api.delete(item, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    await service.deleteStory(projectId, storyId);
    return context.json({ ok: true });
  });
  api.post(`${item}/swap-media`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const { nodeId, media } = swap.parse(await body(context));
    return context.json(rewriteHostedUrls(await service.swapNodeMedia(projectId, storyId, nodeId, media), context));
  });
  api.post(`${item}/revert-media`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const { nodeId } = node.parse(await body(context));
    return context.json(rewriteHostedUrls(await service.revertNodeMedia(projectId, storyId, nodeId), context));
  });
  api.post(`${item}/fix-timing`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const { nodeId } = node.parse(await body(context));
    return context.json(rewriteHostedUrls(await service.fixNodeTiming(projectId, storyId, nodeId), context));
  });
  api.post(`${item}/render-videos`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const options = renderVideosSchema.strict().parse(await body(context));
    return context.json(rewriteHostedUrls(await service.renderStoryVideos(projectId, storyId, options), context));
  });
  api.post(`${item}/generate-node`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const input = generateNodeSchema.strict().parse(await body(context));
    return context.json(rewriteHostedUrls(
      await service.generateNodeMedia(projectId, storyId, input, context.req.raw.signal),
      context,
    ));
  });
  api.post(`${item}/generate-batch`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const input = batchGenerateSchema.strict().parse(await body(context));
    return context.json(rewriteHostedUrls(
      await service.batchGenerateMedia(projectId, storyId, input, context.req.raw.signal),
      context,
    ));
  });
  api.post(`${item}/canvas-link`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const input = canvasLinkSchema.strict().parse(await body(context));
    return context.json(rewriteHostedUrls(await service.linkNodeToCanvas(projectId, storyId, input), context));
  });
  api.post(`${item}/canvas-sync`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const input = canvasSyncSchema.strict().parse(await body(context));
    return context.json(rewriteHostedUrls(await service.syncNodeFromCanvas(projectId, storyId, input), context));
  });
  api.post(`${item}/validate`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const options = validationSchema.strict().parse(await body(context));
    return context.json({ validation: await service.validateStory(projectId, storyId, options) });
  });
  api.post(`${item}/simulate`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const request = simulationSchema.strict().parse(await body(context));
    return context.json({ simulation: await service.simulateStory(projectId, storyId, request) });
  });
  api.post(`${item}/export`, async context => {
    const { projectId, storyId } = params.parse(context.req.param());
    const options = exportSchema.strict().parse(await body(context));
    const { story } = await service.getStory(projectId, storyId);
    const { buffer, contentType, summary } = await exportInteractiveStory(opts.store, story, options);
    const counts = { ...summary, validation: undefined };
    const full = Buffer.from(JSON.stringify(summary)).toString('base64');
    return context.body(new Uint8Array(buffer), 200, {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${summary.filename}"`,
      'X-Interactive-Export-Summary': full.length <= 8192 ? full : JSON.stringify(counts),
      'Cache-Control': 'no-store',
    });
  });
  app.route(standaloneApiPrefix, api);
  app.route(hostedApiPrefix, api);
  return service;
}
