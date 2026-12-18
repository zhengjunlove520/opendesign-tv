import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Session } from './sessionHealth.ts';

// Only inspect file metadata for an unclean exit. Never read or send a dump.
// Crashpad uses reports on Windows and pending/completed on Unix.
function dumpTime(dir: string, start: number, end: number) {
  let latest = 0;
  for (const name of ['', 'reports', 'pending', 'completed']) {
    const folder = path.join(dir, name);
    try {
      for (const file of readdirSync(folder, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.dmp')) continue;
        try {
          const time = statSync(path.join(folder, file.name)).mtimeMs;
          if (time >= start && time < end) latest = Math.max(latest, time);
        } catch { continue; }
      }
    } catch { continue; }
  }
  return latest;
}

export function sessionEnd(previous: Session, userData: string, start: number) {
  const crashpad = path.join(userData, 'Crashpad');
  const upload = previous.release_channel === 'stable' ? 'upload-stable' : 'upload-candidate-prod';
  const dump = previous.state === 'running'
    ? Math.max(dumpTime(crashpad, previous.startedAt, start), dumpTime(path.join(crashpad, upload), previous.startedAt, start))
    : 0;
  const renderer = previous.state === 'crashed';
  const clean = previous.state === 'exited';
  const id = previous.incidentId;
  // A dump alone cannot identify which process failed. Never infer uptime from the next launch.
  const duration = dump ? Math.round(dump - previous.startedAt) : clean || renderer ? previous.durationMs : undefined;
  return {
    status: clean ? 'exited' : renderer || dump ? 'crashed' : 'abnormal',
    process_role: clean ? 'main' : renderer ? 'renderer' : 'unknown',
    session_duration_ms: typeof duration === 'number' && Number.isSafeInteger(duration) && duration >= 0 ? duration : null,
    ...(typeof id === 'string' && /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(id) && { incident_id: id }),
  };
}
