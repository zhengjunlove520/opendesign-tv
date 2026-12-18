import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { DesktopTracker } from './startup.ts';

type Role = 'main' | 'renderer' | 'sidecar';
type Reason = 'unresponsive' | 'event_loop_stall';
const windowMs = 300_000;

export function monitorStability(options: {
  tracker?: DesktopTracker;
  diagnosticsAllowed: () => boolean;
  log: (role: Role, reason: Reason, durationMs: number) => void;
  report: (role: Role, reason: Reason) => void;
}, histogram: Pick<ReturnType<typeof monitorEventLoopDelay>, 'max' | 'reset' | 'enable' | 'disable'> = monitorEventLoopDelay({ resolution: 100 })) {
  const { tracker } = options;
  const host = { platform: process.platform, arch: process.arch };
  const last = new Map<Role, number>();
  let outages: number[] = [];
  let pending = 0;
  function forget() {
    pending = 0;
    outages = [];
  }
  // A grant during an in-flight sampling interval applies only to future windows.
  let usageSince = tracker?.isActive() ? -Infinity : Infinity;
  let diagnosticsSince = options.diagnosticsAllowed() ? -Infinity : Infinity;
  function syncConsent() {
    const now = Date.now();
    usageSince = tracker?.isActive() ? Math.min(usageSince, now) : Infinity;
    diagnosticsSince = options.diagnosticsAllowed() ? Math.min(diagnosticsSince, now) : Infinity;
    if (usageSince === Infinity) forget();
  }
  let stopped = false;
  let resumed = -Infinity;
  function stall(role: Role, ms: number, start: number | undefined) {
    if (stopped || !Number.isFinite(ms) || ms <= 2000) return;
    const now = Date.now();
    if (now - resumed < 30_000) return;
    const duration = Math.min(60_000, Math.round(ms));
    const reason = role === 'renderer' ? 'unresponsive' : 'event_loop_stall';
    options.log(role, reason, duration);
    if (now - (last.get(role) ?? -Infinity) < windowMs) return;
    syncConsent();
    if (start === undefined || !Number.isFinite(start) || start > now || start < resumed) return;
    if (start < usageSince && start < diagnosticsSince) return;
    last.set(role, now);
    if (start >= diagnosticsSince) options.report(role, reason);
    if (start >= usageSince) tracker?.capture('desktop_stall', {
      ...host, process_role: role, stall_reason: reason, duration_ms: duration,
    }, { surface: 'desktop' });
  }

  let started = Date.now();
  histogram.enable();
  const timer = setInterval(() => {
    const duration = Math.round(histogram.max / 1e6);
    const since = started;
    started = Date.now();
    histogram.reset();
    stall('main', duration, since);
  }, 30_000);
  timer.unref?.();
  return {
    stall, syncConsent,
    resume() { resumed = Date.now(); started = resumed; histogram.reset(); },
    forget,
    health(state: 'down' | 'recovered') {
      if (stopped || !tracker?.isActive()) return forget();
      if (state === 'down') {
        const now = Date.now();
        outages = outages.filter(at => now - at < windowMs).slice(-5);
        outages.push(now);
        pending = outages.length <= 5 ? outages.length : 0;
      }
      // A slow recovery retains the original outage's window and sample decision.
      if (!pending) return;
      tracker.capture('desktop_sidecar_health', {
        ...host, state, outages_5m: pending, flapping: pending >= 3,
      }, { surface: 'desktop' });
      if (state === 'recovered') pending = 0;
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      histogram.disable();
    },
  };
}
