import { BRAND } from '../../shared/brand.ts';
import { app, dialog, Notification, shell, type BrowserWindow, type MessageBoxOptions } from 'electron';
import type { nativeStrings, NativeLocale } from './i18n.ts';
import type { createDesktopUpdates } from './updates.ts';
import { ownsUpdateProtocol, updateProtocolFor, updateReadiness } from './updateActivation.ts';

type Prompts = Required<Pick<Parameters<typeof createDesktopUpdates>[0],
  'required' | 'notify' | 'promptRelease' | 'showReady' | 'confirmRestart'>>;

export function createUpdatePrompts(host: {
  window: () => BrowserWindow | null;
  locale: () => NativeLocale;
  strings: () => typeof nativeStrings[NativeLocale];
  sidecar: Parameters<typeof updateReadiness>[0];
  shutdown: { readonly active: boolean };
  updates: ReturnType<typeof createDesktopUpdates>;
  isolated: boolean;
}): Prompts & { invalidate(): void; activate(uri: string): void } {
  const { strings, shutdown, updates, isolated } = host;
  const { platform } = process;
  const canOffer = (version: string) => !shutdown.active && !updates.mandatory && updates.staged?.target === version;
  // Retain the Electron object too, so GC cannot detach live banner events.
  let windowsUpdateToast: { notification: Notification; uri?: string; restart: () => void } | undefined;
  let waitingForJobs: string | undefined;
  // The macOS application menu remains available after closing the last window.
  function show(options: MessageBoxOptions) {
    const mainWindow = host.window();
    options.title = BRAND.displayName;
    return mainWindow && !mainWindow.isDestroyed()
      ? dialog.showMessageBox(mainWindow, options)
      : dialog.showMessageBox(options);
  }

  return {
    invalidate() { windowsUpdateToast = undefined; },
    activate(uri) {
      if (uri === windowsUpdateToast?.uri) windowsUpdateToast.restart();
    },
    async required(version, ready, url, { reminder, move } = {}) {
      const t = strings();
      const state = await updateReadiness(host.sidecar);
      if (shutdown.active || (reminder ? updates.minimum !== reminder.minimum : !updates.mandatory)) return;
      const message = t.required(version);
      if (state === 'busy') {
        // Leave the canvas usable so the user can inspect or cancel stuck work.
        if (waitingForJobs !== version && Notification.isSupported()) {
          waitingForJobs = version;
          const notice = new Notification({
            title: message, silent: true,
            body: t.waiting,
          });
          notice.show();
        }
        return 'wait';
      }
      waitingForJobs = undefined;
      const install = state === 'idle' && ready;
      if (reminder) {
        const later = t.restartButtons[1];
        const download = reminder.offer === 'download';
        const action = install ? t.saveRestart : download ? t.downloadButtons[0] : undefined;
        const buttons = action ? [action, later, t.downloadManually]
          : reminder.offer === 'manual' ? [t.downloadManually, later] : [later];
        const cancelId = buttons.indexOf(later);
        const { response } = await show({
          type: 'info', message, buttons, cancelId, defaultId: cancelId,
          detail: move ? updates.installMessages![host.locale()].detail : install ? t.later : t.current(app.getVersion()),
        });
        if (shutdown.active || updates.minimum !== reminder.minimum) return;
        if (response === cancelId) return 'later';
        if (action && response === 0) return install ? 'restart' : 'retry';
        if (buttons[response] === t.downloadManually) {
          await shell.openExternal(url).catch(() => dialog.showErrorBox(BRAND.displayName, url));
        }
        return 'later';
      }
      const { response } = await show({
        type: 'warning', message,
        detail: move ? updates.installMessages![host.locale()].detail : state === 'unavailable' ? t.paused : install ? t.unsupportedVersion : t.retryRequired,
        buttons: [install ? t.saveRestart : t.recheck, t.downloadManually, t.quit + '…'],
        defaultId: 0, cancelId: 2,
      });
      if (shutdown.active) return;
      if (response === 0) return install ? 'restart' : 'retry';
      if (response === 1) {
        await shell.openExternal(url).catch(() => dialog.showErrorBox(BRAND.displayName, url));
      } else {
        // Escape also reaches this path. Never exit or launch a browser implicitly.
        const confirm = await show({
          type: 'question', message: t.confirmQuit,
          buttons: [t.cancel, t.quit], defaultId: 0, cancelId: 0,
        });
        if (confirm.response === 1) app.quit();
      }
      return 'wait';
    },
    async notify(notice) {
      if (shutdown.active) return;
      const t = strings();
      const details = {
        move: updates.installMessages?.[host.locale()].detail,
        current: t.current(app.getVersion()),
        development: t.development,
        unsupported: t.unsupported,
        failed: t.failed,
        download: t.download,
        open: t.open,
      };
      await show({
        type: 'info',
        message: notice === 'move' ? updates.installMessages![host.locale()].title : notice === 'current'
          ? t.upToDate
          : t.checkFailed,
        detail: details[notice],
        buttons: [t.ok],
        defaultId: 0,
        cancelId: 0,
      });
    },
    async promptRelease(version, shown) {
      const mainWindow = host.window();
      if (shutdown.active || (!updates.manual && (!mainWindow || mainWindow.isDestroyed()))) return;
      const t = strings();
      const dialog = show({
        type: 'info',
        message: t.available(version),
        detail: t.manual,
        buttons: t.downloadButtons,
        defaultId: 1,
        cancelId: 1,
      });
      shown();
      const { response } = await dialog;
      if (response === 0) return 'open';
      return response === 2 ? 'skip' : 'later';
    },
    async showReady(version, restart, shown, failed) {
      if (!canOffer(version) || !Notification.isSupported()) return;
      const t = strings();
      const notification = new Notification({
        title: t.ready(version),
        body: t.automatic,
        silent: true,
        ...(platform === 'darwin' ? { actions: [{ type: 'button' as const, text: t.restart }] } : {}),
      });
      let activate = restart;
      if (platform === 'win32') {
        // Use Windows protocol activation for both the banner and its retained
        // card. Electron generates a fresh UUID for each Notification. Only
        // this running instance can match it to the current staged update.
        const updateProtocol = updateProtocolFor(isolated);
        const useProtocol = await ownsUpdateProtocol(app, process.execPath, updateProtocol);
        if (!canOffer(version)) return;
        const launch = useProtocol ? `${updateProtocol}://restart/${notification.id}` : `type=click&tag=${notification.id}`;
        activate = () => {
          if (windowsUpdateToast?.notification === notification &&
              !shutdown.active && updates.staged?.target === version) restart();
        };
        windowsUpdateToast = { notification, uri: useProtocol ? launch : undefined, restart: activate };
        const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        notification.toastXml = `<toast activationType="${useProtocol ? 'protocol' : 'foreground'}" launch="${xml(launch)}">` +
          `<visual><binding template="ToastGeneric"><text>${xml(notification.title)}</text>` +
          `<text>${xml(notification.body)}</text></binding></visual><audio silent="true"/></toast>`;
        // Keep Electron's COM path for installs without our protocol handler.
        Notification.handleActivation(details => {
          if (details.type === 'click' && details.arguments === launch) activate();
        });
      }
      notification.once('show', shown);
      notification.once('failed', (_event, error) => failed(error));
      notification.once('click', activate);
      notification.once('action', activate);
      notification.show();
    },
    async confirmRestart(version, shown) {
      if (!canOffer(version)) return;
      const t = strings();
      const dialog = show({
        type: 'info',
        message: t.confirm(version),
        detail: t.later,
        buttons: t.restartButtons,
        defaultId: 1,
        cancelId: 1,
      });
      shown();
      const result = await dialog;
      if (!shutdown.active) return result.response === 0;
    },
  };
}
