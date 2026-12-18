import { BRAND } from '../../shared/brand.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkNotes } from './draft-notes.ts';
import { highlights, send } from './feishu-release-card.ts';
import { releaseTarget } from './tag.ts';

export function buildStartCard(tag: string, notes: string) {
  if (releaseTarget(tag).prerelease) throw new Error('Only stable builds have a start card');
  checkNotes(notes, { publish: true, prerelease: false });
  const copy = JSON.parse(readFileSync(new URL('./release-copy.json', import.meta.url), 'utf8')).card;
  const title = copy.building.replace('{brand}', BRAND.displayName).replace('{tag}', tag);
  const url = `https://github.com/${BRAND.repositorySlug}/blob/${tag}/docs/release-notes/${tag}.md`;
  return {
    msg_type: 'interactive',
    card: {
      schema: '2.0',
      config: { summary: { content: title } },
      header: { template: 'wathet', title: { tag: 'plain_text', content: title } },
      body: {
        direction: 'vertical',
        elements: [
          { tag: 'markdown', content: highlights(notes, url, true) },
          { tag: 'markdown', content: copy.buildingDetail },
        ],
      },
    },
  };
}

export async function announceBuild(tag: string, delivery?: { webhook: string; secret?: string }) {
  releaseTarget(tag);
  const path = `docs/release-notes/${tag}.md`;
  const notes = execFileSync('git', ['cat-file', 'blob', 'HEAD:' + path], { encoding: 'utf8' });
  const card = buildStartCard(tag, notes);
  if (delivery) {
    try {
      await send(card, delivery.webhook, delivery.secret);
    } catch {
      console.warn('::warning::Feishu build notification failed. Check the release webhook configuration.');
    }
  }
}
