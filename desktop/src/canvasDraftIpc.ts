import type { DraftKey, DraftRequest, DraftResponse } from '../../shared/canvas-drafts.ts';
import { desktopDrafts } from './canvasDrafts.ts';

type Run = (request: DraftRequest) => DraftResponse;

export function createDraftHandler(profile: string, environment: string, app: Electron.App) {
  let store: ReturnType<typeof desktopDrafts> | undefined;
  return trackDrafts(request => {
    // A navigation can invalidate the request during import. Open the file
    // only after draftHandler has checked the document again.
    if (!store) {
      store = desktopDrafts(profile, environment);
      // Only quit is final. A cancelled restart still needs this connection.
      app.once('quit', store.close);
    }
    return store.run(request);
  });
}

export function trackDrafts(run: Run) {
  return (request: DraftRequest, removals: Map<string, () => void>) => {
    const result = run(request);
    if (request.action !== 'list' && request.action !== 'read') {
      const key: DraftKey = [...request.key];
      removals.delete(JSON.stringify(key));
      if (request.action === 'claim') key[4] = request.writer;
      if (request.action !== 'remove') {
        // Retain only a key, never a graph or an IPC event.
        removals.set(JSON.stringify(key), removal(run, key));
      }
    }
    return result;
  };
}

function removal(run: Run, key: DraftKey) {
  return () => { run({ action: 'remove', key }); };
}
