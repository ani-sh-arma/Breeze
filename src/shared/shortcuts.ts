import { Prefs } from './types';

export interface ShortcutCommand {
  id: string;
  title: string;
  section: 'General' | 'Tabs' | 'View' | 'Navigation' | 'Tools' | 'Spaces';
  defaultCombo: string | null;
  description?: string;
}

/**
 * Zen Browser & developer-standard default shortcuts for Linux.
 * Every shortcut can be customized or cleared in Settings > Keyboard & Mouse > Shortcuts.
 */
export const SHORTCUT_COMMANDS: ShortcutCommand[] = [
  // General
  { id: 'file.openAddress', title: 'Focus Address Bar', section: 'General', defaultCombo: 'Ctrl+L' },
  { id: 'file.editAddressFloating', title: 'Edit Current URL (Floating Bar)', section: 'General', defaultCombo: 'Alt+E' },
  { id: 'tabs.search', title: 'Search Open Tabs / Command Bar', section: 'General', defaultCombo: 'Ctrl+K' },
  { id: 'app.settings', title: 'Settings', section: 'General', defaultCombo: 'Ctrl+,' },
  { id: 'app.passwords', title: 'Passwords', section: 'General', defaultCombo: 'Ctrl+Alt+L' },
  { id: 'file.newWindow', title: 'New Window', section: 'General', defaultCombo: 'Ctrl+N' },
  { id: 'file.newPrivateWindow', title: 'New Private Window', section: 'General', defaultCombo: 'Ctrl+Shift+N' },
  { id: 'file.closeWindow', title: 'Close Window', section: 'General', defaultCombo: 'Ctrl+Shift+W' },
  { id: 'file.print', title: 'Print Page', section: 'General', defaultCombo: 'Ctrl+P' },
  { id: 'file.savePage', title: 'Save Page As…', section: 'General', defaultCombo: 'Ctrl+S' },

  // Tabs
  { id: 'file.newTab', title: 'New Tab', section: 'Tabs', defaultCombo: 'Ctrl+T' },
  { id: 'file.newPrivateTab', title: 'New Private Tab', section: 'Tabs', defaultCombo: 'Ctrl+Alt+Shift+N' },
  { id: 'file.closeTab', title: 'Close Tab', section: 'Tabs', defaultCombo: 'Ctrl+W' },
  { id: 'file.reopen', title: 'Reopen Closed Tab', section: 'Tabs', defaultCombo: 'Ctrl+Shift+T' },
  { id: 'tabs.copyAddress', title: 'Copy Current Tab Link', section: 'Tabs', defaultCombo: 'Ctrl+Shift+C' },
  { id: 'edit.copyCleanLink', title: 'Copy Clean Link (No Trackers)', section: 'Tabs', defaultCombo: 'Ctrl+Alt+C' },
  { id: 'tabs.duplicate', title: 'Duplicate Tab', section: 'Tabs', defaultCombo: 'Ctrl+Alt+D' },
  { id: 'tabs.pin', title: 'Pin / Unpin Tab', section: 'Tabs', defaultCombo: 'Ctrl+Alt+P' },
  { id: 'tabs.mute', title: 'Mute / Unmute Tab', section: 'Tabs', defaultCombo: 'Ctrl+M' },
  { id: 'tabs.next', title: 'Next Tab', section: 'Tabs', defaultCombo: 'Ctrl+PageDown' },
  { id: 'tabs.previous', title: 'Previous Tab', section: 'Tabs', defaultCombo: 'Ctrl+PageUp' },
  { id: 'tabs.recentSwitcher', title: 'Switch to Next Tab', section: 'Tabs', defaultCombo: 'Ctrl+Tab' },
  { id: 'tabs.split', title: 'Split Current Page', section: 'Tabs', defaultCombo: 'Ctrl+Alt+N' },
  { id: 'tabs.separateSplit', title: 'Separate Split Tabs', section: 'Tabs', defaultCombo: null },

  // View
  { id: 'view.fold', title: 'Toggle Sidebar / Tab Bar', section: 'View', defaultCombo: 'Ctrl+B' },
  { id: 'view.sidebar', title: 'Switch Sidebar / Top Tab Strip', section: 'View', defaultCombo: 'Ctrl+Alt+S' },
  { id: 'view.floatingSidebar', title: 'Toggle Floating Auto-Hide Sidebar', section: 'View', defaultCombo: 'Ctrl+Shift+E' },
  { id: 'view.fullscreen', title: 'Toggle Full Screen', section: 'View', defaultCombo: 'F11' },
  { id: 'view.reader', title: 'Reading Mode', section: 'View', defaultCombo: 'Alt+R' },
  { id: 'view.dusk', title: 'Darken This Site (Dusk)', section: 'View', defaultCombo: 'Ctrl+Shift+D' },
  { id: 'view.float', title: 'Float Video (Picture-in-Picture)', section: 'View', defaultCombo: 'Ctrl+Shift+P' },
  { id: 'view.hide', title: 'Hide Elements (Zapper)', section: 'View', defaultCombo: 'Ctrl+Shift+H' },
  { id: 'view.unveil', title: 'Hidden on This Site', section: 'View', defaultCombo: 'Ctrl+Shift+U' },
  { id: 'view.zoomIn', title: 'Zoom In', section: 'View', defaultCombo: 'Ctrl+=' },
  { id: 'view.zoomOut', title: 'Zoom Out', section: 'View', defaultCombo: 'Ctrl+-' },
  { id: 'view.actualSize', title: 'Actual Size (100%)', section: 'View', defaultCombo: 'Ctrl+0' },

  // Navigation
  { id: 'tabs.back', title: 'Back', section: 'Navigation', defaultCombo: 'Alt+Left' },
  { id: 'tabs.forward', title: 'Forward', section: 'Navigation', defaultCombo: 'Alt+Right' },
  { id: 'view.reload', title: 'Reload Page', section: 'Navigation', defaultCombo: 'Ctrl+R' },
  { id: 'view.reloadOrigin', title: 'Hard Reload (Ignore Cache)', section: 'Navigation', defaultCombo: 'Ctrl+Shift+R' },

  // Tools
  { id: 'edit.find', title: 'Find on Page', section: 'Tools', defaultCombo: 'Ctrl+F' },
  { id: 'edit.findNext', title: 'Find Next Match', section: 'Tools', defaultCombo: 'F3' },
  { id: 'edit.findPrev', title: 'Find Previous Match', section: 'Tools', defaultCombo: 'Shift+F3' },
  { id: 'bookmarks.add', title: 'Bookmark This Page', section: 'Tools', defaultCombo: 'Ctrl+D' },
  { id: 'bookmarks.bar', title: 'Show / Hide Bookmarks Bar', section: 'Tools', defaultCombo: 'Ctrl+Shift+B' },
  { id: 'bookmarks.show', title: 'Bookmarks Manager', section: 'Tools', defaultCombo: 'Ctrl+Shift+O' },
  { id: 'history.show', title: 'History', section: 'Tools', defaultCombo: 'Ctrl+H' },
  { id: 'history.downloads', title: 'Downloads', section: 'Tools', defaultCombo: 'Ctrl+J' },
  { id: 'privacy.clearData', title: 'Clear Browsing Data', section: 'Tools', defaultCombo: 'Ctrl+Shift+Delete' },
  { id: 'view.source', title: 'View Page Source', section: 'Tools', defaultCombo: 'Ctrl+U' },
  { id: 'view.devtools', title: 'Developer Tools', section: 'Tools', defaultCombo: 'F12' },
  { id: 'view.devtoolsAlt', title: 'Developer Tools (Alt)', section: 'Tools', defaultCombo: 'Ctrl+Shift+I' },

  // Spaces
  { id: 'spaces.next', title: 'Next Space', section: 'Spaces', defaultCombo: 'Ctrl+Alt+Right' },
  { id: 'spaces.previous', title: 'Previous Space', section: 'Spaces', defaultCombo: 'Ctrl+Alt+Left' },
  { id: 'spaces.nextAlt', title: 'Next Space (Alt+S)', section: 'Spaces', defaultCombo: 'Alt+S' },
  { id: 'spaces.previousAlt', title: 'Previous Space (Alt+A)', section: 'Spaces', defaultCombo: 'Alt+A' },
];

