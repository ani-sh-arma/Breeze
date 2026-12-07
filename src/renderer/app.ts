import type { ThemeDefinition } from '../shared/themes';
import type {
  BookmarkNode,
  BrowserStatePayload,
  InternalPageKind,
  Prefs,
  Suggestion,
  TabSnapshot,
} from '../shared/types';

interface ShortcutCommandInfo {
  id: string;
  title: string;
  section: string;
  defaultCombo: string | null;
  description?: string;
}

declare global {
  interface Window {
    searchUI: {
      getState(): Promise<BrowserStatePayload>;
      getShortcuts(): Promise<ShortcutCommandInfo[]>;
      getThemes(): Promise<ThemeDefinition[]>;
      onState(cb: (state: BrowserStatePayload) => void): () => void;
      onRefusal(cb: () => void): () => void;
      onTabSwitcher(cb: (open: boolean) => void): () => void;
      onOpenSiteCard(cb: () => void): () => void;
      onOpenUnveil(cb: () => void): () => void;
      onOpenDownloadsPopover(cb: () => void): () => void;
      onFocusBlankOmnibox(cb: () => void): () => void;
      onNewSpace(cb: () => void): () => void;
      onEditSpace(
        cb: (data: {
          id: string;
          name: string;
          colour: number;
          icon: string;
          sharesSignIns: boolean;
          isDefault: boolean;
        }) => void
      ): () => void;
      onRenameTab(cb: (data: { id: string; name: string }) => void): () => void;
      action(name: string, payload?: unknown): Promise<unknown>;
      suggest(typed: string): Promise<Suggestion[]>;
      setOverlayActive(
        active: boolean,
        focusOverlay?: boolean,
        region?: 'modal' | 'floating' | 'find' | 'password' | 'toast' | 'hiding'
      ): Promise<void>;
    };
  }
}

const APP_MODE: 'chrome' | 'overlay' =
  new URLSearchParams(window.location.search).get('mode') === 'overlay' ? 'overlay' : 'chrome';

const FIRST_SPACE_ID = '00000000-0000-0000-0000-000000000001';
const SPACE_COLORS = ['transparent', '#4285f5', '#33a873', '#f59e33', '#e65466', '#9e66e6'];
const GROUP_COLORS = ['#737373', '#4285f5', '#33a873', '#f59e33', '#e65466', '#9e66e6'];
const SIDEBAR_WIDTH_OPTIONS: Array<{ id: 'small' | 'medium' | 'large'; label: string; px: number }> = [
  { id: 'small', label: 'Small', px: 248 },
  { id: 'medium', label: 'Medium', px: 288 },
  { id: 'large', label: 'Large', px: 336 },
];

let state: BrowserStatePayload | null = null;
let shortcutCatalog: ShortcutCommandInfo[] = [];
let themeCatalog: ThemeDefinition[] = [];

// Overlay UI flags (relevant in APP_MODE === 'overlay')
let unveilOpen = false;
let downloadsPopoverOpen = false;
let newSpaceOpen = false;
let newSpaceName = '';
let newSpaceColour = 1;
let newSpaceIcon = 'briefcase';
let editSpaceOpen = false;
let editSpaceId = '';
let editSpaceName = '';
let editSpaceColour = 0;
let editSpaceIcon = 'user';
let editSpaceSharesSignIns = false;
let editSpaceIsDefault = false;
let renameTabId: string | null = null;
let renameTabValue = '';
let lastOverlayKey = '';

const SVG_ICONS = {
  back: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 3.5L6 8l4.5 4.5"/></svg>',
  forward: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3.5L10 8l-4.5 4.5"/></svg>',
  reload: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.55"/><path d="M13.2 2.8v2.7h-2.7"/></svg>',
  stop: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>',
  info: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.8"/><path d="M8 7.4v3.4"/><circle cx="8" cy="5.1" r="0.6" fill="currentColor" stroke="none"/></svg>',
  privateWin: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.2h11.6"/><path d="M3.8 8.2l1.1-3.8c.2-.6.7-.9 1.3-.9h3.6c.6 0 1.1.3 1.3.9l1.1 3.8"/><circle cx="5.4" cy="11.2" r="1.8"/><circle cx="10.6" cy="11.2" r="1.8"/><path d="M7.2 11h1.6"/></svg>',
  settings: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M13.4 8a5.4 5.4 0 0 0-.1-.9l1.3-1-.9-1.6-1.5.5a5.2 5.2 0 0 0-1.5-.9L10.4 2.5H8.6l-.3 1.6a5.2 5.2 0 0 0-1.5.9l-1.5-.5-.9 1.6 1.3 1a5.4 5.4 0 0 0 0 1.8l-1.3 1 .9 1.6 1.5-.5a5.2 5.2 0 0 0 1.5.9l.3 1.6h1.8l.3-1.6a5.2 5.2 0 0 0 1.5-.9l1.5.5.9-1.6-1.3-1c.1-.3.1-.6.1-.9z"/></svg>',
  search: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4L13.6 13.6"/></svg>',
  lock: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7" width="9" height="6.2" rx="1.6"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></svg>',
  copy: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>',
  plus: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>',
  pin: '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9.8 2.4l3.8 3.8-1.4 1.4-1.1-.4-2.5 2.5.4 1.7-1.2 1.2L5.5 10.4 2.7 13.2l-.9-.9 2.8-2.8-2.2-2.2 1.2-1.2 1.7.4 2.5-2.5-.4-1.1 1.4-1.5z"/></svg>',
  download: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.8v7.6M4.8 7.6L8 10.8l3.2-3.2M3.2 13.2h9.6"/></svg>',
};

const SPACE_ICON_CHOICES = ['home', 'briefcase', 'terminal', 'code', 'sparkles', 'book', 'music', 'globe', 'folder', 'heart'] as const;

const SPACE_ICON_SVG: Record<string, string> = {
  home: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7.4L8 2.6l5.5 4.8V13a1 1 0 0 1-1 1h-3v-3.8H6.5V14h-3a1 1 0 0 1-1-1V7.4z"/></svg>',
  briefcase: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="5" width="11.6" height="8.2" rx="1.6"/><path d="M5.6 5V3.6A1.2 1.2 0 0 1 6.8 2.4h2.4a1.2 1.2 0 0 1 1.2 1.2V5"/><path d="M2.2 8.5h11.6"/></svg>',
  terminal: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.8" width="12" height="10.4" rx="1.8"/><path d="M4.8 6.4L6.8 8l-2 1.6M8.2 9.8h2.8"/></svg>',
  code: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 4.4L2.2 8l3.4 3.6M10.4 4.4L13.8 8l-3.4 3.6M8.9 3.4l-1.8 9.2"/></svg>',
  sparkles: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 2l1 2.8 2.8 1-2.8 1-1 2.8-1-2.8-2.8-1 2.8-1 1-2.8z"/><path d="M3.5 9.8l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5z"/></svg>',
  book: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.4h4.3a1.6 1.6 0 0 1 1.2.6v9.2a1.4 1.4 0 0 0-1.2-.5H2.5V3.4z"/><path d="M13.5 3.4H9.2A1.6 1.6 0 0 0 8 4v9.2a1.4 1.4 0 0 1 1.2-.5h4.3V3.4z"/></svg>',
  music: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 12V4.2l6.6-1.4V10.6"/><circle cx="4.5" cy="12" r="1.7"/><circle cx="11.1" cy="10.6" r="1.7"/></svg>',
  globe: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><path d="M2.6 8h10.8M8 2.4a8.2 8.2 0 0 1 0 11.2M8 2.4a8.2 8.2 0 0 0 0 11.2"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 4.2a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.5h4.8a1.2 1.2 0 0 1 1.2 1.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2z"/></svg>',
  heart: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13.4s-5.2-3.2-5.2-6.8A3 3 0 0 1 8 4.6a3 3 0 0 1 5.2 2c0 3.6-5.2 6.8-5.2 6.8z"/></svg>',
};

function renderSpaceIcon(iconKey?: string): string {
  const key = iconKey ?? 'home';
  if (SPACE_ICON_SVG[key]) return SPACE_ICON_SVG[key];
  return `<span class="space-icon-char">${esc(key)}</span>`;
}
// Floating sidebar state tracking (overlay mode)
let wasFloatingOpen = false;
// Pointer-drag lock prevents onState DOM re-renders from interrupting tab drag reorder
let activeTabDrag = false;
let deferredState: BrowserStatePayload | null = null;

let omniboxText = '';
let omniboxKey = '';
let renderedStageKey = '';
let lastFocusedBlankTabId: string | null = null;
let modalSessionCounter = 0;
let suggestions: Suggestion[] = [];
let pickedSuggestion = -1;

// Settings UI state (chrome mode)
let settingsSection = 'overview';
let settingsQuery = '';
let recordingShortcutId: string | null = null;
let livePerf: {
  uptimeSec: number;
  totalWorkingSetMB: number;
  mainRssMB: number;
  totalCpuPercent: number;
  processCount: number;
  processes: Array<{ pid: number; type: string; cpuPercent: number; workingSetMB: number }>;
  eventLoop: { meanMs: number; p95Ms: number; maxMs: number };
  marksMs: Record<string, number>;
  tabs?: { total: number; awake: number; sleeping: number };
  reportPath: string;
} | null = null;
let lastBenchSuite: {
  durationMs: number;
  tabsCreated: number;
  avgTabOpenMs: number;
  tabSwitchMs: number;
  relayoutPassMs: number;
  switcherStepMs: number;
  beforeMemoryMB: number;
  afterMemoryMB: number;
  memoryDeltaMB: number;
  reportPath: string;
} | null = null;
let benchRunning = false;

const appEl = document.getElementById('app')!;
const chromeRoot = document.getElementById('chrome-root')!;
const overlayRoot = document.getElementById('overlay-root')!;

appEl.classList.add(APP_MODE === 'overlay' ? 'is-overlay' : 'is-chrome');

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function activeTab(s: BrowserStatePayload): TabSnapshot | null {
  return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
}

function currentSpace(s: BrowserStatePayload) {
  return s.spaces.find((sp) => sp.id === s.currentSpaceId) ?? s.spaces[0];
}

function activeHost(s: BrowserStatePayload): string {
  const t = activeTab(s);
  if (!t) return '';
  try {
    return new URL(t.url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isUrlBookmarked(nodes: BookmarkNode[], url: string): boolean {
  for (const n of nodes) {
    if (n.url === url) return true;
    if (n.children && isUrlBookmarked(n.children, url)) return true;
  }
  return false;
}

function flattenBookmarks(nodes: BookmarkNode[]): BookmarkNode[] {
  const out: BookmarkNode[] = [];
  for (const n of nodes) {
    if (n.url) out.push(n);
    if (n.children) out.push(...flattenBookmarks(n.children));
  }
  return out;
}

function applyThemeVariables(s: BrowserStatePayload): void {
  document.documentElement.classList.toggle('dark', s.effectiveDark);
  appEl.classList.toggle('reduce-motion', s.prefs.reduceAnimations);
  appEl.classList.toggle('fade-scrollbars', s.prefs.fadeScrollbars);
  appEl.classList.toggle('roomy', s.prefs.roomyTabs);
  appEl.classList.toggle('high-contrast', s.prefs.highContrastTabs);
  appEl.classList.toggle('dim-sleeping', s.prefs.dimSleepingTabs);
  const w = s.prefs.iconColumn ? 54 : s.prefs.columnWidth;
  document.documentElement.style.setProperty('--floating-w', `${w}px`);

  const tk = s.themeTokens;
  if (tk) {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--ground', tk.ground);
    rootStyle.setProperty('--ink', tk.ink);
    rootStyle.setProperty('--muted', tk.muted);
    rootStyle.setProperty('--faint', tk.faint);
    rootStyle.setProperty('--hairline', tk.hairline);
    rootStyle.setProperty('--wash', tk.wash);
    rootStyle.setProperty('--hover', tk.hover);
    rootStyle.setProperty('--tile', tk.tile);
    rootStyle.setProperty('--frame', tk.frame);
    rootStyle.setProperty('--sidebar-bg', tk.sidebarBg);
    rootStyle.setProperty('--url-bg', tk.urlBg);
    rootStyle.setProperty('--card-bg', tk.cardBg);
    rootStyle.setProperty('--card-border', tk.cardBorder);
    rootStyle.setProperty('--tab-active-bg', tk.tabActiveBg);
    rootStyle.setProperty('--stage-border', tk.stageBorder);
    rootStyle.setProperty('--stage-shadow', tk.stageShadow);
    rootStyle.setProperty('--float-shadow', tk.floatShadow);
    rootStyle.setProperty('--accent', tk.accent);
    rootStyle.setProperty('--accent-soft', tk.accentSoft);
    rootStyle.setProperty('--safe', tk.safe);
    rootStyle.setProperty('--unsafe', tk.unsafe);
    rootStyle.setProperty('--danger', tk.danger);
    rootStyle.setProperty('--shadow', tk.shadow);
    rootStyle.setProperty('--toast-bg', tk.toastBg);
    rootStyle.setProperty('--toast-border', tk.toastBorder);
    rootStyle.setProperty('--toast-shadow', tk.toastShadow);
    rootStyle.setProperty('--newtab-gradient', tk.newTabGradient);
  }

  const sp = currentSpace(s);
  const rawColor = SPACE_COLORS[sp?.colour ?? 0] ?? 'transparent';
  const showDiff = Boolean(
    s.prefs.spaceDifferentiator &&
      s.prefs.usesSpaces &&
      sp &&
      sp.id !== FIRST_SPACE_ID &&
      rawColor !== 'transparent'
  );
  document.documentElement.style.setProperty('--space-wash', showDiff ? `${rawColor}18` : 'transparent');
  document.documentElement.style.setProperty('--space-outline', showDiff ? rawColor : 'transparent');
  appEl.classList.toggle('has-space-outline', showDiff);
}

function formatKeyEventCombo(e: KeyboardEvent): string | null {
  const raw = e.key.toLowerCase();
  if (['control', 'shift', 'alt', 'meta', 'super'].includes(raw)) return null;
  let k = raw;
  if (raw === ' ') k = 'Space';
  else if (raw === 'arrowleft') k = 'Left';
  else if (raw === 'arrowright') k = 'Right';
  else if (raw === 'arrowup') k = 'Up';
  else if (raw === 'arrowdown') k = 'Down';
  else if (raw === '+' || raw === '=') k = '=';
  else if (raw === '_' || raw === '-') k = '-';
  else if (e.code?.startsWith('Key') && e.code.length === 4) k = e.code.slice(3).toUpperCase();
  else if (e.code?.startsWith('Digit') && e.code.length === 6) k = e.code.slice(5);
  else if (k.length === 1) k = k.toUpperCase();
  else if (k === 'pagedown') k = 'PageDown';
  else if (k === 'pageup') k = 'PageUp';
  else if (/^f\d+$/i.test(k)) k = k.toUpperCase();
  else k = k.charAt(0).toUpperCase() + k.slice(1);

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');
  parts.push(k);
  return parts.join('+');
}

function syncOverlayPresence(): void {
  if (APP_MODE !== 'overlay' || !state) return;
  const s = state;
  const hasToast = Boolean((s.toasts && s.toasts.length > 0) || s.toastMessage);
  const hasModal =
    (s.omniboxOpen && s.omniboxOverPage) ||
    s.siteCardOpen ||
    unveilOpen ||
    downloadsPopoverOpen ||
    newSpaceOpen ||
    editSpaceOpen ||
    Boolean(renameTabId) ||
    s.switcherOpen ||
    Boolean(s.peek) ||
    Boolean(s.pendingPasskeyPrompt) ||
    Boolean(s.pendingPermissionPrompt) ||
    Boolean(s.pendingExternalAppPrompt) ||
    Boolean(s.pendingHttpAuthPrompt) ||
    s.hidingMode;

  let nextKey = 'none';
  if (s.hidingMode) {
    nextKey = 'hiding';
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, false, 'hiding');
    }
  } else if (hasModal) {
    const focusOverlay = !s.peek;
    nextKey = `modal:${focusOverlay}`;
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, focusOverlay, 'modal');
    }
  } else if (s.floatingSidebarOpen) {
    nextKey = `floating:${hasToast ? 1 : 0}`;
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, false, 'floating');
    }
  } else if (s.find.active) {
    nextKey = `find:${hasToast ? 1 : 0}`;
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, true, 'find');
    }
  } else if (s.pendingPasswordSave || s.pendingPasswordFill) {
    nextKey = `password:${hasToast ? 1 : 0}`;
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, false, 'password');
    }
  } else if (hasToast) {
    nextKey = 'toast';
    if (nextKey !== lastOverlayKey) {
      lastOverlayKey = nextKey;
      void window.searchUI.setOverlayActive(true, false, 'toast');
    }
  } else {
    if (lastOverlayKey !== 'none') {
      lastOverlayKey = 'none';
      void window.searchUI.setOverlayActive(false);
    }
  }
}

function linuxWindowControlsHtml(s: BrowserStatePayload): string {
  if (!s.prefs.showWindowControls || s.prefs.useSystemTitlebar || s.isFullscreen) return '';
  return `
    <div class="linux-win-controls">
      <button class="win-btn min" data-action="window:minimize" title="Minimize" aria-label="Minimize">
        <svg viewBox="0 0 12 12"><line x1="2" y1="6.5" x2="10" y2="6.5"/></svg>
      </button>
      <button class="win-btn max" data-action="window:maximize" title="${s.isMaximized ? 'Restore' : 'Maximize'}" aria-label="Maximize">
        ${
          s.isMaximized
            ? '<svg viewBox="0 0 12 12"><rect x="2" y="4" width="6" height="6" rx="0.8"/><path d="M4 4V2.5h5.5V8H8"/></svg>'
            : '<svg viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/></svg>'
        }
      </button>
      <button class="win-btn close" data-action="window:close" title="Close" aria-label="Close">
        <svg viewBox="0 0 12 12"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>
      </button>
    </div>
  `;
}

