import test from 'node:test';
import assert from 'node:assert/strict';
import type { ModelDescriptor } from '../shared/types.ts';
import { editedPortraitRisk, recommendProductionVideo, recommendScriptVideo } from '../shared/adapt-production.ts';

function video(id: string, durations: number[], options: Partial<ModelDescriptor> = {}) {
  return { id, modality: 'video', supportsAudioOutput: true,
    supportedModes: ['image-to-video', 'text-to-video'], capabilities: { durations },
    ...options } as ModelDescriptor;
}
const long = video('opendesign:wan-2.7', [5, 14, 15]);
const other = video('opendesign:other', [5, 14]);
const short = video('opendesign:short', [4, 5]);
const direct = video('opendesign:direct', [5, 15], { supportedModes: ['text-to-video'] });

test('auto chooses a single eligible model before dispatch and respects previous choice', () => {
  assert.equal(recommendProductionVideo([short, other, long])?.id, long.id);
  assert.equal(recommendProductionVideo([short, other, long], { preferredId: other.id })?.id, other.id);
  assert.equal(recommendProductionVideo([{ ...long, available: false }, other])?.id, other.id);
  assert.equal(recommendProductionVideo([short, other, long], { excluded: [long.id], durations: [14, 5] })?.id, other.id);
  assert.equal(recommendProductionVideo([short, long], { excluded: [long.id], durations: [14] }), undefined);
});

test('recommendations protect locked portraits, sound, and the whole duration list', () => {
  assert.equal(recommendProductionVideo([direct], { requireFrames: true }), undefined);
  assert.equal(recommendProductionVideo([direct, short], { durations: [15], direct: true })?.id, direct.id);
  assert.equal(recommendProductionVideo([direct, short], { durations: [5] })?.id, short.id);
  assert.equal(recommendProductionVideo([direct, short], { preferredId: direct.id })?.id, direct.id);
  assert.equal(recommendProductionVideo([direct, short], { preferredId: direct.id, requireFrames: true })?.id, short.id);
  assert.equal(recommendProductionVideo([{ ...long, supportsAudioOutput: false }], { requireAudio: true }), undefined);
  assert.equal(recommendProductionVideo([direct, other], { durations: [14, 15] }), undefined);
});

test('live-action preflight keeps the whole edited-frame plan compatible, including a previous recommendation', () => {
  const seedance = video('opendesign:doubao-seedance-2-5-260628', [4, 5, 14, 30]);
  const refOnly = video('reference-only', [14], { supportedModes: ['reference-to-video'], supportsReferenceImages: true });
  const options = { preferredId: seedance.id, requireFrames: true, liveCast: true };
  assert.equal(recommendScriptVideo([seedance, other], true, seedance.id), other);
  assert.equal(recommendScriptVideo([seedance, other], false, seedance.id), seedance);
  assert.equal(recommendProductionVideo([seedance, other, refOnly], { ...options, durations: [14] }), other);
  assert.equal(recommendProductionVideo([seedance, refOnly, direct, short], { ...options, durations: [14] }), undefined);
  assert.equal(recommendProductionVideo([seedance, other], { ...options, durations: [30] }), undefined);
  assert.equal(recommendProductionVideo([seedance, other], { ...options, excluded: [other.id] }), undefined);
  assert.equal(recommendProductionVideo([seedance, { ...other, supportsAudioOutput: false }],
    { ...options, requireAudio: true }), undefined);
  assert.equal(recommendProductionVideo([seedance], { liveCast: true, direct: true }), seedance);
  assert.equal(editedPortraitRisk(seedance, true, true), false);
  assert.equal(editedPortraitRisk(seedance.id, true, false), true);
  assert.equal(editedPortraitRisk(seedance.id, false, false), false);
});
