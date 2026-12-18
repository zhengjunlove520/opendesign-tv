import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AUTODL_RATIOS, AUTODL_RESOLUTIONS, AUTODL_WORKFLOW } from '../../shared/autodl.ts';
import type { ProviderConfig } from '../../shared/types.ts';
import { MAX_SHOT_SECONDS, promptDuration } from '../../shared/shot-timing.ts';
import { mimeTypeFromPath } from './atlascloud.ts';
import type { VideoGenerationRequest } from './store.ts';

const route = '/api/v1/comfyui/comfyui_workflow';
export const AUTODL_ENDPOINT = 'https://autodl.art' + route + '/' + AUTODL_WORKFLOW;
const endpoints = [AUTODL_ENDPOINT, 'https://www.autodl.art' + route + '/' + AUTODL_WORKFLOW];

export function autoDLEndpoint(input?: string) {
  const value = input?.trim().replace(/\/+$/, '') || AUTODL_ENDPOINT;
  if (!endpoints.includes(value)) throw new Error('AutoDL 仅支持官方 MiniMax H3 工作流地址。');
  return value;
}

export function normalizeAutoDL(provider: ProviderConfig): ProviderConfig {
  if (provider.id !== 'autodl' || provider.kind !== 'local-video' ||
      !endpoints.includes(provider.baseUrl?.trim().replace(/\/+$/, '') ?? '')) return provider;
  return { ...provider, kind: 'autodl', name: 'AutoDL' };
}

function httpsUrl(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname) ||
      /^(?:\d+\.){3}\d+$/.test(url.hostname) || url.hostname.startsWith('[')) {
    throw new Error('AutoDL 需要可访问的公网 HTTPS 素材链接。');
  }
  return url.href;
}

type Media = string | Buffer;
type Kind = 'image' | 'audio';
const maxInlineBytes = 50 * 1024 * 1024;

function inlineMime(file: Buffer, kind: Kind) {
  // Project assets and buffers may have no extension or a renamed file.
  const header = file.toString('latin1', 0, 12);
  if (kind === 'image') {
    if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'image/webp';
    throw new Error('AutoDL 本地参考图请使用 JPG、PNG 或 WebP。');
  }
  if (header.startsWith('RIFF') && header.endsWith('WAVE')) return 'audio/wav';
  if (header.startsWith('fLaC')) return 'audio/flac';
  if (header.startsWith('ID3') || (file[0] === 0xff && (file[1] & 0xe6) === 0xe2)) return 'audio/mpeg';
  throw new Error('AutoDL 本地参考音频请使用 MP3、WAV 或 FLAC。');
}