function renderTabVisual(
  t: TabSnapshot,
  index: number,
  s: BrowserStatePayload,
  showTitle: boolean,
  allowTabNumber = true
): string {
  const badge = t.shy
    ? '<span class="tab-badge">Shy</span>'
    : t.audible
      ? '<span class="tab-badge">♪</span>'
      : t.muted
        ? '<span class="tab-badge">Muted</span>'
        : allowTabNumber && !t.pin && s.prefs.showTabNumbers && index < 9
          ? `<span class="tab-badge">${index + 1}</span>`
          : '';
  const letter = (t.name || t.title || t.url || 'B').replace(/^https?:\/\//, '').charAt(0).toUpperCase() || 'B';
  const icon =
    t.favicon && s.prefs.glyph === 'icons'
      ? `<img class="tab-fav" src="${esc(t.favicon)}" alt="" /><span class="tab-monogram" style="display:none">${esc(letter)}</span>`
      : `<span class="tab-monogram">${esc(letter)}</span>`;
  const rawTitle = t.name || t.title || 'New Tab';
  const text = s.prefs.showAddressOnActiveTab && t.id === s.activeTabId && t.url !== 'about:blank'
    ? t.url.replace(/^https?:\/\//, '')
    : rawTitle;
  const titleSpan = showTitle ? `<span class="tab-title">${esc(text)}</span>${badge}` : '';
  return `${icon}${titleSpan}`;
}

function renderNavCluster(s: BrowserStatePayload, cur: TabSnapshot | null): string {
  const pinnedExts = s.extensions.filter((e) => e.enabled && e.pinned);
  const activeDl = s.activeDownloads.some((d) => d.state === 'downloading');
  return `
    <div class="strip-section">
      <button class="nav-btn" data-action="tab:back" ${cur?.canGoBack ? '' : 'disabled'} title="Back">←</button>
      <button class="nav-btn" data-action="tab:forward" ${cur?.canGoForward ? '' : 'disabled'} title="Forward">→</button>
      <button class="nav-btn" data-action="${cur?.loading ? 'tab:stop' : 'tab:reload'}" title="${cur?.loading ? 'Stop' : 'Reload'}">${cur?.loading ? '×' : '↻'}</button>
      ${
        pinnedExts.length
          ? `<div class="ext-strip">${pinnedExts
              .map(
                (e) =>
                  `<button class="ext-pin-btn" data-ext-open="${esc(e.id)}" title="${esc(e.name)}">${e.iconDataUrl ? `<img src="${esc(e.iconDataUrl)}" />` : esc(e.name.charAt(0))}</button>`
              )
              .join('')}</div>`
          : ''
      }
      ${
        s.prefs.downloadsAlwaysButton || activeDl || s.activeDownloads.length > 0
          ? `<button class="nav-btn ${activeDl && s.prefs.animateDownloads ? 'dl-active-pulse' : ''}" id="btn-downloads-pop" title="Downloads">↓</button>`
          : ''
      }
    </div>
  `;
}

function formatSidebarUrlParts(cur: TabSnapshot | null): { domain: string; path: string; full: string } {
  if (!cur || !cur.url || cur.url === 'about:blank') {
    return { domain: '', path: '', full: '' };
  }
  if (cur.internalPage) {
    return { domain: cur.url, path: '', full: cur.url };
  }
  try {
    const u = new URL(cur.url);
    const domain = u.hostname.replace(/^www\./, '') + (u.port ? `:${u.port}` : '');
    const rest = (u.pathname === '/' ? '' : u.pathname) + u.search + u.hash;
    return { domain, path: rest, full: `${domain}${rest}` };
  } catch {
    return { domain: cur.url, path: '', full: cur.url };
  }
}

function renderSidebarContent(s: BrowserStatePayload, cur: TabSnapshot | null, isFloating: boolean): string {
  const indexById = new Map(s.tabs.map((t, i) => [t.id, i]));
  const essentials = s.tabs.filter((t) => t.pin && t.everywhere);
  const pins = s.tabs.filter((t) => t.pin && !t.everywhere);
  const regular = s.tabs.filter((t) => !t.pin);
  const groups = s.prefs.usesTabGroups ? s.tabGroups : [];
  const ungrouped = regular.filter((t) => !t.groupID || !groups.some((g) => g.id === t.groupID));
  const iconOnly = !isFloating && s.prefs.iconColumn;
  const urlParts = formatSidebarUrlParts(cur);
  const flatBm = flattenBookmarks(s.bookmarks).slice(0, 8);
  const activeSpace = currentSpace(s);
  const activeSpaceColor = SPACE_COLORS[activeSpace?.colour ?? 0] ?? 'transparent';
  const activeDl = s.activeDownloads.some((d) => d.state === 'downloading');

  const renderRow = (t: TabSnapshot, idx: number, inGroup = false, kind: 'pin' | 'regular' = 'regular') => `
    <div class="tab-row ${t.id === s.activeTabId ? 'active' : ''} ${t.shy ? 'shy' : ''} ${t.sleeping ? 'sleeping' : ''} ${inGroup ? 'in-group' : ''} ${kind === 'pin' ? 'pinned-row' : ''}" data-tab-id="${esc(t.id)}" data-list-kind="${kind}">
      ${renderTabVisual(t, idx, s, !iconOnly, false)}
      ${!iconOnly && kind === 'pin' ? `<span class="tab-pin-badge" title="Pinned Tab">${SVG_ICONS.pin}</span>` : ''}
      ${!iconOnly ? `<button class="tab-close" data-close-tab="${esc(t.id)}" title="Close Tab">×</button>` : ''}
    </div>
  `;

  const renderTile = (t: TabSnapshot, kind: 'essential' | 'pin') => {
    const letter = (t.pin || t.name || t.title || 'S').charAt(0).toUpperCase();
    return `
      <div class="zen-tile ${kind === 'essential' ? 'essential' : 'pin'} ${t.id === s.activeTabId ? 'active' : ''} ${t.sleeping ? 'sleeping' : ''}" data-tab-id="${esc(t.id)}" data-list-kind="${kind}" title="${esc(t.name || t.title || t.url)}">
        ${
          t.favicon && s.prefs.glyph === 'icons'
            ? `<img class="zen-tile-fav" src="${esc(t.favicon)}" alt="" /><span class="zen-tile-letter" style="display:none">${esc(letter)}</span>`
            : `<span class="zen-tile-letter">${esc(letter)}</span>`
        }
      </div>
    `;
  };

  const urlSecIcon =
    !urlParts.full
      ? `<span class="zen-url-icon muted">${SVG_ICONS.search}</span>`
      : cur?.security === 'https'
        ? `<span class="zen-url-icon safe">${SVG_ICONS.lock}</span>`
        : `<span class="security-dot ${cur?.security ?? 'internal'}"></span>`;

  return `
    <div class="side-head">
      <div class="side-head-left">
        ${!isFloating && s.prefs.sidePosition === 'left' ? linuxWindowControlsHtml(s) : ''}
        ${
          !iconOnly
            ? `<div class="side-nav-mini">
                <button class="nav-btn" data-action="tab:back" ${cur?.canGoBack ? '' : 'disabled'} title="Back (Alt+Left)">${SVG_ICONS.back}</button>
                <button class="nav-btn" data-action="tab:forward" ${cur?.canGoForward ? '' : 'disabled'} title="Forward (Alt+Right)">${SVG_ICONS.forward}</button>
                <button class="nav-btn" data-action="${cur?.loading ? 'tab:stop' : 'tab:reload'}" title="${cur?.loading ? 'Stop' : 'Reload (Ctrl+R)'}">${cur?.loading ? SVG_ICONS.stop : SVG_ICONS.reload}</button>
              </div>`
            : ''
        }
      </div>
      <div class="side-head-actions">
        ${s.isPrivate ? '<span class="private-badge">Private</span>' : ''}
        <button class="nav-btn ${s.siteCardOpen ? 'active' : ''}" data-action="view:siteCard" title="Site Controls">${SVG_ICONS.info}</button>
        ${!iconOnly ? `<button class="nav-btn" data-action="window:newPrivate" title="New Private Window (Ctrl+Shift+N)">${SVG_ICONS.privateWin}</button>` : ''}
        ${!iconOnly ? `<button class="nav-btn" data-action="tab:openUrl" data-url="breeze://settings" title="Settings (Ctrl+,)">${SVG_ICONS.settings}</button>` : ''}
        ${!isFloating && s.prefs.sidePosition === 'right' ? linuxWindowControlsHtml(s) : ''}
      </div>
    </div>
    ${
      !iconOnly
        ? `<div class="side-url-wrap">
            <button class="side-address-btn zen-url-bar" id="btn-open-omnibox" title="${esc(cur?.url && cur.url !== 'about:blank' ? `${cur.url} · Click or press Alt+E to edit` : 'Search or enter URL (Ctrl+L / Alt+E)')}">
              ${urlSecIcon}
              <span class="text ${urlParts.full ? '' : 'empty'}">${
                urlParts.full
                  ? `<span class="url-domain">${esc(urlParts.domain)}</span>${urlParts.path ? `<span class="url-path">${esc(urlParts.path)}</span>` : ''}`
                  : 'Search or enter URL'
              }</span>
              ${!urlParts.full ? '<span class="zen-url-kbd">Alt+E</span>' : ''}
            </button>
            ${
              urlParts.full
                ? `<button class="url-copy-btn" data-action="command:run" data-cmd="tabs.copyAddress" title="Copy URL (Ctrl+Shift+C)">${SVG_ICONS.copy}</button>`
                : ''
            }
          </div>`
        : ''
    }
    ${
      !iconOnly && s.prefs.bookmarksBar && s.prefs.bookmarksBarInSidebar && flatBm.length
        ? `<div class="sidebar-bm-strip">${flatBm
            .map(
              (b) =>
                `<button class="bm-chip" data-bm-url="${esc(b.url ?? '')}">${
                  s.prefs.bookmarksBarIconsOnly ? esc(b.title.charAt(0).toUpperCase()) : esc(b.title)
                }</button>`
            )
            .join('')}</div>`
        : ''
    }
    ${
      essentials.length
        ? `<div class="essentials-section">
            <div class="essentials-grid ${iconOnly ? 'compact' : ''}">
              ${essentials.map((t) => renderTile(t, 'essential')).join('')}
            </div>
          </div>`
        : ''
    }
    ${
      pins.length
        ? `<div class="pinned-section">
            ${
              iconOnly
                ? `<div class="pin-grid compact">${pins.map((t) => renderTile(t, 'pin')).join('')}</div>`
                : `<div class="pinned-rows">${pins.map((t) => renderRow(t, indexById.get(t.id) ?? 0, false, 'pin')).join('')}</div>`
            }
          </div>`
        : ''
    }
    ${essentials.length || pins.length ? '<div class="side-divider"></div>' : ''}
    <div class="tab-list">
      ${groups
        .map((g) => {
          const members = regular.filter((t) => t.groupID === g.id);
          if (!members.length) return '';
          const col = GROUP_COLORS[g.color % GROUP_COLORS.length] ?? '#737373';
          return `
            <div class="group-header" data-group-toggle="${esc(g.id)}">
              <span class="group-dot" style="background:${col}"></span>
              ${!iconOnly ? `<span>${g.collapsed ? '▸' : '▾'} ${esc(g.name)} (${members.length})</span>` : ''}
            </div>
            ${g.collapsed ? '' : members.map((m) => renderRow(m, indexById.get(m.id) ?? 0, true)).join('')}
          `;
        })
        .join('')}
      ${ungrouped.map((t) => renderRow(t, indexById.get(t.id) ?? 0, false)).join('')}
    </div>
    <button class="new-tab-row" data-action="tab:new" data-from-sidebar="1"><span class="new-tab-plus">${SVG_ICONS.plus}</span>${iconOnly ? '' : '<span>New Tab</span>'}</button>
    <div class="side-drag-spacer" data-dbl-max="1" title="Drag to move window (double-click to maximize)"></div>
    <div class="side-foot">
      ${
        s.prefs.usesSpaces || s.prefs.showsSpaceButtons || s.spaces.length > 1
          ? `<div class="space-dock">
              ${s.spaces
                .map((sp) => {
                  const col = SPACE_COLORS[sp.colour ?? 0] ?? 'transparent';
                  return `<button class="space-dot ${sp.id === s.currentSpaceId ? 'active' : ''}" data-space-id="${esc(sp.id)}" data-from-sidebar="1" title="${esc(sp.name)} (Alt+A / Alt+S)">${renderSpaceIcon(sp.icon)}${
                    col !== 'transparent' ? `<span class="space-dot-pip" style="background:${col}"></span>` : ''
                  }</button>`;
                })
                .join('')}
              <button class="space-dot space-add-btn" id="btn-new-space" title="New Space">${SVG_ICONS.plus}</button>
            </div>`
          : '<div></div>'
      }
      ${
        !iconOnly
          ? `<div class="side-foot-aux">
              ${
                s.extensions.some((e) => e.enabled && e.pinned)
                  ? `<div class="ext-strip">${s.extensions
                      .filter((e) => e.enabled && e.pinned)
                      .map(
                        (e) =>
                          `<button class="ext-pin-btn" data-ext-open="${esc(e.id)}" title="${esc(e.name)}">${e.iconDataUrl ? `<img src="${esc(e.iconDataUrl)}" />` : esc(e.name.charAt(0))}</button>`
                      )
                      .join('')}</div>`
                  : ''
              }
              ${
                s.prefs.downloadsAlwaysButton || activeDl || s.activeDownloads.length > 0
                  ? `<button class="nav-btn ${activeDl && s.prefs.animateDownloads ? 'dl-active-pulse' : ''}" id="btn-downloads-pop" title="Downloads">${SVG_ICONS.download}</button>`
                  : ''
              }
            </div>`
          : ''
      }
    </div>
    ${!isFloating ? '<div class="resize-handle" id="sidebar-resize"></div>' : ''}
  `;
}

function renderChrome(s: BrowserStatePayload): void {
  appEl.classList.toggle('is-private', s.isPrivate);
  const cur = activeTab(s);
  const p = s.prefs;
  const host = activeHost(s) || (cur?.url && cur.url !== 'about:blank' ? cur.url : '');
  const showFloatingFoldBar = (p.folded || p.sidebarAutoHide) && p.foldLoadingLine && Boolean(cur?.loading);
  const showStaticSidebar = p.sidebar && !p.folded && !p.sidebarAutoHide;
  const showTopStrip = !p.sidebar && !p.folded;
  const showTopAddressBand = p.sidebar && p.addressLine && p.addressPlace === 'top';
  const showTopBookmarksBar =
    p.bookmarksBar &&
    !(p.sidebar && p.bookmarksBarInSidebar) &&
    (!p.bookmarksBarNewTabOnly || cur?.url === 'about:blank');

  const topStripHtml = showTopStrip
    ? `
      <header class="top-strip ${p.compactStrip ? 'compact' : ''}">
        ${s.isPrivate ? '<span class="private-badge">Private</span>' : ''}
        ${p.navigationLeft ? renderNavCluster(s, cur) : ''}
        ${
          p.addressLine
            ? `<div class="pill-address" id="btn-open-omnibox" title="${esc(cur?.url ?? '')}">
                <span class="security-dot ${cur?.security ?? 'internal'}"></span>
                <span class="pill-address-host ${host ? '' : 'empty'}">${esc(host || 'Search or enter address')}</span>
              </div>`
            : ''
        }
        <div class="strip-tabs">
          ${s.tabs
            .map(
              (t, idx) => `
            <div class="tab-pill ${t.id === s.activeTabId ? 'active' : ''} ${t.pin ? 'pinned' : ''} ${t.shy ? 'shy' : ''} ${t.sleeping ? 'sleeping' : ''}" data-tab-id="${esc(t.id)}" data-list-kind="${t.pin ? 'pin' : 'regular'}" title="${esc(t.title)}">
              ${renderTabVisual(t, idx, s, !t.pin)}
              ${!t.pin ? `<button class="tab-close" data-close-tab="${esc(t.id)}">×</button>` : ''}
            </div>
          `
            )
            .join('')}
          <button class="nav-btn" data-action="tab:new" title="New Tab">+</button>
        </div>
        <div class="strip-drag-flex" data-dbl-max="1" title="Drag to move window (double-click to maximize)"></div>
        ${!p.navigationLeft ? renderNavCluster(s, cur) : ''}
        <button class="nav-btn" data-action="window:newPrivate" title="New Private Window (Ctrl+Shift+N)">🕶</button>
        <button class="nav-btn" data-action="view:siteCard" title="Site Controls">ⓘ</button>
        <button class="nav-btn" data-action="tab:openUrl" data-url="breeze://settings" title="Settings">⚙</button>
        ${linuxWindowControlsHtml(s)}
      </header>
    `
    : '';

  const topAddressBandHtml = showTopAddressBand
    ? `<div class="top-address-band">
        <div class="pill-address" id="btn-open-omnibox" style="max-width:560px;flex:1" title="${esc(cur?.url ?? '')}">
          <span class="security-dot ${cur?.security ?? 'internal'}"></span>
          <span class="pill-address-host ${host ? '' : 'empty'}">${esc(host || 'Search or enter address')}</span>
        </div>
        <div style="flex:1;-webkit-app-region:drag;height:100%"></div>
      </div>`
    : '';

  const flatBookmarks = flattenBookmarks(s.bookmarks);
  const topBarBookmarks = flatBookmarks.slice(0, 18);
  const bookmarksHtml = showTopBookmarksBar
    ? `<div class="bookmarks-bar">
        ${topBarBookmarks
          .map(
            (b) =>
              `<button class="bm-chip" data-bm-url="${esc(b.url ?? '')}">${
                p.bookmarksBarIconsOnly ? esc(b.title.charAt(0).toUpperCase()) : esc(b.title)
              }</button>`
          )
          .join('')}
        ${flatBookmarks.length > topBarBookmarks.length ? `<button class="bm-chip" data-action="tab:openUrl" data-url="breeze://bookmarks" title="View all ${flatBookmarks.length} bookmarks">+${flatBookmarks.length - topBarBookmarks.length} more…</button>` : ''}
        ${flatBookmarks.length === 0 ? '<span style="font-size:11.5px;color:var(--muted)">No bookmarks yet — press Ctrl+D to bookmark</span>' : ''}
      </div>`
    : '';

  const useCard = p.cardEdge && (!s.isFullscreen || p.keepCardInFullScreen) && (p.sidebar || s.isFullscreen);
  const activeSplit = p.splitView && cur ? s.splits.find((sp) => sp.tabs.includes(cur.id)) : undefined;
  const splitPanes = activeSplit && activeSplit.tabs.length > 1
    ? activeSplit.tabs
        .map((id) => s.tabs.find((t) => t.id === id))
        .filter((x): x is TabSnapshot => Boolean(x))
    : [];
  const showSplitBar = Boolean(activeSplit && splitPanes.length > 1 && p.splitControls);

  const chromeElExists = Boolean(chromeRoot.querySelector('.body-row'));
  const homeKey = cur?.url === 'about:blank'
    ? [
        p.homeTheme,
        p.homeColor,
        p.homeGradient.join(','),
        p.homeImagePath ?? '',
        String(p.homeTiles),
        s.tabs.map((t) => `${t.id}:${t.title}:${t.url}`).join('|'),
      ].join('~')
    : '';
  const splitKey = splitPanes.length > 1
    ? `${activeSplit!.id}:${activeSplit!.tabs.join(',')}:${activeSplit!.sizes.map((n) => n.toFixed(2)).join(',')}:${activeSplit!.focused}`
    : '';
  const desiredStageKey = cur
    ? cur.error
      ? `${cur.id}:error:${cur.error.code}:${cur.error.url}:${splitKey}`
      : cur.internalPage
        ? `${cur.id}:internal:${cur.internalPage.kind}:${cur.internalPage.detail ?? ''}:${splitKey}`
        : cur.url === 'about:blank'
          ? `${cur.id}:blank:${s.effectiveDark}:${homeKey}:${splitKey}`
          : `${cur.id}:web:${splitKey}`
    : 'none';

  const savedStage = chromeRoot.querySelector('#stage-slot');
  const isSettingsPage = cur?.internalPage?.kind === 'settings';
  if (isSettingsPage && cur?.internalPage?.detail && cur.internalPage.detail !== settingsSection) {
    const validSecs = ['overview', 'layout', 'address', 'tabs', 'appearance', 'spaces', 'privacy', 'general', 'shortcuts', 'extensions'];
    if (validSecs.includes(cur.internalPage.detail)) {
      settingsSection = cur.internalPage.detail;
    }
  }
  const prevSettingsScroll = isSettingsPage
    ? (savedStage?.querySelector('.settings-main') as HTMLElement | null)?.scrollTop ?? 0
    : (savedStage?.querySelector('.internal-page') as HTMLElement | null)?.scrollTop ?? 0;
  const activeEl = document.activeElement as HTMLInputElement | null;
  const activeInputId = activeEl?.id && ['settings-search', 'set-custom-engine', 'set-custom-suggest', 'ext-store-input'].includes(activeEl.id)
    ? activeEl.id
    : null;
  const activeInputVal = activeInputId && activeEl ? activeEl.value : '';
  const activeInputSelStart = activeInputId && activeEl ? (activeEl.selectionStart ?? activeInputVal.length) : 0;
  const activeInputSelEnd = activeInputId && activeEl ? (activeEl.selectionEnd ?? activeInputVal.length) : 0;

  // Internal pages are live views of app state (history, downloads, vault,
  // extensions). Re-render them on every state push instead of keeping a
  // stale DOM snapshot; only the single-pane new-tab page preserves its omnibox draft.
  const preserveStage = Boolean(
    !isSettingsPage &&
      splitPanes.length <= 1 &&
      chromeElExists &&
      savedStage &&
      renderedStageKey === desiredStageKey &&
      cur &&
      cur.url === 'about:blank'
  );

  const blankInpActive = preserveStage && document.activeElement?.id === 'omnibox-input';
  const blankInpEl = blankInpActive ? (document.activeElement as HTMLInputElement) : null;
  const blankSelStart = blankInpEl?.selectionStart ?? 0;
  const blankSelEnd = blankInpEl?.selectionEnd ?? 0;

  if (preserveStage && savedStage) savedStage.remove();

  const splitBarHtml = showSplitBar && activeSplit
    ? `<div class="split-bar">
        <div class="split-bar-panes">
          ${splitPanes
            .map((pt, idx) => {
              const isFocus = pt.id === cur?.id;
              return `
                <div class="split-pane-chip ${isFocus ? 'active' : ''}" data-split-focus="${esc(pt.id)}">
                  <span class="split-pane-title">${esc(pt.name || pt.title || 'New Tab')}</span>
                  ${idx > 0 ? `<button class="split-mini-btn" data-split-move="${esc(pt.id)}" data-delta="-1" title="Move Left">←</button>` : ''}
                  ${idx < splitPanes.length - 1 ? `<button class="split-mini-btn" data-split-move="${esc(pt.id)}" data-delta="1" title="Move Right">→</button>` : ''}
                  <button class="split-mini-btn" data-split-leave="${esc(pt.id)}" title="Remove from Split">↗</button>
                  <button class="split-mini-btn" data-close-tab="${esc(pt.id)}" title="Close Pane">×</button>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="split-bar-actions">
          ${
            splitPanes.length === 2
              ? `<button class="split-mini-btn" id="btn-split-even" title="Equal Widths (50/50)">50/50</button>
                 <button class="split-mini-btn" id="btn-split-widen-left" title="Widen Left Pane">◀|</button>
                 <button class="split-mini-btn" id="btn-split-widen-right" title="Widen Right Pane">|▶</button>`
              : ''
          }
          <button class="split-mini-btn" data-action="split:separate" title="Separate Split Tabs">Separate</button>
        </div>
      </div>`
    : '';

  chromeRoot.innerHTML = `
    ${showFloatingFoldBar ? '<div class="fold-loading-bar"></div>' : ''}
    ${topStripHtml}
    ${topAddressBandHtml}
    ${bookmarksHtml}
    <div class="body-row ${p.sidePosition === 'right' ? 'side-right' : ''}">
      ${
        showStaticSidebar
          ? `<aside class="sidebar ${p.iconColumn ? 'icon-column' : ''} ${p.sidePosition === 'right' ? 'right' : ''}" style="${p.iconColumn ? '' : `width:${p.columnWidth}px`}">${renderSidebarContent(s, cur, false)}</aside>`
          : ''
      }
      <div class="stage-column">
        ${splitBarHtml}
        <main id="stage-slot" class="stage-slot ${useCard ? 'card-stage' : ''}"></main>
      </div>
    </div>
  `;

  const newSlot = chromeRoot.querySelector('#stage-slot')!;
  if (preserveStage && savedStage) {
    newSlot.replaceWith(savedStage);
    (savedStage as HTMLElement).className = `stage-slot ${useCard ? 'card-stage' : ''}`;
    if (blankInpActive) {
      const inp = savedStage.querySelector('#omnibox-input') as HTMLInputElement | null;
      if (inp) {
        inp.focus();
        inp.setSelectionRange(blankSelStart, blankSelEnd);
      }
    }
  } else {
    renderedStageKey = desiredStageKey;
    renderStageInto(newSlot as HTMLElement, s, cur);
    if (isSettingsPage) {
      const sm = newSlot.querySelector('.settings-main') as HTMLElement | null;
      if (sm) sm.scrollTop = prevSettingsScroll;
    } else if (cur?.internalPage) {
      const ip = newSlot.querySelector('.internal-page') as HTMLElement | null;
      if (ip) ip.scrollTop = prevSettingsScroll;
    }
    if (activeInputId) {
      const restoredInp = newSlot.querySelector(`#${activeInputId}`) as HTMLInputElement | null;
      if (restoredInp) {
        if (activeInputId !== 'settings-search' && activeInputVal) restoredInp.value = activeInputVal;
        restoredInp.focus();
        try {
          restoredInp.setSelectionRange(activeInputSelStart, activeInputSelEnd);
        } catch {
          // ignore
        }
      }
    }
  }

  wireChromeHandlers(s);
}

