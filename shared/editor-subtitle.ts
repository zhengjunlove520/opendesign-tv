export type SubtitleStyleKind = 'classic' | 'cinema' | 'vivid';

export interface EditorSubtitleItem {
  style?: SubtitleStyleKind;
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

// Media colors are independent of the application's light or dark theme.
export const subtitleInk = { white: '#ffffff', black: '#000000', yellow: '#ffdc32', classicBar: '#000000d6', vividBar: '#000000a3' } as const;
