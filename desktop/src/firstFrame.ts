import type { DesktopTracker, startupTiming } from './startup.ts';

type FrameWindow = { webContents: { executeJavaScript(code: string): Promise<boolean> }; isDestroyed?(): boolean };
type Timing = ReturnType<typeof startupTiming>;

export async function reportFirstFrame(
  win: FrameWindow, started: number, activation: Promise<void>, timing: Timing,
  tracker: DesktopTracker | undefined, warm: boolean, active: () => boolean,
) {
  if (!await observeHome(win, activation, started) || win.isDestroyed?.() || !active()) return;
  return tracker ? reportHome(timing, tracker, warm) : Math.round(performance.now());
}

export function reportHome(timing: Timing, tracker: DesktopTracker, warm: boolean) {
  if (timing.offsets.home_interactive_ms !== undefined) return;
  const ms = timing.mark('home_interactive');
  tracker.capture('desktop_startup', {
    ...timing.offsets, platform: process.platform, arch: process.arch, startup_type: warm ? 'warm' : 'cold',
  }, { surface: 'desktop' });
  return ms;
}

// did-finish-load can precede React's lazy route commit. Observe only the
// first visible home or canvas frame, with no renderer-controlled metric payload.
export async function observeHome(
  win: FrameWindow, activation?: Promise<void>, started = performance.now(), now = () => performance.now(),
) {
  const deadline = started + 30_000;
  await activation;
  const remaining = Math.ceil(deadline - now());
  if (remaining <= 0 || win.isDestroyed?.()) return false;
  const visible = await win.webContents.executeJavaScript(`new Promise(resolve => {
    const view = () => document.querySelector('[data-testid="home-view"], .react-flow');
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => { observer.disconnect(); resolve(false); }, ${remaining});
    let checking = false;
    function check() {
      if (checking || !view()) return;
      checking = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        checking = false;
        if (!view()?.getClientRects().length) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(true);
      }));
    }
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden', 'class']
    });
    check();
  })`).catch(() => {
    // fail-open: Navigation can destroy the frame. Deliver the launch without a timing.
    return false;
  });
  return visible && now() <= deadline;
}
