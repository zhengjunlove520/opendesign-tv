import type { AspectRatio, EditorTimelineState } from '@shared/types';

export interface StitchOptions {
  nodeId?: string;
  clipPaths?: string[];
  audioPaths?: string[];
  aspectRatio?: AspectRatio;
  outputName?: string;
  downloadName?: string;
  subtitles?: Array<{ startSec: number; endSec: number; text: string }>;
  generateSrt?: boolean;
  burnSubtitles?: boolean;
  timeline?: EditorTimelineState;
  keepClipAudio?: boolean;
  resolution?: '720p' | '1080p';
  fps?: number;
}
