import type { UpdateStatus } from '../../shared/update-status.ts';
import type { AppUpdater } from 'electron-updater';

import { classifyTrackingError } from '../../shared/tracking-config.ts';
import type { UpdateEvent } from './updateTracking.ts';



export function updateErrorCategory(error: unknown): Extract<UpdateStatus, { failure: string }>['failure'] {
  const { code, message, statusCode } = (error ?? {}) as NodeJS.ErrnoException & { statusCode?: number };
  const detail = `${code ?? ''} ${typeof error === 'string' ? error : message ?? ''}`;
  if (/checksum|sha(?:2|256|512).*mismatch|digest mismatch/i.test(detail)) return 'checksum';
  if (/signature|code ?sign|not signed|unsigned|signed incorrectly/i.test(detail)) return 'signature';
  if (/\b(ENOSPC|EDQUOT|EACCES|EPERM|EROFS|EIO)\b|no space|disk full|out of space/i.test(detail)) return 'disk';
  if (statusCode || /ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENET|EHOST|ERR_(?:PROXY|INTERNET|TUNNEL|CONNECTION|NETWORK|NAME_NOT_RESOLVED)|net::ERR_|offline|http error|socket hang up/i.test(detail)) return 'network';
  return ['network', 'timeout'].includes(classifyTrackingError(error)) ? 'network' : 'other';
}

export function failure(error?: unknown) {
  return { outcome: 'failure', error_category: updateErrorCategory(error) } as const;
}

export type Updater = Pick<AppUpdater, 'logger' | 'allowDowngrade' | 'autoDownload' | 'autoInstallOnAppQuit' | 'disableWebInstaller' |
  'allowPrerelease' | 'isUpdateSupported' | 'setFeedURL' | 'once' | 'on' | 'checkForUpdates' | 'quitAndInstall'>;

interface InstallTracking {
  beforeRestart?: (version: string) => void;
  report: (event: UpdateEvent, afterStop?: boolean) => void;
  flush: () => Promise<unknown> | undefined;
  staged: () => { updater: Updater; target: string } | undefined;
}

export type QuitGuard = () => Promise<boolean>;

export type InstallPreparation =
  | { status: 'ready' | 'withdrawn' | 'move' | 'cancelled' }
  | { status: 'offline' | 'failed'; error: unknown };

export function createShutdown(
  stop: () => Promise<void>, quit: (automatic?: ReturnType<InstallTracking['staged']> | null) => void, showInstallError: (reason?: InstallPreparation['status']) => void, tracking?: InstallTracking,
  prepareInstall?: (mode: 'quit' | 'restart', beforeNative?: QuitGuard) => Promise<InstallPreparation>,
) {
  let quitRequested = false;
  let state: 'running' | 'stopping' | 'stopped' = 'running';

  async function shutdown(restart?: Updater, version?: string, canQuit?: QuitGuard) {
    if (state !== 'running') return;
    state = 'stopping';
    quitRequested = false;
    const mode = restart ? 'restart' : 'quit';
    let failed = false;
    let prepared = !prepareInstall;
    let committed = false;
    async function drainAndStop() {
      if (tracking) await tracking.flush();
      await stop();
    }
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      state = 'stopped';
      if (restart) {
        // NSIS also listens for normal quit. A failed restart must not install.
        restart.autoInstallOnAppQuit = false;
        if (version) tracking?.report({ type: 'install_finished', target: version, mode, ...failure(error) });
        showInstallError();
        if (committed) return quit(null);
      }
      quit();
    };
    try {
      if (prepareInstall) {
        const target = version ?? tracking?.staged()?.target;
        // Squirrel cannot undo a native handoff. For automatic Mac quits,
        // check for new work after the feed refresh and stop the service
        // before native verification can stage a ZIP.
        const result = await prepareInstall(mode, canQuit && (async () => {
          if (!await canQuit()) return false;
          committed = true; // Stopping aborts supervision even if cleanup rejects.
          await drainAndStop();
          return true;
        }));
        prepared = result.status === 'ready';
        if (!prepared) {
          if (target && 'error' in result && (restart || result.status !== 'offline')) {
            tracking?.report({ type: 'install_finished', target, mode, ...failure(result.error) });
          }
          if (restart) {
            restart.autoInstallOnAppQuit = false;
            state = 'running';
            showInstallError(result.status);
            return;
          }
        }
        if (canQuit && !committed && !quitRequested) {
          state = 'running';
          return result.status;
        }
      }
      if (!committed) await drainAndStop();
      // A download can finish during shutdown. Use the pinned version, never
      // the metadata from a later scheduled check.
      const staged = restart || !prepared ? undefined : tracking?.staged();
      const target = version ?? staged?.target;
      if (target) tracking?.report({ type: 'install_started', target, mode }, true);

      // Allow the final before-quit from Electron or Squirrel through.
      state = 'stopped';
      if (!restart) {
        if (staged) {
          // The native quit hook runs too late to await a network flush.
          staged.updater.once('error', error => tracking?.report({
            type: 'install_finished', target: staged.target, mode: 'quit', ...failure(error),
          }));
        }
        if (committed) return quit(staged ?? null);
        return quit();
      }

      // Squirrel can report an error after quitAndInstall returns.
      committed = true;
      restart.on('error', fail);
      // NSIS needs silent mode plus explicit relaunch. Squirrel ignores both arguments.
      if (version) tracking?.beforeRestart?.(version);
      restart.quitAndInstall(true, true);
    } catch (error) {
      fail(error);
    }
  }

  return {
    get active() { return state !== 'running'; },
    quit: (canQuit?: QuitGuard) => shutdown(undefined, undefined, canQuit),
    beforeQuit(event: { preventDefault(): void }) {
      if (state === 'stopped') return;
      event.preventDefault();
      if (state === 'stopping') quitRequested = true;
      void shutdown();
    },
    async restartAndInstall(updater: Updater, version: string) { await shutdown(updater, version); },
  };
}
