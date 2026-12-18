import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { LOCAL_CODING_AGENT_PROVIDER_ID } from '../../shared/local-agent-models.ts';
import { runCodexImageTurn, type CodexImageItem } from '../agents/adapters.ts';
import { resolveCliBinary } from '../agents/discovery.ts';
import { validateProviderMediaInput } from '../media/validate-media.ts';
import type { ImageGenerationRequest, MediaAssetBuffer } from './store.ts';

const maxBytes = 32 * 1024 * 1024;
const noImage = 'Codex 未返回可用的图片，请检查登录状态、生图权限和账号额度。';

async function decodeImage(item: CodexImageItem, threadId: string, signal: AbortSignal): Promise<MediaAssetBuffer> {
  if (item.status !== 'completed' || item.failure) throw new Error(noImage);
  let buffer: Buffer;
  if (typeof item.result === 'string' && item.result) {
    const encoded = item.result.replace(/^data:image\/(?:png|jpeg|webp);base64,/i, '');
    if (encoded.length > Math.ceil(maxBytes / 3) * 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw new Error(noImage);
    buffer = Buffer.from(encoded, 'base64');
  } else {
    // Never open paths mentioned by the model in its text. Accept only the
    // generated file for this ephemeral thread, including after resolving links.
    if (!item.savedPath || !path.isAbsolute(item.savedPath) || !/^[\w-]{1,100}$/.test(threadId)) throw new Error(noImage);
    const home = process.env.CODEX_HOME || path.join(homedir(), '.codex');
    const root = await realpath(path.join(home, 'generated_images'));
    const file = await realpath(item.savedPath);
    if (path.relative(path.join(root, threadId), path.dirname(file)) !== '') throw new Error(noImage);
    const meta = await stat(file);
    if (!meta.isFile() || meta.size > maxBytes) throw new Error(noImage);
    buffer = await readFile(file, { signal });
  }
  if (!buffer.length || buffer.length > maxBytes) throw new Error(noImage);
  const mimeType = buffer[0] === 0x89 ? 'image/png' : buffer[0] === 0xff ? 'image/jpeg'
    : buffer.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : undefined;
  if (!mimeType) throw new Error(noImage);
  await validateProviderMediaInput(buffer, 'image', { signal });
  return { buffer, mimeType };
}

export async function generateCodexImage(req: ImageGenerationRequest): Promise<MediaAssetBuffer> {
  req.signal?.throwIfAborted();
  if ([req.providerId, req.requiredProviderId].some(id => id && id !== LOCAL_CODING_AGENT_PROVIDER_ID)) {
    throw new Error('Codex 生图与指定供应商不匹配，请重新选择图片模型。');
  }
  if (req.referenceImages?.length || req.consistencyImagePaths?.length || req.outscale ||
      (req.mode && !['text-to-image', 'text_to_image', 't2i'].includes(req.mode))) {
    throw new Error('Codex 生图仅支持文生图，请移除参考图或切换到图片编辑模型。');
  }
  if (!req.prompt.trim()) throw new Error('请先输入 Codex 生图提示词。');
  const bin = await resolveCliBinary('codex');
  if (!bin) throw new Error('未检测到本机 Codex，请安装并登录 Codex CLI。');
  const prompt = [
    'Generate one image using the built-in image generation tool.',
    req.aspectRatio && req.aspectRatio !== 'auto' ? 'Requested aspect ratio: ' + req.aspectRatio : '',
    req.resolution ? 'Requested resolution: ' + req.resolution : '',
    'Visual brief: ' + req.prompt.trim(),
    req.negativePrompt?.trim() ? 'Avoid: ' + req.negativePrompt.trim() : '',
  ].filter(Boolean).join('\n');
  const timeout = AbortSignal.timeout(10 * 60_000);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  await req.beforeDispatch?.();
  await req.onProgress?.('Codex 正在生成图片');
  const cwd = await mkdtemp(path.join(tmpdir(), 'opentv-codex-image-'));
  try {
    const output = await runCodexImageTurn({ bin, cwd, prompt, signal });
    if (!output) throw new Error(noImage);
    return await decodeImage(output.item, output.threadId, signal);
  } catch (error) {
    req.signal?.throwIfAborted();
    if (timeout.aborted) throw new Error('Codex 生图等待超时，请先核对账号用量后再重试。');
    if (error instanceof Error && /login|not logged in|sign in|unauthorized|\b401\b/i.test(error.message)) {
      throw new Error('本机 Codex 尚未登录或登录已过期，请重新登录后重试。');
    }
    throw new Error(noImage);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
