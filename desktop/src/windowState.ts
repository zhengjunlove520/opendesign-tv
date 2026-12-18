import { BRAND } from '../../shared/brand.ts';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle, Screen } from 'electron';

function valid(bounds: Rectangle) {
  return bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) &&
    Math.abs(bounds.x) < 1e6 && Math.abs(bounds.y) < 1e6 &&
    bounds.width > 0 && bounds.height > 0 && bounds.width < 1e6 && bounds.height < 1e6;
}

export function restoreWindow(file: string, screen: Screen) {
  let saved: (Rectangle & { maximized?: boolean }) | undefined;
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (valid(state)) saved = state;
  } catch {
    saved = undefined;
  }
  const area = (saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay()).workArea;
  // Headless Chromium and some display transitions report a placeholder work area.
  if (!valid(area) || area.width <= 1 || area.height <= 1) {
    return { maximized: false, bounds: { width: 1440, height: 920, minWidth: 960, minHeight: 620 } };
  }
  const minWidth = Math.min(960, area.width);
  const minHeight = Math.min(620, area.height);
  const width = Math.min(area.width, Math.max(minWidth, saved?.width ?? 1440));
  const height = Math.min(area.height, Math.max(minHeight, saved?.height ?? 920));
  return {
    maximized: saved?.maximized === true,
    bounds: {
      minWidth, minHeight, width, height,
      ...(saved && {
        x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
      }),
    },
  };
}

export function rememberWindow(file: string, win: BrowserWindow) {
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(timer);
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    const bounds = win.getNormalBounds();
    if (!valid(bounds)) return;
    try {
      writeFileSync(file + '.tmp', JSON.stringify({ ...bounds, maximized: win.isMaximized() }));
      renameSync(file + '.tmp', file);
    } catch {
      console.warn('Could not save window bounds');
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  win.on('move', schedule);
  win.on('resize', schedule);
  win.on('maximize', schedule);
  win.on('unmaximize', schedule);
  win.on('close', save);
  win.on('closed', () => clearTimeout(timer));
}

export function buildWindowOptions(
  preloadPath: string, platform: string, currentTheme: string, iconPath: string | undefined, partition?: string,
): BrowserWindowConstructorOptions {
  const backgroundColor = currentTheme === 'light' ? '#f7f7f8' : '#080808';
  const base: BrowserWindowConstructorOptions = {
    show: true,
    title: BRAND.displayName,
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor,
    webPreferences: {
      backgroundThrottling: true,
      preload: preloadPath,
      ...(partition ? { partition } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      v8CacheOptions: 'bypassHeatCheck',
    },
  };

  if (platform === 'darwin') {
    return {
      ...base,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 14 },
    };
  }

  if (platform === 'win32') {
    return {
      ...base,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: backgroundColor,
        symbolColor: currentTheme === 'light' ? '#111111' : '#f5f5f5',
        height: 40,
      },
    };
  }

  return base;
}
