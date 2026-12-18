import type { ModelDescriptor } from '../../shared/types.ts';

export type ComfyObjectInfo = Record<string, { input?: { required?: Record<string, unknown[]> } }>;
export const Z_IMAGE_TURBO = 'local/z-image-turbo';

const unet = 'z_image_turbo_bf16.safetensors';
const encoder = 'qwen_3_4b.safetensors';
const vae = 'ae.safetensors';
const sizes = new Map<string, [number, number]>([
  ['1:1', [1024, 1024]], ['9:16', [720, 1280]], ['16:9', [1280, 720]],
  ['3:4', [864, 1152]], ['4:3', [1152, 864]],
]);

// Match the bundled ComfyUI image_z_image_turbo template. Only assemble known
// nodes and links. Never execute user-supplied workflow JSON or widget values.
export function zImageWorkflow(prompt: string, seed: number, aspectRatio?: string, resolution?: string) {
  const size = sizes.get(!aspectRatio || aspectRatio === 'auto' ? '1:1' : aspectRatio);
  if (!size || (resolution && resolution.toUpperCase() !== '1K')) {
    throw new Error('Z-Image Turbo 本地工作流支持 1K，比例为 1:1、9:16、16:9、3:4 或 4:3。');
  }
  const [width, height] = size;
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: encoder, type: 'lumina2' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
    '4': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3 } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    '7': { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0],
        seed, steps: 8, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1,
      },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'opentv_z_image_turbo' } },
  };
}

function supportsZImage(info: ComfyObjectInfo): boolean {
  const hasChoice = (node: string, input: string, value: string) => {
    const choices = info[node]?.input?.required?.[input]?.[0];
    return Array.isArray(choices) && choices.includes(value);
  };
  return Object.values(zImageWorkflow('', 0)).every(node => info[node.class_type])
    && hasChoice('UNETLoader', 'unet_name', unet)
    && hasChoice('CLIPLoader', 'clip_name', encoder)
    && hasChoice('CLIPLoader', 'type', 'lumina2')
    && hasChoice('VAELoader', 'vae_name', vae)
    && hasChoice('KSampler', 'sampler_name', 'res_multistep')
    && hasChoice('KSampler', 'scheduler', 'simple');
}

export function applyComfyImageCatalog(models: ModelDescriptor[], info: ComfyObjectInfo): ModelDescriptor[] {
  const h3 = models.find(m => m.id === 'local/minimax-h3-image');
  if (!h3 || !info.SaveImage) return models;
  if (!info.MiniMaxH3ImageGenerate) {
    h3.available = false;
    h3.disabledReason = 'ComfyUI 缺少 MiniMaxH3ImageGenerate 节点';
  }
  if (supportsZImage(info) && !models.some(m => m.id === Z_IMAGE_TURBO)) {
    models.push({
      id: Z_IMAGE_TURBO, name: 'Z-Image Turbo', displayName: 'Z-Image Turbo · Local ComfyUI',
      providerId: h3.providerId, providerKind: 'local-video', modality: 'image',
      categories: ['TEXT-TO-IMAGE', 'LOCAL'], supportedModes: ['text-to-image'],
      capabilities: { aspectRatios: [...sizes.keys()], defaultAspectRatio: '1:1', resolutions: ['1K'], defaultResolution: '1K' },
      costTier: 'budget-10x', priceUsd: 0, priceUnit: 'image', priceLabel: 'Local · Free',
    });
  }
  return models;
}
