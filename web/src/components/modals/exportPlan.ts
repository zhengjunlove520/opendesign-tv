import type { AspectRatio, CanvasNode } from '../../../../shared/types.ts';

export type ExportAspectRatio = Exclude<AspectRatio, 'auto' | '2.39:1'>;

// Match the existing /stitch output sizes. Changing the ratio changes framing too.
// The Director's 2.39:1 camera gate is a node format only.
export const exportSizes: Record<ExportAspectRatio, string> = {
  '16:9': '1280 × 720',
  '9:16': '1080 × 1920',
  '1:1': '1080 × 1080',
  '4:3': '1440 × 1080',
  '3:4': '1080 × 1440',
  '3:2': '1620 × 1080',
  '2:3': '1080 × 1620',
  '21:9': '1680 × 720',
};

export const EXPORT_ASPECT_RATIOS: readonly ExportAspectRatio[] = [
  '9:16',
  '16:9',
  '1:1',
  '3:4',
  '4:3',
];

function isExportAspectRatio(value: unknown): value is ExportAspectRatio {
  return typeof value === 'string' && value in exportSizes;
}

export function inferAspectRatioFromDimensions(
  width?: number,
  height?: number,
): ExportAspectRatio | null {
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const ratio = width / height;
  if (ratio >= 0.9 && ratio <= 1.1) return '1:1';
  if (height > width) {
    return ratio <= 0.65 ? '9:16' : '3:4';
  }
  return height / width <= 0.65 ? '16:9' : '4:3';
}

export function resolveDefaultExportAspectRatio(
  nodes: CanvasNode[],
  projectAspectRatio?: AspectRatio,
): ExportAspectRatio {
  const ordered = [...nodes].sort((a, b) =>
    Math.abs(a.position.y - b.position.y) > 20 ? a.position.y - b.position.y : a.position.x - b.position.x,
  );
  const videoNodes = ordered.filter(n => n.type === 'video' && (n.data.outputAssets?.length ?? 0) > 0);
  const sourceNodes = videoNodes.length > 0
    ? videoNodes
    : ordered.filter(n => n.type === 'image' && (n.data.outputAssets?.length ?? 0) > 0);
  const sources = videoNodes.length > 0
    ? videoNodes.flatMap(n => n.data.outputAssets ?? [])
    : sourceNodes.flatMap(n => n.data.outputAssets?.slice(0, 1) ?? []);

  for (const asset of sources) {
    const inferred = inferAspectRatioFromDimensions(asset.width, asset.height);
    if (inferred) return inferred;
  }

  for (const node of sourceNodes) {
    if (isExportAspectRatio(node.data.aspectRatio)) {
      return node.data.aspectRatio;
    }
  }

  if (isExportAspectRatio(projectAspectRatio)) {
    return projectAspectRatio;
  }
  if (projectAspectRatio === 'auto') {
    return '9:16';
  }
  return '16:9';
}

export function exportPlan(nodes: CanvasNode[]) {
  // Use the same spatial order and image fallback as the canvas stitch action.
  const ordered = [...nodes].sort((a, b) =>
    Math.abs(a.position.y - b.position.y) > 20 ? a.position.y - b.position.y : a.position.x - b.position.x,
  );
  const videos = ordered.filter(n => n.type === 'video');
  const clips = videos.flatMap(n => n.data.outputAssets ?? []);
  const stills = !clips.length;
  const sources = stills
    ? ordered.filter(n => n.type === 'image').flatMap(n => n.data.outputAssets?.slice(0, 1) ?? [])
    : clips;
  const duration = stills ? sources.length * 3 : sources.reduce((sum, a) => sum + (a.durationSec ?? 0), 0);
  return {
    sources, stills,
    duration: !stills && sources.some(a => !a.durationSec) ? undefined : duration,
    missing: videos.filter(n => !n.data.outputAssets?.length).length,
    editors: ordered.filter(n => n.type === 'editor'),
    audioCount: ordered.filter(n => n.type === 'audio').reduce((sum, n) => sum + (n.data.outputAssets?.length ?? 0), 0),
  };
}

export function fileStem(name: string) {
  return name.trim().replace(/\.mp4$/i, '').replace(/[\\/:*?"<>|]/g, '-').replace(/[. ]+$/, '');
}

// Input is newest first. Number only duplicate source names, oldest to newest.
export function sourceVideoVersions<T extends { name: string }>(videos: T[]) {
  const counts = new Map<string, number>();
  for (const { name } of videos) counts.set(name, (counts.get(name) ?? 0) + 1);
  const reserved = new Set([...counts.keys()].map(name => name.toLowerCase()));
  for (const [name, count] of counts) if (count === 1) counts.delete(name);
  return videos.map(asset => {
    const { name } = asset;
    const version = counts.get(name);
    if (!version) return { asset, download: name };
    counts.set(name, version - 1);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    let download = `${stem}-v${version}${extension}`;
    for (let i = 2; reserved.has(download.toLowerCase()); i++) download = `${stem}-v${version} (${i})${extension}`;
    reserved.add(download.toLowerCase());
    return { asset, version, download };
  });
}
