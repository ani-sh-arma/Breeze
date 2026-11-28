export type Look = 'light' | 'dark' | 'system';
export type Glyph = 'letters' | 'icons';
export type SidebarPosition = 'left' | 'right';
export type TabLifeHours = 0 | 12 | 24 | 168 | 720;
export type NewTabPlace = 'next' | 'top' | 'end';
export type DownloadsOpening = 'tab' | 'popover' | 'panel';
export type HomeThemeKind = 'off' | 'solid' | 'gradient' | 'custom';

export type SearchEngineId =
  | 'google'
  | 'duckduckgo'
  | 'bing'
  | 'ecosia'
  | 'startpage'
  | 'kagi'
  | 'brave'
  | 'qwant'
  | 'custom';

export type InternalPageKind =
  | 'settings'
  | 'history'
  | 'downloads'
  | 'bookmarks'
  | 'passwords'
  | 'archive'
  | 'import'
  | 'release-notes';

export interface InternalPage {
  kind: InternalPageKind;
  detail?: string;
}

export interface Prefs {
  look: Look;
  sidebar: boolean;
  sidePosition: SidebarPosition;
  columnWidth: number;
  compactStrip: boolean;
  folded: boolean;
  narrowStrip: boolean;
  iconColumn: boolean;
  doorsUp: boolean;
  toolbar: boolean;
  addressLine: boolean;
  glyph: Glyph;
  roomyTabs: boolean;
  usesSpaces: boolean;
  showsSpaceButtons: boolean;
  usesTabGroups: boolean;
  splitView: boolean;
  splitControls: boolean;
  bookmarksBar: boolean;
  bookmarksBarNewTabOnly: boolean;
  bookmarksBarIconsOnly: boolean;
  engine: SearchEngineId;
  customEngine: string;
  customSuggest: string;
  engineSuggest: boolean;
  searchOnType: boolean;
  addressCommands: boolean;
  fieldHidesPage: boolean;
  fieldHigh: boolean;
  returnTakesTopSuggestion: boolean;
  newTabPlace: NewTabPlace;
  tabLife: TabLifeHours;
  freshWindow: boolean;
  keepWindowOnLastClose: boolean;
  switchToPreviousOnClose: boolean;
  shieldEnabled: boolean;
  httpsFirst: boolean;
  keepsSignIns: boolean;
  duskEnabled: boolean;
  duskMode: 'colours' | 'filter';
  videosWaitForClick: boolean;
  backspaceGoesBack: boolean;
  homeTheme: HomeThemeKind;
  homeColor: string;
  homeGradient: [string, string];
  homeImagePath: string | null;
  homeTiles: boolean;
  downloadsDir: string;
  downloadsOpening: DownloadsOpening;
  cardEdge: boolean;
  keepAwakeHosts: string[];
  /** Custom shortcut overrides keyed by command id, e.g. 'file.newTab' -> 'Ctrl+T' */
  shortcuts: Record<string, string>;
}

export interface TabGroup {
  id: string;
  name: string;
  color: number; // 0..5
  collapsed: boolean;
}

export interface TabSplit {
  id: string;
  tabs: string[]; // 2..4 tab IDs
  axis: 'horizontal' | 'vertical';
  sizes: number[]; // fractions summing to 1
  focused: string;
}

export interface TabSnapshot {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  pin: string | null;
  pinID: string | null;
  listed: boolean;
  everywhere: boolean;
  home: string | null;
  name: string | null;
  groupID: string | null;
  shy: boolean;
  bench: boolean;
  muted: boolean;
  audible: boolean;
  loading: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  sleeping: boolean;
  keepAwake: boolean;
  readerActive: boolean;
  duskActive: boolean;
  zoom: number;
  security: 'https' | 'http' | 'local' | 'internal' | 'insecure';
  blockedPopups: string[];
  internalPage: InternalPage | null;
  lastActiveAt: number;
  scrollY: number;
  thumbnailDataUrl: string | null;
}

export interface Space {
  id: string;
  name: string;
  colour: number;
  icon: string;
  sharesSignIns: boolean;
  downloads: string | null;
  profile: string;
  gradient: [string, string] | null;
  strength: 'subtle' | 'rich' | 'vivid';
}

export interface Profile {
  id: string;
  name: string;
  home: string;
}

export interface BookmarkNode {
  id: string;
  title: string;
  url: string | null;
  children?: BookmarkNode[];
}

export interface HistoryVisit {
  url: string;
  key: string;
  title: string;
  count: number;
  last: number; // epoch ms
}

export interface KeepDownload {
  name: string;
  from: string;
  path: string;
  date: number;
  address: string | null;
  exists?: boolean;
}

export interface ActiveDownload {
  id: string;
  name: string;
  state: 'downloading' | 'paused' | 'completed' | 'failed' | 'cancelled';
  receivedBytes: number;
  totalBytes: number;
  fraction: number | null;
  stalled: boolean;
  savePath: string;
  url: string | null;
  error?: string;
}

export interface Veil {
  selector: string;
  label: string;
  note?: string;
  date: number;
}

export interface KeptLogin {
  id: string;
  host: string;
  user: string;
  used: number | null;
  clear: boolean;
}

export interface InstalledExtension {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  fromStore: boolean;
  permissions: string[];
  pinned: boolean;
  source: string | null;
  path: string;
  iconDataUrl?: string | null;
}

export interface Suggestion {
  id: string;
  key: string;
  title: string;
  url: string;
  kind: 'open' | 'visited' | 'bookmark' | 'known' | 'search' | 'suggested' | 'command';
  tabId?: string;
  pinned?: boolean;
  commandId?: string;
  shortcut?: string;
}

export interface FindState {
  active: boolean;
  query: string;
  matchOrdinal: number;
  totalMatches: number;
}

export interface PeekState {
  url: string;
  title: string;
  loading: boolean;
}

export interface BrowserStatePayload {
  windowId: number;
  isFullscreen: boolean;
  effectiveDark: boolean;
  prefs: Prefs;
  spaces: Space[];
  currentSpaceId: string;
  profiles: Profile[];
  currentProfileId: string;
  tabs: TabSnapshot[];
  activeTabId: string | null;
  splits: TabSplit[];
  tabGroups: TabGroup[];
  bookmarks: BookmarkNode[];
  history: HistoryVisit[];
  keptDownloads: KeepDownload[];
  activeDownloads: ActiveDownload[];
  extensions: InstalledExtension[];
  curtainByHost: Record<string, Veil[]>;
  shieldPausedHosts: string[];
  duskSites: Record<string, boolean>;
  vaultLogins: KeptLogin[];
  omniboxOpen: boolean;
  omniboxOverPage: boolean;
  find: FindState;
  peek: PeekState | null;
  sidePanelUrl: string | null;
  sidePanelWidth: number;
  hidingMode: boolean;
  canReopenCount: number;
  archivedTabs: Array<{ url: string; title: string; archivedAt: number }>;
  platformInfo: {
    os: string;
    distro: string;
    chromiumVersion: string;
    electronVersion: string;
    appVersion: string;
    safeStorageAvailable: boolean;
  };
}