export function effectiveCombo(id: string, prefs: Prefs): string | null {
  if (prefs.shortcuts && id in prefs.shortcuts) {
    return prefs.shortcuts[id];
  }
  return SHORTCUT_COMMANDS.find((c) => c.id === id)?.defaultCombo ?? null;
}

export interface KeyInputLike {
  key: string;
  code?: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

const KEY_ALIASES: Record<string, string> = {
  ' ': 'space',
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'up',
  arrowdown: 'down',
  '+': '=',
  plus: '=',
  minus: '-',
  _: '-',
  pagedown: 'pagedown',
  pageup: 'pageup',
  escape: 'escape',
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
};

export function normalizeKeyName(rawKey: string, code?: string): string {
  const lower = rawKey.toLowerCase();
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
  if (code) {
    if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
    if (code.startsWith('Key') && code.length === 4) return code.slice(3).toLowerCase();
  }
  return lower;
}

export function formatCombo(input: KeyInputLike): string | null {
  const k = normalizeKeyName(input.key, input.code);
  if (['control', 'shift', 'alt', 'meta', 'super'].includes(k)) return null;
  const parts: string[] = [];
  if (input.control) parts.push('Ctrl');
  if (input.alt) parts.push('Alt');
  if (input.shift) parts.push('Shift');
  if (input.meta) parts.push('Super');
  const displayKey =
    k.length === 1
      ? k.toUpperCase()
      : k === 'pagedown'
        ? 'PageDown'
        : k === 'pageup'
          ? 'PageUp'
          : k === 'left'
            ? 'Left'
            : k === 'right'
              ? 'Right'
              : k === 'up'
                ? 'Up'
                : k === 'down'
                  ? 'Down'
                  : k.startsWith('f') && /^\d+$/.test(k.slice(1))
                    ? k.toUpperCase()
                    : k.charAt(0).toUpperCase() + k.slice(1);
  parts.push(displayKey);
  return parts.join('+');
}

export function parseCombo(combo: string): { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; key: string } | null {
  const tokens = combo.split('+').map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) return null;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  const keyToken = tokens[tokens.length - 1];
  for (let i = 0; i < tokens.length - 1; i++) {
    const m = tokens[i];
    if (m === 'ctrl' || m === 'control') ctrl = true;
    else if (m === 'alt' || m === 'option') alt = true;
    else if (m === 'shift') shift = true;
    else if (m === 'super' || m === 'meta' || m === 'cmd') meta = true;
  }
  return { ctrl, alt, shift, meta, key: normalizeKeyName(keyToken) };
}

export function matchesCombo(input: KeyInputLike, combo: string | null): boolean {
  if (!combo) return false;
  const parsed = parseCombo(combo);
  if (!parsed) return false;
  const k = normalizeKeyName(input.key, input.code);
  if (k !== parsed.key) return false;
  // On most layouts Ctrl+= is reached as Ctrl+Shift+= (the "+" key). Treat
  // that implicit shift as equivalent to the plain "=" binding, but only when
  // the shortcut itself does not ask for Shift.
  const implicitPlusShift =
    !parsed.shift && parsed.key === '=' && input.shift && String(input.key) === '+';
  return (
    Boolean(input.control) === parsed.ctrl &&
    Boolean(input.alt) === parsed.alt &&
    (Boolean(input.shift) === parsed.shift || implicitPlusShift) &&
    Boolean(input.meta) === parsed.meta
  );
}