async function uploadReference(endpoint: string, input: Media, file: Buffer, kind: Kind, signal: AbortSignal) {
  const body = new FormData();
  const suffix = typeof input === 'string' ? path.extname(input).toLowerCase() : '';
  const ext = /^\.[a-z0-9]{1,6}$/.test(suffix) ? suffix : kind === 'image' ? '.png' : '.mp3';
  const name = 'reference' + ext;
  body.set('file', new Blob([new Uint8Array(file)], { type: mimeTypeFromPath(name) }), name);
  const preset = process.env.AUTODL_MEDIA_UPLOAD_PRESET?.trim();
  if (preset) body.set('upload_preset', preset);
  const token = process.env.AUTODL_MEDIA_UPLOAD_TOKEN?.trim();
  const res = await fetch(endpoint, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  if (!res.ok) throw new Error('AutoDL 素材上传失败 (HTTP ' + res.status + ')');
  const data = await res.json() as { secure_url?: string; url?: string };
  return httpsUrl(data.secure_url ?? data.url);
}

export function checkAutoDLReferences(inputs: Media[], local: boolean) {
  for (const input of inputs) {
    if (typeof input === 'string' && /^https:\/\//i.test(input)) httpsUrl(input);
    else if (local && (Buffer.isBuffer(input) || path.isAbsolute(input))) continue;
    else throw new Error('AutoDL 素材链接必须为公网 HTTPS 地址。');
  }
}

async function attachReferences(payload: Record<string, unknown>, images: Media[], audios: Media[], signal: AbortSignal) {
  checkAutoDLReferences([...images, ...audios], true);
  const upload = process.env.AUTODL_MEDIA_UPLOAD_URL?.trim();
  let remaining = maxInlineBytes;
  const checkSize = (size: number) => {
    if (!upload && size > remaining) throw new Error('AutoDL 本地图片和音频合计不能超过 50 MB，请压缩素材或改用 HTTPS 链接。');
  };
  for (const [kind, items] of [['image', images], ['audio', audios]] as const) {
    for (const [i, input] of items.entries()) {
      signal.throwIfAborted();
      const key = 'ref_' + kind + '_' + i;
      if (typeof input === 'string' && !path.isAbsolute(input)) {
        payload[key] = httpsUrl(input);
        continue;
      }
      // Limit raw bytes before reading or base64 encoding. Recheck in case the file changed.
      if (!upload && typeof input === 'string') checkSize((await stat(input)).size);
      const file = typeof input === 'string' ? await readFile(input, { signal }) : input;
      if (upload) {
        payload[key] = await uploadReference(httpsUrl(upload), input, file, kind, signal);
      } else {
        checkSize(file.length);
        remaining -= file.length;
        payload[key] = 'data:' + inlineMime(file, kind) + ';base64,' + file.toString('base64');
      }
    }
  }
}

interface WorkflowResponse {
  code?: string;
  data?: { task_id?: string; status?: string; results?: Array<{ type?: string; file_type?: string; url?: string }> };
}

async function request(url: string, token: string, signal: AbortSignal, payload?: Record<string, unknown>) {
  const res = await fetch(url, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(payload ? 180_000 : 60_000)]),
  }).catch(() => {
    signal.throwIfAborted();
    throw new Error(payload ? 'AutoDL 提交响应中断，请在控制台核对任务，避免重复计费。' : 'AutoDL 查询中断。');
  });
  if (res.status === 413) throw new Error('AutoDL 请求过大，请压缩参考素材或改用 HTTPS 链接。');
  if (!res.ok) throw new Error('AutoDL HTTP ' + res.status + (res.status === 401 || res.status === 403 ? '，请检查 ComfyUI 分组令牌。' : ''));
  const json = await res.json().catch(() => null) as WorkflowResponse | null;
  if (json?.code !== 'Success' || !json.data) throw new Error('AutoDL 请求失败，请在 AutoDL 控制台查看任务记录。');
  return json.data;
}

async function downloadVideo(value: unknown, signal: AbortSignal) {
  // Signed download URLs are short lived. Never send the workflow token or persist the URL.
  const res = await fetch(httpsUrl(value), {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
  });
  if (!res.ok || !res.body) throw new Error('AutoDL 视频下载失败 (HTTP ' + res.status + ')');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes > 512 * 1024 * 1024) throw new Error('AutoDL 视频超过 512 MB。');
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (buffer.toString('ascii', 4, 8) !== 'ftyp') throw new Error('AutoDL 未返回有效的 MP4 视频。');
  return { buffer, mimeType: 'video/mp4' };
}

