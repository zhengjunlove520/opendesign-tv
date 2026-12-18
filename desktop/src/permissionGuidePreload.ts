// Minimal preload for the floating macOS permission guide. It exposes only the
// guide's own actions; the main process still verifies the sender frame.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('__OPENTV_PERMISSION_GUIDE__', {
  openPermissionGuide: (pane: unknown, locale?: unknown) => ipcRenderer.invoke('opentv:open-permission-guide',
    pane === 'screen' ? 'screen' : 'accessibility', typeof locale === 'string' ? locale : undefined).then(() => undefined),
  closePermissionGuide: (returnToApp?: unknown) => ipcRenderer.invoke('opentv:close-permission-guide', Boolean(returnToApp)),
  startAppDrag: () => ipcRenderer.send('opentv:start-app-drag'),
  relaunchApp: () => ipcRenderer.invoke('opentv:relaunch-app'),
});
