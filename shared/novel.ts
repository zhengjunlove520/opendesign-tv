import type { StoryEntity } from './types.ts';

export const NOVEL_TAG = 'novel-studio';
export const NOVEL_LIMIT = 1_000_000;
export type NovelModel = { model: string; providerId: string };
export interface NovelOptions {
  seconds: number;
  direction: string;
  image?: NovelModel;
  audio?: NovelModel;
  h3: boolean;
}
export interface NovelSection {
  title: string;
  text: string;
  chapter: number;
}
export interface NovelEpisode {
  title: string;
  outline: string;
  start: number;
  end: number;
  canvasId?: string;
  recap?: string;
  duration?: number;
  shots?: number;
}
export interface NovelBook {
  sections: NovelSection[];
  nextSection: number;
  world: string;
  entities: StoryEntity[];
  episodes: NovelEpisode[];
  options: NovelOptions;
}
export type NovelSummary = Omit<NovelBook, 'sections'> & {
  sections: Omit<NovelSection, 'text'>[];
  revision: string;
};
export type NovelAction =
  | { action: 'import'; text: string; options: NovelOptions }
  | { action: 'plan' | 'write'; revision: string; outline?: string };

// Keep original order, including prologues and repeated chapter labels.
export function indexNovel(input: string): NovelSection[] {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (text.length < 20 || text.length > NOVEL_LIMIT) throw new Error('小说正文需为 20 至 100 万字。');
  const headings = [...text.matchAll(/^[ \t　]*(?:第[ \t　]*[零〇一二三四五六七八九十百千万两\d０-９]+[ \t　]*[章回节卷集]|chapter[ \t]+\d+\b|序章|楔子|尾声|番外)[^\n]{0,60}$/gim)];
  const starts = headings.map(m => ({ at: m.index, title: m[0].trim() }));
  if (!starts.length || starts[0].at > 0) starts.unshift({ at: 0, title: starts.length ? '卷首' : '正文' });
  const sections: NovelSection[] = [];
  for (const [index, heading] of starts.entries()) {
    let remaining = text.slice(heading.at, starts[index + 1]?.at ?? text.length);
    let part = 0;
    while (remaining) {
      let end = Math.min(remaining.length, 6000);
      if (end < remaining.length) {
        const cut = Math.max(...['\n', '。', '！', '？', '. '].map(c => remaining.lastIndexOf(c, end - 1)));
        if (cut >= 3000) end = cut + 1;
        if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
      }
      const title = part || end < remaining.length ? heading.title + ' · ' + (part + 1) : heading.title;
      sections.push({ chapter: index + 1, title, text: remaining.slice(0, end) });
      remaining = remaining.slice(end);
      part++;
    }
  }
  return sections;
}

// Feed whole sections to the planner. Its episode ranges must cover each batch.
export function novelBatchEnd(sections: NovelSection[], start: number) {
  let end = start;
  let size = 0;
  while (end < sections.length && end - start < 8 && size + sections[end].text.length <= 8000) {
    size += sections[end++].text.length;
  }
  return end;
}

export function novelSourceLabel(sections: { title: string }[], episode: NovelEpisode) {
  const first = sections[episode.start].title;
  return episode.start === episode.end ? first : first + ' — ' + sections[episode.end].title;
}
