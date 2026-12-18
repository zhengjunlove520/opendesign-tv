import { app, dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { get, type IncomingMessage } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { mediaFilename, projectMediaFile } from '../../shared/media-download.ts';
import type { DesktopLogger } from './logger.ts';

export interface MediaService {
  readonly origin: string;
  readonly apiToken?: string;
}

type MediaSession = MediaService & { sidecar: MediaService; trusted: () => boolean };

function defaultSavePath(name: string) {
  try {
    return path.join(app.getPath('downloads'), name);
  } catch {
    // Windows can fail to resolve a missing Downloads folder. Let the dialog choose its directory.
    return name;
  }
}

export async function saveMedia(
  win: BrowserWindow, source: unknown, title: unknown,
  server: MediaSession, logger: Pick<DesktopLogger, 'log'>,
) {
  try {
    return await save(win, source, title, server);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const reason = code && /^(EACCES|ENOENT|ENOSPC|EROFS|EPERM|ECONNRESET|ECONNREFUSED|ETIMEDOUT|HTTP_\d{3})$/.test(code)
      ? code : 'other';
    logger.log('main', 'warn', 'media_save_failed', { reason });
    return false;
  }
}

async function save(win: BrowserWindow, source: unknown, title: unknown, server: MediaSession) {
  // A restarted service can reuse its port. Check the original frame,
  // service origin and credential together before requesting or committing.
  const current = () => server.trusted() && server.sidecar.origin === server.origin &&
    server.sidecar.apiToken === server.apiToken;
  if (!current() || typeof source !== 'string' || typeof title !== 'string') return false;
  const origin = new URL(win.webContents.mainFrame.url).origin;
  const url = new URL(source, origin);
  const file = projectMediaFile(url.pathname + url.search);
  // Authenticate only an exact match to the captured service. Never follow redirects.
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !source.startsWith('/') || url.origin !== origin || url.origin !== server.origin ||
      url.username || url.password || !file?.standalone) return false;
  const { extension } = file;
  const stem = title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 72);
  const name = mediaFilename(stem || 'OpenTV', extension);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: defaultSavePath(name),
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (canceled) return null;
  if (!filePath || !current()) return false;

  // Stream large cuts beside the destination so a failed transfer preserves an existing file.
  const temp = path.join(path.dirname(filePath), '.' + randomUUID() + '.part');
  // Fail before starting HTTP if the destination cannot be opened. Otherwise pipeline
  // can wait for an unread response after the write stream has already failed.
  const output = await open(temp, 'wx');
  try {
    if (!current()) return false;
    // A direct loopback request bypasses environment proxies and never follows redirects.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers = server.apiToken ? { 'X-OpenTV-Token': server.apiToken } : undefined;
      const request = get(url, { agent: false, headers }, resolve);
      request.setTimeout(30_000, () => request.destroy(Object.assign(new Error('Media transfer timed out'), { code: 'ETIMEDOUT' })));
      request.on('error', reject);
    });
    if (response.statusCode !== 200 || !/^(image|video)\//.test(response.headers['content-type'] ?? '')) {
      response.destroy();
      throw Object.assign(new Error('Invalid media response'), { code: 'HTTP_' + response.statusCode });
    }
    const stream = output.createWriteStream();
    await pipeline(response, stream);
    if (!stream.bytesWritten || !current()) return false;
    await rename(temp, filePath);
    return path.basename(filePath);
  } finally {
    await output.close();
    await rm(temp, { force: true });
  }
}