function renderBlankOrInternalPane(slot: HTMLElement, s: BrowserStatePayload, tab: TabSnapshot): void {
  if (tab.error) {
    const err = tab.error;
    slot.innerHTML = `
      <div class="internal-page">
        <div class="internal-inner" style="max-width:560px;padding-top:64px">
          <h1 class="internal-h1">${err.isCertError ? 'Your connection is not private' : 'This site can’t be reached'}</h1>
          <p class="internal-sub" style="word-break:break-all">${esc(err.url)}</p>
          <div class="set-group" style="margin-bottom:16px">
            <div class="set-row">
              <div>
                <div class="set-label">${err.isCertError ? 'Certificate validation failed' : 'Network or DNS error'}</div>
                <div class="set-desc">${esc(err.desc)} (code ${err.code})</div>
              </div>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${tab.canGoBack ? '<button class="btn" id="err-back">Go Back</button>' : ''}
            <button class="btn primary" id="err-retry">Try Again</button>
            ${err.isCertError ? '<button class="btn danger" id="err-proceed-cert">Proceed Anyway (Unsafe)</button>' : ''}
          </div>
        </div>
      </div>
    `;
    slot.querySelector('#err-back')?.addEventListener('click', () => void window.searchUI.action('tab:back'));
    slot.querySelector('#err-retry')?.addEventListener('click', () => void window.searchUI.action('error:retry'));
    slot.querySelector('#err-proceed-cert')?.addEventListener('click', () => void window.searchUI.action('error:proceedCert'));
    return;
  }
  if (tab.internalPage) {
    renderInternalPage(slot, s, tab.internalPage.kind);
    return;
  }
  if (tab.url === 'about:blank') {
    let bgStyle = '';
    if (s.prefs.homeTheme === 'solid') bgStyle = `background:${esc(s.prefs.homeColor)};`;
    else if (s.prefs.homeTheme === 'gradient')
      bgStyle = `background:linear-gradient(135deg, ${esc(s.prefs.homeGradient[0])}, ${esc(s.prefs.homeGradient[1])});`;
    else if (s.prefs.homeTheme === 'custom' && s.prefs.homeImagePath) {
      const normalizedImg = s.prefs.homeImagePath.startsWith('file://')
        ? s.prefs.homeImagePath
        : `file://${s.prefs.homeImagePath}`;
      bgStyle = `background:url("${esc(encodeURI(normalizedImg))}") center/cover no-repeat;`;
    }

    const tileSeen = new Set<string>();
    const homeTilesList: Array<{ title: string; url: string; letter: string }> = [];
    if (s.prefs.homeTiles) {
      for (const t of s.tabs) {
        if (!t.url || t.url === 'about:blank' || tileSeen.has(t.url)) continue;
        if (t.pin) {
          tileSeen.add(t.url);
          homeTilesList.push({
            title: t.name || t.title,
            url: t.url,
            letter: (t.pin || t.title || 'S').charAt(0).toUpperCase(),
          });
        }
      }
      const topHistory = [...s.history].sort((a, b) => b.count - a.count || b.last - a.last);
      for (const h of topHistory) {
        if (homeTilesList.length >= 8) break;
        if (!h.url || tileSeen.has(h.url)) continue;
        tileSeen.add(h.url);
        homeTilesList.push({
          title: h.title || h.key,
          url: h.url,
          letter: (h.title || h.key || 'S').charAt(0).toUpperCase(),
        });
      }
    }
    const curKey = `blank:${tab.id}`;
    if (omniboxKey !== curKey) {
      omniboxKey = curKey;
      omniboxText = '';
    }
    slot.innerHTML = `
      <div class="blank-stage" style="${bgStyle}">
        <div class="blank-brand">
          <img class="blank-logo" src="../assets/breeze-icon.svg" alt="Breeze" />
          <div class="blank-title">${esc(currentSpace(s)?.name && currentSpace(s)?.name !== 'Personal' ? currentSpace(s).name : 'Breeze')}</div>
        </div>
        <div class="blank-omnibox">
          <div class="omnibox-shell">
            <span class="zen-url-icon muted">${SVG_ICONS.search}</span>
            <input id="omnibox-input" class="omnibox-input" type="text" placeholder="Search the web or enter address…" value="${esc(omniboxText)}" />
          </div>
          <div id="suggest-box" class="suggest-list" style="display:none"></div>
        </div>
        ${
          homeTilesList.length
            ? `<div class="home-tiles">${homeTilesList
                .slice(0, 8)
                .map(
                  (t) => `
                <div class="home-tile" data-open-url="${esc(t.url)}">
                  <div class="home-tile-letter">${esc(t.letter)}</div>
                  <div class="home-tile-title">${esc(t.title)}</div>
                </div>
              `
                )
                .join('')}</div>`
            : ''
        }
        ${
          s.prefs.showUpdateNotice
            ? `<div style="margin-top:18px;display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)">
                 <button class="btn" id="btn-open-release-notes">Breeze v${esc(s.platformInfo.appVersion)} — What’s New</button>
                 <button class="btn" id="btn-dismiss-update-notice" title="Hide Release Notes Banner">×</button>
               </div>`
            : ''
        }
      </div>
    `;
    wireOmniboxInputs(slot);
    slot.querySelector('#btn-open-release-notes')?.addEventListener('click', () => {
      void window.searchUI.action('tab:openUrl', { url: 'breeze://release-notes', inActiveTab: true });
    });
    slot.querySelector('#btn-dismiss-update-notice')?.addEventListener('click', () => {
      void window.searchUI.action('prefs:update', { showUpdateNotice: false });
    });
    if (APP_MODE === 'chrome' && lastFocusedBlankTabId !== tab.id) {
      lastFocusedBlankTabId = tab.id;
      requestAnimationFrame(() => {
        const inp = slot.querySelector('#omnibox-input') as HTMLInputElement | null;
        if (inp) {
          inp.focus();
          if (inp.value) inp.select();
        }
      });
    }
    slot.querySelectorAll('[data-open-url]').forEach((el) =>
      el.addEventListener('click', () => {
        const url = (el as HTMLElement).dataset.openUrl;
        if (url) void window.searchUI.action('tab:openUrl', { url, inActiveTab: true });
      })
    );
  } else {
    slot.innerHTML = '';
  }
}

function renderStageInto(slot: HTMLElement, s: BrowserStatePayload, cur: TabSnapshot | null): void {
  if (!cur) {
    slot.innerHTML = `<div class="blank-stage"><div class="blank-brand"><img class="blank-logo" src="../assets/breeze-icon.svg" alt="Breeze" /><div class="blank-title">Breeze</div></div></div>`;
    return;
  }
  const activeSplit = s.prefs.splitView ? s.splits.find((sp) => sp.tabs.includes(cur.id)) : undefined;
  const splitPanes = activeSplit && activeSplit.tabs.length > 1
    ? activeSplit.tabs
        .map((id) => s.tabs.find((t) => t.id === id))
        .filter((x): x is TabSnapshot => Boolean(x))
    : [];

  if (splitPanes.length > 1 && activeSplit) {
    const hasChromePane = splitPanes.some((t) => Boolean(t.internalPage) || Boolean(t.error) || t.url === 'about:blank');
    if (!hasChromePane) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `<div class="split-stage-panes">${splitPanes
      .map(
        (t, idx) =>
          `<div class="split-pane-slot" data-split-slot="${esc(t.id)}" style="flex:${activeSplit.sizes[idx] ?? 1 / splitPanes.length} 1 0%"></div>`
      )
      .join('')}</div>`;
    splitPanes.forEach((t) => {
      if (t.internalPage || t.error || t.url === 'about:blank') {
        const paneEl = slot.querySelector(`[data-split-slot="${t.id}"]`) as HTMLElement | null;
        if (paneEl) {
          paneEl.addEventListener('mousedown', () => {
            if (s.activeTabId !== t.id) void window.searchUI.action('tab:select', { id: t.id });
          });
          renderBlankOrInternalPane(paneEl, s, t);
        }
      }
    });
    return;
  }

  renderBlankOrInternalPane(slot, s, cur);
}

interface SettingItemMeta {
  disabled?: boolean;
  reason?: string;
  keywords?: string;
}

function toggleHtml(key: keyof Prefs, label: string, desc: string, val: boolean, meta?: SettingItemMeta): string {
  const hay = `${label} ${desc} ${meta?.keywords ?? ''} ${key}`.toLowerCase();
  return `<div class="set-row ${meta?.disabled ? 'disabled' : ''}" data-search-hay="${esc(hay)}"><div><div class="set-label">${esc(label)}</div>${desc ? `<div class="set-desc">${esc(desc)}</div>` : ''}${meta?.disabled && meta.reason ? `<div class="set-reason">${esc(meta.reason)}</div>` : ''}</div><input class="toggle" type="checkbox" data-pref-bool="${key}" ${val ? 'checked' : ''} ${meta?.disabled ? 'disabled' : ''} /></div>`;
}

function selectHtml(
  key: keyof Prefs,
  label: string,
  desc: string,
  val: string | number,
  options: Array<[string | number, string]>,
  isNumber = false,
  meta?: SettingItemMeta
): string {
  const hay = `${label} ${desc} ${meta?.keywords ?? ''} ${key}`.toLowerCase();
  return `<div class="set-row ${meta?.disabled ? 'disabled' : ''}" data-search-hay="${esc(hay)}"><div><div class="set-label">${esc(label)}</div>${desc ? `<div class="set-desc">${esc(desc)}</div>` : ''}${meta?.disabled && meta.reason ? `<div class="set-reason">${esc(meta.reason)}</div>` : ''}</div><select class="select-input" data-pref-select="${key}" data-num="${isNumber ? '1' : '0'}" ${meta?.disabled ? 'disabled' : ''}>${options
    .map(([v, t]) => `<option value="${esc(String(v))}" ${String(val) === String(v) ? 'selected' : ''}>${esc(t)}</option>`)
    .join('')}</select></div>`;
}

function customRowHtml(
  label: string,
  desc: string,
  controlHtml: string,
  meta?: SettingItemMeta
): string {
  const hay = `${label} ${desc} ${meta?.keywords ?? ''}`.toLowerCase();
  return `<div class="set-row ${meta?.disabled ? 'disabled' : ''}" data-search-hay="${esc(hay)}"><div><div class="set-label">${esc(label)}</div>${desc ? `<div class="set-desc">${esc(desc)}</div>` : ''}${meta?.disabled && meta.reason ? `<div class="set-reason">${esc(meta.reason)}</div>` : ''}</div>${controlHtml}</div>`;
}

function filterGroup(title: string, rows: string[], q: string): string {
  const filtered = q ? rows.filter((r) => r.toLowerCase().includes(q)) : rows;
  if (!filtered.length) return '';
  return `<div class="section-title">${esc(title)}</div><div class="set-group">${filtered.join('')}</div>`;
}

function effectiveShortcutDisplay(cmd: ShortcutCommandInfo, p: Prefs): string | null {
  if (p.shortcuts && cmd.id in p.shortcuts) return p.shortcuts[cmd.id];
  return cmd.defaultCombo;
}

