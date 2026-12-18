import { MAX_ARCHIVE_BYTES } from '../../shared/project-archive.ts';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { request as secureRequest } from 'node:https';
import { json } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';

// Keep backpressure end to end. Node fetch can retain the entire streaming
// request body until the response arrives, including with duplex: 'half'.
export async function uploadBundle(origin: string, file: string, token?: string) {
  const info = await lstat(file);
  const { size } = info;
  if (!info.isFile() || !size || size > MAX_ARCHIVE_BYTES) throw new Error('Invalid project archive size');
  const url = new URL('/api/projects/import?wait=1', origin);
  const response = Promise.withResolvers<IncomingMessage>();
  const upload = (url.protocol === 'https:' ? secureRequest : request)(url, {
    method: 'POST', agent: false,
    headers: { ...(token && { 'X-OpenTV-Token': token }), 'Content-Type': 'application/zip', 'Content-Length': size },
  }, response.resolve);
  const input = createReadStream(file, { end: size - 1 });
  input.once('end', () => {
    if (input.bytesRead !== size) upload.destroy(new Error('Project archive changed during upload'));
  });
  upload.once('error', response.reject);
  const [res] = await Promise.all([response.promise, pipeline(input, upload)]);
  if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
    res.resume();
    throw new Error('HTTP ' + res.statusCode);
  }
  return json(res) as Promise<ImportedBundle>;
}

interface ImportedBundle {
  project?: { id?: string; activeCanvasId?: string };
  canvas?: { id?: string };
}

export function importedCanvasRoute(payload: ImportedBundle) {
  const projectId = payload.project?.id;
  if (!projectId) return;
  const canvasId = payload.canvas?.id || payload.project?.activeCanvasId;
  const route = `/projects/${encodeURIComponent(projectId)}/canvas`;
  return canvasId ? `${route}/${encodeURIComponent(canvasId)}` : route;
}
