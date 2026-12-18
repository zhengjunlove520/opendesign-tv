import React from 'react';
import { createRoot } from 'react-dom/client';
import 'open-design-ui/styles.css';
import '@/styles/tokens.css';
import '@/styles/global.css';
import '@/components/canvas/workspace-panels.css';
import '@/components/drawers/floating-drawers.css';
import '@/components/workbenches/director3d/director3d.css';
import { GlbViewport } from '@/components/canvas/GlbViewport';
import { Director3DViewport } from '@/components/workbenches/director3d/Director3DViewport';
import { VideoEditorWorkbench } from '@/components/workbenches/videoeditor/VideoEditorWorkbench';
import { MediaThumbnail } from '@/components/common/MediaThumbnail';
import { ElapsedTime } from '@/components/remake/ElapsedTime';
import { initializeStore, useAppStore } from '@/store/useAppStore';

initializeStore({ get: () => null, set: () => {} });
const root = createRoot(document.querySelector('main')!);
const clips = Array.from({ length: 40 }, (_, i) => ({
  id: String(i), label: 'Shot ' + i, track: 'video', kind: 'image',
  startSec: i * 5, durationSec: 5, assetPath: 'assets/shot.svg',
}));
const editorTimeline = { clips, subtitles: [], aspectRatio: '16:9', resolution: '1080p', fps: 24 };
const state = useAppStore.getState();
state.locale = 'en-US';
state.activeProjectId = 'cut';
const canvas = {
  id: 'canvas', projectId: 'cut', edges: [],
  nodes: [{ id: 'edit', type: 'editor', data: { label: 'Cut', nodeType: 'editor', editorTimeline } }],
};
state.getActiveCanvas = () => canvas;
state.updateNode = () => {};
const pose = { position: [4, 2, 1], target: [0, 1, 0] };
const actors = [{ id: 'a', label: 'Actor', position: [0, 0, 0], color: '#22d3ee' }];
const glb = React.createRef();
const director = React.createRef();
const noop = () => {};
function stage(showGrid = true) {
  root.render(<div style={{ display: 'flex', height: 320 }}>
    <div style={{ width: 480 }}>
      <GlbViewport url={null} cameraControlRef={glb} compact actors={actors} showGrid={showGrid} />
    </div>
    <div style={{ width: 480 }}>
      <Director3DViewport ref={director} viewMode="director" transformMode="translate"
        actors={actors} cameras={[]} propsList={[]} lightingPreset="studio" keyLightAngle={45}
        ambientIntensity={1} showGrid={showGrid} onSelectEntity={noop} />
    </div>
  </div>);
}

Object.assign(window, {
  counts: { glb: 0, director: 0, editor: 0, timeline: 0, preview: 0 },
  stage,
  move() {
    glb.current.setPose(pose);
    director.current.setCameraPose(pose);
  },
  edit: () => root.render(<VideoEditorWorkbench nodeId="edit" />),
  media: () => root.render(<>
    <ElapsedTime />
    <div className="otv-asset-tile"><MediaThumbnail src="https://example.test/clip.mp4" kind="video" /></div>
    <div className="otv-list-row" />
    <div style={{ transform: 'translateY(2000px)' }}>
      <MediaThumbnail src="https://example.test/clip.mp4" kind="video" loading="eager" className="eager"
        onLoadedMetadata={event => { event.currentTarget.dataset.loaded = 'true'; }} />
    </div>
  </>),
});
