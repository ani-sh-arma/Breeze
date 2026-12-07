import type { ThemeTokens } from './themes';

export type Look = 'light' | 'dark' | 'system';
export type Glyph = 'letters' | 'icons';
export type SidebarPosition = 'left' | 'right';
export type SidebarWidthPreset = 'small' | 'medium' | 'large';
export const SIDEBAR_WIDTH_PX: Record<SidebarWidthPreset, number> = {
  small: 248,
  medium: 288,
  large: 336,
};
export type TabsLayout = 'top' | 'left' | 'right' | 'icons';
export type SleepPace = 'never' | 'later' | 'normal' | 'sooner';
export type TabLifeHours = 0 | 12 | 24 | 168 | 720;
export type NewTabPlace = 'next' | 'top' | 'end';
export type DownloadsOpening = 'tab' | 'popover' | 'panel';
export type HomeThemeKind = 'off' | 'solid' | 'gradient' | 'custom';
export type WebmailChoice = 'none' | 'gmail' | 'outlook' | 'fastmail' | 'proton';
export type PeekChoice = 'off' | 'shift' | 'altShift';
export type AddressPlace = 'sidebar' | 'top';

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
  // General
  webmail: WebmailChoice;
  confirmQuit: boolean;
  downloadsDir: string;
  downloadsAsk: boolean;
  downloadsAlwaysButton: boolean;
  downloadsOpening: DownloadsOpening;

  // Appearance & Window
  look: Look;
  uiTheme: string;
  duskEnabled: boolean;
  duskMode: 'colours' | 'filter';
  sidebar: boolean;
  sidePosition: SidebarPosition;
  sidebarWidth: SidebarWidthPreset;
  columnWidth: number;
  iconColumn: boolean;
  sidebarAutoHide: boolean; // Floating sidebar: hidden until pointer reaches edge
  sidebarFloatingAnimate: boolean; // Animate floating sidebar slide vs snap instantly
  folded: boolean; // Manually toggled hidden via Ctrl+B
  foldMakesIcons: boolean;
  foldLoadingLine: boolean;
  showWindowControls: boolean; // Linux system min/max/close buttons
  useSystemTitlebar: boolean; // Native OS window decorations (requires restart)
  cardEdge: boolean;
  keepCardInFullScreen: boolean;
  compactStrip: boolean;
  navigationLeft: boolean;
  doorsUp: boolean;
  addressLine: boolean;
  addressPlace: AddressPlace;
  fadeScrollbars: boolean;
  roomyTabs: boolean;
  highContrastTabs: boolean;
  glyph: Glyph;
  bookmarksBar: boolean;
  bookmarksBarInSidebar: boolean;
  bookmarksBarIconsOnly: boolean;
  bookmarksBarNewTabOnly: boolean;
  reduceAnimations: boolean;
  animateDownloads: boolean;

  // Themes
  homeTheme: HomeThemeKind;
  homeColor: string;
  homeGradient: [string, string];
  homeImagePath: string | null;
  homeTiles: boolean;

  // Tabs
  newTabPlace: NewTabPlace;
  keepWindowOnLastClose: boolean;
  switchToPreviousOnClose: boolean;
  lazyBackgroundTabs: boolean;
  sleepPace: SleepPace;
  dimSleepingTabs: boolean;
  tabLife: TabLifeHours;
  showTabNumbers: boolean;
  showAddressOnActiveTab: boolean;
  clickTabKeepsName: boolean;
  clickTabRenames: boolean;
  splitView: boolean;
  splitControls: boolean;
  switcherLeavesOutPins: boolean;
  switcherBehindFirst: boolean;

  // Browsing
  engine: SearchEngineId;
  customEngine: string;
  customSuggest: string;
  shiftEngine: SearchEngineId | 'none';
  searchOnType: boolean;
  engineSuggest: boolean;
  returnTakesTopSuggestion: boolean;
  siteShortcuts: boolean;
  peekChoice: PeekChoice;
  peekStaysWithTab: boolean;
  altClickSplits: boolean;
  videosWaitForClick: boolean;
  videoKeys: boolean;
  readerFollowsLook: boolean;
  defaultZoom: number;
  fullscreenEscapeTwice: boolean;
  copyCapturesOnly: boolean;

  // Spaces & Pins
  usesSpaces: boolean;
  showsSpaceButtons: boolean;
  spacesOnCommand: boolean;
  spaceDifferentiator: boolean;
  usesTabGroups: boolean;
  pinsGoHome: boolean;
  pinsPeek: boolean;
  pinLinksOpenTabs: boolean;
  addressCommands: boolean;
  fieldHidesPage: boolean;
  fieldHigh: boolean;
  freshWindow: boolean;
  keepAwakeHosts: string[];

  // Passwords
  passwordsSave: boolean;
  passwordsFill: boolean;
  neverSaveHosts: string[];

  // Privacy
  shieldEnabled: boolean;
  keepsSignIns: boolean;
  stripClickIds: boolean;
  sendGpc: boolean;
  httpsFirst: boolean;
  notificationsAsk: boolean;

  // Keyboard & Mouse
  backspaceGoesBack: boolean;
  autoscroll: boolean;
  smoothWheel: boolean;
  /** Custom shortcut overrides keyed by command id, e.g. 'file.newTab' -> 'Ctrl+T', null = unbound */
  shortcuts: Record<string, string | null>;

  // Developer / About
  developerModeLocal: boolean;
  benchEnabled: boolean;
  showUpdateNotice: boolean;
}

