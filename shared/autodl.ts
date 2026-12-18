import type { CanvasNodeData, ModelDescriptor } from './types.ts';
import { MAX_SHOT_SECONDS } from './shot-timing.ts';

export const AUTODL_WORKFLOW = 'minimax_h3_zm_u24';
export const AUTODL_MODEL = 'autodl:' + AUTODL_WORKFLOW;
export const AUTODL_RATIOS = ['9:16', '16:9', '1:1'];
export const AUTODL_RESOLUTIONS = ['768p', '480p'];

export function autoDLModel(): ModelDescriptor {
  return {
    id: AUTODL_MODEL, providerId: 'autodl', providerKind: 'autodl', modality: 'video',
    name: 'MiniMax H3 · AutoDL', displayName: 'MiniMax H3 · AutoDL',
    description: 'AutoDL.Art · 1–9 reference images, 0–3 audio tracks. Billed by AutoDL.',
    costTier: 'standard', priceLabel: 'AutoDL · BYOK',
    categories: ['REFERENCE-TO-VIDEO'], supportedModes: ['reference-to-video'],
    supportsAudioOutput: true, supportsReferenceImages: true,
    defaultParams: { duration: 5, resolution: '768p' },
    capabilities: {
      defaultDuration: 5, durations: Array.from({ length: MAX_SHOT_SECONDS }, (_, i) => i + 1),
      resolutions: [...AUTODL_RESOLUTIONS], defaultResolution: '768p',
      aspectRatios: [...AUTODL_RATIOS], defaultAspectRatio: '9:16',
    },
  };
}

// These fields come from editable canvas JSON. Never pass a file path from them to the server.
export function autoDLReferences(data: Partial<CanvasNodeData>) {
  const lines = (input?: string) => typeof input === 'string' ? input.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
  return { images: lines(data.autoDLImageUrls), audios: lines(data.autoDLAudioUrls) };
}
