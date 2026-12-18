declare global {
  namespace NodeJS {
    interface Process {
      readonly resourcesPath?: string;
    }
  }
}

declare module 'electron' {
  export interface BrowserWindowConstructorOptions {
    parent?: BrowserWindow;
    modal?: boolean;
    width?: number;
    height?: number;
    minWidth?: number;
    minHeight?: number;
    show?: boolean;
    title?: string;
    backgroundColor?: string;
    icon?: string;
    frame?: boolean;
    titleBarStyle?: 'default' | 'hidden' | 'hiddenInset' | 'customButtonsOnHover';
    trafficLightPosition?: { x: number; y: number };
    titleBarOverlay?: { color?: string; symbolColor?: string; height?: number } | boolean;
    webPreferences?: {
      preload?: string;
      partition?: string;
      contextIsolation?: boolean;
      nodeIntegration?: boolean;
      sandbox?: boolean;
      spellcheck?: boolean;
      v8CacheOptions?: 'bypassHeatCheck';
      backgroundThrottling?: boolean;
    };
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    static getFocusedWindow(): BrowserWindow | null;
    readonly webContents: {
      mainFrame: { url: string };
      send(channel: string, ...args: unknown[]): void;
      reload(): void;
      getURL(): string;
      forcefullyCrashRenderer(): void;
      on(event: 'render-process-gone', listener: (event: unknown, details: { reason: string; exitCode: number }) => void): void;
      focus?(): void;
      executeJavaScript(code: string): Promise<boolean>;
      setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void;
      setVisualZoomLevelLimits(minimumLevel: number, maximumLevel: number): Promise<void>;
      on(event: 'will-prevent-unload', listener: (event: { preventDefault(): void }) => void): void;
      on(event: 'will-navigate', listener: (event: { url: string; preventDefault(): void }) => void): void;
      on(event: string, listener: (...args: unknown[]) => void): void;
    };
    loadURL(url: string): Promise<void>;
    isDestroyed(): boolean;
    isVisible(): boolean;
    isMinimized(): boolean;
    isMaximized(): boolean;
    isFullScreen(): boolean;
    show(): void;
    hide(): void;
    focus(): void;
    moveTop?(): void;
    restore(): void;
    minimize(): void;
    maximize(): void;
    unmaximize(): void;
    close(): void;
    destroy(): void;
    setFullScreen(flag: boolean): void;
    setBackgroundColor(backgroundColor: string): void;
    setWindowButtonPosition?(position: { x: number; y: number }): void;
    setTitleBarOverlay(options: { color?: string; symbolColor?: string; height?: number }): void;
    on(event: 'close', listener: (event: { preventDefault(): void }) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
    once(event: string, listener: (...args: unknown[]) => void): this;
  }

  export const app: {
    readonly isPackaged: boolean;
    commandLine: { appendSwitch(name: string, value: string): void };
    getAppMetrics(): Array<{ type: string; memory: { workingSetSize: number } }>;
    setName(name: string): void;
    setAppUserModelId(id: string): void;
    getName(): string;
    getVersion(): string;
    getLocale(): string;
    getPath(name: 'home' | 'appData' | 'userData' | 'downloads' | 'logs'): string;
    setPath(name: string, path: string): void;
    isDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
    getApplicationInfoForProtocol(url: string): Promise<{ path: string }>;
    requestSingleInstanceLock(additionalData?: object): boolean;
    isReady(): boolean;
    whenReady(): Promise<void>;
    relaunch(): void;
    quit(): void;
    exit(exitCode?: number): void;
    hide(): void;
    focus?(options?: { steal?: boolean }): void;
    on(event: 'child-process-gone', listener: (event: unknown, details: { type: string; reason: string; exitCode: number }) => void): void;
    on(event: 'before-quit', listener: (event: { preventDefault(): void }) => void): void;
    on(event: 'open-file' | 'open-url', listener: (event: { preventDefault(): void }, path: string) => void): void;
    on(event: 'second-instance', listener: (event: unknown, argv: string[], cwd: string, data: unknown) => void): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
  };

  export interface MessageBoxOptions {
    title?: string;
    type: 'info'; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number;
  }
  export const dialog: {
    showMessageBox(options: MessageBoxOptions): Promise<{ response: number }>;
    showMessageBox(window: BrowserWindow, options: MessageBoxOptions): Promise<{ response: number }>;
    showSaveDialog(window: BrowserWindow, options: { defaultPath: string }): Promise<{ canceled: boolean; filePath?: string }>;
    showErrorBox(title: string, content: string): void;
    showOpenDialog(
      window: BrowserWindow,
      options: {
        title?: string;
        defaultPath?: string;
        properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory'>;
      },
    ): Promise<{ canceled: boolean; filePaths: string[] }>;
    showOpenDialog(options: {
      title?: string;
      defaultPath?: string;
      properties?: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory'>;
    }): Promise<{ canceled: boolean; filePaths: string[] }>;
  };

  export const ipcMain: {
    handle(
      channel: string,
      listener: (event: { sender: BrowserWindow['webContents']; senderFrame: { url: string } | null }, ...args: any[]) => unknown,
    ): void;
    on(
      channel: string,
      listener: (event: unknown, ...args: any[]) => void,
    ): void;
  };

  export const ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<any>;
    send(channel: string, ...args: unknown[]): void;
    on(channel: string, listener: (event: unknown, ...args: any[]) => void): void;
    removeListener(channel: string, listener: (event: unknown, ...args: any[]) => void): void;
  };

  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };

  export const autoUpdater: NodeJS.EventEmitter;

  export class Notification {
    static isSupported(): boolean;
    static handleActivation(callback: (details: { type: string; arguments: string }) => void): void;
    readonly id: string;
    title: string;
    body: string;
    toastXml: string;
    constructor(options: {
      title: string; body: string; silent: boolean; actions?: { type: 'button'; text: string }[];
    });
    once(event: 'click' | 'action' | 'show', listener: () => void): this;
    once(event: 'failed', listener: (event: unknown, error: string) => void): this;
    show(): void;
  }

  export const powerMonitor: {
    on(event: 'resume' | 'shutdown', listener: () => void): void;
    removeListener(event: 'resume', listener: () => void): void;
  };

  export const nativeTheme: {
    readonly shouldUseDarkColors: boolean;
    themeSource: 'system' | 'light' | 'dark';
  };

  export const shell: {
    openExternal(url: string): Promise<void>;
  };

  export const Menu: {
    buildFromTemplate(template: Array<Record<string, unknown>>): unknown;
    setApplicationMenu(menu: unknown): void;
  };

  export const session: {
    defaultSession: {
      resolveProxy(url: string): Promise<string>;
      fetch(url: string, init: RequestInit): Promise<Response>;
      setPermissionRequestHandler(
        handler: (webContents: unknown, permission: string, callback: (granted: boolean) => void) => void,
      ): void;
      setDisplayMediaRequestHandler(
        handler: (request: unknown, callback: (streams: { video?: unknown; audio?: unknown }) => void) => void,
      ): void;
    };
  };

  export const desktopCapturer: {
    getSources(options: { types: Array<'window' | 'screen'> }): Promise<Array<{ id: string; name: string }>>;
  };

  export const systemPreferences: {
    askForMediaAccess(mediaType: 'microphone' | 'camera'): Promise<boolean>;
    getMediaAccessStatus(mediaType: 'microphone' | 'camera' | 'screen'): string;
  };
}