export interface TabGroup {
  id: string;
  name: string;
  color: number;
  collapsed: boolean;
}

export interface TabSplit {
  id: string;
  tabs: string[];
  axis: 'horizontal' | 'vertical';
  sizes: number[];
  focused: string;
}

export interface TabErrorInfo {
  code: number;
  desc: string;
  url: string;
  isCertError?: boolean;
  certHost?: string;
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
  error?: TabErrorInfo | null;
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
  last: number;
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
  encryptedWithKeyring?: boolean;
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

export interface PendingPasswordSave {
  host: string;
  user: string;
  password: string;
  clear: boolean;
}

export interface PendingPasswordFill {
  requestId: string;
  host: string;
  user: string;
}

export interface PendingPermissionPrompt {
  requestId: string;
  origin: string;
  permission: string;
  label: string;
  isShy: boolean;
}

export interface PendingExternalAppPrompt {
  requestId: string;
  url: string;
  scheme: string;
  sourceOrigin: string;
}

export interface PendingHttpAuthPrompt {
  requestId: string;
  host: string;
  realm: string;
  isProxy: boolean;
}

export interface PasskeySummary {
  id: string;
  rpId: string;
  rpName: string;
  userName: string;
  userDisplayName: string;
  alg: number;
  createdAt: number;
  lastUsedAt: number | null;
  encryptedWithKeyring?: boolean;
}

export interface PendingPasskeyPrompt {
  requestId: string;
  mode: 'create' | 'get' | 'hardware-waiting';
  hardwareOp?: 'create' | 'get';
  rpId: string;
  rpName: string;
  origin: string;
  userName?: string;
  userDisplayName?: string;
  candidates: PasskeySummary[];
  excluded?: boolean;
}

export interface BrowserToast {
  id: string;
  title: string;
  description?: string;
  variant: 'default' | 'success' | 'info' | 'warning' | 'error';
}

export interface BrowserStatePayload {
  windowId: number;
  isPrivate: boolean;
  isFullscreen: boolean;
  isMaximized: boolean;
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
  permissionsByOrigin: Record<string, Record<string, 'allow' | 'deny'>>;
  duskSites: Record<string, boolean>;
  vaultLogins: KeptLogin[];
  passkeys: PasskeySummary[];
  pendingPasskeyPrompt: PendingPasskeyPrompt | null;
  pendingPermissionPrompt: PendingPermissionPrompt | null;
  pendingPasswordFill: PendingPasswordFill | null;
  pendingExternalAppPrompt: PendingExternalAppPrompt | null;
  pendingHttpAuthPrompt: PendingHttpAuthPrompt | null;
  omniboxOpen: boolean;
  omniboxOverPage: boolean;
  floatingSidebarOpen: boolean;
  siteCardOpen: boolean;
  switcherOpen: boolean;
  switcherTabIds: string[];
  switcherIndex: number;
  find: FindState;
  peek: PeekState | null;
  sidePanelUrl: string | null;
  sidePanelWidth: number;
  hidingMode: boolean;
  canReopenCount: number;
  archivedTabs: Array<{ url: string; title: string; archivedAt: number }>;
  pendingPasswordSave: PendingPasswordSave | null;
  toastMessage: string | null;
  toasts: BrowserToast[];
  themeTokens: ThemeTokens;
  logFilePath: string;
  platformInfo: {
    os: string;
    distro: string;
    chromiumVersion: string;
    electronVersion: string;
    appVersion: string;
    safeStorageAvailable: boolean;
  };
}
