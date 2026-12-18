import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { softwareRenderingMarker } from './diagnostics.ts';

import { nativeStrings, type NativeLocale } from './i18n.ts';
import graphicsText from './i18n/graphics.json' with { type: 'json' };

export function graphicsRecovery(logs: string, confirm: () => Promise<boolean>, now = Date.now) {
  let crashes: number[] = [];
  let offered = false;
  return async () => {
    if (offered) return;
    const time = now();
    crashes = crashes.filter(at => time - at < 60_000);
    crashes.push(time);
    if (crashes.length < 3) return;
    offered = true;
    if (await confirm()) {
      await writeFile(path.join(logs, softwareRenderingMarker), '', { flag: 'wx', mode: 0o600 });
    }
  };
}

export function createGraphicsPrompt(
  logs: string, ready: () => Promise<void>, stopping: () => boolean, locale: () => NativeLocale,
  showMessage: (options: {
    type: 'warning'; message: string; buttons: string[]; defaultId: number; cancelId: number;
  }) => Promise<{ response: number }>,
) {
  return graphicsRecovery(logs, async () => {
    await ready();
    if (stopping()) return false;
    const language = locale();
    const [message, disable] = graphicsText[language];
    const choice = await showMessage({
      type: 'warning', message, buttons: [nativeStrings[language].cancel, disable], defaultId: 0, cancelId: 0,
    });
    return choice.response === 1;
  });
}
