import assert from 'node:assert/strict';
import { test } from 'node:test';
import { videoOrderInputKey, videoOrderInputsChanged } from '../shared/video-order-inputs.ts';
import type { CanvasDocument, CanvasNode, VideoOrder } from '../shared/types.ts';

const project = { aspectRatio: '9:16' as const, entities: [] };

function film(data: Partial<CanvasNode['data']> = {}): CanvasNode {
  return {
    id: 'film', type: 'video', position: { x: 0, y: 0 },
    data: {
      label: 'Film', nodeType: 'video', status: 'idle', mode: 'image-to-video', model: 'opendesign:seedance-2-5-flash',
      prompt: 'a', durationSec: 5, resolution: '720p', ...data,
    },
  };
}

function canvasWith(node: CanvasNode, frame = 'assets/frame-1.png'): CanvasDocument {
  const image: CanvasNode = {
    id: 'frame', type: 'image', position: { x: 0, y: 0 },
    data: {
      label: 'Frame', nodeType: 'image', status: 'completed',
      outputAssets: [{ id: 'img-1', kind: 'image', relativePath: frame, name: 'frame.png', createdAt: '' }],
    },
  };
  return {
    id: 'c1', projectId: 'p1', name: 'Canvas', nodes: [image, node],
    edges: [{ id: 'e1', source: 'frame', target: 'film' }],
  } as unknown as CanvasDocument;
}

function orderFor(node: CanvasNode, canvas = canvasWith(node)): Pick<VideoOrder, 'inputKey' | 'take'> {
  return {
    inputKey: videoOrderInputKey(project, canvas, node),
    take: { id: 't1', createdAt: '', prompt: 'a', modelId: node.data.model },
  };
}

test('video order inputs: unchanged requests and prompt edits keep checking the original order', () => {
  const node = film();
  const order = orderFor(node);
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(node), node), false);
  const edited = film({ prompt: 'a different prompt' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(edited), edited), false);
  const upper = film({ resolution: '720P' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(upper), upper), false, 'resolution case');
  const prefixless = film({ model: 'seedance-2-5-flash' });
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(prefixless), prefixless), false);
});

test('video order inputs: model, duration, resolution, ratio and first frame changes are new requests', () => {
  const order = orderFor(film());
  for (const change of [
    { model: 'opendesign:magi-2' }, { durationSec: 10 }, { resolution: '1080p' }, { aspectRatio: '16:9' as const },
    { generateAudio: true },
  ]) {
    const node = film(change);
    assert.equal(videoOrderInputsChanged(order, project, canvasWith(node), node), true, JSON.stringify(change));
  }
  const node = film();
  assert.equal(videoOrderInputsChanged(order, project, canvasWith(node, 'assets/frame-2.png'), node), true, 'first frame');
});

test('video order inputs: older orders without a key only compare an explicit model', () => {
  const legacy = { take: { id: 't1', createdAt: '', prompt: 'a', modelId: 'opendesign:seedance-2-5-flash' } };
  const same = film({ durationSec: 10 });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(same), same), false);
  const unset = film({ model: undefined });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(unset), unset), false);
  const magi = film({ model: 'opendesign:magi-2' });
  assert.equal(videoOrderInputsChanged(legacy, project, canvasWith(magi), magi), true);
});
