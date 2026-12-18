import type { ScriptShot } from './types.ts';

export const MAX_SHOT_SECONDS = 15;

// Require a time unit so aspect ratios, distances, ages, etc. remain untouched.
const range = /(?<![\d.])(\d{1,4}(?:\.\d+)?)\s*(?:s(?:ec(?:onds?)?)?|秒)?\s*(?:[-–—~～至到]|to)\s*(\d{1,4}(?:\.\d+)?)\s*(s(?:ec(?:onds?)?)?\b|秒)\s*[:：]?\s*/gi;
const lengthTag = /(?<![\d.])(\d{1,4}(?:\.\d+)?)\s*[-–]?\s*(?:sec(?:onds?)?\b|秒钟?|s\b(?=\s*(?:clip|shot|video|sequence|[.,:，。：]|$)))/gi;

function isDurationLabel(match: RegExpExecArray) {
  // Exclude decades and ages such as “the 1980s” and “in her 20s”.
  if (!/^\d+s$/i.test(match[0])) return true;
  return match[1].length < 3 && !/\b(?:in|their|his|her|the)\s*$/i.test(match.input.slice(0, match.index));
}

function timing(text: string) {
  const markers = Array.from(text.matchAll(range));
  const header = text.slice(0, markers[0]?.index ?? text.length);
  const labels = Array.from(header.matchAll(lengthTag)).filter(isDurationLabel);
  const declared = labels.reduce((max, label) => Math.max(max, Number(label[1])), 0);
  const beats = markers.map((m, i) => ({
    start: Number(m[1]), end: Number(m[2]), unit: m[3] === '秒' ? '秒：' : 's: ',
    action: text.slice(m.index + m[0].length, markers[i + 1]?.index ?? text.length).trim(),
  }));
  const seconds = beats.reduce((max, beat) => Math.max(max, beat.end), declared);
  return { header, beats, declared, seconds: seconds ? Math.ceil(seconds) : undefined };
}

export function promptDuration(text: string): number | undefined {
  return timing(text).seconds;
}

// Prefer the action boundary nearest an even split. Each remaining part must
// still fit, even when an individual action runs longer than the limit.
function cutPoints(total: number, ends: number[]): number[] {
  const points = [0];
  let start = 0;
  while (total - start > MAX_SHOT_SECONDS) {
    const parts = Math.ceil((total - start) / MAX_SHOT_SECONDS);
    const ideal = start + (total - start) / parts;
    const earliest = Math.max(start + 2, total - (parts - 1) * MAX_SHOT_SECONDS);
    const options = ends.filter(end => Number.isInteger(end) && end >= earliest && end <= start + MAX_SHOT_SECONDS);
    start = options.sort((a, b) => Math.abs(a - ideal) - Math.abs(b - ideal))[0] ?? Math.round(ideal);
    points.push(start);
  }
  return [...points, total];
}

function sentences(text: string) {
  return text.split(/\n+|(?<=[.!?])\s+|(?<=[。！？])(?!(?:”|」))/u).map(s => s.trim()).filter(Boolean);
}

function portion(parts: string[], start: number, end: number, total: number) {
  return parts.slice(Math.round(start * parts.length / total), Math.round(end * parts.length / total));
}

function splitShot(shot: ScriptShot): ScriptShot[] {
  const prompt = shot.motionPrompt?.trim() || shot.visualPrompt;
  const { header, beats, seconds, declared } = timing(prompt);
  const planned = Math.max(2, Math.round(shot.durationSec));
  // A model may number shots on the film timeline, e.g. 20-30s for a 10s shot.
  const first = beats[0]?.start ?? 0;
  const offset = first > 0 && seconds === first + planned && declared <= planned ? first : 0;
  const total = Math.max(planned, (seconds ?? 0) - offset);
  if (!Number.isFinite(total) || total > 3600) throw new Error('分镜时长异常，请检查剧本中的秒数。');
  if (total <= MAX_SHOT_SECONDS && !offset) return [{ ...shot, durationSec: total }];
  for (const beat of beats) {
    beat.start -= offset;
    beat.end -= offset;
  }

  const cuts = cutPoints(total, beats.map(beat => beat.end));
  const lines = shot.dialogue?.trim().split(/\n+/).filter(Boolean) ?? [];
  const untimed = beats.length ? [] : sentences(prompt);
  const intro = !beats.length && untimed.length > 1 && promptDuration(untimed[0]) === total ? untimed.shift() : '';
  // A final continuity instruction belongs on every clip, not just the last.
  const last = beats.at(-1);
  const tail = last?.action.match(/(?:^|(?<=[.!?。！？])\s*)((?:Preserve|Maintain|Keep consistent|保持|始终保持).*)$/is)?.[1] ?? '';
  if (last && tail) last.action = last.action.slice(0, -tail.length).trim();

  return cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const durationSec = end - start;
    function retime(text: string) {
      let result = text;
      for (const match of Array.from(text.matchAll(lengthTag)).filter(isDurationLabel).reverse()) {
        const value = Number(match[1]);
        if (value <= MAX_SHOT_SECONDS && value !== total) continue;
        const before = result.slice(0, match.index);
        const after = result.slice(match.index + match[1].length);
        result = before + durationSec + after;
      }
      return result.replace(/\ban (?=[0-9]+-second)/i, [8, 11].includes(durationSec) ? 'an ' : 'a ');
    }
    const cues = beats.filter(b => b.end > start && b.start < end).map(b => {
      const from = Math.max(0, b.start - start);
      const to = Math.min(durationSec, b.end - start);
      return Number(from.toFixed(3)) + '-' + Number(to.toFixed(3)) + b.unit + b.action;
    });
    let body: string;
    if (beats.length) {
      body = [retime(header.trim()), ...(cues.length ? cues : [last?.action]), tail].filter(Boolean).join(' ');
    } else {
      const actions = portion(untimed, start, end, total);
      if (untimed.length && !actions.length) actions.push(untimed[Math.floor(start * untimed.length / total)]);
      body = retime([intro, ...actions].filter(Boolean).join(' '));
    }
    if (cuts.length === 2) return { ...shot, motionPrompt: body, durationSec };
    return {
      ...shot, id: shot.id + '-part-' + (i + 1), title: shot.title + ' · ' + (i + 1) + '/' + (cuts.length - 1),
      durationSec, motionPrompt: body, dialogue: portion(lines, start, end, total).join('\n') || undefined,
    };
  });
}

export function splitStoryboardShots(shots: ScriptShot[]): ScriptShot[] {
  const result = shots.flatMap(splitShot);
  return result.length === shots.length ? result : result.map((s, i) => ({ ...s, index: i + 1 }));
}