function renderInternalPage(slot: HTMLElement, s: BrowserStatePayload, kind: InternalPageKind): void {
  if (kind === 'settings') {
    const p = s.prefs;
    const sections = [
      { id: 'overview', label: 'Overview & Perf' },
      { id: 'layout', label: 'Layout & Window' },
      { id: 'address', label: 'Address & Search' },
      { id: 'tabs', label: 'Tabs, Groups & Splits' },
      { id: 'appearance', label: 'Appearance & Themes' },
      { id: 'spaces', label: 'Spaces & Bookmarks' },
      { id: 'privacy', label: 'Privacy & Passwords' },
      { id: 'general', label: 'General & Downloads' },
      { id: 'shortcuts', label: 'Keyboard & Mouse' },
      { id: 'extensions', label: 'Extensions & Dev' },
    ];

    const q = settingsQuery.trim().toLowerCase();
    const showAll = q.length > 0;
    const matchText = (t: string) => !q || t.toLowerCase().includes(q);
    const activeSec = (id: string) => showAll || settingsSection === id;

    if (!livePerf && activeSec('overview')) {
      void window.searchUI.action('perf:metrics').then((m) => {
        if (m && typeof m === 'object') {
          livePerf = m as typeof livePerf;
          if (state && activeTab(state)?.internalPage?.kind === 'settings') {
            renderInternalPage(slot, state, 'settings');
          }
        }
      });
    }

    let mainBody = '';

    if (activeSec('overview')) {
      const overviewRows = [
        customRowHtml(
          'Version & Runtime',
          `Breeze ${s.platformInfo.appVersion} · Chromium ${s.platformInfo.chromiumVersion} · Electron ${s.platformInfo.electronVersion} · ${s.platformInfo.distro}`,
          '<button class="btn" data-open-internal="breeze://release-notes">Release Notes</button>',
          { keywords: 'version build runtime linux breeze' }
        ),
        customRowHtml(
          'Diagnostic & Crash Log (/tmp)',
          `${s.logFilePath} — captures runtime events, window bounds, errors, exceptions & crashes`,
          '<div style="display:flex;gap:8px"><button class="btn" data-action="log:copyPath">Copy Path</button><button class="btn" data-action="log:open">Open Log</button></div>',
          { keywords: 'log tmp debug crash exception error file' }
        ),
        customRowHtml(
          'Vault & Passkeys Keyring Status',
          s.platformInfo.safeStorageAvailable ? 'OS Keyring (libsecret) encryption active' : 'Keyring unavailable on headless session',
          '<button class="btn" data-open-internal="breeze://passwords">Manage Vault & Passkeys</button>',
          { keywords: 'keyring security vault passkey' }
        ),
      ];
      mainBody += filterGroup('Breeze for Linux', overviewRows, q);

      if (!q || 'performance benchmark resource cpu memory ram lag jank fps'.includes(q) || q.includes('perf') || q.includes('bench') || q.includes('ram') || q.includes('cpu')) {
        const m = livePerf;
        mainBody += `
          <div class="section-title">Resource Utilisation & Benchmark</div>
          <div class="set-group">
            ${
              m
                ? `<div class="perf-grid">
                    <div class="perf-stat"><div class="perf-stat-val">${m.totalWorkingSetMB} MB</div><div class="perf-stat-lbl">Total RAM (${m.processCount} procs)</div></div>
                    <div class="perf-stat"><div class="perf-stat-val">${m.totalCpuPercent}%</div><div class="perf-stat-lbl">Total CPU Sample</div></div>
                    <div class="perf-stat"><div class="perf-stat-val">${m.eventLoop.p95Ms} ms</div><div class="perf-stat-lbl">Event Loop p95 (max ${m.eventLoop.maxMs} ms)</div></div>
                    <div class="perf-stat"><div class="perf-stat-val">${m.tabs?.awake ?? 0} / ${m.tabs?.total ?? s.tabs.length}</div><div class="perf-stat-lbl">Awake / Total Tabs (${m.tabs?.sleeping ?? 0} sleeping)</div></div>
                  </div>`
                : '<div class="set-row"><span class="set-desc">Collecting process telemetry…</span></div>'
            }
            <div class="set-row">
              <div>
                <div class="set-label">Live Resource Probe & Tab Benchmark</div>
                <div class="set-desc">Measures tab open latency, tab switch speed, UI relayout cost, switcher cadence & memory scaling (${esc(lastBenchSuite?.reportPath ?? m?.reportPath ?? '/tmp/breeze-perf-report.json')})</div>
              </div>
              <div style="display:flex;gap:8px;flex-shrink:0">
                <button class="btn" id="btn-perf-refresh">Refresh</button>
                <button class="btn primary" id="btn-perf-bench" ${benchRunning ? 'disabled' : ''}>${benchRunning ? 'Running…' : 'Run Benchmark'}</button>
              </div>
            </div>
            ${
              lastBenchSuite
                ? `<div class="set-row"><div><div class="set-label">Last Benchmark (${lastBenchSuite.tabsCreated} tabs · ${lastBenchSuite.durationMs} ms)</div><div class="set-desc">Avg tab open: ${lastBenchSuite.avgTabOpenMs} ms · Tab switch: ${lastBenchSuite.tabSwitchMs} ms · Relayout pass: ${lastBenchSuite.relayoutPassMs} ms · Switcher: ${lastBenchSuite.switcherStepMs} ms · RAM delta: ${lastBenchSuite.memoryDeltaMB >= 0 ? '+' : ''}${lastBenchSuite.memoryDeltaMB} MB</div></div></div>`
                : ''
            }
          </div>
        `;
      }
    }

    if (activeSec('layout')) {
      const noSidebar = !p.sidebar;
      const isFloating = p.sidebar && p.sidebarAutoHide;
      const isIconCol = p.sidebar && p.iconColumn && !p.sidebarAutoHide;

      mainBody += filterGroup(
        'Tab Bar & Sidebar Mode',
        [
          selectHtml('sidebar', 'Tab Bar Layout', 'Vertical sidebar or horizontal top strip (Ctrl+Alt+S)', String(p.sidebar), [
            ['true', 'Vertical Sidebar'],
            ['false', 'Horizontal Top Strip'],
          ], false, { keywords: 'vertical horizontal top strip layout' }),
          selectHtml('sidePosition', 'Sidebar Side', 'Which edge of the window hosts the sidebar', p.sidePosition, [
            ['left', 'Left edge'],
            ['right', 'Right edge'],
          ], false, {
            disabled: noSidebar,
            reason: 'Requires Vertical Sidebar layout',
            keywords: 'left right position edge',
          }),
          toggleHtml(
            'sidebarAutoHide',
            'Floating Auto-Hide Sidebar',
            'Hides sidebar until pointer touches left/right edge; stays open while mouse is over sidebar (Ctrl+Shift+E)',
            p.sidebarAutoHide,
            {
              disabled: noSidebar || isIconCol,
              reason: noSidebar ? 'Requires Vertical Sidebar layout' : 'Mutually exclusive with Compact Icon-Only Sidebar',
              keywords: 'floating hover autohide drawer edge',
            }
          ),
          customRowHtml(
            'Sidebar Width',
            'Choose between Small (248px), Medium (288px, default), or Large (336px) for static & floating sidebars',
            `<div class="seg-group" role="group" aria-label="Sidebar Width">${SIDEBAR_WIDTH_OPTIONS.map(
              (opt) =>
                `<button class="seg-btn ${p.sidebarWidth === opt.id ? 'selected' : ''}" data-pref-sidebar-width="${opt.id}" ${
                  noSidebar || isIconCol ? 'disabled' : ''
                } title="${opt.label} (${opt.px}px)">${opt.label} (${opt.px}px)</button>`
            ).join('')}</div>`,
            {
              disabled: noSidebar || isIconCol,
              reason: noSidebar ? 'Requires Vertical Sidebar layout' : 'Compact Icon-Only Sidebar uses fixed icon width',
              keywords: 'sidebar width small medium large narrow wide size columnWidth',
            }
          ),
          selectHtml(
            'sidebarFloatingAnimate',
            'Floating Sidebar Transition',
            'Slide smoothly from edge or snap open instantaneously like developers prefer',
            String(p.sidebarFloatingAnimate),
            [
              ['true', 'Slide smoothly (Animated)'],
              ['false', 'Snap instantly (Developer fast)'],
            ],
            false,
            {
              disabled: !isFloating,
              reason: 'Enable Floating Auto-Hide Sidebar first',
              keywords: 'floating animation snap instant speed transition',
            }
          ),
          toggleHtml(
            'iconColumn',
            'Compact Icon-Only Sidebar',
            'Collapse vertical sidebar down to website icons only',
            p.iconColumn,
            {
              disabled: noSidebar || isFloating,
              reason: noSidebar ? 'Requires Vertical Sidebar layout' : 'Cannot combine with Floating Auto-Hide Sidebar',
              keywords: 'compact icon column narrow slim',
            }
          ),
          toggleHtml('folded', 'Fold Sidebar / Tab Bar Hidden', 'Hide bar completely until toggled via Ctrl+B shortcut', p.folded, {
            disabled: isFloating,
            reason: 'Managed automatically while Floating Auto-Hide is active',
            keywords: 'hide fold toggle collapse',
          }),
          toggleHtml('foldMakesIcons', 'Ctrl+B Switches to Icon Column', 'Toggle between full sidebar and icon-only instead of hiding', p.foldMakesIcons, {
            disabled: noSidebar || isFloating,
            reason: noSidebar ? 'Requires Vertical Sidebar layout' : 'Disabled while Floating Auto-Hide is active',
          }),
          toggleHtml('foldLoadingLine', 'Show Top Loading Line When Bar Is Hidden', 'Subtle progress bar at top edge while loading in hidden/floating mode', p.foldLoadingLine, {
            disabled: !p.folded && !p.sidebarAutoHide,
            reason: 'Visible only when bar is folded or floating',
          }),
        ],
        q
      );

      mainBody += filterGroup(
        'Top Strip & Window Frame',
        [
          toggleHtml('compactStrip', 'Compact Horizontal Strip Height', 'Slender 36px top bar instead of 52px', p.compactStrip, {
            disabled: p.sidebar,
            reason: 'Applies only in Horizontal Top Strip layout',
            keywords: 'compact strip height top bar',
          }),
          toggleHtml('navigationLeft', 'Back / Forward Buttons on Left', 'Place navigation arrows at the left edge of top strip', p.navigationLeft, {
            disabled: p.sidebar,
            reason: 'Applies only in Horizontal Top Strip layout',
          }),
          toggleHtml('showWindowControls', 'Show Linux Window Controls', 'Minimize, Maximize, and Close buttons inside Breeze chrome', p.showWindowControls, {
            disabled: p.useSystemTitlebar,
            reason: 'System OS Titlebar already provides native buttons',
            keywords: 'minimize maximize close traffic lights linux buttons',
          }),
          toggleHtml('useSystemTitlebar', 'Use System OS Titlebar (Restart Required)', 'Use desktop GNOME/KDE native window border instead of frameless drag bar', p.useSystemTitlebar, {
            keywords: 'titlebar native decorations frame border',
          }),
          toggleHtml('cardEdge', 'Rounded Page Card Edge', 'Frame web pages in a subtle inset rounded card', p.cardEdge, {
            keywords: 'card inset rounded border',
          }),
          toggleHtml('keepCardInFullScreen', 'Keep Card Inset in Full Screen', '', p.keepCardInFullScreen, {
            disabled: !p.cardEdge,
            reason: 'Requires Rounded Page Card Edge',
          }),
          toggleHtml('fadeScrollbars', 'Minimal / Faded Scrollbars', 'Apply sleek thin scrollbars to chrome and pages', p.fadeScrollbars, {
            keywords: 'scrollbar minimal fade',
          }),
        ],
        q
      );
    }

    if (activeSec('address')) {
      mainBody += filterGroup(
        'Address Bar & Command Palette',
        [
          toggleHtml('addressLine', 'Show Address Pill in Chrome', 'Show clickable URL bar directly inside sidebar or top strip', p.addressLine, {
            keywords: 'url bar omnibox address line',
          }),
          selectHtml('addressPlace', 'Address Pill Location (Sidebar Mode)', '', p.addressPlace, [
            ['sidebar', 'Inside Sidebar'],
            ['top', 'Above Page'],
          ], false, {
            disabled: !p.sidebar || !p.addressLine,
            reason: !p.sidebar ? 'Requires Vertical Sidebar layout' : 'Enable Show Address Pill first',
          }),
          toggleHtml('fieldHidesPage', 'Dim & Blur Page Behind Command Palette', '', p.fieldHidesPage, {
            keywords: 'omnibox blur dim backdrop',
          }),
          toggleHtml('fieldHigh', 'Position Command Palette Higher', '', p.fieldHigh, {
            keywords: 'omnibox top position higher',
          }),
          toggleHtml('addressCommands', 'Enable Command Actions in Address Bar', 'Match commands like Settings, History, Split View by typing', p.addressCommands),
          toggleHtml('siteShortcuts', 'Enable @Site Shortcuts', 'Support @gh, @yt, @mdn, @npm, @w, @r, @g, @ddg directly in address bar', p.siteShortcuts, {
            keywords: 'bangs shortcuts @gh @yt search',
          }),
        ],
        q
      );

      mainBody += filterGroup(
        'Search Engine & Autocomplete',
        [
          selectHtml('engine', 'Default Search Engine', '', p.engine, [
            ['google', 'Google'],
            ['duckduckgo', 'DuckDuckGo'],
            ['kagi', 'Kagi'],
            ['brave', 'Brave Search'],
            ['startpage', 'Startpage'],
            ['ecosia', 'Ecosia'],
            ['qwant', 'Qwant'],
            ['bing', 'Bing'],
            ['custom', 'Custom Template'],
          ], false, { keywords: 'google duckduckgo kagi brave search engine' }),
          customRowHtml(
            'Custom Search URL Template',
            'Use %s or {search} where query belongs',
            `<input class="text-input" id="set-custom-engine" style="width:260px" value="${esc(p.customEngine)}" placeholder="https://example.com/?q=%s" ${p.engine !== 'custom' ? 'disabled' : ''} />`,
            {
              disabled: p.engine !== 'custom',
              reason: 'Select Custom Template above to edit',
              keywords: 'custom search engine template',
            }
          ),
          customRowHtml(
            'Custom Suggestions URL Template',
            'Optional OpenSearch JSON autocomplete endpoint with %s',
            `<input class="text-input" id="set-custom-suggest" style="width:260px" value="${esc(p.customSuggest)}" placeholder="https://example.com/suggest?q=%s" ${p.engine !== 'custom' ? 'disabled' : ''} />`,
            {
              disabled: p.engine !== 'custom',
              reason: 'Select Custom Template above to edit',
              keywords: 'custom suggest autocomplete opensearch',
            }
          ),
          selectHtml('shiftEngine', 'Shift+Enter Alternate Engine', 'Hold Shift+Enter in address bar to search using this engine', p.shiftEngine, [
            ['none', 'Disabled'],
            ['duckduckgo', 'DuckDuckGo'],
            ['google', 'Google'],
            ['kagi', 'Kagi'],
            ['brave', 'Brave Search'],
          ], false, { keywords: 'shift enter secondary engine' }),
          toggleHtml('searchOnType', 'Show Live Autocomplete As You Type', '', p.searchOnType),
          toggleHtml('engineSuggest', 'Fetch Search Engine Query Suggestions', '', p.engineSuggest, {
            disabled: !p.searchOnType,
            reason: 'Requires Live Autocomplete enabled',
          }),
          toggleHtml('returnTakesTopSuggestion', 'Enter Takes Highlighted Top Suggestion', '', p.returnTakesTopSuggestion, {
            disabled: !p.searchOnType,
            reason: 'Requires Live Autocomplete enabled',
          }),
        ],
        q
      );
    }

    if (activeSec('tabs')) {
      mainBody += filterGroup(
        'Tab Appearance & Organization',
        [
          selectHtml('glyph', 'Tab Icon Style', '', p.glyph, [
            ['icons', 'Website Icons (with monogram fallback)'],
            ['letters', 'Monogram Letters'],
          ]),
          toggleHtml('showTabNumbers', 'Show Tab Shortcut Numbers in Top Strip (1–9)', '', p.showTabNumbers),
          toggleHtml('showAddressOnActiveTab', 'Show Domain on Active Tab Row', '', p.showAddressOnActiveTab),
          toggleHtml('roomyTabs', 'Roomy Tab Rows & Pills', 'Taller, easier-to-scan tab rows', p.roomyTabs),
          toggleHtml('highContrastTabs', 'High-Contrast Active Tab Outline', '', p.highContrastTabs),
          toggleHtml('usesTabGroups', 'Enable Collapsible Tab Groups', '', p.usesTabGroups),
          toggleHtml('pinsGoHome', 'Clicking Active Pin Returns to Home URL', '', p.pinsGoHome),
          toggleHtml('clickTabRenames', 'Double-Click Tab to Rename', '', p.clickTabRenames),
          toggleHtml('clickTabKeepsName', 'Keep Custom Tab Name Across Navigations', '', p.clickTabKeepsName),
        ],
        q
      );

      mainBody += filterGroup(
        'Tab Lifecycle, Splits & Switcher',
        [
          selectHtml('newTabPlace', 'Open New Tabs At', '', p.newTabPlace, [
            ['next', 'Next to current tab'],
            ['top', 'Top of list'],
            ['end', 'End of list'],
          ]),
          toggleHtml('keepWindowOnLastClose', 'Keep Window Open When Closing Last Tab', '', p.keepWindowOnLastClose),
          toggleHtml('switchToPreviousOnClose', 'Focus Previously Active Tab on Close', '', p.switchToPreviousOnClose),
          toggleHtml('lazyBackgroundTabs', 'Load Restored Background Tabs Lazily', 'Saves RAM on startup by only loading tabs when clicked', p.lazyBackgroundTabs, { keywords: 'ram memory lazy startup performance' }),
          selectHtml('sleepPace', 'Sleep Idle Background Tabs After', 'Unloads idle tabs automatically to save RAM & battery', p.sleepPace, [
            ['never', 'Never'],
            ['later', 'Later (2 hours)'],
            ['normal', 'Normal (30 min)'],
            ['sooner', 'Sooner (10 min)'],
          ], false, { keywords: 'sleep suspend memory ram cpu battery' }),
          toggleHtml('dimSleepingTabs', 'Dim Sleeping Tabs in Tab Bar', '', p.dimSleepingTabs, {
            disabled: p.sleepPace === 'never',
            reason: 'Set Sleep Idle Background Tabs above Never first',
          }),
          selectHtml('tabLife', 'Auto-Archive Unpinned Tabs After', '', p.tabLife, [
            [0, 'Never'],
            [12, '12 Hours'],
            [24, '24 Hours'],
            [168, '7 Days'],
            [720, '30 Days'],
          ], true),
          toggleHtml('splitView', 'Enable Side-by-Side Split View', '', p.splitView),
          toggleHtml('splitControls', 'Show Split View Pane Controls', '', p.splitControls, {
            disabled: !p.splitView,
            reason: 'Requires Split View enabled',
          }),
          toggleHtml('switcherLeavesOutPins', 'Ctrl+Tab Switcher Excludes Pinned Tabs', '', p.switcherLeavesOutPins),
          toggleHtml('switcherBehindFirst', 'Ctrl+Tab Orders Least-Recently-Used First', '', p.switcherBehindFirst),
        ],
        q
      );
    }

    if (activeSec('appearance')) {
      if (!q || 'browser theme github ocean slate tokyo nord rose gradient palette'.includes(q)) {
        mainBody += `
          <div class="section-title">Browser Color Theme</div>
          <div class="theme-picker-grid">
            ${themeCatalog
              .map((t) => {
                const pal = s.effectiveDark ? t.preview.dark : t.preview.light;
                const active = (p.uiTheme || 'github') === t.id;
                return `
                  <button class="theme-card ${active ? 'selected' : ''}" data-ui-theme="${esc(t.id)}">
                    <div class="theme-swatches">
                      <span class="theme-swatch" style="background:${pal[0]}"></span>
                      <span class="theme-swatch" style="background:${pal[1]}"></span>
                      <span class="theme-swatch" style="background:${pal[2]}"></span>
                    </div>
                    <div class="theme-meta">
                      <div class="theme-name">${esc(t.name)}</div>
                      <div class="theme-desc">${esc(t.description)}</div>
                    </div>
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
      }
      mainBody += filterGroup(
        'Theme, Dusk & Page Rendering',
        [
          selectHtml('look', 'Look / Color Scheme', 'Match Linux desktop theme or force Light/Dark', p.look, [
            ['system', 'System'],
            ['light', 'Light'],
            ['dark', 'Dark'],
          ], false, { keywords: 'dark light system theme appearance' }),
          toggleHtml('duskEnabled', 'Dusk Automatic Dark Pages', 'Darken bright sites automatically when browser is in dark mode', p.duskEnabled),
          selectHtml('duskMode', 'Dusk Darkening Style', '', p.duskMode, [
            ['colours', 'Adaptive Colours'],
            ['filter', 'Invert Luminance Filter'],
          ], false, {
            disabled: !p.duskEnabled,
            reason: 'Enable Dusk Automatic Dark Pages first',
          }),
          toggleHtml('readerFollowsLook', 'Reading Mode Follows Light / Dark Theme', '', p.readerFollowsLook),
          selectHtml('defaultZoom', 'Default Page Zoom', '', p.defaultZoom, [
            [0.85, '85%'],
            [0.9, '90%'],
            [1, '100%'],
            [1.1, '110%'],
            [1.25, '125%'],
            [1.5, '150%'],
          ], true),
          toggleHtml('reduceAnimations', 'Reduce Motion & UI Animations', '', p.reduceAnimations),
        ],
        q
      );

      mainBody += filterGroup(
        'New Tab Page Background',
        [
          selectHtml('homeTheme', 'New Tab Background Style', '', p.homeTheme, [
            ['off', 'Clean Default'],
            ['solid', 'Solid Color'],
            ['gradient', 'Gradient'],
            ['custom', 'Custom Image'],
          ]),
          customRowHtml(
            'Solid Background Color',
            '',
            `<input type="color" id="set-home-color" value="${esc(p.homeColor)}" ${p.homeTheme !== 'solid' ? 'disabled' : ''} />`,
            {
              disabled: p.homeTheme !== 'solid',
              reason: 'Select Solid Color background style above',
            }
          ),
          customRowHtml(
            'Custom Wallpaper Image',
            p.homeImagePath ? p.homeImagePath : 'None selected',
            `<button class="btn" data-action="theme:chooseImage" ${p.homeTheme !== 'custom' ? 'disabled' : ''}>Choose Image…</button>`,
            {
              disabled: p.homeTheme !== 'custom',
              reason: 'Select Custom Image background style above',
            }
          ),
          toggleHtml('homeTiles', 'Show Pinned & Frequent Site Tiles on New Tab', '', p.homeTiles),
        ],
        q
      );
    }

    if (activeSec('spaces')) {
      mainBody += filterGroup(
        'Spaces & Isolation',
        [
          toggleHtml('usesSpaces', 'Enable Spaces', 'Separate tab workspaces and sessions', p.usesSpaces),
          toggleHtml('showsSpaceButtons', 'Show Space Switcher Buttons in Footer', '', p.showsSpaceButtons, {
            disabled: !p.usesSpaces,
            reason: 'Enable Spaces first',
          }),
          toggleHtml('spacesOnCommand', 'Ctrl+1–9 Switches Spaces (Tabs Move to Alt+1–9)', '', p.spacesOnCommand, {
            disabled: !p.usesSpaces,
            reason: 'Enable Spaces first',
          }),
          toggleHtml(
            'spaceDifferentiator',
            'Space Differentiator Accent & Window Outline',
            'Highlight non-default spaces with a sidebar tint and matching colored window outline; Personal stays neutral',
            p.spaceDifferentiator,
            {
              disabled: !p.usesSpaces,
              reason: 'Enable Spaces first',
              keywords: 'space color outline border differentiator highlight tint accent',
            }
          ),
          toggleHtml('freshWindow', 'Start Each Launch with Fresh Spaces (Keep Only Pins)', '', p.freshWindow),
          customRowHtml(
            `Spaces (${s.spaces.length}) & Backup`,
            'Create a new workspace or export spaces & tabs to JSON',
            '<div style="display:flex;gap:8px"><button class="btn" id="set-open-new-space">New Space…</button><button class="btn" data-action="spaces:export">Export JSON</button></div>'
          ),
          customRowHtml(
            `Profiles (${s.profiles.length})`,
            `Active profile: ${s.profiles.find((pr) => pr.id === s.currentProfileId)?.name ?? 'Personal'}`,
            `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <select class="select-input" id="set-profile-select">
                ${s.profiles.map((pr) => `<option value="${esc(pr.id)}" ${pr.id === s.currentProfileId ? 'selected' : ''}>${esc(pr.name)}</option>`).join('')}
              </select>
              <input class="text-input" id="set-profile-name" style="width:130px" placeholder="New profile…" />
              <button class="btn" id="set-profile-create">Create</button>
            </div>`,
            { keywords: 'profile account switch create' }
          ),
          ...s.spaces.map((sp) =>
            customRowHtml(
              `${sp.name}${sp.id === s.currentSpaceId ? ' (Active)' : ''}`,
              'Choose sidebar icon for this space',
              `<div class="icon-picker-inline">${SPACE_ICON_CHOICES.map(
                (k) =>
                  `<button class="icon-choice compact ${sp.icon === k ? 'selected' : ''}" data-upd-space-id="${esc(sp.id)}" data-upd-space-icon="${k}" title="${k}">${renderSpaceIcon(k)}</button>`
              ).join('')}</div>`
            )
          ),
        ],
        q
      );

      mainBody += filterGroup(
        'Bookmarks Bar',
        [
          toggleHtml('bookmarksBar', 'Show Bookmarks Bar (Ctrl+Shift+B)', '', p.bookmarksBar),
          toggleHtml('bookmarksBarInSidebar', 'Place Bookmarks Inside Vertical Sidebar', '', p.bookmarksBarInSidebar, {
            disabled: !p.bookmarksBar || !p.sidebar,
            reason: !p.bookmarksBar ? 'Enable Bookmarks Bar first' : 'Requires Vertical Sidebar layout',
          }),
          toggleHtml('bookmarksBarIconsOnly', 'Show Bookmark Initials / Icons Only', '', p.bookmarksBarIconsOnly, {
            disabled: !p.bookmarksBar,
            reason: 'Enable Bookmarks Bar first',
          }),
          toggleHtml('bookmarksBarNewTabOnly', 'Show Bookmarks Bar Only on New Tab Page', '', p.bookmarksBarNewTabOnly, {
            disabled: !p.bookmarksBar || (p.sidebar && p.bookmarksBarInSidebar),
            reason: !p.bookmarksBar ? 'Enable Bookmarks Bar first' : 'Only applies when Bookmarks Bar sits above page',
          }),
        ],
        q
      );
    }

    if (activeSec('privacy')) {
      mainBody += filterGroup(
        'Shield Ad Blocker & Privacy',
        [
          toggleHtml('shieldEnabled', 'Shield Blocker (Ads, Trackers & YouTube Ad Scrubber)', 'Network blocking + cosmetic hiding + YouTube player scrubbing & 16x ad skip', p.shieldEnabled, { keywords: 'adblock youtube ublock shield privacy' }),
          toggleHtml('stripClickIds', 'Strip Tracking Click IDs on Navigation', 'Removes fbclid, gclid, msclkid, igshid, mc_cid parameters', p.stripClickIds, {
            disabled: !p.shieldEnabled,
            reason: 'Requires Shield Blocker enabled',
          }),
          toggleHtml('sendGpc', 'Send Global Privacy Control (Sec-GPC: 1)', '', p.sendGpc),
          toggleHtml('httpsFirst', 'Upgrade HTTP Connections to HTTPS Automatically', '', p.httpsFirst),
          toggleHtml(
            'keepsSignIns',
            'Allow Cross-Site Sign-Ins & Embedded Logins',
            'Keep sign-ins across redirects; turn off to block third-party cookies across sites',
            p.keepsSignIns
          ),
          toggleHtml('notificationsAsk', 'Allow Websites to Prompt for Notifications', '', p.notificationsAsk),
          customRowHtml(
            'Site Data & Cache',
            'Clear cookies/localStorage or HTTP cache for active profile',
            '<div style="display:flex;gap:8px"><button class="btn" data-action="privacy:clearCookies">Clear Cookies</button><button class="btn" data-action="privacy:clearCache">Clear Cache</button></div>'
          ),
        ],
        q
      );

      mainBody += filterGroup(
        'Passwords, Passkeys & Vault',
        [
          toggleHtml('passwordsSave', 'Offer to Save Passwords on Login Forms', '', p.passwordsSave),
          toggleHtml('passwordsFill', 'Autofill Saved Passwords on Login Focus', '', p.passwordsFill),
          customRowHtml(
            `Saved Logins (${s.vaultLogins.length}) & Passkeys (${s.passkeys.length})`,
            `View stored credentials & passkeys, import Chrome CSV, or reset excluded domains (${p.neverSaveHosts.length} excluded)`,
            `<div style="display:flex;gap:8px">${p.neverSaveHosts.length ? '<button class="btn" id="btn-clear-neversave">Reset Never-Save</button>' : ''}<button class="btn primary" data-open-internal="breeze://passwords">Manage Vault</button></div>`
          ),
        ],
        q
      );
    }

    if (activeSec('general')) {
      mainBody += filterGroup(
        'Downloads',
        [
          customRowHtml('Downloads Folder', p.downloadsDir, '<button class="btn" data-action="prefs:chooseDownloadsDir">Choose…</button>'),
          toggleHtml('downloadsAsk', 'Ask Where to Save Each File', 'Shows native Save As file chooser on every download', p.downloadsAsk),
          toggleHtml('downloadsAlwaysButton', 'Always Show Downloads Button in Chrome', '', p.downloadsAlwaysButton),
          selectHtml('downloadsOpening', 'Downloads Button Opens', '', p.downloadsOpening, [
            ['popover', 'Quick Popover'],
            ['tab', 'Full Downloads Tab'],
            ['panel', 'Side Panel'],
          ]),
          toggleHtml('animateDownloads', 'Animate Downloads Progress Badge', '', p.animateDownloads),
        ],
        q
      );

      mainBody += filterGroup(
        'General & Data Import',
        [
          selectHtml('webmail', 'Webmail Handler for mailto: Links', 'Open email links directly in webmail compose', p.webmail, [
            ['none', 'System default mail app'],
            ['gmail', 'Gmail'],
            ['outlook', 'Outlook'],
            ['fastmail', 'Fastmail'],
            ['proton', 'Proton Mail'],
          ]),
          toggleHtml('confirmQuit', 'Ask Before Closing Multi-Tab Window', '', p.confirmQuit),
          customRowHtml(
            'Bookmarks & Browser Import',
            'Bring over bookmarks & CSV passwords from Chromium, Chrome, or Brave',
            '<button class="btn" data-open-internal="breeze://import">Import Data…</button>'
          ),
        ],
        q
      );
    }

    if (activeSec('shortcuts')) {
      const mouseRows = filterGroup(
        'Mouse, Media & Navigation Gestures',
        [
          toggleHtml('fullscreenEscapeTwice', 'Press Esc Twice to Exit Full Screen', '', p.fullscreenEscapeTwice),
          toggleHtml('copyCapturesOnly', 'Clean Tracking Params When Copying Current Link', '', p.copyCapturesOnly),
          selectHtml('peekChoice', 'Peek Link Preview', '', p.peekChoice, [
            ['off', 'Off'],
            ['shift', 'Shift + Click'],
            ['altShift', 'Alt + Shift + Click'],
          ]),
          toggleHtml('altClickSplits', 'Alt+Click Link Opens Side-by-Side Split View', '', p.altClickSplits),
          toggleHtml('videosWaitForClick', 'Block Automatic Video Autoplay', '', p.videosWaitForClick),
          toggleHtml('videoKeys', 'YouTube J/K/L & Ad Helper Keys', '', p.videoKeys),
          toggleHtml('backspaceGoesBack', 'Backspace Navigates Back Outside Text Inputs', '', p.backspaceGoesBack),
          toggleHtml('autoscroll', 'Middle-Click Autoscroll', '', p.autoscroll),
          toggleHtml('smoothWheel', 'Smooth Scroll Wheel Physics (Restart Required)', '', p.smoothWheel),
        ],
        q
      );

      const grouped = new Map<string, ShortcutCommandInfo[]>();
      for (const c of shortcutCatalog) {
        if (!matchText(`${c.title} ${c.section} ${c.id} ${effectiveShortcutDisplay(c, p) ?? ''} keyboard shortcut hotkey`)) continue;
        const arr = grouped.get(c.section) ?? [];
        arr.push(c);
        grouped.set(c.section, arr);
      }

      mainBody += mouseRows;
      mainBody += `
        <div class="section-title">Keyboard Shortcuts (Zen Defaults · Click Any Badge to Rebind)</div>
        <div class="set-group">
          <div class="set-row"><div><div class="set-label">Shortcut Customization</div><div class="set-desc">Click any key combination and press new keys (Esc to cancel). Clear removes binding.</div></div><button class="btn" id="btn-reset-all-shortcuts">Reset All Defaults</button></div>
        </div>
        ${Array.from(grouped.entries())
          .map(
            ([sec, cmds]) => `
            <div class="section-title">${esc(sec)}</div>
            <div class="set-group">
              ${cmds
                .map((c) => {
                  const combo = effectiveShortcutDisplay(c, p);
                  const isRec = recordingShortcutId === c.id;
                  const isCustom = p.shortcuts && c.id in p.shortcuts;
                  return `
                    <div class="set-row">
                      <div>
                        <div class="set-label">${esc(c.title)}</div>
                        <div class="set-desc">${esc(c.id)}${c.defaultCombo ? ` · Default: ${esc(c.defaultCombo)}` : ''}</div>
                      </div>
                      <div class="shortcut-controls">
                        <button class="shortcut-pill ${isRec ? 'recording' : !combo ? 'unbound' : ''}" data-record-shortcut="${esc(c.id)}">
                          ${isRec ? 'Press keys…' : esc(combo ?? 'Unbound')}
                        </button>
                        ${isCustom ? `<button class="btn" data-reset-shortcut="${esc(c.id)}" title="Restore default">↺</button>` : ''}
                        ${combo ? `<button class="btn" data-clear-shortcut="${esc(c.id)}" title="Clear shortcut">×</button>` : ''}
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
          )
          .join('')}
      `;
    }

    if (activeSec('extensions')) {
      mainBody += filterGroup(
        'Extensions & Developer Tools',
        [
          toggleHtml('developerModeLocal', 'Enable Developer Mode (Unpacked Extensions & Console)', '', p.developerModeLocal),
          toggleHtml('benchEnabled', 'Enable Bench Automation Socket', 'Expose Unix domain socket bench.sock for ./bench & telemetry scripts', p.benchEnabled),
          toggleHtml('showUpdateNotice', 'Show Release Notes Banner', '', p.showUpdateNotice),
          customRowHtml(
            'Install from Chrome Web Store',
            'Paste a Chrome Web Store URL or 32-letter extension ID',
            `<div style="display:flex;gap:8px;align-items:center"><input class="text-input" id="ext-store-input" style="width:240px" placeholder="https://chromewebstore.google.com/detail/..." /><button class="btn primary" id="ext-store-install">Install</button></div>`,
            { keywords: 'chrome web store crx install extension' }
          ),
          customRowHtml(
            'Load Unpacked Extension',
            `${s.extensions.length} installed`,
            `<button class="btn" data-action="ext:installUnpacked" ${!p.developerModeLocal ? 'disabled' : ''}>Load Unpacked…</button>`,
            {
              disabled: !p.developerModeLocal,
              reason: 'Enable Developer Mode above to load unpacked extensions from UI',
            }
          ),
          customRowHtml(
            'Built-in Managers & Tools',
            '',
            '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-open-internal="breeze://bookmarks">Bookmarks</button><button class="btn" data-open-internal="breeze://history">History</button><button class="btn" data-open-internal="breeze://archive">Tab Archive</button></div>'
          ),
        ],
        q
      );

      if (!q || matchText('installed extensions chrome store unpacked')) {
        mainBody += `
          <div class="section-title">Installed Extensions (${s.extensions.length})</div>
          <div class="set-group">
            ${
              s.extensions.length === 0
                ? '<div class="set-row"><span class="set-desc">No extensions installed yet.</span></div>'
                : s.extensions
                    .map(
                      (ext) => `
                <div class="set-row">
                  <div style="display:flex;align-items:center;gap:10px;min-width:0">
                    ${
                      ext.iconDataUrl
                        ? `<img src="${esc(ext.iconDataUrl)}" style="width:24px;height:24px;border-radius:6px;flex-shrink:0" alt="" />`
                        : `<div class="tab-monogram" style="width:24px;height:24px;font-size:11px">${esc(ext.name.charAt(0).toUpperCase())}</div>`
                    }
                    <div style="min-width:0">
                      <div class="set-label">${esc(ext.name)} <span style="color:var(--muted);font-weight:400">v${esc(ext.version)}</span></div>
                      <div class="set-desc" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${ext.fromStore ? 'Chrome Web Store' : esc(ext.source ?? ext.path)}${ext.permissions.length ? ` · ${ext.permissions.length} perms` : ''}</div>
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
                    <button class="btn" data-ext-pin="${esc(ext.id)}" data-pinned="${ext.pinned ? '1' : '0'}">${ext.pinned ? 'Unpin' : 'Pin'}</button>
                    <input class="toggle" type="checkbox" data-ext-toggle="${esc(ext.id)}" ${ext.enabled ? 'checked' : ''} />
                    <button class="btn danger" data-ext-remove="${esc(ext.id)}">Remove</button>
                  </div>
                </div>
              `
                    )
                    .join('')
            }
          </div>
        `;
      }
    }

    if (!mainBody.trim()) {
      mainBody = `<div class="set-group"><div class="set-row"><div><div class="set-label">No matching settings for “${esc(settingsQuery)}”</div><div class="set-desc">Try searching layout, floating, shortcut, shield, zoom, or benchmark</div></div></div></div>`;
    }

    slot.innerHTML = `
      <div class="settings-shell">
        <nav class="settings-rail">
          <input id="settings-search" class="settings-search" placeholder="Find a setting…" value="${esc(settingsQuery)}" />
          ${sections
            .map(
              (sec) =>
                `<button class="settings-rail-item ${settingsSection === sec.id && !showAll ? 'active' : ''}" data-settings-sec="${sec.id}">${esc(sec.label)}</button>`
            )
            .join('')}
        </nav>
        <div class="settings-main">
          <div class="settings-main-inner">
            <h1 class="internal-h1">Settings</h1>
            <p class="internal-sub">${showAll ? `Showing settings matching “${esc(settingsQuery)}”` : 'Dynamic Linux preferences grouped by usage · dependent options update live'}</p>
            ${mainBody}
          </div>
        </div>
      </div>
    `;

    const searchInput = slot.querySelector('#settings-search') as HTMLInputElement | null;
    searchInput?.addEventListener('input', () => {
      settingsQuery = searchInput.value;
      const pos = searchInput.selectionStart ?? settingsQuery.length;
      renderInternalPage(slot, s, 'settings');
      const nextInput = slot.querySelector('#settings-search') as HTMLInputElement | null;
      nextInput?.focus();
      nextInput?.setSelectionRange(pos, pos);
    });

    slot.querySelector('#btn-perf-refresh')?.addEventListener('click', () => {
      void window.searchUI.action('perf:metrics').then((m) => {
        if (m && typeof m === 'object') {
          livePerf = m as typeof livePerf;
          renderInternalPage(slot, s, 'settings');
        }
      });
    });

    slot.querySelector('#btn-perf-bench')?.addEventListener('click', () => {
      benchRunning = true;
      renderInternalPage(slot, s, 'settings');
      void window.searchUI.action('perf:runSuite', { count: 6 }).then((res) => {
        benchRunning = false;
        if (res && typeof res === 'object') lastBenchSuite = res as typeof lastBenchSuite;
        return window.searchUI.action('perf:metrics').then((m) => {
          if (m && typeof m === 'object') livePerf = m as typeof livePerf;
          if (state) renderInternalPage(slot, state, 'settings');
        });
      });
    });

    slot.querySelectorAll('[data-settings-sec]').forEach((el) => {
      el.addEventListener('click', () => {
        settingsQuery = '';
        settingsSection = (el as HTMLElement).dataset.settingsSec!;
        renderInternalPage(slot, s, 'settings');
      });
    });

    slot.querySelectorAll('[data-pref-bool]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const key = (e.target as HTMLInputElement).dataset.prefBool!;
        void window.searchUI.action('prefs:update', { [key]: (e.target as HTMLInputElement).checked });
      });
    });
    slot.querySelectorAll('[data-pref-select]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const sel = e.target as HTMLSelectElement;
        const key = sel.dataset.prefSelect!;
        let val: unknown = sel.value;
        if (sel.dataset.num === '1') val = Number(val);
        else if (val === 'true') val = true;
        else if (val === 'false') val = false;
        void window.searchUI.action('prefs:update', { [key]: val });
      });
    });

    slot.querySelectorAll('[data-pref-sidebar-width]').forEach((el) => {
      el.addEventListener('click', () => {
        const w = (el as HTMLElement).dataset.prefSidebarWidth;
        if (w) void window.searchUI.action('prefs:update', { sidebarWidth: w });
      });
    });

    slot.querySelector('#set-home-color')?.addEventListener('change', (e) => {
      void window.searchUI.action('prefs:update', { homeTheme: 'solid', homeColor: (e.target as HTMLInputElement).value });
    });
    slot.querySelector('#set-custom-engine')?.addEventListener('change', (e) => {
      void window.searchUI.action('prefs:update', { customEngine: (e.target as HTMLInputElement).value });
    });
    slot.querySelector('#set-custom-suggest')?.addEventListener('change', (e) => {
      void window.searchUI.action('prefs:update', { customSuggest: (e.target as HTMLInputElement).value });
    });
    slot.querySelector('#set-profile-select')?.addEventListener('change', (e) => {
      void window.searchUI.action('profile:switch', { id: (e.target as HTMLSelectElement).value });
    });
    slot.querySelector('#set-profile-create')?.addEventListener('click', () => {
      const inp = slot.querySelector('#set-profile-name') as HTMLInputElement | null;
      const name = inp?.value.trim();
      if (name) void window.searchUI.action('profile:create', { name });
    });
    slot.querySelector('#btn-clear-neversave')?.addEventListener('click', () => {
      void window.searchUI.action('prefs:update', { neverSaveHosts: [] });
    });
    slot.querySelector('#set-open-new-space')?.addEventListener('click', () => {
      void window.searchUI.action('view:newSpace');
    });
    slot.querySelectorAll('[data-upd-space-icon]').forEach((el) => {
      el.addEventListener('click', () => {
        const h = el as HTMLElement;
        void window.searchUI.action('space:update', {
          id: h.dataset.updSpaceId,
          icon: h.dataset.updSpaceIcon,
        });
      });
    });

    const extInstallInput = slot.querySelector('#ext-store-input') as HTMLInputElement | null;
    slot.querySelector('#ext-store-install')?.addEventListener('click', () => {
      const val = extInstallInput?.value.trim();
      if (val) void window.searchUI.action('ext:installStore', { input: val });
    });
    slot.querySelectorAll('[data-ext-toggle]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const inp = e.target as HTMLInputElement;
        void window.searchUI.action('ext:toggle', { id: inp.dataset.extToggle, enabled: inp.checked });
      });
    });
    slot.querySelectorAll('[data-ext-pin]').forEach((el) => {
      el.addEventListener('click', () => {
        const h = el as HTMLElement;
        void window.searchUI.action('ext:pin', { id: h.dataset.extPin, pinned: h.dataset.pinned !== '1' });
      });
    });
    slot.querySelectorAll('[data-ext-remove]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action('ext:remove', { id: (el as HTMLElement).dataset.extRemove });
      });
    });

    slot.querySelectorAll('[data-record-shortcut]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.recordShortcut!;
        recordingShortcutId = recordingShortcutId === id ? null : id;
        renderInternalPage(slot, s, 'settings');
      });
    });
    slot.querySelectorAll('[data-clear-shortcut]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.clearShortcut!;
        const next = { ...(s.prefs.shortcuts ?? {}), [id]: null };
        void window.searchUI.action('prefs:update', { shortcuts: next });
      });
    });
    slot.querySelectorAll('[data-reset-shortcut]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.resetShortcut!;
        const next = { ...(s.prefs.shortcuts ?? {}) };
        delete next[id];
        void window.searchUI.action('prefs:update', { shortcuts: next });
      });
    });
    slot.querySelector('#btn-reset-all-shortcuts')?.addEventListener('click', () => {
      recordingShortcutId = null;
      void window.searchUI.action('prefs:update', { shortcuts: {} });
    });

    slot.querySelectorAll('[data-open-internal]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.openInternal, inActiveTab: true });
      });
    });
    slot.querySelectorAll('[data-ui-theme]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action('prefs:update', { uiTheme: (el as HTMLElement).dataset.uiTheme });
      });
    });
    slot.querySelectorAll('[data-action]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action((el as HTMLElement).dataset.action!);
      });
    });
    return;
  }

  if (kind === 'history') {
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><div style="display:flex;justify-content:space-between;align-items:center"><h1 class="internal-h1">History</h1><button class="btn danger" id="clear-history">Clear History</button></div><p class="internal-sub">${s.history.length} visited pages</p><div class="set-group">${s.history
      .map(
        (h) => `<div class="set-row"><div><div class="set-label">${esc(h.title || h.url)}</div><div class="set-desc">${esc(h.url)}</div></div><div><button class="btn" data-open="${esc(h.url)}">Open</button> <button class="btn" data-rm="${esc(h.url)}">×</button></div></div>`
      )
      .join('')}</div></div></div>`;
    slot.querySelector('#clear-history')?.addEventListener('click', () => window.searchUI.action('history:clear'));
    slot.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.open })));
    slot.querySelectorAll('[data-rm]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('history:remove', { url: (el as HTMLElement).dataset.rm })));
    return;
  }

  if (kind === 'downloads') {
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><div style="display:flex;justify-content:space-between;align-items:center"><h1 class="internal-h1">Downloads</h1><button class="btn" id="clear-dls">Clear List</button></div><p class="internal-sub">Saved to ${esc(s.prefs.downloadsDir)}</p>${
      s.activeDownloads.length
        ? `<div class="section-title">Active</div><div class="set-group">${s.activeDownloads
            .map((d) => `<div class="set-row"><div><div class="set-label">${esc(d.name)}</div><div class="set-desc">${d.state}${d.fraction !== null ? ` · ${Math.round(d.fraction * 100)}%` : ''}</div></div><div>${
              d.state === 'failed'
                ? `<button class="btn" data-dl-dismiss="${esc(d.id)}">Dismiss</button>`
                : d.state === 'downloading'
                  ? `<button class="btn" data-dl-pause="${esc(d.id)}">Pause</button> <button class="btn" data-dl-cancel="${esc(d.id)}">Cancel</button>`
                  : `<button class="btn" data-dl-resume="${esc(d.id)}">Resume</button> <button class="btn" data-dl-cancel="${esc(d.id)}">Cancel</button>`
            }</div></div>`)
            .join('')}</div>`
        : ''
    }<div class="section-title">Completed</div><div class="set-group">${
      s.keptDownloads.length
        ? s.keptDownloads
            .map((d) => `<div class="set-row"><div><div class="set-label">${esc(d.name)}</div><div class="set-desc">${esc(d.path)}</div></div><div><button class="btn" data-dl-open="${esc(d.path)}">Open</button> <button class="btn" data-dl-reveal="${esc(d.path)}">Show</button> <button class="btn" data-dl-forget="${esc(d.path)}" title="Remove from list">×</button></div></div>`)
            .join('')
        : '<div class="set-row"><span class="set-desc">No completed downloads yet.</span></div>'
    }</div></div></div>`;
    slot.querySelector('#clear-dls')?.addEventListener('click', () => window.searchUI.action('download:clear'));
    slot.querySelectorAll('[data-dl-pause]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:pause', { id: (el as HTMLElement).dataset.dlPause })));
    slot.querySelectorAll('[data-dl-resume]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:resume', { id: (el as HTMLElement).dataset.dlResume })));
    slot.querySelectorAll('[data-dl-cancel]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:cancel', { id: (el as HTMLElement).dataset.dlCancel })));
    slot.querySelectorAll('[data-dl-dismiss]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:dismiss', { id: (el as HTMLElement).dataset.dlDismiss })));
    slot.querySelectorAll('[data-dl-open]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:open', { path: (el as HTMLElement).dataset.dlOpen })));
    slot.querySelectorAll('[data-dl-reveal]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:reveal', { path: (el as HTMLElement).dataset.dlReveal })));
    slot.querySelectorAll('[data-dl-forget]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('download:forget', { path: (el as HTMLElement).dataset.dlForget })));
    return;
  }

  if (kind === 'bookmarks') {
    const flat = flattenBookmarks(s.bookmarks);
    const renderNodes = (nodes: BookmarkNode[], depth = 0): string =>
      nodes
        .map((node) => {
          const pad = depth * 18;
          if (node.url) {
            return `<div class="set-row" style="padding-left:${14 + pad}px"><div><div class="set-label">${esc(node.title)}</div><div class="set-desc">${esc(node.url)}</div></div><div><button class="btn" data-open="${esc(node.url)}">Open</button> <button class="btn danger" data-bm-rm="${esc(node.id)}">Delete</button></div></div>`;
          }
          const kids = node.children ?? [];
          return `<div class="set-row" style="padding-left:${14 + pad}px;background:var(--wash)"><div><div class="set-label">📁 ${esc(node.title)}</div><div class="set-desc">${kids.length} item${kids.length === 1 ? '' : 's'}</div></div><div><button class="btn danger" data-bm-rm="${esc(node.id)}">Delete Folder</button></div></div>${renderNodes(kids, depth + 1)}`;
        })
        .join('');
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h1 class="internal-h1">Bookmarks</h1><div style="display:flex;gap:8px"><input class="text-input" id="bm-new-folder-name" placeholder="New folder name…" style="width:170px" /><button class="btn" id="bm-add-folder">New Folder</button></div></div><p class="internal-sub">${flat.length} saved sites</p><div class="set-group">${
      s.bookmarks.length ? renderNodes(s.bookmarks) : '<div class="set-row"><span class="set-desc">No bookmarks yet. Press Ctrl+D on any page to bookmark it.</span></div>'
    }</div></div></div>`;
    slot.querySelector('#bm-add-folder')?.addEventListener('click', () => {
      const inp = slot.querySelector('#bm-new-folder-name') as HTMLInputElement | null;
      const title = inp?.value.trim() || 'Folder';
      void window.searchUI.action('bookmark:addFolder', { title });
    });
    slot.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.open })));
    slot.querySelectorAll('[data-bm-rm]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('bookmark:remove', { id: (el as HTMLElement).dataset.bmRm })));
    return;
  }

  if (kind === 'passwords') {
    const keyringWarning = !s.platformInfo.safeStorageAvailable
      ? `<div class="set-group" style="border-color:var(--unsafe);margin-bottom:14px"><div class="set-row"><div><div class="set-label" style="color:var(--unsafe)">OS Keyring Unavailable</div><div class="set-desc">libsecret / GNOME Keyring is inactive in this session. New credentials saved now are stored unencrypted on disk.</div></div></div></div>`
      : '';
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><div style="display:flex;justify-content:space-between;align-items:center"><h1 class="internal-h1">Passwords & Passkeys</h1><button class="btn" id="pw-import-csv">Import CSV…</button></div><p class="internal-sub">${s.passkeys.length} saved passkeys · ${s.vaultLogins.length} saved logins</p>${keyringWarning}<div class="section-title">Passkeys (${s.passkeys.length})</div><div class="set-group">${
      s.passkeys.length
        ? s.passkeys
            .map(
              (pk) => `<div class="set-row"><div><div class="set-label">${esc(pk.rpId)}${pk.encryptedWithKeyring === false ? ' <span style="font-size:11px;color:var(--unsafe)">(Unencrypted)</span>' : ''}</div><div class="set-desc">${esc(pk.userDisplayName || pk.userName)}${pk.userName && pk.userDisplayName && pk.userName !== pk.userDisplayName ? ` (${esc(pk.userName)})` : ''} · Created ${new Date(pk.createdAt).toLocaleDateString()}</div></div><button class="btn danger" data-rm-pk="${esc(pk.id)}">Remove</button></div>`
            )
            .join('')
        : '<div class="set-row"><span class="set-desc">No passkeys saved yet. Websites using WebAuthn / Passkeys will prompt to save here.</span></div>'
    }</div><div class="section-title">Passwords (${s.vaultLogins.length})</div><div class="set-group">${
      s.vaultLogins.length
        ? s.vaultLogins
            .map(
              (v) => `<div class="set-row"><div><div class="set-label">${esc(v.host)}${v.encryptedWithKeyring === false ? ' <span style="font-size:11px;color:var(--unsafe)">(Unencrypted)</span>' : ''}</div><div class="set-desc">${esc(v.user)}</div></div><div><button class="btn" data-copy-pw-host="${esc(v.host)}" data-copy-pw-user="${esc(v.user)}">Copy Password</button> <button class="btn danger" data-rm-pw-host="${esc(v.host)}" data-rm-pw-user="${esc(v.user)}">Remove</button></div></div>`
            )
            .join('')
        : '<div class="set-row"><span class="set-desc">No saved passwords yet.</span></div>'
    }</div></div></div>`;
    slot.querySelector('#pw-import-csv')?.addEventListener('click', () => window.searchUI.action('vault:importCsv'));
    slot.querySelectorAll('[data-rm-pk]').forEach((el) =>
      el.addEventListener('click', () => {
        void window.searchUI.action('passkey:remove', { id: (el as HTMLElement).dataset.rmPk });
      })
    );
    slot.querySelectorAll('[data-copy-pw-host]').forEach((el) =>
      el.addEventListener('click', async () => {
        const d = (el as HTMLElement).dataset;
        const sec = await window.searchUI.action('vault:secret', { host: d.copyPwHost, user: d.copyPwUser });
        if (typeof sec === 'string') await navigator.clipboard.writeText(sec);
      })
    );
    slot.querySelectorAll('[data-rm-pw-host]').forEach((el) =>
      el.addEventListener('click', () => {
        const d = (el as HTMLElement).dataset;
        window.searchUI.action('vault:remove', { host: d.rmPwHost, user: d.rmPwUser });
      })
    );
    return;
  }

  if (kind === 'archive') {
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><h1 class="internal-h1">Tab Archive</h1><p class="internal-sub">${s.archivedTabs.length} archived tabs</p><div class="set-group">${s.archivedTabs
      .map((a) => `<div class="set-row"><div><div class="set-label">${esc(a.title)}</div><div class="set-desc">${esc(a.url)}</div></div><button class="btn" data-open="${esc(a.url)}">Restore</button></div>`)
      .join('')}</div></div></div>`;
    slot.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.open })));
    return;
  }

  if (kind === 'import') {
    slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><h1 class="internal-h1">Import Browser Data</h1><p class="internal-sub">Import bookmarks & passwords from Chrome, Chromium, Brave, or files</p><div class="set-group"><div class="set-row"><div><div class="set-label">Import Bookmarks File (HTML/JSON)</div></div><button class="btn primary" id="imp-file">Choose File…</button></div><div class="set-row"><div><div class="set-label">Import Passwords CSV</div></div><button class="btn" id="imp-csv">Choose CSV…</button></div></div><div id="imp-discovered"></div></div></div>`;
    slot.querySelector('#imp-file')?.addEventListener('click', () => window.searchUI.action('import:bookmarksFile'));
    slot.querySelector('#imp-csv')?.addEventListener('click', () => window.searchUI.action('vault:importCsv'));
    void window.searchUI.action('import:discover').then((found) => {
      const list = Array.isArray(found) ? (found as Array<{ browser: string; path: string }>) : [];
      const box = slot.querySelector('#imp-discovered');
      if (box && list.length) {
        box.innerHTML = `<div class="section-title">Detected Profiles</div><div class="set-group">${list
          .map((item) => `<div class="set-row"><div><div class="set-label">${esc(item.browser)}</div><div class="set-desc">${esc(item.path)}</div></div><button class="btn" data-imp-path="${esc(item.path)}">Import Bookmarks</button></div>`)
          .join('')}</div>`;
        box.querySelectorAll('[data-imp-path]').forEach((el) =>
          el.addEventListener('click', () => window.searchUI.action('import:bookmarksFile', { path: (el as HTMLElement).dataset.impPath }))
        );
      }
    });
    return;
  }

  slot.innerHTML = `<div class="internal-page"><div class="internal-inner"><div style="display:flex;align-items:center;gap:14px;margin-bottom:6px"><img src="../assets/breeze-icon.svg" alt="Breeze" style="width:44px;height:44px;border-radius:10px" /><div><h1 class="internal-h1" style="margin:0">Breeze for Linux</h1><p class="internal-sub" style="margin:2px 0 0">Version ${esc(s.platformInfo.appVersion)} · Ubuntu 26 LTS Chromium Edition</p></div></div><div class="set-group"><div class="set-row"><div><div class="set-label">Spaces, Passkeys, OAuth Popups & Per-Tab Navigation Stack</div><div class="set-desc">Switch spaces seamlessly anywhere, manage built-in WebAuthn passkeys & passwords, sign in cleanly with OAuth popups, and navigate multi-step tab history.</div></div></div></div></div></div>`;
}

