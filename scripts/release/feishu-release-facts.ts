import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Rollout } from './channel.ts';
import type { buildCard } from './feishu-release-card.ts';

// Copy stays in JSON so release scripts keep user-facing Chinese out of source literals.
const copy: Record<string, string> = JSON.parse(readFileSync(new URL('./release-copy.json', import.meta.url), 'utf8')).card;

export type ReleaseFacts = {
  /** Rollout of this run. Undefined means full availability. */
  rollout?: Rollout;
  /** GitHub login that published, promoted or rolled back the release. */
  actor?: string;
  /** ISO timestamp of the action this run performed. */
  at?: string;
  rollback?: boolean;
  /** False when the run left the channel pointers unchanged, e.g. a historical backfill. */
  pointersChanged?: boolean;
};

const syncAction = 'synced-at';

/**
 * Record when this run changed R2 or the channel pointers. Preview and
 * delivery read the same record, and retries never reuse an older
 * publication time next to the current actor.
 */
export function recordSyncAction(dir: string, now = new Date()) {
  writeFileSync(join(dir, syncAction), now.toISOString() + '\n');
}

export function syncActionTime(dir: string) {
  const path = join(dir, syncAction);
  const at = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  return Number.isFinite(Date.parse(at)) ? at : undefined;
}

function fill(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
}

// GitHub logins, plus the "[bot]" suffix of app actors. Anything else could
// inject Feishu markdown or mentions, so it is dropped rather than escaped.
const login = /^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}(?:\[bot\])?$/;

const beijing = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function beijingTime(at?: string) {
  const time = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) return undefined;
  const part = Object.fromEntries(beijing.formatToParts(time).map(p => [p.type, p.value]));
  return fill(copy.timeZone, { time: `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}` });
}

function scope(rollout?: Rollout) {
  if (typeof rollout === 'object') {
    return rollout.mac === 100 && rollout.windows === 100 ? copy.fullRollout : fill(copy.perOsRollout, rollout);
  }
  return rollout === undefined || rollout === 100 ? copy.fullRollout : fill(copy.stagedRollout, { percent: rollout });
}

export function releaseFacts({ rollout, actor, at, rollback, pointersChanged = true }: ReleaseFacts) {
  const name = actor && login.test(actor) ? actor : undefined;
  const time = beijingTime(at);
  const approval = name
    ? [fill(copy.approver, { actor: name }), time].filter(Boolean).join(' · ')
    : time && fill(copy.approvalTime, { time });
  return [rollback || !pointersChanged ? undefined : scope(rollout), approval].filter(Boolean).join('\n');
}

type Card = ReturnType<typeof buildCard>;

/**
 * Add the rollout scope, approver and Beijing time below the highlights.
 * Cards stay unchanged unless the workflow names an actor or a rollout, so
 * local previews without Actions context match earlier cards.
 */
export function withReleaseFacts(payload: Card, facts: ReleaseFacts): Card {
  if (facts.rollout === undefined && !(facts.actor && login.test(facts.actor))) return payload;
  const [first, ...rest] = payload.card.body.elements;
  const element = { tag: 'markdown', content: releaseFacts(facts), text_size: 'notation' };
  return {
    ...payload,
    card: { ...payload.card, body: { ...payload.card.body, elements: [first, element, ...rest] as typeof rest } },
  };
}