export async function generateAutoDLVideo(req: VideoGenerationRequest, provider: ProviderConfig) {
  const endpoint = autoDLEndpoint(provider.baseUrl);
  const token = provider.apiKey?.trim();
  if (!token || /[^\x21-\x7e]/.test(token)) throw new Error('请填写 AutoDL ComfyUI 原始令牌，无需 Bearer 前缀。');
  const signal = AbortSignal.any([AbortSignal.timeout(18 * 60_000), ...(req.signal ? [req.signal] : [])]);
  signal.throwIfAborted();
  const images = req.referenceImages ?? [];
  const audios = req.referenceAudios ?? [];
  if (req.video || req.lastImage || req.image || req.audio || (req.mode && !['reference-to-video', 'ref2v', 'reference_to_video'].includes(req.mode))) {
    throw new Error('AutoDL H3 仅支持全能参考模式，请使用参考图和可选参考音频。');
  }
  if (images.length < 1 || images.length > 9 || audios.length > 3) throw new Error('AutoDL H3 需要 1–9 张参考图，最多 3 段参考音频。');
  const prompt = req.prompt.trim();
  if (!prompt || prompt.length > 10000) throw new Error('AutoDL H3 提示词须为 1–10000 字符。');
  const duration = req.duration ?? 5;
  const resolution = req.resolution?.toLowerCase() ?? '768p';
  const ratio = req.aspectRatio ?? '9:16';
  const seed = req.extraParams?.seed;
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_SHOT_SECONDS ||
      !AUTODL_RESOLUTIONS.includes(resolution) || !AUTODL_RATIOS.includes(ratio) ||
      (seed !== undefined && !Number.isSafeInteger(seed))) {
    throw new Error('AutoDL H3 支持 1–15 秒、480p 或 768p、9:16 / 16:9 / 1:1 和整数种子。');
  }
  const seconds = promptDuration(prompt);
  if (seconds && seconds > MAX_SHOT_SECONDS) {
    throw new Error(`提示词时间轴为 ${seconds} 秒，AutoDL H3 每镜最多 ${MAX_SHOT_SECONDS} 秒。请拆成多个分镜，每镜从 0 秒重新计时。`);
  }
  if (seconds && seconds > duration) {
    throw new Error(`提示词时间轴为 ${seconds} 秒，超过节点时长 ${duration} 秒，请调整视频时长。`);
  }
  const payload: Record<string, unknown> = {
    prompt, duration, resolution: resolution + (ratio === '9:16' ? '竖' : ratio === '16:9' ? '横' : '(1:1)'), seed,
  };
  await attachReferences(payload, images, audios, signal);

  signal.throwIfAborted();
  await req.beforeDispatch?.();
  await req.onQueueState?.({ status: 'running', reason: 'direct' });
  // Never retry a paid submission on an ambiguous transport failure.
  const { task_id: taskId } = await request(endpoint, token, signal, payload);
  // Do not retain a large inline request throughout polling.
  for (const key of Object.keys(payload)) if (key.startsWith('ref_')) delete payload[key];
  if (!taskId || !/^[\w-]{1,128}$/.test(taskId)) throw new Error('AutoDL 未返回有效任务 ID，请先检查任务记录，避免重复计费。');
  const resultUrl = new URL(route + '/result/' + taskId, endpoint).href;
  try {
    for (;;) {
      const data = await request(resultUrl, token, signal);
      if (data.task_id && data.task_id !== taskId) throw new Error('AutoDL 返回了其他任务的结果。');
      const status = data.status?.toUpperCase();
      if (status === 'SUCCESS' || status === 'COMPLETED') {
        const video = data.results?.find(item => item.type === 'video' || item.file_type === 'mp4');
        if (!video?.url) throw new Error('AutoDL 任务已结束，但没有视频结果。');
        const output = await downloadVideo(video.url, signal);
        return { predictionId: taskId, outputs: [output] };
      }
      if (status !== 'QUEUED' && status !== 'RUNNING' && status !== 'PENDING') throw new Error('AutoDL 生成失败或任务状态异常。');
      await req.onProgress?.(status === 'RUNNING' ? 'AutoDL 正在生成' : 'AutoDL 排队中');
      await delay(3000, undefined, { signal });
    }
  } catch (error) {
    req.signal?.throwIfAborted();
    const message = error instanceof Error && error.message.startsWith('AutoDL') ? error.message : 'AutoDL 查询或下载中断。';
    throw new Error(message + ' 任务 ID ' + taskId + '，请先在 AutoDL 检查结果，避免重复计费。');
  }
}