function reconcileToastLayer(toastLayer: HTMLElement, s: BrowserStatePayload): void {
  const toastList = s.toasts?.length
    ? s.toasts
    : s.toastMessage
      ? [{ id: 'legacy', title: s.toastMessage, variant: 'default' as const }]
      : [];
  if (toastList.length === 0) {
    if (toastLayer.childElementCount > 0) toastLayer.innerHTML = '';
    return;
  }

  let stack = toastLayer.querySelector('.toast-stack') as HTMLElement | null;
  if (!stack) {
    toastLayer.innerHTML = '<div class="toast-stack" role="region" aria-label="Notifications"></div>';
    stack = toastLayer.querySelector('.toast-stack') as HTMLElement;
  }

  const wantedIds = new Set(toastList.map((t) => t.id));
  for (const child of Array.from(stack.children)) {
    const cid = (child as HTMLElement).dataset.toastId;
    if (!cid || !wantedIds.has(cid)) child.remove();
  }

  const iconFor = (v: string) => (v === 'success' ? '✓' : v === 'warning' ? '!' : v === 'error' ? '✕' : '•');
  for (const t of toastList) {
    const existing = Array.from(stack.children).find(
      (c) => (c as HTMLElement).dataset.toastId === t.id
    ) as HTMLElement | undefined;
    const variant = t.variant || 'default';
    if (existing) {
      existing.className = `toast-card variant-${variant}`;
      const iconEl = existing.querySelector('.toast-icon');
      if (iconEl) iconEl.textContent = iconFor(variant);
      const titleEl = existing.querySelector('.toast-title');
      if (titleEl && titleEl.textContent !== t.title) titleEl.textContent = t.title;
      const bodyEl = existing.querySelector('.toast-body');
      if (bodyEl) {
        let descEl = bodyEl.querySelector('.toast-desc') as HTMLElement | null;
        if (t.description) {
          if (!descEl) {
            descEl = document.createElement('div');
            descEl.className = 'toast-desc';
            bodyEl.appendChild(descEl);
          }
          if (descEl.textContent !== t.description) descEl.textContent = t.description;
        } else if (descEl) {
          descEl.remove();
        }
      }
      continue;
    }

    const card = document.createElement('div');
    card.className = `toast-card variant-${variant}`;
    card.dataset.toastId = t.id;
    card.innerHTML = `
      <span class="toast-icon">${iconFor(variant)}</span>
      <div class="toast-body">
        <div class="toast-title">${esc(t.title)}</div>
        ${t.description ? `<div class="toast-desc">${esc(t.description)}</div>` : ''}
      </div>
      <button class="toast-close" data-toast-dismiss="${esc(t.id)}" title="Dismiss" aria-label="Dismiss">×</button>
    `;
    card.querySelector('[data-toast-dismiss]')?.addEventListener('click', () => {
      void window.searchUI.action('toast:dismiss', { id: t.id });
    });
    stack.appendChild(card);
  }
}

