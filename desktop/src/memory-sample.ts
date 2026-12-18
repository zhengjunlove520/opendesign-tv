import type { DesktopTracker } from './startup.ts';

export type Metric = { type: string; memory: { workingSetSize: number } };

function memorySnapshot(metrics: Metric[], sidecar?: number) {
  const bytes: Record<string, number> = { main_rss_bytes: process.memoryUsage.rss() };
  if (sidecar && Number.isSafeInteger(sidecar) && sidecar > 0) bytes.sidecar_rss_bytes = sidecar;
  for (const { type, memory } of metrics) {
    const key = type === 'Tab' ? 'renderer_rss_bytes' : type === 'GPU' ? 'gpu_rss_bytes'
      : type === 'Utility' ? 'utility_rss_bytes' : undefined;
    const rss = memory.workingSetSize * 1024;
    if (key && Number.isSafeInteger(rss) && rss > 0) bytes[key] = (bytes[key] ?? 0) + rss;
  }
  return bytes;
}

export async function sampleMemory(
  tracker: DesktopTracker, metrics: () => Metric[], sidecar: () => Promise<number | undefined>, active: () => boolean,
) {
  const rss = await sidecar();
  if (!active()) return;
  tracker.capture('desktop_memory_sample', {
    ...memorySnapshot(metrics(), rss), uptime_ms: Math.round(process.uptime() * 1000),
    platform: process.platform, arch: process.arch,
  }, { surface: 'desktop' });
}
