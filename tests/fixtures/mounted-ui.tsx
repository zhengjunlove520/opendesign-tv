import React from 'react';
import { createRoot } from 'react-dom/client';
import RiLoader4Line from 'open-design-ui/icons/loader-4-line';
import { MemoryRouter } from 'react-router';
import { animateSpinner } from '@/utils/animateSpinner';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import '@/styles/tokens.css';
import '@/styles/global.css';
import '@/styles/toast.css';
import '@/components/canvas/workspace-panels.css';
import { Stage3DNode } from '@/components/canvas/nodes/Stage3DEntry';
import { TemplateQuickEdit } from '@/components/canvas/TemplateQuickEdit';
import { HomeView } from '@/components/home/HomeView';
import { ProjectTabBar } from '@/components/chrome/ProjectTabBar';
import { ProjectActionsProvider } from '@/components/chrome/ProjectActions';
import { SelectDropdown } from '@/components/common/SelectDropdown';
import { RouteLoadingFallback } from '@/components/common/RouteBoundary';
import { PortalContainer } from '@/productRoot';
import * as store from '@/store/useAppStore';

const mount = document.querySelector('[data-od-product]')!;
const viewport = mount.querySelector<HTMLElement>('#viewport')!;
const portals = mount.querySelector<HTMLElement>('[data-opentv-portals]')!;
const root = createRoot(viewport);
const session = 'initializeStore' in store
  ? store.initializeStore({ get: () => null, set: () => {} })
  : undefined;
// Seed the isolated store before any subscribers mount. Two images make
// quick edit open a menu instead of navigating directly to a single node.
const state = store.useAppStore.getState();
state.projectsLoaded = true;
state.models = ['default', 'other'].map(id => ({
  ...state.models[0], id: 'fixture-' + id, displayName: id,
  providerKind: 'atlascloud', modality: 'text', available: true,
}));
const nodes = ['first', 'second'].map(id => ({
  id, type: 'image', position: { x: 0, y: 0 },
  data: { label: id, nodeType: 'image', status: 'idle' },
} as const));
const activeCanvas = {
  id: 'example', projectId: 'test', name: 'Example', createdAt: '', updatedAt: '', nodes, edges: [],
};
state.getActiveCanvas = () => activeCanvas;
const render = (view: 'initial' | 'home' | 'quick-edit' | 'stage') => root.render(
  <MemoryRouter initialEntries={['/projects/test/canvas/example']}><ProjectActionsProvider>
    <PortalContainer value={portals}>
      <div className="otv-app">
        <ProjectTabBar />
        <SelectDropdown testId="select" value="test" options={[{ value: 'test', label: 'Test' }]}
          onValueChange={() => {}} />
        <RouteLoadingFallback />
        <RiLoader4Line ref={animateSpinner} size={16} className="otv-spin" />
        {view === 'home' && <HomeView />}
        {view === 'quick-edit' && <TemplateQuickEdit />}
        {view === 'stage' && (
          <ReactFlowProvider>
            <Stage3DNode id="stage" data={{ label: 'Stage', status: 'idle' }} />
          </ReactFlowProvider>
        )}
      </div>
    </PortalContainer>
  </ProjectActionsProvider></MemoryRouter>,
);
render('initial');
Object.assign(window, {
  showHome: () => render('home'),
  showQuickEdit: () => render('quick-edit'),
  showStage: () => render('stage'),
  dispose: () => { root.unmount(); session?.dispose(); },
});
