import assert from 'node:assert/strict';
import test from 'node:test';
import type { AspectRatio, AssetRef, CanvasNode } from '../shared/types.ts';
import {
  exportPlan,
  exportSizes,
  fileStem,
  inferAspectRatioFromDimensions,
  resolveDefaultExportAspectRatio,
  sourceVideoVersions,
} from '../web/src/components/modals/exportPlan.ts';

function node(type: 'audio' | 'video' | 'image' | 'editor', x: number, y: number, ...ids: string[]): CanvasNode {
  const outputAssets = ids.map((id): AssetRef => ({
    id, kind: type === 'editor' ? 'video' : type, name: id, relativePath: id,
    url: '', createdAt: '', durationSec: 5,
  }));
  return {
    id: type + x, type, position: { x, y },
    data: { nodeType: type, label: type, status: 'idle', outputAssets },
  };
}

test('preview follows canvas order and omits prior exports and empty shots', () => {
  const nodes = [
    node('video', 20, 10, 'b'), node('video', 10, 15, 'a'), node('video', 0, 100, 'c'),
    node('video', 90, 10), node('audio', 0, 0, 'voice'), node('editor', 80, 10, 'old'),
    node('image', 1, 1, 'frame'),
  ];
  const plan = exportPlan(nodes);
  assert.deepEqual(plan.sources.map(a => a.id), ['a', 'b', 'c']);
  assert.equal(plan.duration, 15);
  assert.equal(plan.missing, 1);
  assert.equal(plan.audioCount, 1);
  assert.equal(plan.editors.length, 1);
  assert.equal(nodes[0].position.x, 20);
});

test('fallback uses one still per image node for three seconds each', () => {
  const blank = node('video', 0, 0);
  assert.deepEqual(exportPlan([blank, node('editor', 100, 0, 'old')]).sources, []);
  const plan = exportPlan([blank, node('image', 1, 0, 'a', 'alternate'), node('image', 2, 0, 'b')]);
  assert.deepEqual(plan.sources.map(a => a.id), ['a', 'b']);
  assert.equal(plan.duration, 6);
});

test('local names keep Unicode, omit the MP4 extension and strip path separators', () => {
  assert.equal(fileStem(' 赛博长安/第二版.MP4 '), '赛博长安-第二版');
  assert.equal(fileStem(' .mp4 '), '');
  assert.equal(fileStem('...'), '');
});

function sizedNode(
  type: 'video' | 'image',
  opts: { width?: number; height?: number; aspectRatio?: AspectRatio; x?: number },
): CanvasNode {
  const asset: AssetRef = {
    id: `${type}-asset`,
    kind: type,
    name: `${type}.mp4`,
    relativePath: `assets/${type}.mp4`,
    url: '',
    createdAt: '',
    durationSec: 5,
    ...(opts.width !== undefined ? { width: opts.width } : {}),
    ...(opts.height !== undefined ? { height: opts.height } : {}),
  };
  return {
    id: `${type}-${opts.x ?? 0}`,
    type,
    position: { x: opts.x ?? 0, y: 0 },
    data: {
      nodeType: type,
      label: type,
      status: 'completed',
      ...(opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : {}),
      outputAssets: [asset],
    },
  };
}

test('resolveDefaultExportAspectRatio follows 9:16 portrait video dimensions even in 16:9 projects', () => {
  const portraitVideo = sizedNode('video', { width: 720, height: 1280 });
  const ratio = resolveDefaultExportAspectRatio([portraitVideo], '16:9');
  assert.equal(ratio, '9:16');
  assert.equal(exportSizes[ratio], '1080 × 1920');

  const fhdPortrait = sizedNode('video', { width: 1080, height: 1920 });
  assert.equal(resolveDefaultExportAspectRatio([fhdPortrait], '16:9'), '9:16');
});

test('resolveDefaultExportAspectRatio keeps 16:9 landscape default for landscape footage and projects', () => {
  const landscapeVideo = sizedNode('video', { width: 1280, height: 720 });
  const ratio = resolveDefaultExportAspectRatio([landscapeVideo], '16:9');
  assert.equal(ratio, '16:9');
  assert.equal(exportSizes[ratio], '1280 × 720');

  assert.equal(resolveDefaultExportAspectRatio([], '16:9'), '16:9');
  assert.equal(resolveDefaultExportAspectRatio([], '9:16'), '9:16');
  assert.equal(resolveDefaultExportAspectRatio([], 'auto'), '9:16');
});

test('resolveDefaultExportAspectRatio falls back to source node aspectRatio when media dimensions are absent', () => {
  const portraitNodeNoDims = sizedNode('video', { aspectRatio: '9:16' });
  assert.equal(resolveDefaultExportAspectRatio([portraitNodeNoDims], '16:9'), '9:16');

  const portraitStillFallback = sizedNode('image', { width: 720, height: 1280 });
  assert.equal(resolveDefaultExportAspectRatio([portraitStillFallback], '16:9'), '9:16');

  assert.equal(inferAspectRatioFromDimensions(1080, 1080), '1:1');
  assert.equal(inferAspectRatioFromDimensions(1080, 1440), '3:4');
  assert.equal(inferAspectRatioFromDimensions(1440, 1080), '4:3');
});

test('source versions preserve extensions and do not overwrite an existing version-like name', () => {
  const videos = ['take.v2.MOV', 'take.v2-v2.mov', 'take.v2.MOV', 'draft', 'draft'].map(name => ({ name }));
  const rows = sourceVideoVersions(videos);
  assert.deepEqual(rows.map(row => row.download), [
    'take.v2-v2 (2).MOV', 'take.v2-v2.mov', 'take.v2-v1.MOV', 'draft-v2', 'draft-v1',
  ]);
  assert.deepEqual(rows.map(row => row.version), [2, undefined, 1, 2, 1]);
  assert.ok(rows.every((row, i) => row.asset === videos[i]));
});
