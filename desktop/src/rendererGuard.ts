import { nativeStrings, type NativeLocale } from './i18n.ts';
import type { BrowserWindow, dialog } from 'electron';
import type { guardCanvasLeave } from './canvasLeave.ts';

export class RendererCrashLoopBreaker {
  private crashes: number[] = [];
  private lastCrash?: number;

  record(now: number) {
    if (this.lastCrash !== undefined && now - this.lastCrash < 300_000) {
      this.lastCrash = now;
      return 'suppress';
    }
    this.crashes = this.crashes.filter(at => now - at < 60_000);
    this.crashes.push(now);
    if (this.crashes.length < 3) return 'reload';
    this.lastCrash = now;
    return 'pause';
  }
}

export function guardRenderer(win: BrowserWindow, options: {
  dialogs: typeof dialog;
  active: () => boolean;
  locale: () => NativeLocale;
  afterCanvasSave: ReturnType<typeof guardCanvasLeave>;
  hung: (since: number) => void;
  reload: () => void;
  crashed: (reason: string, exitCode: number, pause: boolean) => void;
}) {
  const contents = win.webContents;
  let disposed = false;
  const active = () => !disposed && options.active() && win.webContents === contents;
  let breaker = new RendererCrashLoopBreaker();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let prompting = false;
  let forced = false;
  function reset() {
    clearTimeout(timeout);
    timeout = undefined;
    generation++;
  }
  function dispose() {
    disposed = true;
    reset();
  }
  win.on('responsive', reset);
  win.on('closed', dispose);
  contents.on('destroyed', dispose);
  function promptIfHung() {
    if (timeout || !active()) return;
    const attempt = generation;
    const since = Date.now();
    timeout = setTimeout(async () => {
      timeout = undefined;
      if (!active()) return;
      // A previous dialog may outlive a responsive → unresponsive transition.
      if (prompting) return promptIfHung();
      prompting = true;
      options.hung(since);
      const t = nativeStrings[options.locale()];
      try {
        const { response } = await options.dialogs.showMessageBox(win, {
          type: 'info', message: t.unresponsive, detail: t.largeCanvas,
          buttons: [t.keepWaiting, t.reload], defaultId: 0, cancelId: 0,
        });
        if (attempt !== generation || !active()) return;
        if (response !== 1) return promptIfHung();
        await options.afterCanvasSave('reload', () => {
          if (!active()) return;
          // A wedged process may never service a plain reload.
          if (generation !== attempt) return options.reload();
          forced = true;
          contents.forcefullyCrashRenderer();
        });
      } catch {
        forced = false;
      } finally {
        prompting = false;
      }
    }, 10_000);
  }
  win.on('unresponsive', promptIfHung);
  contents.on('render-process-gone', (_event, details) => {
    reset();
    if (!active()) return;
    if (forced) {
      forced = false;
      options.reload();
      return;
    }
    // Electron also reports external termination (including SIGKILL) as
    // 'killed'. Only an explicit teardown or requested reload owns that exit.
    if (details.reason === 'clean-exit') return;
    const action = breaker.record(Date.now());
    if (action !== 'suppress') options.crashed(details.reason, details.exitCode, action === 'pause');
  });
  return { dispose, resetBreaker() { breaker = new RendererCrashLoopBreaker(); } };
}
