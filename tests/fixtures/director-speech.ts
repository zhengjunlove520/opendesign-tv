import assert from 'node:assert/strict';
import path from 'node:path';
import { ProjectStore } from '../../server/projects/store.ts';
import { createWorkflowProviderAdapter, ModelUnavailableError, type ProviderService } from '../../server/providers/store.ts';
import { VALID_MP3_BUFFER } from './media.ts';
import { WorkflowExecutor } from '../../server/workflows/executor.ts';

export const speechRows = [
  {
    model: 'elevenlabs-v3', kind: 'audio_speech', capabilities: {},
    input_schema: { required: ['model', 'voice', 'parameters'], properties: { voice: { enum: ['el1', 'el2'] } } },
    limits: { max_prompt_length: 5000 },
  },
  {
    model: 'byteplus-tts-2', kind: 'audio_speech',
    capabilities: { voices: ['bp1', { id: ' bp2 ' }, 'bp1', '', null], default_voice: 'bp2' },
    limits: { max_prompt_length: 1024 },
  },
];

export async function checkDirectorVoices(providers: ProviderService, home: string) {
  const model = 'opendesign:byteplus-tts-2';
  const binding = await providers.resolveNodeModelBinding({ nodeType: 'audio', mode: 'text-to-speech', model });
  const selected = { voiceId: 'bp1', speakerVoice: 'bp1', voiceSource: 'selected' };
  assert.deepEqual({ ...selected, ...binding.reconciledParams }, selected);
  const noDefault = await providers.resolveNodeModelBinding({
    nodeType: 'audio', mode: 'text-to-speech', model: 'opendesign:elevenlabs-v3', initializeVoice: true,
  });
  assert.equal(noDefault.reconciledParams, undefined);
  const adapter = createWorkflowProviderAdapter(providers);
  const store = new ProjectStore(path.join(home, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Director' });
  const { node } = await store.addNode(project.id, canvas.id, {
    id: 'director', type: 'director', data: { prompt: 'Two shots' },
  });
  const voices: string[] = [];
  const executor = new WorkflowExecutor(store, {
    ...adapter,
    async generateAudio(input) {
      await input.beforeDispatch?.();
      assert.ok(input.voiceId);
      voices.push(input.voiceId);
      return { outputs: [{ buffer: VALID_MP3_BUFFER, mimeType: 'audio/mpeg' }], model: input.model!, voiceId: input.voiceId };
    },
    async generateText() {
      const shots = ['First', 'Second'].map(dialogue => ({ visualPrompt: dialogue, dialogue }));
      return { text: JSON.stringify({ shots }), model: 'mock' };
    },
  });
  const result = await executor.runNode(project.id, canvas.id, node.id);
  const audio = result.canvas.nodes.filter(n => n.id.startsWith('shot-aud-'));
  assert.equal(audio.length, 2);
  for (const { data } of audio) {
    assert.equal(data.model, 'opendesign:byteplus-tts-2');
    assert.equal(data.voiceId, 'bp2');
    assert.equal(data.speakerVoice, 'bp2');
    assert.equal(data.voiceSource, 'default');
  }
  await executor.runWorkflow(project.id, canvas.id, { nodeIds: audio.map(n => n.id) });
  assert.deepEqual(voices, ['bp2', 'bp2']);
  const legacy = structuredClone(audio[0]);
  delete legacy.data.voiceId;
  delete legacy.data.speakerVoice;
  delete legacy.data.voiceSource;
  await adapter.validateMediaBindings([legacy]);
  legacy.data.voiceSource = 'unconfirmed';
  await assert.rejects(adapter.validateMediaBindings([legacy]), error =>
    error instanceof ModelUnavailableError && error.message.includes(legacy.data.label));
}