function renderOverlays(s: BrowserStatePayload): void {
  const cur = activeTab(s);
  const host = activeHost(s);
  const justOpenedFloating = s.floatingSidebarOpen && !wasFloatingOpen;
  wasFloatingOpen = s.floatingSidebarOpen;
  const floatingAnimClass =
    !s.prefs.sidebarFloatingAnimate || s.prefs.reduceAnimations
      ? 'instant'
      : justOpenedFloating
        ? 'animate'
        : '';

  const parts: string[] = [];

  if (s.floatingSidebarOpen) {
    parts.push(`
      <div class="floating-sidebar-wrap ${s.prefs.sidePosition} ${floatingAnimClass}" id="floating-sidebar-wrap">
        <aside class="sidebar ${s.prefs.sidePosition === 'right' ? 'right' : ''}">
          ${renderSidebarContent(s, cur, true)}
        </aside>
      </div>
    `);
  }

  if (s.omniboxOpen && s.omniboxOverPage) {
    const key = `modal:${modalSessionCounter}`;
    if (omniboxKey !== key) {
      omniboxKey = key;
      omniboxText = cur?.url && cur.url !== 'about:blank' ? cur.url : '';
    }
    const backdropCls = `modal-backdrop zen-url-backdrop ${s.prefs.fieldHidesPage ? 'field-hides-page' : ''} ${s.prefs.fieldHigh ? 'field-high' : ''}`;
    parts.push(`
      <div class="${backdropCls}" id="omnibox-backdrop">
        <div class="blank-omnibox zen-floating-omnibox">
          <div class="omnibox-shell">
            <span class="zen-url-icon muted">${SVG_ICONS.search}</span>
            <input id="omnibox-input" class="omnibox-input" type="text" placeholder="Search the web or enter address…" value="${esc(omniboxText)}" />
          </div>
          <div id="suggest-box" class="suggest-list" style="display:none"></div>
        </div>
      </div>
    `);
  }

  if (downloadsPopoverOpen) {
    const drawerCls = s.prefs.downloadsOpening === 'panel' ? 'panel-drawer' : '';
    parts.push(`
      <div class="modal-backdrop" id="downloads-backdrop" style="background:transparent">
        <div class="popover ${drawerCls}">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <strong>Downloads</strong>
            <button class="btn" id="dl-open-tab">Full View</button>
          </div>
          <div class="set-group">
            ${
              s.activeDownloads.length === 0 && s.keptDownloads.length === 0
                ? '<div class="set-row"><span class="set-label" style="color:var(--muted)">No downloads yet</span></div>'
                : [
                    ...s.activeDownloads.map(
                      (d) => `<div class="set-row"><div><div class="set-label">${esc(d.name)}</div><div class="set-desc">${d.state}${d.fraction !== null ? ` · ${Math.round(d.fraction * 100)}%` : ''}</div></div><button class="btn" ${d.state === 'failed' ? `data-dl-dismiss="${esc(d.id)}"` : `data-dl-cancel="${esc(d.id)}"`}>×</button></div>`
                    ),
                    ...s.keptDownloads.slice(0, 6).map(
                      (d) => `<div class="set-row"><div><div class="set-label">${esc(d.name)}</div><div class="set-desc">${esc(d.from || 'Saved')}</div></div><button class="btn" data-dl-open="${esc(d.path)}">Open</button></div>`
                    ),
                  ].join('')
            }
          </div>
        </div>
      </div>
    `);
  }

  if (s.siteCardOpen && cur) {
    const shieldPaused = host && s.shieldPausedHosts.includes(host);
    const veils = host ? s.curtainByHost[host] ?? [] : [];
    const bookmarked = isUrlBookmarked(s.bookmarks, cur.url);
    let curOrigin = '';
    try {
      const u = new URL(cur.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') curOrigin = u.origin.toLowerCase();
    } catch {
      curOrigin = '';
    }
    const originPerms = curOrigin ? (s.permissionsByOrigin[curOrigin] ?? {}) : {};
    const permTypes: Array<{ id: string; label: string }> = [
      { id: 'media', label: 'Camera & Mic' },
      { id: 'geolocation', label: 'Location' },
      { id: 'notifications', label: 'Notifications' },
      { id: 'clipboard-read', label: 'Clipboard' },
    ];
    const anchorStyle = s.prefs.sidebar && s.prefs.sidePosition === 'right'
      ? 'top:48px;right:14px;left:auto'
      : 'top:48px;left:14px;right:auto';
    parts.push(`
      <div class="modal-backdrop sitecard-backdrop" id="sitecard-backdrop">
        <div class="popover sitecard-popover" style="${anchorStyle}">
          <div style="font-weight:600;margin-bottom:4px">${esc(host || cur.title)}</div>
          <div style="font-size:11.5px;color:var(--muted);margin-bottom:10px">${cur.security === 'https' ? 'Verified HTTPS' : esc(cur.security)}</div>
          <div class="set-group">
            ${host ? `<div class="set-row"><div class="set-label">Shield Ad Blocker</div><button class="btn" id="sc-shield">${shieldPaused ? 'Resume' : 'Pause on Site'}</button></div>` : ''}
            <div class="set-row"><div class="set-label">Bookmark</div><button class="btn" id="sc-bm">${bookmarked ? 'Remove' : 'Add'}</button></div>
            <div class="set-row"><div class="set-label">Reading Mode</div><button class="btn" id="sc-reader">${cur.readerActive ? 'Exit' : 'Enter'}</button></div>
            <div class="set-row"><div class="set-label">Darken Site (Dusk)</div><button class="btn" id="sc-dusk">${cur.duskActive ? 'Normal' : 'Darken'}</button></div>
            <div class="set-row"><div class="set-label">Hide Element</div><button class="btn" id="sc-hide">Pick…</button></div>
            ${veils.length ? `<div class="set-row"><div class="set-label">Hidden (${veils.length})</div><button class="btn" id="sc-unveil">Manage</button></div>` : ''}
            <div class="set-row"><div class="set-label">Split / Zoom ${Math.round(cur.zoom * 100)}%</div><div><button class="btn" id="sc-z-out">${'−'}</button> <button class="btn" id="sc-z-in">+</button> <button class="btn" id="sc-split">Split</button></div></div>
          </div>
          ${
            curOrigin
              ? `<div style="font-size:11px;font-weight:600;color:var(--muted);margin:10px 0 6px;display:flex;justify-content:space-between;align-items:center">
                   <span>Site Permissions</span>
                   ${Object.keys(originPerms).length ? '<button class="btn" id="sc-perms-clear" style="padding:2px 6px;font-size:11px">Reset All</button>' : ''}
                 </div>
                 <div class="set-group">
                   ${permTypes
                     .map((pt) => {
                       const val: string = originPerms[pt.id] ?? 'ask';
                       return `<div class="set-row"><div class="set-label">${pt.label}</div><select class="select-input" data-sc-perm="${pt.id}" style="padding:2px 6px;font-size:11.5px"><option value="ask" ${val === 'ask' ? 'selected' : ''}>Ask</option><option value="allow" ${val === 'allow' ? 'selected' : ''}>Allow</option><option value="deny" ${val === 'deny' ? 'selected' : ''}>Block</option></select></div>`;
                     })
                     .join('')}
                 </div>`
              : ''
          }
          <div style="display:flex;gap:6px;margin-top:8px"><button class="btn" id="sc-copy-clean">Copy Clean Link</button><button class="btn" id="sc-devtools">DevTools</button></div>
        </div>
      </div>
    `);
  }

  if (s.switcherOpen && s.switcherTabIds.length > 0) {
    parts.push(`
      <div class="modal-backdrop" id="switcher-backdrop">
        <div class="switcher-card">
          ${s.switcherTabIds
            .map((tid, idx) => {
              const t = s.tabs.find((x) => x.id === tid);
              if (!t) return '';
              const sel = idx === s.switcherIndex ? 'selected' : '';
              return `
                <div class="switcher-tile ${sel}" data-switch-tab="${esc(t.id)}">
                  ${
                    t.thumbnailDataUrl
                      ? `<img class="switcher-thumb" src="${esc(t.thumbnailDataUrl)}" alt="" />`
                      : `<div class="switcher-thumb" style="display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:600;color:var(--muted)">${esc((t.name || t.title || 'B').charAt(0).toUpperCase())}</div>`
                  }
                  <div style="font-size:12px;font-weight:500;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(t.name || t.title || 'New Tab')}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `);
  }

  if (s.pendingPermissionPrompt) {
    const pm = s.pendingPermissionPrompt;
    parts.push(`
      <div class="modal-backdrop" id="perm-backdrop">
        <div class="modal-card" style="max-width:420px">
          <div style="font-weight:600;font-size:15px;margin-bottom:4px">${esc(pm.origin)} wants to use ${esc(pm.label)}</div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:14px">${pm.isShy ? 'Private tab — permission applies to this request unless remembered.' : 'Choose whether to allow or block this capability for this site.'}</div>
          <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
            <button class="btn" id="pm-deny">Block</button>
            <button class="btn" id="pm-allow-once">Allow Once</button>
            <button class="btn primary" id="pm-allow">Always Allow</button>
          </div>
        </div>
      </div>
    `);
  }

  if (s.pendingExternalAppPrompt) {
    const ea = s.pendingExternalAppPrompt;
    parts.push(`
      <div class="modal-backdrop" id="extapp-backdrop">
        <div class="modal-card" style="max-width:440px">
          <div style="font-weight:600;font-size:15px;margin-bottom:4px">Open external application (${esc(ea.scheme)}:)?</div>
          <div style="font-size:12px;color:var(--muted);word-break:break-all;margin-bottom:14px">Requested by ${esc(ea.sourceOrigin)} → ${esc(ea.url)}</div>
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button class="btn" id="ea-cancel">Cancel</button>
            <button class="btn primary" id="ea-open">Open App</button>
          </div>
        </div>
      </div>
    `);
  }

  if (s.pendingHttpAuthPrompt) {
    const ha = s.pendingHttpAuthPrompt;
    parts.push(`
      <div class="modal-backdrop" id="httpauth-backdrop">
        <div class="modal-card" style="max-width:420px">
          <div style="font-weight:600;font-size:15px;margin-bottom:4px">Sign in to ${esc(ha.host)}</div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:12px">${esc(ha.realm)}</div>
          <input id="httpauth-user" class="text-input" style="width:100%;margin-bottom:8px" placeholder="Username" />
          <input id="httpauth-pass" class="text-input" type="password" style="width:100%;margin-bottom:12px" placeholder="Password" />
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button class="btn" id="ha-cancel">Cancel</button>
            <button class="btn primary" id="ha-submit">Sign In</button>
          </div>
        </div>
      </div>
    `);
  }

  if (s.pendingPasskeyPrompt) {
    const pk = s.pendingPasskeyPrompt;
    const headerTitle =
      pk.mode === 'create'
        ? 'Save Passkey'
        : pk.mode === 'hardware-waiting'
          ? 'Waiting for USB Security Key…'
          : 'Sign in with Passkey';
    parts.push(`
      <div class="modal-backdrop" id="passkey-backdrop">
        <div class="modal-card" style="max-width:440px">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <span class="passkey-badge-icon">${SVG_ICONS.lock}</span>
            <div>
              <div style="font-weight:600;font-size:15px">${headerTitle}</div>
              <div style="font-size:12px;color:var(--muted)">${esc(pk.rpName || pk.rpId)} · ${esc(pk.rpId)}</div>
            </div>
          </div>
          ${
            pk.mode === 'hardware-waiting'
              ? `<div class="set-group" style="margin:10px 0">
                   <div class="set-row"><div><div class="set-label">Insert and touch your USB FIDO2 security key</div><div class="set-desc">Waiting for hardware key response for ${esc(pk.rpId)}…</div></div></div>
                 </div>
                 <div style="font-size:12px;color:var(--muted);margin-bottom:12px">Note: On Linux, Electron does not provide an OS passkey dialog or Chrome’s phone/tablet QR prompt (“other devices”). If your passkey lives on a phone or OS keychain, click Cancel and use another sign-in option (e.g. More options on GitHub), or save a passkey directly in Breeze.</div>
                 <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
                   <button class="btn primary" id="pk-cancel">Cancel</button>
                 </div>`
              : pk.mode === 'create'
                ? pk.excluded
                  ? `<div class="set-group" style="margin:10px 0"><div class="set-row"><div><div class="set-label">Passkey already saved in Breeze</div><div class="set-desc">This site already has a Breeze passkey for this account, or you can use a USB security key.</div></div></div></div>
                     <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
                       <button class="btn" id="pk-cancel">Cancel</button>
                       <button class="btn primary" id="pk-hardware">Use USB Security Key</button>
                     </div>`
                  : `<div class="set-group" style="margin:10px 0">
                       <div class="set-row"><div><div class="set-label">${esc(pk.userDisplayName || pk.userName || 'Passkey')}</div><div class="set-desc">${esc(pk.userName || pk.origin)}</div></div></div>
                     </div>
                     <div style="font-size:12px;color:var(--muted);margin-bottom:12px">Stored encrypted in Breeze Passkey Vault (or register an external USB FIDO2 key).</div>
                     <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
                       <button class="btn" id="pk-cancel">Cancel</button>
                       <button class="btn" id="pk-hardware">Use USB Security Key</button>
                       <button class="btn primary" id="pk-save">Save Passkey</button>
                     </div>`
                : `<div class="set-group" style="margin:10px 0">
                     ${
                       pk.candidates.length
                         ? pk.candidates
                             .map(
                               (c) => `<div class="set-row" style="cursor:pointer" data-pk-select="${esc(c.id)}"><div><div class="set-label">${esc(c.userDisplayName || c.userName)}</div><div class="set-desc">${esc(c.userName)} · ${esc(c.rpId)}</div></div><button class="btn primary" data-pk-select="${esc(c.id)}">Continue</button></div>`
                             )
                             .join('')
                         : `<div class="set-row"><div><div class="set-label">No Breeze passkey saved for ${esc(pk.rpId)}</div><div class="set-desc">Use a plugged-in USB FIDO2 security key, or click Cancel and pick another sign-in option (phone/QR & OS passkey dialogs are not supported in Electron on Linux).</div></div></div>`
                     }
                   </div>
                   <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
                     <button class="btn" id="pk-cancel">Cancel</button>
                     <button class="btn" id="pk-hardware">Use USB Security Key</button>
                   </div>`
          }
        </div>
      </div>
    `);
  }

  if (newSpaceOpen || editSpaceOpen) {
    const isEdit = editSpaceOpen;
    const modalTitle = isEdit ? 'Edit Space' : 'New Space';
    const curName = isEdit ? editSpaceName : newSpaceName;
    const curIcon = isEdit ? editSpaceIcon : newSpaceIcon;
    const curColour = isEdit ? editSpaceColour : newSpaceColour;
    const swatchesDisabled = isEdit && editSpaceIsDefault;
    parts.push(`
      <div class="modal-backdrop" id="spacemodal-backdrop">
        <div class="modal-card" style="max-width:420px">
          <div style="font-weight:600;font-size:15px;margin-bottom:10px">${modalTitle}</div>
          <input id="spacemodal-input" class="text-input" style="width:100%;margin-bottom:12px" placeholder="Space name (e.g. Work, Research)" value="${esc(curName)}" />
          <div style="font-size:11.5px;color:var(--muted);margin-bottom:6px">Icon</div>
          <div class="icon-picker-grid" style="margin-bottom:12px">
            ${SPACE_ICON_CHOICES.map(
              (k) => `<button class="icon-choice ${curIcon === k ? 'selected' : ''}" data-space-icon="${k}" title="${k}">${renderSpaceIcon(k)}</button>`
            ).join('')}
          </div>
          <div style="font-size:11.5px;color:var(--muted);margin-bottom:6px">Accent${swatchesDisabled ? ' (Personal space stays neutral)' : ''}</div>
          <div class="swatch-row" ${swatchesDisabled ? 'style="opacity:0.45;pointer-events:none"' : ''}>
            ${SPACE_COLORS.slice(1)
              .map(
                (col, i) =>
                  `<button class="swatch ${curColour === i + 1 ? 'selected' : ''}" data-space-colour="${i + 1}" style="background:${col}" title="Color ${i + 1}"></button>`
              )
              .join('')}
          </div>
          ${
            isEdit && !editSpaceIsDefault
              ? `<label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12.5px;color:var(--ink);cursor:pointer"><input type="checkbox" id="spacemodal-sharesignin" ${editSpaceSharesSignIns ? 'checked' : ''} /> Share cookies & sign-ins with Personal space</label>`
              : ''
          }
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
            <button class="btn" id="spacemodal-cancel">Cancel</button>
            <button class="btn primary" id="spacemodal-submit">${isEdit ? 'Save Changes' : 'Create Space'}</button>
          </div>
        </div>
      </div>
    `);
  }

  if (renameTabId) {
    parts.push(`
      <div class="modal-backdrop" id="renametab-backdrop">
        <div class="modal-card" style="max-width:420px">
          <div style="font-weight:600;font-size:15px;margin-bottom:10px">Rename Tab</div>
          <input id="renametab-input" class="text-input" style="width:100%;margin-bottom:12px" placeholder="Custom tab name (leave empty to reset)" value="${esc(renameTabValue)}" />
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button class="btn" id="renametab-reset">Reset</button>
            <button class="btn" id="renametab-cancel">Cancel</button>
            <button class="btn primary" id="renametab-save">Save</button>
          </div>
        </div>
      </div>
    `);
  }

  if (unveilOpen && host) {
    const veils = s.curtainByHost[host] ?? [];
    parts.push(`
      <div class="modal-backdrop" id="unveil-backdrop">
        <div class="modal-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><strong>Hidden Elements on ${esc(host)}</strong><button class="btn" id="unveil-clear">Show All</button></div>
          <div class="set-group">${veils.length ? veils.map((v) => `<div class="set-row"><div><div class="set-label">${esc(v.label)}</div><div class="set-desc">${esc(v.selector)}</div></div><button class="btn" data-unhide="${esc(v.selector)}">Unhide</button></div>`).join('') : '<div class="set-row"><span class="set-label">None</span></div>'}</div>
        </div>
      </div>
    `);
  }

  if (s.find.active) {
    parts.push(`
      <div class="find-bar">
        <input id="find-input" class="text-input" placeholder="Find on page…" value="${esc(s.find.query)}" style="width:190px" />
        <span style="font-size:12px;color:var(--muted);min-width:44px;text-align:center">${s.find.totalMatches ? `${s.find.matchOrdinal}/${s.find.totalMatches}` : '0/0'}</span>
        <button class="nav-btn" id="find-prev">↑</button>
        <button class="nav-btn" id="find-next">↓</button>
        <button class="nav-btn" id="find-close">×</button>
      </div>
    `);
  }

  if (s.pendingPasswordSave) {
    const pw = s.pendingPasswordSave;
    parts.push(`
      <div class="save-password-banner">
        <div style="font-weight:600;margin-bottom:4px">Save password for ${esc(pw.host)}?</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px">${esc(pw.user || '(no username)')}</div>
        ${!s.platformInfo.safeStorageAvailable ? '<div style="font-size:11px;color:var(--unsafe);margin-bottom:8px">Warning: OS keyring unavailable — stored unencrypted on disk.</div>' : ''}
        <div style="display:flex;gap:6px;justify-content:flex-end">
          <button class="btn" id="pw-never">Never</button>
          <button class="btn" id="pw-dismiss">Not Now</button>
          <button class="btn primary" id="pw-save">Save</button>
        </div>
      </div>
    `);
  } else if (s.pendingPasswordFill) {
    const pf = s.pendingPasswordFill;
    parts.push(`
      <div class="save-password-banner">
        <div style="font-weight:600;margin-bottom:4px">Fill saved login for ${esc(pf.host)}?</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px">${esc(pf.user || '(saved account)')}</div>
        <div style="display:flex;gap:6px;justify-content:flex-end">
          <button class="btn" id="pw-fill-dismiss">Dismiss</button>
          <button class="btn primary" id="pw-fill-confirm">Fill Password</button>
        </div>
      </div>
    `);
  }

  if (s.peek) {
    parts.push(`<div class="peek-header"><span>${s.peek.loading ? 'Loading… ' : ''}${esc(s.peek.title)}</span><div><button class="btn" id="peek-promote">Open in Tab</button> <button class="btn" id="peek-close">×</button></div></div>`);
  }

  if (s.hidingMode) {
    parts.push(`<div class="hiding-banner"><span>Click any element to hide · Esc to cancel</span><button class="btn" id="hide-done">Done</button></div>`);
  }

  let mainLayer = overlayRoot.querySelector('#overlay-main-layer') as HTMLElement | null;
  let toastLayer = overlayRoot.querySelector('#overlay-toast-layer') as HTMLElement | null;
  if (!mainLayer || !toastLayer) {
    overlayRoot.innerHTML = '<div id="overlay-main-layer"></div><div id="overlay-toast-layer"></div>';
    mainLayer = overlayRoot.querySelector('#overlay-main-layer') as HTMLElement;
    toastLayer = overlayRoot.querySelector('#overlay-toast-layer') as HTMLElement;
  }

  mainLayer.innerHTML = parts.join('');
  reconcileToastLayer(toastLayer, s);
  wireOverlayHandlers(mainLayer, s, host);
  syncOverlayPresence();
}

function wireTabDragHandlers(container: Element, s: BrowserStatePayload): void {
  const draggableEls = Array.from(container.querySelectorAll('[data-tab-id]')) as HTMLElement[];
  for (const el of draggableEls) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button')) return;
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events without active pointerId
      }
      const tabId = el.dataset.tabId!;
      const listKind = el.dataset.listKind ?? 'regular';
      const isHorizontal = el.classList.contains('tab-pill') || el.classList.contains('pin-tile');
      const startX = e.clientX;
      const startY = e.clientY;
      let activeDrag = false;
      let dropTarget: HTMLElement | null = null;
      let dropPos: 'before' | 'after' = 'before';

      const clearDrops = () => {
        container.querySelectorAll('.drop-before, .drop-after, .dragging').forEach((n) => {
          n.classList.remove('drop-before', 'drop-after', 'dragging');
        });
      };

      const onMove = (ev: PointerEvent) => {
        if (!activeDrag && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        if (!activeDrag) {
          activeDrag = true;
          activeTabDrag = true;
          el.classList.add('dragging');
        }
        const targetKind = listKind === 'essential' ? 'essential' : listKind === 'pin' ? 'pin' : 'regular';
        const candidates = Array.from(container.querySelectorAll(`[data-tab-id]`)) as HTMLElement[];
        let best: HTMLElement | null = null;
        let bestDist = Infinity;
        let bestPos: 'before' | 'after' = 'before';

        for (const cand of candidates) {
          if (cand === el) continue;
          const r = cand.getBoundingClientRect();
          const candHorizontal = cand.classList.contains('tab-pill') || cand.classList.contains('zen-tile') || cand.classList.contains('pin-tile');
          if (candHorizontal) {
            if (ev.clientY < r.top - 16 || ev.clientY > r.bottom + 16) continue;
            const dist = Math.hypot(ev.clientX - (r.left + r.width / 2), ev.clientY - (r.top + r.height / 2));
            if (dist < bestDist) {
              bestDist = dist;
              best = cand;
              bestPos = ev.clientX < r.left + r.width / 2 ? 'before' : 'after';
            }
          } else {
            const dist = Math.abs(ev.clientY - (r.top + r.height / 2));
            if (ev.clientX >= r.left - 30 && ev.clientX <= r.right + 30 && dist < bestDist) {
              bestDist = dist;
              best = cand;
              bestPos = ev.clientY < r.top + r.height / 2 ? 'before' : 'after';
            }
          }
        }
        void targetKind;

        container.querySelectorAll('.drop-before, .drop-after').forEach((n) => {
          n.classList.remove('drop-before', 'drop-after');
        });
        dropTarget = best;
        dropPos = bestPos;
        if (dropTarget) {
          dropTarget.classList.add(dropPos === 'before' ? 'drop-before' : 'drop-after');
        }
      };

      const finish = (commitDrag: boolean) => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        try {
          if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        clearDrops();
        const wasDragging = activeDrag;
        activeDrag = false;
        activeTabDrag = false;
        if (commitDrag && wasDragging && dropTarget) {
          const targetId = dropTarget.dataset.tabId!;
          const dropKind = (dropTarget.dataset.listKind as 'essential' | 'pin' | 'regular' | undefined) ?? undefined;
          if (targetId && targetId !== tabId) {
            if (dropPos === 'before') {
              void window.searchUI.action('tab:reorder', { id: tabId, beforeId: targetId, targetKind: dropKind });
            } else {
              void window.searchUI.action('tab:reorder', { id: tabId, beforeId: null, afterId: targetId, targetKind: dropKind });
            }
          }
        } else if (commitDrag && !wasDragging) {
          void window.searchUI.action('tab:select', { id: tabId, fromClick: true });
        }
        if (deferredState) {
          const pending = deferredState;
          deferredState = null;
          render(pending);
        }
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onCancel);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });

    el.addEventListener('dblclick', (e) => {
      if (!s.prefs.clickTabRenames) return;
      e.stopPropagation();
      if (el.dataset.tabId) void window.searchUI.action('view:renameTab', { id: el.dataset.tabId });
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      void window.searchUI.action('tab:contextMenu', { id: el.dataset.tabId });
    });

    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void window.searchUI.action('tab:close', { id: el.dataset.tabId });
      }
    });
  }

  container.querySelectorAll('[data-close-tab]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      void window.searchUI.action('tab:close', { id: (el as HTMLElement).dataset.closeTab });
    });
  });

  container.querySelectorAll('[data-group-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      void window.searchUI.action('group:toggle', { id: (el as HTMLElement).dataset.groupToggle });
    });
  });

  container.querySelectorAll('[data-space-id]').forEach((el) => {
    const h = el as HTMLElement;
    el.addEventListener('click', () => {
      void window.searchUI.action('space:switch', {
        id: h.dataset.spaceId,
        fromSidebar: h.dataset.fromSidebar === '1',
      });
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void window.searchUI.action('space:contextMenu', { id: h.dataset.spaceId });
    });
  });

  container.querySelector('#btn-new-space')?.addEventListener('click', () => {
    void window.searchUI.action('view:newSpace');
  });
}

function wireChromeHandlers(s: BrowserStatePayload): void {
  chromeRoot.querySelectorAll('[data-ext-open]').forEach((el) => {
    el.addEventListener('click', () => {
      void window.searchUI.action('ext:open', { id: (el as HTMLElement).dataset.extOpen });
    });
  });

  chromeRoot.querySelectorAll('[data-split-focus]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      void window.searchUI.action('tab:select', { id: (el as HTMLElement).dataset.splitFocus });
    });
  });
  chromeRoot.querySelectorAll('[data-split-move]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = activeTab(s);
      const sp = cur ? s.splits.find((x) => x.tabs.includes(cur.id)) : null;
      if (!sp) return;
      const h = el as HTMLElement;
      void window.searchUI.action('split:movePane', { id: sp.id, tabId: h.dataset.splitMove, delta: Number(h.dataset.delta) });
    });
  });
  chromeRoot.querySelectorAll('[data-split-leave]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      void window.searchUI.action('split:leave', { tabId: (el as HTMLElement).dataset.splitLeave });
    });
  });
  chromeRoot.querySelector('#btn-split-even')?.addEventListener('click', () => {
    const cur = activeTab(s);
    const sp = cur ? s.splits.find((x) => x.tabs.includes(cur.id)) : null;
    if (sp) void window.searchUI.action('split:resize', { id: sp.id, sizes: sp.tabs.map(() => 1 / sp.tabs.length) });
  });
  chromeRoot.querySelector('#btn-split-widen-left')?.addEventListener('click', () => {
    const cur = activeTab(s);
    const sp = cur ? s.splits.find((x) => x.tabs.includes(cur.id)) : null;
    if (sp && sp.sizes.length === 2) {
      const left = Math.min(0.85, (sp.sizes[0] ?? 0.5) + 0.08);
      void window.searchUI.action('split:resize', { id: sp.id, sizes: [left, 1 - left] });
    }
  });
  chromeRoot.querySelector('#btn-split-widen-right')?.addEventListener('click', () => {
    const cur = activeTab(s);
    const sp = cur ? s.splits.find((x) => x.tabs.includes(cur.id)) : null;
    if (sp && sp.sizes.length === 2) {
      const left = Math.max(0.15, (sp.sizes[0] ?? 0.5) - 0.08);
      void window.searchUI.action('split:resize', { id: sp.id, sizes: [left, 1 - left] });
    }
  });
  chromeRoot.querySelectorAll('#btn-open-omnibox, .zen-url-bar').forEach((el) => {
    el.addEventListener('click', () => {
      modalSessionCounter++;
      void window.searchUI.action('omnibox:open', { overPage: true });
    });
  });

  wireTabDragHandlers(chromeRoot, s);

  chromeRoot.querySelectorAll('[data-bm-url]').forEach((el) => {
    el.addEventListener('click', () => {
      void window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.bmUrl });
    });
  });

  chromeRoot.querySelector('#btn-downloads-pop')?.addEventListener('click', () => {
    if (s.prefs.downloadsOpening === 'tab') {
      void window.searchUI.action('tab:openUrl', { url: 'breeze://downloads' });
    } else {
      void window.searchUI.action('view:downloadsPopover');
    }
  });

  chromeRoot.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => {
      const h = el as HTMLElement;
      const act = h.dataset.action!;
      if (act === 'tab:openUrl') void window.searchUI.action('tab:openUrl', { url: h.dataset.url });
      else if (act === 'command:run') void window.searchUI.action('command:run', { id: h.dataset.cmd });
      else if (act === 'tab:new') void window.searchUI.action('tab:new', { fromSidebar: h.dataset.fromSidebar === '1' });
      else void window.searchUI.action(act);
    });
  });

  chromeRoot.querySelectorAll('[data-dbl-max]').forEach((el) => {
    el.addEventListener('dblclick', (e) => {
      if (e.target === el) void window.searchUI.action('window:maximize');
    });
  });

  const resize = chromeRoot.querySelector('#sidebar-resize') as HTMLElement | null;
  resize?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = s.prefs.columnWidth;
    const onMove = (ev: MouseEvent) => {
      const delta = s.prefs.sidePosition === 'left' ? ev.clientX - startX : startX - ev.clientX;
      const next = Math.max(180, Math.min(380, startW + delta));
      void window.searchUI.action('prefs:update', { columnWidth: next });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

function wireOverlayHandlers(container: HTMLElement, s: BrowserStatePayload, host: string): void {
  const fl = container.querySelector('#floating-sidebar-wrap') as HTMLElement | null;
  if (fl) {
    let lastKeepAliveAt = 0;
    const bumpFloatingKeepAlive = () => {
      const now = Date.now();
      if (now - lastKeepAliveAt >= 120) {
        lastKeepAliveAt = now;
        void window.searchUI.action('floatingSidebar:keepAlive');
      }
    };
    fl.addEventListener('pointerdown', bumpFloatingKeepAlive, true);
    fl.addEventListener('wheel', bumpFloatingKeepAlive, { passive: true, capture: true });
    fl.addEventListener('contextmenu', bumpFloatingKeepAlive, true);
    wireTabDragHandlers(fl, s);
    fl.querySelector('#btn-open-omnibox')?.addEventListener('click', () => {
      modalSessionCounter++;
      void window.searchUI.action('omnibox:open', { overPage: true });
    });
    fl.querySelector('#btn-downloads-pop')?.addEventListener('click', () => {
      if (s.prefs.downloadsOpening === 'tab') {
        void window.searchUI.action('tab:openUrl', { url: 'breeze://downloads' });
      } else {
        void window.searchUI.action('view:downloadsPopover');
      }
    });
    fl.querySelectorAll('[data-bm-url]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action('tab:openUrl', { url: (el as HTMLElement).dataset.bmUrl });
      });
    });
    fl.querySelectorAll('[data-ext-open]').forEach((el) => {
      el.addEventListener('click', () => {
        void window.searchUI.action('ext:open', { id: (el as HTMLElement).dataset.extOpen });
      });
    });
    fl.querySelectorAll('[data-action]').forEach((el) => {
      el.addEventListener('click', () => {
        const h = el as HTMLElement;
        const act = h.dataset.action!;
        if (act === 'tab:openUrl') void window.searchUI.action('tab:openUrl', { url: h.dataset.url });
        else if (act === 'command:run') void window.searchUI.action('command:run', { id: h.dataset.cmd });
        else if (act === 'tab:new') void window.searchUI.action('tab:new', { fromSidebar: true });
        else void window.searchUI.action(act);
      });
    });
  }

  container.querySelector('#downloads-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'downloads-backdrop') {
      downloadsPopoverOpen = false;
      renderOverlays(s);
    }
  });
  container.querySelector('#dl-open-tab')?.addEventListener('click', () => {
    downloadsPopoverOpen = false;
    renderOverlays(s);
    void window.searchUI.action('tab:openUrl', { url: 'breeze://downloads' });
  });
  container.querySelectorAll('[data-dl-cancel]').forEach((el) =>
    el.addEventListener('click', () => void window.searchUI.action('download:cancel', { id: (el as HTMLElement).dataset.dlCancel }))
  );
  container.querySelectorAll('[data-dl-dismiss]').forEach((el) =>
    el.addEventListener('click', () => void window.searchUI.action('download:dismiss', { id: (el as HTMLElement).dataset.dlDismiss }))
  );
  container.querySelectorAll('[data-dl-open]').forEach((el) =>
    el.addEventListener('click', () => {
      downloadsPopoverOpen = false;
      renderOverlays(s);
      void window.searchUI.action('download:open', { path: (el as HTMLElement).dataset.dlOpen });
    })
  );

  container.querySelector('#omnibox-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'omnibox-backdrop') void window.searchUI.action('omnibox:close');
  });
  wireOmniboxInputs(container);

  const scBackdrop = container.querySelector('#sitecard-backdrop');
  const closeSiteCardNow = () => {
    scBackdrop?.remove();
    void window.searchUI.action('siteCard:close');
  };
  scBackdrop?.addEventListener('pointerdown', (e) => {
    if (!(e.target as HTMLElement).closest('.popover')) {
      e.preventDefault();
      closeSiteCardNow();
    }
  });
  container.querySelector('#sc-shield')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('shield:toggleHost', { host }); });
  container.querySelector('#sc-bm')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('bookmark:toggleActive'); });
  container.querySelector('#sc-reader')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('reader:toggle'); });
  container.querySelector('#sc-dusk')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('dusk:toggleSite'); });
  container.querySelector('#sc-hide')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('curtain:startPicker'); });
  container.querySelector('#sc-unveil')?.addEventListener('click', () => { unveilOpen = true; closeSiteCardNow(); renderOverlays(s); });
  container.querySelector('#sc-z-out')?.addEventListener('click', () => void window.searchUI.action('tab:zoom', { delta: -0.1 }));
  container.querySelector('#sc-z-in')?.addEventListener('click', () => void window.searchUI.action('tab:zoom', { delta: 0.1 }));
  container.querySelector('#sc-split')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('command:run', { id: 'tabs.split' }); });
  container.querySelector('#sc-copy-clean')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('page:copyCleanLink'); });
  container.querySelector('#sc-devtools')?.addEventListener('click', () => { closeSiteCardNow(); void window.searchUI.action('page:devtools'); });
  container.querySelector('#sc-perms-clear')?.addEventListener('click', () => {
    void window.searchUI.action('permission:clearOrigin', { origin: activeTab(s)?.url });
  });
  container.querySelectorAll('[data-sc-perm]').forEach((el) => {
    el.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      const perm = sel.dataset.scPerm!;
      const decision = sel.value === 'allow' || sel.value === 'deny' ? sel.value : null;
      void window.searchUI.action('permission:set', { origin: activeTab(s)?.url, permission: perm, decision });
    });
  });

  container.querySelector('#pm-deny')?.addEventListener('click', () => {
    void window.searchUI.action('permission:respond', { requestId: s.pendingPermissionPrompt?.requestId, allow: false, remember: true });
  });
  container.querySelector('#pm-allow-once')?.addEventListener('click', () => {
    void window.searchUI.action('permission:respond', { requestId: s.pendingPermissionPrompt?.requestId, allow: true, remember: false });
  });
  container.querySelector('#pm-allow')?.addEventListener('click', () => {
    void window.searchUI.action('permission:respond', { requestId: s.pendingPermissionPrompt?.requestId, allow: true, remember: true });
  });

  container.querySelector('#ea-cancel')?.addEventListener('click', () => void window.searchUI.action('externalApp:respond', { allow: false }));
  container.querySelector('#ea-open')?.addEventListener('click', () => void window.searchUI.action('externalApp:respond', { allow: true }));

  const haUser = container.querySelector('#httpauth-user') as HTMLInputElement | null;
  const haPass = container.querySelector('#httpauth-pass') as HTMLInputElement | null;
  if (haUser) haUser.focus();
  container.querySelector('#ha-cancel')?.addEventListener('click', () => {
    void window.searchUI.action('httpAuth:respond', { requestId: s.pendingHttpAuthPrompt?.requestId, submit: false });
  });
  const submitHttpAuth = () => {
    void window.searchUI.action('httpAuth:respond', {
      requestId: s.pendingHttpAuthPrompt?.requestId,
      submit: true,
      username: haUser?.value ?? '',
      password: haPass?.value ?? '',
    });
  };
  container.querySelector('#ha-submit')?.addEventListener('click', submitHttpAuth);
  haPass?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitHttpAuth(); });

  container.querySelector('#passkey-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'passkey-backdrop') void window.searchUI.action('passkey:cancel');
  });
  container.querySelector('#pk-cancel')?.addEventListener('click', () => void window.searchUI.action('passkey:cancel'));
  container.querySelector('#pk-hardware')?.addEventListener('click', () => {
    void window.searchUI.action('passkey:useHardwareKey', { requestId: s.pendingPasskeyPrompt?.requestId });
  });
  container.querySelector('#pk-save')?.addEventListener('click', () => {
    void window.searchUI.action('passkey:confirmCreate', { requestId: s.pendingPasskeyPrompt?.requestId });
  });
  container.querySelectorAll('[data-pk-select]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      void window.searchUI.action('passkey:select', {
        requestId: s.pendingPasskeyPrompt?.requestId,
        credentialId: (el as HTMLElement).dataset.pkSelect,
      });
    });
  });

  const submitSpaceModal = () => {
    if (editSpaceOpen) {
      const id = editSpaceId;
      const name = editSpaceName.trim() || 'Space';
      const colour = editSpaceIsDefault ? 0 : editSpaceColour;
      const icon = editSpaceIcon;
      const sharesSignIns = editSpaceIsDefault ? false : editSpaceSharesSignIns;
      editSpaceOpen = false;
      renderOverlays(s);
      void window.searchUI.action('space:update', { id, name, colour, icon, sharesSignIns });
    } else if (newSpaceOpen) {
      const name = newSpaceName.trim() || `Space ${s.spaces.length + 1}`;
      newSpaceOpen = false;
      renderOverlays(s);
      void window.searchUI.action('space:create', { name, colour: newSpaceColour, icon: newSpaceIcon });
    }
  };
  const spaceModalInp = container.querySelector('#spacemodal-input') as HTMLInputElement | null;
  if (spaceModalInp) {
    spaceModalInp.focus();
    if (editSpaceOpen) spaceModalInp.select();
    spaceModalInp.addEventListener('input', () => {
      if (editSpaceOpen) editSpaceName = spaceModalInp.value;
      else newSpaceName = spaceModalInp.value;
    });
    spaceModalInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitSpaceModal();
    });
  }
  container.querySelector('#spacemodal-sharesignin')?.addEventListener('change', (e) => {
    editSpaceSharesSignIns = (e.target as HTMLInputElement).checked;
  });
  container.querySelectorAll('[data-space-icon]').forEach((el) => {
    el.addEventListener('click', () => {
      const icon = (el as HTMLElement).dataset.spaceIcon || 'briefcase';
      if (editSpaceOpen) editSpaceIcon = icon;
      else newSpaceIcon = icon;
      renderOverlays(s);
    });
  });
  container.querySelectorAll('[data-space-colour]').forEach((el) => {
    el.addEventListener('click', () => {
      const col = Number((el as HTMLElement).dataset.spaceColour) || 1;
      if (editSpaceOpen) editSpaceColour = col;
      else newSpaceColour = col;
      renderOverlays(s);
    });
  });
  const closeSpaceModal = () => {
    newSpaceOpen = false;
    editSpaceOpen = false;
    renderOverlays(s);
  };
  container.querySelector('#spacemodal-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'spacemodal-backdrop') closeSpaceModal();
  });
  container.querySelector('#spacemodal-cancel')?.addEventListener('click', closeSpaceModal);
  container.querySelector('#spacemodal-submit')?.addEventListener('click', submitSpaceModal);

  const renameInp = container.querySelector('#renametab-input') as HTMLInputElement | null;
  if (renameInp) {
    renameInp.focus();
    renameInp.select();
    renameInp.addEventListener('input', () => { renameTabValue = renameInp.value; });
    renameInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && renameTabId) {
        const id = renameTabId;
        const name = renameInp.value.trim() || null;
        renameTabId = null;
        renderOverlays(s);
        void window.searchUI.action('tab:rename', { id, name });
      }
    });
  }
  container.querySelector('#renametab-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'renametab-backdrop') { renameTabId = null; renderOverlays(s); }
  });
  container.querySelector('#renametab-cancel')?.addEventListener('click', () => { renameTabId = null; renderOverlays(s); });
  container.querySelector('#renametab-reset')?.addEventListener('click', () => {
    const id = renameTabId;
    renameTabId = null;
    renderOverlays(s);
    if (id) void window.searchUI.action('tab:rename', { id, name: null });
  });
  container.querySelector('#renametab-save')?.addEventListener('click', () => {
    const id = renameTabId;
    const name = renameTabValue.trim() || null;
    renameTabId = null;
    renderOverlays(s);
    if (id) void window.searchUI.action('tab:rename', { id, name });
  });

  container.querySelector('#unveil-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'unveil-backdrop') { unveilOpen = false; renderOverlays(s); }
  });
  container.querySelector('#unveil-clear')?.addEventListener('click', () => { unveilOpen = false; renderOverlays(s); void window.searchUI.action('curtain:clearHost', { host }); });
  container.querySelectorAll('[data-unhide]').forEach((el) => {
    el.addEventListener('click', () => void window.searchUI.action('curtain:unhide', { host, selector: (el as HTMLElement).dataset.unhide }));
  });

  const findInput = container.querySelector('#find-input') as HTMLInputElement | null;
  if (findInput) {
    findInput.focus();
    findInput.addEventListener('input', () => void window.searchUI.action('find:query', { query: findInput.value }));
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void window.searchUI.action('find:step', { forward: !e.shiftKey });
      if (e.key === 'Escape') void window.searchUI.action('find:close');
    });
  }
  container.querySelector('#find-prev')?.addEventListener('click', () => void window.searchUI.action('find:step', { forward: false }));
  container.querySelector('#find-next')?.addEventListener('click', () => void window.searchUI.action('find:step', { forward: true }));
  container.querySelector('#find-close')?.addEventListener('click', () => void window.searchUI.action('find:close'));

  container.querySelector('#pw-save')?.addEventListener('click', () => void window.searchUI.action('vault:acceptPending'));
  container.querySelector('#pw-never')?.addEventListener('click', () => void window.searchUI.action('vault:neverPending'));
  container.querySelector('#pw-dismiss')?.addEventListener('click', () => void window.searchUI.action('vault:dismissPending'));
  container.querySelector('#pw-fill-confirm')?.addEventListener('click', () => void window.searchUI.action('vault:confirmFill'));
  container.querySelector('#pw-fill-dismiss')?.addEventListener('click', () => void window.searchUI.action('vault:dismissFill'));

  container.querySelector('#switcher-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'switcher-backdrop') {
      void window.searchUI.action('switcher:cancel');
    }
  });
  container.querySelectorAll('[data-switch-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      void window.searchUI.action('switcher:select', { id: (el as HTMLElement).dataset.switchTab });
    });
  });

  container.querySelector('#peek-promote')?.addEventListener('click', () => void window.searchUI.action('peek:promote'));
  container.querySelector('#peek-close')?.addEventListener('click', () => void window.searchUI.action('peek:close'));
  container.querySelector('#hide-done')?.addEventListener('click', () => void window.searchUI.action('curtain:stopPicker'));
}

function wireOmniboxInputs(container: Element): void {
  const input = container.querySelector('#omnibox-input') as HTMLInputElement | null;
  const suggestBox = container.querySelector('#suggest-box') as HTMLElement | null;
  if (!input || !suggestBox) return;

  input.focus();
  if (omniboxText) input.select();

  const useSuggestion = (sg: Suggestion, shift = false) => {
    if (sg.kind === 'command' && sg.commandId) {
      void window.searchUI.action('omnibox:close');
      void window.searchUI.action('command:run', { id: sg.commandId });
      return;
    }
    if (sg.kind === 'open' && sg.tabId) {
      void window.searchUI.action('tab:select', { id: sg.tabId });
      void window.searchUI.action('omnibox:close');
      return;
    }
    void window.searchUI.action('omnibox:submit', { text: sg.url, shift });
  };

  const updateSuggestions = async () => {
    suggestions = await window.searchUI.suggest(input.value);
    pickedSuggestion = -1;
    if (!suggestions.length || !input.value.trim()) {
      suggestBox.style.display = 'none';
      suggestBox.innerHTML = '';
      return;
    }
    suggestBox.style.display = 'block';
    suggestBox.innerHTML = suggestions
      .map(
        (sg, i) => `
      <div class="suggest-item ${i === pickedSuggestion ? 'selected' : ''}" data-sg-idx="${i}">
        <span class="suggest-kind">${esc(sg.kind)}</span>
        <div style="min-width:0;flex:1">
          <div class="suggest-title">${esc(sg.title)}</div>
          <div class="suggest-sub">${esc(sg.url)}</div>
        </div>
        ${sg.shortcut ? `<span class="suggest-shortcut">${esc(sg.shortcut)}</span>` : ''}
      </div>
    `
      )
      .join('');
    suggestBox.querySelectorAll('[data-sg-idx]').forEach((el) => {
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const sg = suggestions[Number((el as HTMLElement).dataset.sgIdx)];
        if (sg) useSuggestion(sg);
      });
    });
  };

  input.addEventListener('input', () => {
    omniboxText = input.value;
    void updateSuggestions();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      void window.searchUI.action('omnibox:close');
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (suggestions.length) pickedSuggestion = Math.min(suggestions.length - 1, pickedSuggestion + 1);
      suggestBox.querySelectorAll('.suggest-item').forEach((n, i) => n.classList.toggle('selected', i === pickedSuggestion));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (suggestions.length) pickedSuggestion = Math.max(-1, pickedSuggestion - 1);
      suggestBox.querySelectorAll('.suggest-item').forEach((n, i) => n.classList.toggle('selected', i === pickedSuggestion));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      // A highlighted row always wins; otherwise the "Return takes the top
      // suggestion" preference may promote the first row. Typed text is the
      // fallback so address commands still run through submitAddress.
      const picked = pickedSuggestion >= 0 ? suggestions[pickedSuggestion] : null;
      const top = !e.shiftKey && state?.prefs.returnTakesTopSuggestion ? suggestions[0] : null;
      const sel = picked ?? top;
      if (sel) useSuggestion(sel, e.shiftKey);
      else void window.searchUI.action('omnibox:submit', { text: input.value, shift: e.shiftKey });
    }
  });
}

function render(s: BrowserStatePayload): void {
  if (activeTabDrag) {
    deferredState = s;
    return;
  }
  state = s;
  applyThemeVariables(s);
  if (APP_MODE === 'overlay') {
    chromeRoot.innerHTML = '';
    renderOverlays(s);
  } else {
    overlayRoot.innerHTML = '';
    renderChrome(s);
  }
}

window.addEventListener('keyup', (e) => {
  if (state?.switcherOpen && (e.key === 'Control' || !e.ctrlKey)) {
    void window.searchUI.action('switcher:select');
  }
}, true);

window.addEventListener('mousemove', (e) => {
  if (state?.switcherOpen && !e.ctrlKey) {
    void window.searchUI.action('switcher:select');
  }
}, { passive: true });

window.addEventListener('keydown', (e) => {
  if (APP_MODE === 'chrome' && recordingShortcutId && state) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      recordingShortcutId = null;
      const slot = chromeRoot.querySelector('#stage-slot') as HTMLElement | null;
      if (slot && activeTab(state)?.internalPage?.kind === 'settings') renderInternalPage(slot, state, 'settings');
      return;
    }
    const combo = formatKeyEventCombo(e);
    if (combo) {
      const next = { ...(state.prefs.shortcuts ?? {}), [recordingShortcutId]: combo };
      recordingShortcutId = null;
      void window.searchUI.action('prefs:update', { shortcuts: next });
    }
    return;
  }
}, true);

window.searchUI.onState((next) => {
  const prevOpen = state?.omniboxOpen ?? false;
  if (next.omniboxOpen && !prevOpen) {
    modalSessionCounter++;
    downloadsPopoverOpen = false;
    unveilOpen = false;
    newSpaceOpen = false;
    renameTabId = null;
  }
  render(next);
});

window.searchUI.onRefusal(() => {
  appEl.classList.add('refusal-shake');
  setTimeout(() => appEl.classList.remove('refusal-shake'), 300);
});

if (APP_MODE === 'chrome') {
  window.searchUI.onFocusBlankOmnibox(() => {
    const inp = chromeRoot.querySelector('#omnibox-input') as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.select();
    }
  });
}

if (APP_MODE === 'overlay') {
  overlayRoot.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (
      state?.floatingSidebarOpen &&
      !t.closest('#floating-sidebar-wrap') &&
      !t.closest('.toast-stack') &&
      !t.closest('.modal-card') &&
      !t.closest('.popover')
    ) {
      void window.searchUI.action('floatingSidebar:close');
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state?.pendingPasskeyPrompt) {
      e.preventDefault();
      void window.searchUI.action('passkey:cancel');
      return;
    }
    if (e.key === 'Escape' && (state?.siteCardOpen || unveilOpen || downloadsPopoverOpen || newSpaceOpen || editSpaceOpen || renameTabId)) {
      e.preventDefault();
      unveilOpen = false;
      downloadsPopoverOpen = false;
      newSpaceOpen = false;
      editSpaceOpen = false;
      renameTabId = null;
      if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
      if (state) renderOverlays(state);
    }
  }, true);
  window.searchUI.onOpenSiteCard(() => {
    downloadsPopoverOpen = false;
    unveilOpen = false;
    newSpaceOpen = false;
    editSpaceOpen = false;
    renameTabId = null;
    void window.searchUI.action('view:siteCard');
  });
  window.searchUI.onOpenUnveil(() => {
    unveilOpen = true;
    downloadsPopoverOpen = false;
    newSpaceOpen = false;
    editSpaceOpen = false;
    renameTabId = null;
    if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
    if (state) renderOverlays(state);
  });
  window.searchUI.onOpenDownloadsPopover(() => {
    downloadsPopoverOpen = !downloadsPopoverOpen;
    unveilOpen = false;
    newSpaceOpen = false;
    editSpaceOpen = false;
    renameTabId = null;
    if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
    if (state) renderOverlays(state);
  });
  window.searchUI.onNewSpace(() => {
    newSpaceOpen = true;
    editSpaceOpen = false;
    newSpaceName = '';
    newSpaceColour = ((state?.spaces.length ?? 0) % 5) + 1;
    newSpaceIcon = SPACE_ICON_CHOICES[(state?.spaces.length ?? 0) % SPACE_ICON_CHOICES.length];
    downloadsPopoverOpen = false;
    unveilOpen = false;
    renameTabId = null;
    if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
    if (state) renderOverlays(state);
  });
  window.searchUI.onEditSpace((data) => {
    editSpaceOpen = true;
    newSpaceOpen = false;
    editSpaceId = data.id;
    editSpaceName = data.name;
    editSpaceColour = data.isDefault ? 0 : data.colour || 1;
    editSpaceIcon = data.icon || 'briefcase';
    editSpaceSharesSignIns = data.sharesSignIns;
    editSpaceIsDefault = data.isDefault;
    downloadsPopoverOpen = false;
    unveilOpen = false;
    renameTabId = null;
    if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
    if (state) renderOverlays(state);
  });
  window.searchUI.onRenameTab((data) => {
    renameTabId = data.id;
    renameTabValue = data.name;
    downloadsPopoverOpen = false;
    unveilOpen = false;
    newSpaceOpen = false;
    editSpaceOpen = false;
    if (state?.siteCardOpen) void window.searchUI.action('siteCard:close');
    if (state) renderOverlays(state);
  });
}

document.addEventListener(
  'error',
  (ev) => {
    const img = ev.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('tab-fav') || img.classList.contains('zen-tile-fav')) {
      img.style.display = 'none';
      const fallback = img.nextElementSibling;
      if (fallback instanceof HTMLElement) {
        fallback.style.display = 'inline-flex';
      }
    }
  },
  true
);

void Promise.all([window.searchUI.getState(), window.searchUI.getShortcuts(), window.searchUI.getThemes()]).then(
  ([s, cmds, themes]) => {
    shortcutCatalog = cmds ?? [];
    themeCatalog = themes ?? [];
    if (s) render(s);
  }
);
