import type { BrowserWindow, ContextMenuParams, Menu, MenuItemConstructorOptions } from 'electron';
import type { nativeStrings, NativeLocale } from './i18n.ts';

export function showTextMenu(
  menu: typeof Menu, win: BrowserWindow, params: ContextMenuParams, t: (typeof nativeStrings)[NativeLocale],
) {
  const { isEditable, editFlags, misspelledWord, dictionarySuggestions } = params;
  const items: MenuItemConstructorOptions[] = [];
  if (isEditable) {
    if (misspelledWord && dictionarySuggestions.length) {
      for (const label of dictionarySuggestions) {
        items.push({ label, click: () => win.webContents.replaceMisspelling(label) });
      }
      items.push({ type: 'separator' });
    }
    items.push({ role: 'cut', label: t.cut, enabled: editFlags.canCut });
  }
  items.push({ role: 'copy', label: t.copy, enabled: editFlags.canCopy });
  if (isEditable) items.push(
    { role: 'paste', label: t.paste, enabled: editFlags.canPaste },
    { role: 'selectAll', label: t.selectAll, enabled: editFlags.canSelectAll },
  );
  menu.buildFromTemplate(items).popup({ window: win });
}
