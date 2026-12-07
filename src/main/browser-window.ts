import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BrowserWindow,
  Menu,
  Session,
  WebContentsView,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
} from 'electron';
import {
  SHORTCUT_COMMANDS,
  effectiveCombo,
  matchesCombo,
  normalizeKeyName,
} from '../shared/shortcuts';
import { normalizeSplitSizes } from '../shared/splits';
import { getThemeDefinition } from '../shared/themes';
import {
  BrowserStatePayload,
  BrowserToast,
  FindState,
  PeekState,
  PendingExternalAppPrompt,
  PendingHttpAuthPrompt,
  PendingPasskeyPrompt,
  PendingPasswordFill,
  PendingPasswordSave,
  PendingPermissionPrompt,
  Prefs,
  SIDEBAR_WIDTH_PX,
  SidebarWidthPreset,
  TabGroup,
  TabSnapshot,
  TabSplit,
  WebmailChoice,
} from '../shared/types';
import {
  editableAddress,
  internalPageTitle,
  internalPageUrl,
  isAllowedWebNavigationUrl,
  isExternalAppScheme,
  isLocalOrLanHost,
  matchExactCommand,
  parseInternalPage,
  prettyHost,
  resolveFileInput,
  resolveSiteShortcut,
  resolveUrlInput,
  securityKind,
  withoutWww,
} from './address';
import { BookmarksStore } from './bookmarks';
import { Curtain } from './curtain';
import { DownloadsStore } from './downloads';
import { Dusk } from './dusk';
import { buildSearchUrl } from './engine';
import { ExtensionsManager } from './extensions';
import { HistoryStore } from './history';
import { logger } from './logger';
import { TabNavigationStack } from './nav-stack';
import { PasskeyVault, validateWebAuthnRpId } from './passkeys';
import { perfTracker } from './perf';
import { PermissionDecision, PermissionsManager, permissionLabel } from './permissions';
import { PrefsStore } from './prefs';
import { toggleReaderScript } from './reader';
import { SessionEntry, SessionStore } from './session';
import { Shield, cleanUserAgent } from './shield';
import { FIRST_SPACE_ID, SpacesAndProfiles } from './spaces';
import { Store } from './store';
import { Vault } from './vault';

interface ManagedTab {
  snapshot: TabSnapshot;
  view: WebContentsView | null;
  spaceId: string;
  partition: string;
  navStack: TabNavigationStack;
  pendingNavCommit: boolean;
  historyStepActive: boolean;
  lastWcNavIndex: number;
  lastWcNavLength: number;
}

interface ClosedTabRecord {
  entry: SessionEntry;
  spaceId: string;
  closedAt: number;
}

export interface SharedServices {
  store: Store;
  prefs: PrefsStore;
  shield: Shield;
  curtain: Curtain;
  dusk: Dusk;
  vault: Vault;
  passkeys: PasskeyVault;
  permissions: PermissionsManager;
  spaces: SpacesAndProfiles;
  sessionStore: SessionStore;
  extensions: ExtensionsManager;
  downloads: DownloadsStore;
  histories: Map<string, HistoryStore>;
  bookmarks: Map<string, BookmarksStore>;
  getHistory(profileId: string): HistoryStore;
  getBookmarks(profileId: string): BookmarksStore;
  broadcastAll(): void;
  openWindow(opts?: { spaceId?: string; isPrivate?: boolean }): SearchWindow;
  setBenchEnabled?(enabled: boolean): void;
}

export class SearchWindow {
  private static allWindows = new Set<SearchWindow>();
  readonly id: number;
  readonly isPrivate: boolean;
  readonly isPrimary: boolean;
  private readonly privatePartition: string | null = null;
  readonly win: BrowserWindow;
  readonly overlayView: WebContentsView;

  private tabsBySpace = new Map<string, ManagedTab[]>();
  private activeTabBySpace = new Map<string, string | null>();
  private splitsBySpace = new Map<string, TabSplit[]>();
  private groupsBySpace = new Map<string, TabGroup[]>();
  private mruIds: string[] = [];
  private closedTabs: ClosedTabRecord[] = [];
  private previousTabId: string | null = null;

  currentSpaceId: string;
  omniboxOpen = false;
  omniboxOverPage = false;
  floatingSidebarOpen = false;
  siteCardOpen = false;
  switcherOpen = false;
  switcherTabIds: string[] = [];
  switcherIndex = 0;
  overlayActive = false;
  overlayRegion: 'modal' | 'floating' | 'find' | 'password' | 'toast' | 'hiding' = 'modal';
  hidingMode = false;
  private closeCanceled = false;
  private lastNormalBounds: Electron.Rectangle;
  sidePanelUrl: string | null = null;
  sidePanelWidth = 340;
  private sidePanelView: WebContentsView | null = null;

  find: FindState = { active: false, query: '', matchOrdinal: 0, totalMatches: 0 };
  peek: PeekState | null = null;
  private peekView: WebContentsView | null = null;

  pendingPasswordSave: PendingPasswordSave | null = null;
  pendingPasswordFill: PendingPasswordFill | null = null;
  private pendingPasswordFillTarget: {
    wc: Electron.WebContents;
    frame?: Electron.WebFrameMain | null;
    host: string;
    user: string;
  } | null = null;
  pendingPermissionPrompt: PendingPermissionPrompt | null = null;
  private pendingPermissionResolvers = new Map<
    string,
    { resolve: (allowed: boolean) => void; origin: string; permission: string }
  >();
  pendingExternalAppPrompt: PendingExternalAppPrompt | null = null;
  private pendingExternalAppUrl: string | null = null;
  pendingHttpAuthPrompt: PendingHttpAuthPrompt | null = null;
  private pendingHttpAuthResolvers = new Map<
    string,
    { callback: (username?: string, password?: string) => void }
  >();
  private trustedCertFingerprints = new Set<string>();
  private extPopupWin: BrowserWindow | null = null;
  pendingPasskeyPrompt: PendingPasskeyPrompt | null = null;
  private pendingPasskeySourceWcId: number | null = null;
  private activeNativePasskeys = new Map<
    string,
    { sender: Electron.WebContents; sourceWebContentsId: number; sourcePopupId?: number; rpId: string }
  >();
  private pendingPasskeyResolvers = new Map<
    string,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      op: 'create' | 'get';
      sender: Electron.WebContents;
      sourceWebContentsId: number;
      callerOrigin: string;
      crossOrigin?: boolean;
      rpId: string;
      rpName: string;
      userIdB64?: string;
      userName?: string;
      userDisplayName?: string;
      challengeB64: string;
      pubKeyCredParams?: Array<{ type?: string; alg?: number }>;
      excludeCredentialIds?: string[];
      ephemeral?: boolean;
      sourcePopupId?: number;
    }
  >();
  private popupWindows = new Set<BrowserWindow>();
  private spaceToastId: string | null = null;
  toastMessage: string | null = null;
  toasts: BrowserToast[] = [];
  private toastTimers = new Map<string, NodeJS.Timeout>();
  private lastEscapeInFullScreen = 0;

  private sleepTimer: NodeJS.Timeout | null = null;
  private autoCloseTimer: NodeJS.Timeout | null = null;
  private floatingPollTimer: NodeJS.Timeout | null = null;
  private floatingPinnedUntilEnter = false;
  private floatingOpenedAt = 0;
  private floatingLeavePendingAt = 0;
  private floatingInteractUntil = 0;

  constructor(
    private readonly services: SharedServices,
    opts?: { spaceId?: string; isPrimary?: boolean; isPrivate?: boolean; width?: number; height?: number }
  ) {
    this.isPrivate = Boolean(opts?.isPrivate);
    this.isPrimary = Boolean(opts?.isPrimary);
    this.currentSpaceId = opts?.spaceId ?? FIRST_SPACE_ID;
    const isDark = this.isEffectiveDark();
    const theme = getThemeDefinition(this.services.prefs.current.uiTheme);
    const themeGround = isDark ? theme.dark.ground : theme.light.ground;
    const useNativeFrame = this.services.prefs.current.useSystemTitlebar;
    const initW = opts?.width ?? 1180;
    const initH = opts?.height ?? 780;
    this.lastNormalBounds = { x: 80, y: 80, width: initW, height: initH };

    const iconPath = path.join(__dirname, '..', 'assets', 'breeze-icon.png');
    const appIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;

    this.win = new BrowserWindow({
      width: initW,
      height: initH,
      minWidth: 640,
      minHeight: 420,
      frame: useNativeFrame,
      ...(useNativeFrame ? { titleBarStyle: 'default' as const } : {}),
      ...(appIcon && !appIcon.isEmpty() ? { icon: appIcon } : {}),
      backgroundColor: themeGround,
      show: !this.services.store.testing || process.argv.includes('--ozone-platform=headless'),
      title: this.isPrivate ? 'Breeze — Private Window' : 'Breeze',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'chrome.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.id = this.win.id;
    SearchWindow.allWindows.add(this);
    if (this.isPrivate) {
      this.privatePartition = `private-win-${this.id}`;
      this.configureSession(session.fromPartition(this.privatePartition), true);
    }
    logger.info('window', `created BrowserWindow id=${this.id}`, {
      useNativeFrame,
      initBounds: this.win.getBounds(),
    });

    this.overlayView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'chrome.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        transparent: true,
      },
    });
    this.overlayView.setBackgroundColor('#00000000');
    this.overlayView.setVisible(false);
    this.win.contentView.addChildView(this.overlayView);

    const rendererHtml = path.join(__dirname, '..', 'renderer', 'index.html');
    const lockChromeWebContents = (wc: Electron.WebContents) => {
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (event, targetUrl) => {
        try {
          const parsed = new URL(targetUrl);
          if (parsed.protocol === 'file:' && path.resolve(decodeURIComponent(parsed.pathname)) === path.resolve(rendererHtml)) {
            return;
          }
        } catch {
          // block malformed URL
        }
        event.preventDefault();
      });
    };
    lockChromeWebContents(this.win.webContents);
    lockChromeWebContents(this.overlayView.webContents);
    void this.win.loadFile(rendererHtml, { query: { mode: 'chrome' } });
    void this.overlayView.webContents.loadFile(rendererHtml, { query: { mode: 'overlay' } });

    const attachWebDiagnostics = (wc: Electron.WebContents, tag: string) => {
      wc.on('render-process-gone', (_e, details) => {
        logger.crash('renderer', `${tag} render-process-gone`, details);
      });
      wc.on('unresponsive', () => {
        logger.warn('renderer', `${tag} unresponsive`);
      });
      wc.on('did-fail-load', (_e, code, desc, url) => {
        logger.error('renderer', `${tag} did-fail-load`, { code, desc, url });
      });
      wc.on('console-message', (ev) => {
        if (ev.level === 'error' || ev.level === 'warning') {
          logger.error('renderer-console', `${tag}: ${ev.message}`, {
            level: ev.level,
            line: ev.lineNumber,
            sourceId: ev.sourceId,
          });
        }
      });
    };
    attachWebDiagnostics(this.win.webContents, `chrome#${this.id}`);
    attachWebDiagnostics(this.overlayView.webContents, `overlay#${this.id}`);

    this.win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && this.handleAccelerator(input)) {
        event.preventDefault();
      } else if (input.type === 'keyUp') {
        this.handleKeyUp(input);
      }
    });
    this.overlayView.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && this.handleAccelerator(input)) {
        event.preventDefault();
      } else if (input.type === 'keyUp') {
        this.handleKeyUp(input);
      }
    });

    const recordNormalBounds = () => {
      if (this.win.isDestroyed()) return;
      if (!this.win.isMaximized() && !this.win.isFullScreen() && !this.win.isMinimized()) {
        const b = this.win.getBounds();
        if (b.width >= 320 && b.height >= 240) {
          this.lastNormalBounds = b;
        }
      }
    };

    const relayout = () => {
      recordNormalBounds();
      this.layoutViews();
      setTimeout(() => {
        if (!this.win.isDestroyed()) this.layoutViews();
      }, 60);
    };

    const ensureVisibleFloatingBounds = (reason: string) => {
      const check = () => {
        if (this.win.isDestroyed()) return;
        const b = this.win.getBounds();
        const visible = this.win.isVisible();
        const minimized = this.win.isMinimized();
        const maximized = this.win.isMaximized();
        logger.info('window', `post-${reason} state`, { b, visible, minimized, maximized });
        if (!minimized && !maximized && (b.width < 320 || b.height < 240)) {
          logger.warn('window', `restoring collapsed bounds on ${reason}`, { bad: b, fallback: this.lastNormalBounds });
          this.win.setBounds(this.lastNormalBounds);
        }
        if (!minimized && !visible) {
          logger.warn('window', `window unexpectedly invisible after ${reason}; restoring show()`);
          this.win.show();
        }
        this.layoutViews();
      };
      setTimeout(check, 60);
      setTimeout(check, 180);
    };

    this.win.on('resize', relayout);
    this.win.on('move', recordNormalBounds);
    this.win.on('maximize', () => {
      logger.info('window', `maximize id=${this.id}`, this.win.getBounds());
      relayout();
      this.pushState();
    });
    this.win.on('unmaximize', () => {
      logger.info('window', `unmaximize id=${this.id}`, this.win.getBounds());
      relayout();
      ensureVisibleFloatingBounds('unmaximize');
      this.pushState();
    });
    this.win.on('minimize', () => {
      logger.info('window', `minimize id=${this.id}`, { visible: this.win.isVisible(), bounds: this.win.getBounds() });
    });
    this.win.on('restore', () => {
      logger.info('window', `restore id=${this.id}`, this.win.getBounds());
      relayout();
      this.pushState();
    });
    this.win.on('hide', () => {
      logger.warn('window', `hide event on window id=${this.id}`, this.win.getBounds());
    });
    this.win.on('blur', () => {
      if (this.switcherOpen) this.commitSwitcher();
      if (this.siteCardOpen) this.closeSiteCard(true);
    });
    this.win.on('enter-full-screen', () => {
      logger.info('window', `enter-full-screen id=${this.id}`, this.win.getBounds());
      relayout();
      this.pushState();
    });
    this.win.on('leave-full-screen', () => {
      logger.info('window', `leave-full-screen id=${this.id}`, this.win.getBounds());
      relayout();
      ensureVisibleFloatingBounds('leave-full-screen');
      this.pushState();
    });
    this.win.on('app-command', (_e, cmd) => {
      if (cmd === 'browser-backward') this.goBackActiveTab();
      else if (cmd === 'browser-forward') this.goForwardActiveTab();
    });
    this.win.on('close', (e) => {
      logger.info('window', `close requested id=${this.id}`);
      this.closeCanceled = false;
      if (this.services.store.testing || !this.services.prefs.current.confirmQuit) return;
      const totalTabs = Array.from(this.tabsBySpace.values()).reduce((sum, l) => sum + l.length, 0);
      if (totalTabs <= 1) return;
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        buttons: ['Close Window', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Close Breeze?',
        message: `This window has ${totalTabs} open tabs.`,
      });
      if (choice === 1) {
        this.closeCanceled = true;
        e.preventDefault();
      }
    });
    this.win.on('closed', () => {
      SearchWindow.allWindows.delete(this);
      if (this.sleepTimer) clearInterval(this.sleepTimer);
      if (this.autoCloseTimer) clearInterval(this.autoCloseTimer);
      for (const t of this.toastTimers.values()) clearTimeout(t);
      this.toastTimers.clear();
      if (this.floatingPollTimer) clearInterval(this.floatingPollTimer);
      this.cancelAllInteractivePrompts();
      this.destroyAllViews();
    });

    if (opts?.isPrimary && !this.isPrivate) {
      this.restoreSpaces();
    } else {
      this.ensureSpaceInitialized(this.currentSpaceId);
    }

    this.sleepTimer = setInterval(() => void this.sleepIdleTabs(), 60_000);
    this.sleepTimer.unref();
    this.autoCloseTimer = setInterval(() => this.closeExpiredTabs(), 60_000);
    this.autoCloseTimer.unref();
    this.syncFloatingMonitor();

    this.layoutViews();
  }

  private isAnyModalBlockingFloating(): boolean {
    return (
      (this.omniboxOpen && this.omniboxOverPage) ||
      this.switcherOpen ||
      Boolean(this.peek) ||
      this.hidingMode ||
      this.find.active ||
      Boolean(this.pendingPasswordSave) ||
      Boolean(this.pendingPasswordFill) ||
      Boolean(this.pendingPermissionPrompt) ||
      Boolean(this.pendingExternalAppPrompt) ||
      Boolean(this.pendingHttpAuthPrompt) ||
      Boolean(this.pendingPasskeyPrompt)
    );
  }

  private openFloatingSidebar(byHover = true): void {
    const prefs = this.services.prefs.current;
    if (!prefs.sidebar || !prefs.sidebarAutoHide) return;
    this.floatingPinnedUntilEnter = !byHover;
    this.floatingLeavePendingAt = 0;
    if (!this.floatingSidebarOpen) {
      this.floatingSidebarOpen = true;
      this.floatingOpenedAt = Date.now();
      this.setOverlayActive(true, false, 'floating');
      this.pushState();
    }
  }

  private closeFloatingSidebar(): void {
    this.floatingPinnedUntilEnter = false;
    this.floatingLeavePendingAt = 0;
    this.closeSiteCard(false);
    if (this.floatingSidebarOpen) {
      this.floatingSidebarOpen = false;
      if (this.overlayActive && this.overlayRegion === 'floating') {
        this.setOverlayActive(false);
      }
      this.pushState();
    }
  }

  private closeSiteCard(push = true): void {
    if (!this.siteCardOpen) return;
    this.siteCardOpen = false;
    if (this.floatingSidebarOpen) {
      this.setOverlayActive(true, false, 'floating');
    } else if (this.toasts.length > 0 || this.toastMessage) {
      this.setOverlayActive(true, false, 'toast');
    } else if (this.overlayActive && this.overlayRegion === 'modal') {
      this.setOverlayActive(false);
    }
    if (push) this.pushState();
  }

  private static configuredSessions = new WeakSet<Session>();

  private focusActiveSurface(focusBlankInput = false): void {
    if (this.win.isDestroyed()) return;
    if (this.floatingSidebarOpen || (this.overlayActive && this.overlayRegion === 'modal')) return;
    const tab = this.activeTab;
    if (!tab || tab.snapshot.url === 'about:blank' || tab.snapshot.internalPage) {
      this.win.webContents.focus();
      if (focusBlankInput && tab && tab.snapshot.url === 'about:blank' && !tab.snapshot.internalPage) {
        this.win.webContents.send('browser:focusBlankOmnibox');
      }
    } else if (tab.view && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.focus();
    } else {
      this.win.webContents.focus();
    }
  }

  private sameHistoryUrl(a: string, b: string): boolean {
    if (a === b) return true;
    try {
      return new URL(a).toString() === new URL(b).toString();
    } catch {
      return false;
    }
  }

  private stepTabHistory(tab: ManagedTab, delta: -1 | 1): void {
    tab.navStack.updateCurrentMeta({ scrollY: tab.snapshot.scrollY });
    const target = delta < 0 ? tab.navStack.goBack() : tab.navStack.goForward();
    if (!target) return;

    const internal = parseInternalPage(target.url);
    tab.snapshot.url = target.url;
    tab.snapshot.internalPage = internal;
    tab.snapshot.title =
      target.title ||
      (internal ? internalPageTitle(internal.kind) : target.url === 'about:blank' ? 'New Tab' : prettyHost(target.url));
    tab.snapshot.security = securityKind(target.url);
    tab.snapshot.keepAwake = this.isHostKeepAwake(target.url);
    tab.snapshot.scrollY = target.scrollY || 0;
    tab.snapshot.readerActive = false;
    tab.snapshot.error = null;
    tab.snapshot.blockedPopups = [];
    tab.snapshot.canGoBack = tab.navStack.canGoBack();
    tab.snapshot.canGoForward = tab.navStack.canGoForward();

    if (internal || target.url === 'about:blank') {
      if (tab.view) this.destroyTabView(tab);
      tab.pendingNavCommit = false;
      tab.historyStepActive = false;
      tab.lastWcNavIndex = -1;
      tab.lastWcNavLength = 0;
      tab.snapshot.loading = false;
      tab.snapshot.sleeping = false;
    } else if (tab.view && !tab.view.webContents.isDestroyed()) {
      const wc = tab.view.webContents;
      const curWcIdx = wc.navigationHistory.getActiveIndex();
      const targetWcIdx = curWcIdx + delta;
      const wcLen = wc.navigationHistory.length();
      const wcEntry =
        targetWcIdx >= 0 && targetWcIdx < wcLen ? wc.navigationHistory.getEntryAtIndex(targetWcIdx) : null;
      if (
        !tab.historyStepActive &&
        !tab.pendingNavCommit &&
        wcEntry &&
        this.sameHistoryUrl(wcEntry.url, target.url)
      ) {
        tab.historyStepActive = true;
        if (delta < 0) wc.navigationHistory.goBack();
        else wc.navigationHistory.goForward();
      } else {
        tab.historyStepActive = false;
        tab.pendingNavCommit = true;
        tab.snapshot.loading = true;
        tab.snapshot.progress = 0.2;
        void this.loadUrlIntoWebContents(wc, target.url);
      }
    } else {
      tab.historyStepActive = false;
      tab.pendingNavCommit = true;
      void this.wakeTab(tab);
    }

    this.layoutViews();
    if (tab.snapshot.id === this.activeTabId) {
      this.focusActiveSurface(false);
    }
    this.persistSession(tab.spaceId);
    this.pushState();
  }

  private goBackActiveTab(): void {
    const tab = this.activeTab;
    if (tab && tab.navStack.canGoBack()) {
      this.stepTabHistory(tab, -1);
    }
  }

  private goForwardActiveTab(): void {
    const tab = this.activeTab;
    if (tab && tab.navStack.canGoForward()) {
      this.stepTabHistory(tab, 1);
    }
  }

  private isWindowOrChildFocused(): boolean {
    if (this.win.isDestroyed()) return false;
    if (this.win.isFocused()) return true;
    if (!this.overlayView.webContents.isDestroyed() && this.overlayView.webContents.isFocused()) return true;
    const wc = this.activeTab?.view?.webContents;
    if (wc && !wc.isDestroyed() && (wc.isFocused() || wc.isDevToolsFocused())) return true;
    return false;
  }

  private syncFloatingMonitor(): void {
    const prefs = this.services.prefs.current;
    const needed = prefs.sidebar && prefs.sidebarAutoHide;
    if (!needed) {
      if (this.floatingPollTimer) {
        clearInterval(this.floatingPollTimer);
        this.floatingPollTimer = null;
      }
      if (this.floatingSidebarOpen) this.closeFloatingSidebar();
      return;
    }
    if (this.floatingPollTimer) return;

    this.floatingPollTimer = setInterval(() => {
      if (this.win.isDestroyed() || !this.win.isVisible() || this.win.isMinimized()) return;
      const p = this.services.prefs.current;
      if (!p.sidebar || !p.sidebarAutoHide || this.isAnyModalBlockingFloating()) return;

      const pt = screen.getCursorScreenPoint();
      const cb = this.win.getContentBounds();
      const relX = pt.x - cb.x;
      const relY = pt.y - cb.y;
      const inY = relY >= -4 && relY <= cb.height + 4;
      const isRight = p.sidePosition === 'right';
      const colW = p.iconColumn ? 54 : p.columnWidth;
      const edgeHotWidth = 18;

      if (!this.floatingSidebarOpen) {
        if (!inY || !this.isWindowOrChildFocused()) return;
        const atEdge = isRight
          ? relX >= cb.width - edgeHotWidth && relX <= cb.width + 8
          : relX >= -8 && relX <= edgeHotWidth;
        if (atEdge) this.openFloatingSidebar(true);
      } else {
        const keepW = this.siteCardOpen ? Math.max(colW, 336) : colW;
        const insideSidebar =
          inY &&
          (isRight
            ? relX >= cb.width - keepW - 14 && relX <= cb.width + 8
            : relX >= -8 && relX <= keepW + 14);
        if (insideSidebar) {
          this.floatingPinnedUntilEnter = false;
          this.floatingLeavePendingAt = 0;
        } else if (!this.floatingPinnedUntilEnter) {
          const now = Date.now();
          if (now < this.floatingInteractUntil) {
            this.floatingLeavePendingAt = 0;
            return;
          }
          // Give slide-in animation & fast edge flicks time to settle before closing
          if (now - this.floatingOpenedAt < 220) return;
          if (!this.floatingLeavePendingAt) {
            this.floatingLeavePendingAt = now;
          } else if (now - this.floatingLeavePendingAt >= 160) {
            this.closeFloatingSidebar();
          }
        }
      }
    }, 30);
    this.floatingPollTimer.unref();
  }

  get currentProfileId(): string {
    return this.services.spaces.getSpace(this.currentSpaceId).profile;
  }

  get tabs(): ManagedTab[] {
    return this.tabsBySpace.get(this.currentSpaceId) ?? [];
  }

  set tabs(list: ManagedTab[]) {
    this.tabsBySpace.set(this.currentSpaceId, list);
  }

  get activeTabId(): string | null {
    return this.activeTabBySpace.get(this.currentSpaceId) ?? null;
  }

  set activeTabId(id: string | null) {
    this.activeTabBySpace.set(this.currentSpaceId, id);
  }

  get activeTab(): ManagedTab | null {
    const id = this.activeTabId;
    return id ? this.tabs.find((t) => t.snapshot.id === id) ?? null : null;
  }

  get splits(): TabSplit[] {
    return this.splitsBySpace.get(this.currentSpaceId) ?? [];
  }

  set splits(list: TabSplit[]) {
    this.splitsBySpace.set(this.currentSpaceId, list);
  }

  get tabGroups(): TabGroup[] {
    return this.groupsBySpace.get(this.currentSpaceId) ?? [];
  }

  set tabGroups(list: TabGroup[]) {
    this.groupsBySpace.set(this.currentSpaceId, list);
  }

  isEffectiveDark(): boolean {
    const look = this.services.prefs.current.look;
    if (look === 'dark') return true;
    if (look === 'light') return false;
    return nativeTheme.shouldUseDarkColors;
  }

  showToast(
    input:
      | string
      | {
          id?: string;
          title: string;
          description?: string;
          variant?: BrowserToast['variant'];
          durationMs?: number;
        }
  ): string {
    const spec = typeof input === 'string' ? { title: input } : input;
    const id = spec.id ?? crypto.randomUUID();
    const existingTimer = this.toastTimers.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.toastTimers.delete(id);
    }
    const toast: BrowserToast = {
      id,
      title: spec.title,
      description: spec.description,
      variant: spec.variant ?? 'default',
    };
    const withoutSame = this.toasts.filter((t) => t.id !== id);
    this.toasts = [...withoutSame.slice(-3), toast];
    this.toastMessage = toast.title;
    const timer = setTimeout(() => {
      this.dismissToast(id);
    }, spec.durationMs ?? 2800);
    timer.unref();
    this.toastTimers.set(id, timer);
    if (!this.overlayActive || this.overlayRegion === 'toast') {
      this.setOverlayActive(true, false, 'toast');
    } else {
      const [winW, winH] = this.win.getContentSize();
      this.overlayView.setBounds(this.computeOverlayBounds(winW, winH));
      if (this.peekView) this.win.contentView.addChildView(this.peekView);
      this.win.contentView.addChildView(this.overlayView);
    }
    this.pushState();
    return id;
  }

  dismissToast(id: string): void {
    const timer = this.toastTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.toastTimers.delete(id);
    }
    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.toastMessage = this.toasts.length > 0 ? this.toasts[this.toasts.length - 1].title : null;
    if (this.toasts.length === 0 && this.overlayActive) {
      if (this.overlayRegion === 'toast') {
        this.setOverlayActive(false);
      } else {
        const [winW, winH] = this.win.getContentSize();
        this.overlayView.setBounds(this.computeOverlayBounds(winW, winH));
      }
    }
    this.pushState();
  }

  private restoreSpaces(): void {
    const spaces = this.services.spaces.allSpaces();
    if (this.services.prefs.current.freshWindow) {
      this.services.sessionStore.startFresh(spaces.map((s) => s.id));
    }
    for (const space of spaces) {
      this.restoreSpace(space.id);
    }
    this.ensureSpaceInitialized(this.currentSpaceId);
    if (!this.services.prefs.current.lazyBackgroundTabs) {
      // The preference is off: restore the whole session awake, not just the
      // tab in front.
      for (const list of this.tabsBySpace.values()) {
        for (const tab of list) {
          if (!tab.snapshot.internalPage && tab.snapshot.url !== 'about:blank') void this.wakeTab(tab);
        }
      }
    } else {
      const active = this.activeTab;
      if (active && !active.snapshot.internalPage && active.snapshot.url !== 'about:blank') {
        void this.wakeTab(active);
      }
    }
  }

  private restoreSpace(spaceId: string): void {
    const shape = this.services.sessionStore.read(spaceId);
    const space = this.services.spaces.getSpace(spaceId);
    const profile = this.services.spaces.getProfile(space.profile);
    const restored: ManagedTab[] = shape.tabs.map((entry) => {
      const id = crypto.randomUUID();
      const internal = parseInternalPage(entry.url);
      const partition = this.services.store.partitionFor({
        shy: false,
        spaceId,
        profileId: space.profile,
        sharesSignIns: space.sharesSignIns,
        homeSpaceId: profile.home,
      });
      const title = entry.title || (internal ? internalPageTitle(internal.kind) : prettyHost(entry.url));
      const navEntries =
        Array.isArray(entry.navStack) && entry.navStack.length > 0
          ? entry.navStack
          : [{ url: entry.url, title, scrollY: entry.scrollY || 0 }];
      const navStack = new TabNavigationStack(navEntries, entry.navIndex);
      return {
        snapshot: {
          id,
          url: entry.url,
          title,
          favicon: null,
          pin: entry.pin,
          pinID: entry.pinID,
          listed: entry.listed,
          everywhere: entry.everywhere,
          home: entry.home,
          name: entry.name,
          groupID: entry.groupID,
          shy: false,
          bench: false,
          muted: entry.muted,
          audible: false,
          loading: false,
          progress: 0,
          canGoBack: navStack.canGoBack(),
          canGoForward: navStack.canGoForward(),
          sleeping: Boolean(entry.url && entry.url !== 'about:blank' && !internal),
          keepAwake: this.isHostKeepAwake(entry.url),
          readerActive: false,
          duskActive: false,
          zoom: this.services.prefs.current.defaultZoom || 1,
          security: securityKind(entry.url),
          blockedPopups: [],
          internalPage: internal,
          lastActiveAt: entry.touched || Date.now(),
          scrollY: entry.scrollY || 0,
          thumbnailDataUrl: null,
        },
        view: null,
        spaceId,
        partition,
        navStack,
        pendingNavCommit: false,
        historyStepActive: false,
        lastWcNavIndex: -1,
        lastWcNavLength: 0,
      };
    });

    this.tabsBySpace.set(spaceId, restored);
    this.groupsBySpace.set(spaceId, shape.groups ?? []);

    const restoredSplits: TabSplit[] = (shape.splits ?? [])
      .map((s): TabSplit | null => {
        const ids = s.tabs.map((idx) => restored[idx]?.snapshot.id).filter((x): x is string => Boolean(x));
        if (ids.length < 2) return null;
        const focused = s.focused !== undefined && restored[s.focused] ? restored[s.focused].snapshot.id : ids[0];
        return {
          id: crypto.randomUUID(),
          tabs: ids,
          axis: s.axis,
          sizes: s.sizes.length === ids.length ? s.sizes : ids.map(() => 1 / ids.length),
          focused,
        };
      })
      .filter((x): x is TabSplit => x !== null);
    this.splitsBySpace.set(spaceId, restoredSplits);

    if (restored.length === 0) {
      this.ensureSpaceInitialized(spaceId);
    } else if (shape.active >= 0 && restored[shape.active]) {
      this.activeTabBySpace.set(spaceId, restored[shape.active].snapshot.id);
    } else {
      const blank = this.makeManagedTab({ spaceId, url: 'about:blank' });
      restored.push(blank);
      this.activeTabBySpace.set(spaceId, blank.snapshot.id);
    }
  }

  private ensureSpaceInitialized(spaceId: string): void {
    const existing = this.tabsBySpace.get(spaceId);
    if (!existing || existing.length === 0) {
      const blank = this.makeManagedTab({ spaceId, url: 'about:blank' });
      this.tabsBySpace.set(spaceId, [blank]);
      this.activeTabBySpace.set(spaceId, blank.snapshot.id);
    }
    if (!this.groupsBySpace.has(spaceId)) this.groupsBySpace.set(spaceId, []);
    if (!this.splitsBySpace.has(spaceId)) this.splitsBySpace.set(spaceId, []);
  }

  private makeManagedTab(opts: {
    spaceId: string;
    url?: string;
    title?: string;
    shy?: boolean;
    bench?: boolean;
    pin?: string | null;
    groupID?: string | null;
  }): ManagedTab {
    const space = this.services.spaces.getSpace(opts.spaceId);
    const profile = this.services.spaces.getProfile(space.profile);
    const url = opts.url ?? 'about:blank';
    const internal = parseInternalPage(url);
    const shy = Boolean(opts.shy || this.isPrivate);
    const partition =
      this.isPrivate && this.privatePartition
        ? this.privatePartition
        : this.services.store.partitionFor({
            shy,
            spaceId: opts.spaceId,
            profileId: space.profile,
            sharesSignIns: space.sharesSignIns,
            homeSpaceId: profile.home,
          });
    const title =
      opts.title ?? (internal ? internalPageTitle(internal.kind) : url === 'about:blank' ? 'New Tab' : prettyHost(url));
    const navStack = new TabNavigationStack([{ url, title, scrollY: 0 }], 0);
    return {
      snapshot: {
        id: crypto.randomUUID(),
        url,
        title,
        favicon: null,
        pin: opts.pin ?? null,
        pinID: opts.pin ? crypto.randomUUID() : null,
        listed: false,
        everywhere: false,
        home: null,
        name: null,
        groupID: opts.groupID ?? null,
        shy,
        bench: Boolean(opts.bench),
        muted: false,
        audible: false,
        loading: false,
        progress: 0,
        canGoBack: false,
        canGoForward: false,
        sleeping: false,
        keepAwake: this.isHostKeepAwake(url),
        readerActive: false,
        duskActive: false,
        zoom: this.services.prefs.current.defaultZoom || 1,
        security: securityKind(url),
        blockedPopups: [],
        internalPage: internal,
        lastActiveAt: Date.now(),
        scrollY: 0,
        thumbnailDataUrl: null,
      },
      view: null,
      spaceId: opts.spaceId,
      partition,
      navStack,
      pendingNavCommit: false,
      historyStepActive: false,
      lastWcNavIndex: -1,
      lastWcNavLength: 0,
    };
  }

  private isHostKeepAwake(rawUrl: string): boolean {
    try {
      const host = withoutWww(new URL(rawUrl).hostname);
      return this.services.prefs.current.keepAwakeHosts.includes(host);
    } catch {
      return false;
    }
  }

  private ownerWindowForWebContents(wc?: Electron.WebContents | null): SearchWindow {
    if (wc && !wc.isDestroyed()) {
      for (const w of SearchWindow.allWindows) {
        if (w.ownsWebContents(wc.id)) return w;
      }
    }
    return this;
  }

  private configureSession(ses: Session, isShy: boolean): void {
    this.services.shield.attachSession(ses);
    this.services.downloads.attachSession(ses, isShy);
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
    if (!SearchWindow.configuredSessions.has(ses)) {
      SearchWindow.configuredSessions.add(ses);
      ses.setPermissionRequestHandler((wc, permission, callback, details) => {
        const originUrl = details?.requestingUrl || wc?.getURL() || '';
        const owner = this.ownerWindowForWebContents(wc);
        const decision = this.services.permissions.resolveRequest({
          originUrl,
          permission,
          isShy: owner.isPrivate || owner.isSenderShy(wc),
          notificationsAsk: this.services.prefs.current.notificationsAsk,
        });
        if (decision === 'allow') {
          callback(true);
          return;
        }
        if (decision === 'deny') {
          callback(false);
          return;
        }
        void owner.requestPermissionPrompt(originUrl, permission).then(callback);
      });
      ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
        const originUrl = requestingOrigin || wc?.getURL() || '';
        const owner = wc ? this.ownerWindowForWebContents(wc) : this;
        return this.services.permissions.evaluate({
          originUrl,
          permission,
          isShy: owner.isPrivate || (wc ? owner.isSenderShy(wc) : isShy),
          notificationsAsk: this.services.prefs.current.notificationsAsk,
        });
      });
      ses.setDisplayMediaRequestHandler(async (request, callback) => {
        const originUrl = request.frame?.top?.url || request.frame?.url || '';
        const owner = this;
        const decision = this.services.permissions.resolveRequest({
          originUrl,
          permission: 'display-capture',
          isShy: owner.isPrivate,
          notificationsAsk: this.services.prefs.current.notificationsAsk,
        });
        let allowed = decision === 'allow';
        if (decision === 'prompt') {
          allowed = await owner.requestPermissionPrompt(originUrl, 'display-capture');
        }
        if (!allowed) {
          callback({});
          return;
        }
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
          if (sources.length > 0) {
            callback({ video: sources[0] });
            return;
          }
        } catch {
          // ignore
        }
        callback({});
      });
      ses.setDevicePermissionHandler((details) =>
        this.services.permissions.evaluateDevice({
          originUrl: details.origin,
          deviceType: details.deviceType,
          isShy,
        })
      );
      ses.on('select-hid-device', (event, details, callback) => {
        event.preventDefault();
        const allowed = this.services.permissions.evaluateDevice({
          originUrl: details.frame?.url || '',
          deviceType: 'hid',
          isShy,
        });
        if (allowed && details.deviceList && details.deviceList.length > 0) {
          callback(details.deviceList[0].deviceId);
        } else {
          callback();
        }
      });
      ses.on('select-usb-device', (event, details, callback) => {
        event.preventDefault();
        const allowed = this.services.permissions.evaluateDevice({
          originUrl: details.frame?.url || '',
          deviceType: 'usb',
          isShy,
        });
        if (allowed && details.deviceList && details.deviceList.length > 0) {
          callback(details.deviceList[0].deviceId);
        } else {
          callback();
        }
      });
    }
    if (!isShy) {
      void this.services.extensions.attachToSession(ses);
    }
  }

  private webmailUrlForMailto(mailtoRaw: string, webmail: WebmailChoice): string | null {
    if (webmail === 'none') return null;
    try {
      const u = new URL(mailtoRaw);
      const to = encodeURIComponent(u.pathname || '');
      const subject = encodeURIComponent(u.searchParams.get('subject') || '');
      const body = encodeURIComponent(u.searchParams.get('body') || '');
      if (webmail === 'gmail') {
        return `https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${subject}&body=${body}`;
      }
      if (webmail === 'outlook') {
        return `https://outlook.live.com/mail/0/deeplink/compose?to=${to}&subject=${subject}&body=${body}`;
      }
      if (webmail === 'fastmail') {
        return `https://app.fastmail.com/mail/compose?to=${to}&subject=${subject}&body=${body}`;
      }
      if (webmail === 'proton') {
        return `https://mail.proton.me/u/0/inbox#compose?to=${to}&subject=${subject}&body=${body}`;
      }
    } catch {
      return null;
    }
    return null;
  }

  private parsePopupDimensions(features?: string): { width: number; height: number } {
    let width = 540;
    let height = 680;
    if (features) {
      const wMatch = features.match(/(?:^|,|\s)width=(\d+)/i);
      const hMatch = features.match(/(?:^|,|\s)height=(\d+)/i);
      if (wMatch) width = Math.max(400, Math.min(1100, Number(wMatch[1]) || 540));
      if (hMatch) height = Math.max(460, Math.min(920, Number(hMatch[1]) || 680));
    }
    return { width, height };
  }

  private setupPopupWindow(childWin: BrowserWindow, ses: Session, shy: boolean): void {
    this.popupWindows.add(childWin);
    const childWc = childWin.webContents;
    const childWcId = childWc.id;
    childWin.on('closed', () => {
      this.popupWindows.delete(childWin);
      this.cancelPasskeysForWebContents(childWcId);
    });
    childWin.setMenuBarVisibility(false);
    childWc.setUserAgent(cleanUserAgent(childWc.getUserAgent()));
    childWc.on('will-navigate', (event, targetUrl) => {
      if (targetUrl.startsWith('mailto:')) {
        const composed = this.webmailUrlForMailto(targetUrl, this.services.prefs.current.webmail);
        if (composed) {
          event.preventDefault();
          this.openUrl(composed, { foreground: true, shy });
          return;
        }
      }
      if (!isAllowedWebNavigationUrl(targetUrl)) {
        event.preventDefault();
        const extUrl = isExternalAppScheme(targetUrl);
        if (extUrl) {
          this.promptExternalApp(extUrl, childWc.getURL());
        }
      }
    });
    childWc.on('dom-ready', () => {
      const currentUrl = childWc.getURL();
      void this.services.shield.applyToPage(childWc, currentUrl, this.services.prefs.current.videoKeys);
      void this.services.curtain.applyToPage(childWc, currentUrl);
    });
    childWc.on('certificate-error', (event, url, _err, cert, callback) => {
      try {
        const host = new URL(url).hostname.toLowerCase();
        if (this.trustedCertFingerprints.has(`${host}:${cert.fingerprint}`)) {
          event.preventDefault();
          callback(true);
          return;
        }
      } catch {
        // ignore
      }
      event.preventDefault();
      callback(false);
    });
    childWc.on('login', (event, request, authInfo, callback) => {
      event.preventDefault();
      this.promptHttpAuth(request.url, authInfo, callback);
    });
    childWc.on('update-target-url', (_e, targetUrl) => {
      if (!childWc.isDestroyed()) childWc.send('page:targetUrl', targetUrl || '');
    });
    childWc.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown') {
        const key = normalizeKeyName(input.key, input.code);
        if (key === 'f12' || (input.control && input.shift && key === 'i')) {
          childWc.toggleDevTools();
        }
      }
    });
    childWc.setWindowOpenHandler((details) => this.handleWindowOpen(details, ses, shy));
    childWc.on('did-create-window', (nestedWin) => {
      this.setupPopupWindow(nestedWin, ses, shy);
    });
  }

  private handleWindowOpen(
    details: Electron.HandlerDetails,
    ses: Session,
    shy: boolean,
    ownerTab?: ManagedTab
  ): Electron.WindowOpenHandlerResponse {
    if (details.url && !isAllowedWebNavigationUrl(details.url)) {
      const extUrl = isExternalAppScheme(details.url);
      if (extUrl) {
        if (extUrl.startsWith('mailto:')) {
          const composed = this.webmailUrlForMailto(extUrl, this.services.prefs.current.webmail);
          if (composed) {
            this.openUrl(composed, { foreground: true, shy });
            return { action: 'deny' };
          }
        }
        this.promptExternalApp(extUrl, ownerTab?.snapshot.url || '');
      }
      return { action: 'deny' };
    }

    if (this.services.shield.enabled && details.url && details.url !== 'about:blank') {
      try {
        const h = new URL(details.url).hostname.toLowerCase();
        if (Shield.POPUNDER_DOMAINS.some((d) => Shield.matchesDomain(h, d))) {
          if (ownerTab) {
            ownerTab.snapshot.blockedPopups = [...ownerTab.snapshot.blockedPopups.slice(-4), details.url];
            this.pushState();
          }
          return { action: 'deny' };
        }
      } catch {
        // ignore
      }
    }

    if (details.disposition === 'foreground-tab' || details.disposition === 'background-tab') {
      this.openUrl(details.url, {
        foreground: details.disposition === 'foreground-tab',
        shy,
      });
      this.showToast({
        title: 'Opened in new tab',
        description: prettyHost(details.url),
        variant: 'info',
      });
      return { action: 'deny' };
    }

    // Allow new-window / OAuth popups natively so window.opener, postMessage,
    // shared session cookies, and window.close() all work seamlessly.
    const { width, height } = this.parsePopupDimensions(details.features);
    const iconPath = path.join(__dirname, '..', 'assets', 'breeze-icon.png');
    const appIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width,
        height,
        autoHideMenuBar: true,
        ...(appIcon && !appIcon.isEmpty() ? { icon: appIcon } : {}),
        backgroundColor: this.isEffectiveDark() ? '#0d1117' : '#ffffff',
        title: 'Sign In — Breeze',
        webPreferences: {
          session: ses,
          preload: path.join(__dirname, '..', 'preload', 'page.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  }

  private async wakeTab(tab: ManagedTab): Promise<WebContentsView | null> {
    if (tab.snapshot.internalPage || tab.snapshot.url === 'about:blank') return null;
    if (tab.view) {
      tab.snapshot.sleeping = false;
      return tab.view;
    }

    const ses = session.fromPartition(tab.partition);
    this.configureSession(ses, tab.snapshot.shy);

    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        preload: path.join(__dirname, '..', 'preload', 'page.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        autoplayPolicy: this.services.prefs.current.videosWaitForClick
          ? 'user-gesture-required'
          : 'no-user-gesture-required',
      },
    });
    tab.view = view;
    tab.snapshot.sleeping = false;

    const wc = view.webContents;
    wc.setUserAgent(cleanUserAgent(wc.getUserAgent()));
    wc.setAudioMuted(tab.snapshot.muted);
    wc.setZoomFactor(tab.snapshot.zoom);

    wc.on('did-start-loading', () => {
      tab.snapshot.loading = true;
      tab.snapshot.progress = 0.2;
      tab.snapshot.readerActive = false;
      tab.snapshot.error = null;
      this.pushState();
    });

    wc.on('did-stop-loading', () => {
      tab.snapshot.loading = false;
      tab.snapshot.progress = 1;
      tab.pendingNavCommit = false;
      tab.historyStepActive = false;
      tab.snapshot.canGoBack = tab.navStack.canGoBack();
      tab.snapshot.canGoForward = tab.navStack.canGoForward();
      if (tab.snapshot.scrollY > 0) {
        void wc.executeJavaScript(`window.scrollTo(0, ${Math.floor(tab.snapshot.scrollY)})`).catch(() => {});
      }
      this.pushState();
    });

    wc.on('will-navigate', (event, targetUrl) => {
      if (targetUrl.startsWith('mailto:')) {
        const composed = this.webmailUrlForMailto(targetUrl, this.services.prefs.current.webmail);
        if (composed) {
          event.preventDefault();
          this.openUrl(composed, { foreground: true, shy: tab.snapshot.shy || this.isPrivate });
        } else {
          event.preventDefault();
          this.promptExternalApp(targetUrl, tab.snapshot.url);
        }
        return;
      }
      if (!isAllowedWebNavigationUrl(targetUrl)) {
        event.preventDefault();
        const extUrl = isExternalAppScheme(targetUrl);
        if (extUrl) {
          this.promptExternalApp(extUrl, tab.snapshot.url);
        }
      }
    });

    wc.on('did-navigate', (_e, navUrl) => this.onTabNavigated(tab, navUrl, false));
    wc.on('did-navigate-in-page', (_e, navUrl, isMainFrame) => {
      if (isMainFrame) this.onTabNavigated(tab, navUrl, true);
    });

    wc.on('update-target-url', (_e, targetUrl) => {
      if (!wc.isDestroyed()) {
        wc.send('page:targetUrl', targetUrl || '');
      }
    });

    wc.on('page-title-updated', (_e, title) => {
      tab.snapshot.title = title || prettyHost(tab.snapshot.url);
      tab.navStack.updateCurrentMeta({ title: tab.snapshot.title });
      if (!tab.snapshot.shy && !tab.snapshot.bench) {
        const profileId = this.services.spaces.getSpace(tab.spaceId).profile;
        this.services.getHistory(profileId).record(tab.snapshot.url, tab.snapshot.title);
      }
      this.persistSession(tab.spaceId);
      this.pushState();
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      if (favicons.length > 0) {
        tab.snapshot.favicon = favicons[0];
        this.pushState();
      }
    });

    wc.on('dom-ready', () => {
      const currentUrl = wc.getURL() || tab.snapshot.url;
      void this.services.shield.applyToPage(wc, currentUrl, this.services.prefs.current.videoKeys);
      void this.services.curtain.applyToPage(wc, currentUrl);
      if (this.services.prefs.current.fadeScrollbars) {
        void wc
          .insertCSS(
            `::-webkit-scrollbar{width:7px;height:7px}::-webkit-scrollbar-track{background:transparent}::-webkit-scrollbar-thumb{background:rgba(128,128,128,0.28);border-radius:999px}::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,0.52)}`
          )
          .catch(() => {});
      }
      void this.services.dusk
        .applyToPage(wc, currentUrl, this.isEffectiveDark(), this.services.prefs.current.duskMode)
        .then((active) => {
          if (tab.snapshot.duskActive !== active) {
            tab.snapshot.duskActive = active;
            this.pushState();
          }
        });
    });

    wc.on('media-started-playing', () => {
      tab.snapshot.audible = true;
      this.pushState();
    });
    wc.on('media-paused', () => {
      tab.snapshot.audible = false;
      this.pushState();
    });

    wc.on('found-in-page', (_e, result) => {
      this.find = {
        ...this.find,
        matchOrdinal: result.activeMatchOrdinal,
        totalMatches: result.matches,
      };
      this.pushState();
    });

    wc.on('context-menu', (_e, params) => {
      this.showPageContextMenu(tab, params);
    });

    wc.setWindowOpenHandler((details) =>
      this.handleWindowOpen(details, ses, tab.snapshot.shy || this.isPrivate, tab)
    );
    wc.on('did-create-window', (childWin) => {
      this.setupPopupWindow(childWin, ses, tab.snapshot.shy || this.isPrivate);
    });

    wc.on('devtools-opened', () => {
      const dtWc = wc.devToolsWebContents;
      if (!dtWc) return;
      dtWc.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && this.handleAccelerator(input)) {
          event.preventDefault();
        } else if (input.type === 'keyUp') {
          this.handleKeyUp(input);
        }
      });
    });

    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown') {
        if (this.handleAccelerator(input)) {
          event.preventDefault();
          return;
        }
        if (
          this.services.prefs.current.backspaceGoesBack &&
          input.key === 'Backspace' &&
          !input.control &&
          !input.alt &&
          !input.meta &&
          !input.shift
        ) {
          void wc
            .executeJavaScript(
              `(() => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable); })()`
            )
            .then((inField) => {
              if (!inField && tab.navStack.canGoBack()) this.stepTabHistory(tab, -1);
            })
            .catch(() => {});
        }
      } else if (input.type === 'keyUp') {
        this.handleKeyUp(input);
      }
    });

    wc.on('render-process-gone', (_e, details) => {
      logger.crash('tab', `tab ${tab.snapshot.id} render-process-gone url=${tab.snapshot.url}`, details);
      if (!wc.isDestroyed()) {
        this.cancelPasskeysForWebContents(wc.id);
      }
    });
    wc.on('unresponsive', () => {
      logger.warn('tab', `tab ${tab.snapshot.id} unresponsive url=${tab.snapshot.url}`);
    });
    wc.on('certificate-error', (event, url, error, cert, callback) => {
      let certHost = '';
      try {
        certHost = new URL(url).hostname.toLowerCase();
      } catch {
        certHost = '';
      }
      const key = `${certHost}:${cert.fingerprint}`;
      if (this.trustedCertFingerprints.has(key)) {
        event.preventDefault();
        callback(true);
        return;
      }
      event.preventDefault();
      callback(false);
      if (url === tab.snapshot.url || tab.pendingNavCommit) {
        tab.pendingNavCommit = false;
        tab.historyStepActive = false;
        tab.snapshot.loading = false;
        tab.snapshot.url = url;
        tab.snapshot.security = 'insecure';
        tab.snapshot.error = {
          code: -200,
          desc: error || 'ERR_CERT_AUTHORITY_INVALID',
          url,
          isCertError: true,
          certHost: `${key}`,
        };
        this.layoutViews();
        this.pushState();
      }
    });
    wc.on('login', (event, request, authInfo, callback) => {
      event.preventDefault();
      this.promptHttpAuth(request.url, authInfo, callback);
    });
    wc.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        buttons: ['Leave Page', 'Stay'],
        defaultId: 0,
        cancelId: 1,
        title: 'Leave site?',
        message: 'Changes you made may not be saved.',
      });
      if (choice === 0) {
        event.preventDefault();
      }
    });
    wc.on('enter-html-full-screen', () => {
      this.layoutViews();
      this.pushState();
    });
    wc.on('leave-html-full-screen', () => {
      this.layoutViews();
      this.pushState();
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      tab.pendingNavCommit = false;
      tab.historyStepActive = false;
      if (code !== -3) {
        logger.warn('tab', `tab ${tab.snapshot.id} did-fail-load`, { code, desc, url, isMainFrame });
        if (isMainFrame && !tab.snapshot.error) {
          tab.snapshot.loading = false;
          tab.snapshot.url = url || tab.snapshot.url;
          tab.snapshot.error = { code, desc: desc || 'Load failed', url: url || tab.snapshot.url };
          this.layoutViews();
          this.pushState();
        }
      }
    });

    this.win.contentView.addChildView(view);
    if (tab.snapshot.url && tab.snapshot.url !== 'about:blank') {
      tab.pendingNavCommit = true;
      void this.loadUrlIntoWebContents(wc, tab.snapshot.url);
    }
    this.layoutViews();
    return view;
  }

  private async loadUrlIntoWebContents(wc: Electron.WebContents, rawUrl: string): Promise<void> {
    const target = rawUrl;
    if (this.services.prefs.current.httpsFirst && target.startsWith('http://')) {
      try {
        const u = new URL(target);
        if (!isLocalOrLanHost(u.hostname)) {
          const upgraded = `https://${target.slice('http://'.length)}`;
          try {
            await Promise.race([
              wc.loadURL(upgraded),
              new Promise<never>((_res, rej) => {
                setTimeout(() => rej(new Error('HTTPS upgrade timeout')), 3500);
              }),
            ]);
            return;
          } catch (err) {
            const errCode = (err as { code?: string; errno?: number } | null)?.code;
            const errNo = (err as { errno?: number } | null)?.errno;
            if (wc.isDestroyed() || errCode === 'ERR_ABORTED' || errNo === -3) {
              return;
            }
            // Fall back to HTTP only on connection/TLS/timeout errors
          }
        }
      } catch {
        // ignore
      }
    }
    if (!wc.isDestroyed()) {
      await wc.loadURL(target).catch(() => {});
    }
  }

  private onTabNavigated(tab: ManagedTab, navUrl: string, isInPage = false): void {
    const wc = tab.view?.webContents;
    const wcIdx = wc && !wc.isDestroyed() ? wc.navigationHistory.getActiveIndex() : -1;
    const wcLen = wc && !wc.isDestroyed() ? wc.navigationHistory.length() : 0;

    if (!this.services.prefs.current.clickTabKeepsName && tab.snapshot.name) {
      try {
        const oldHost = withoutWww(new URL(tab.snapshot.url).hostname);
        const newHost = withoutWww(new URL(navUrl).hostname);
        if (oldHost && newHost && oldHost !== newHost) {
          tab.snapshot.name = null;
        }
      } catch {
        // ignore
      }
    }
    tab.snapshot.error = null;
    if (!isInPage && wc && !wc.isDestroyed()) {
      this.cancelPasskeysForWebContents(wc.id);
    }

    if (tab.historyStepActive) {
      tab.historyStepActive = false;
      tab.navStack.replaceCurrent(navUrl);
    } else if (tab.pendingNavCommit) {
      tab.pendingNavCommit = false;
      tab.navStack.replaceCurrent(navUrl);
    } else if (wcIdx >= 0 && wcIdx === tab.lastWcNavIndex && wcLen === tab.lastWcNavLength) {
      tab.navStack.replaceCurrent(navUrl);
    } else if (wcIdx >= 0 && tab.lastWcNavIndex >= 0 && wcIdx < tab.lastWcNavIndex) {
      tab.navStack.stepBy(wcIdx - tab.lastWcNavIndex);
      tab.navStack.replaceCurrent(navUrl);
    } else {
      if (!isInPage) {
        tab.navStack.updateCurrentMeta({ scrollY: tab.snapshot.scrollY });
        tab.snapshot.scrollY = 0;
      }
      tab.navStack.push(navUrl, prettyHost(navUrl));
    }

    if (wcIdx >= 0) {
      tab.lastWcNavIndex = wcIdx;
      tab.lastWcNavLength = wcLen;
    }

    tab.snapshot.url = navUrl;
    tab.snapshot.internalPage = parseInternalPage(navUrl);
    tab.snapshot.security = securityKind(navUrl);
    tab.snapshot.keepAwake = this.isHostKeepAwake(navUrl);
    tab.snapshot.canGoBack = tab.navStack.canGoBack();
    tab.snapshot.canGoForward = tab.navStack.canGoForward();
    tab.snapshot.blockedPopups = [];
    if (!tab.snapshot.shy && !tab.snapshot.bench) {
      const profileId = this.services.spaces.getSpace(tab.spaceId).profile;
      this.services.getHistory(profileId).record(navUrl, tab.snapshot.title);
    }
    this.persistSession(tab.spaceId);
    this.pushState();
  }

  private showPageContextMenu(tab: ManagedTab, params: Electron.ContextMenuParams): void {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.linkURL) {
      items.push(
        {
          label: 'Open Link in New Tab',
          click: () => {
            this.openUrl(params.linkURL, { foreground: false, shy: tab.snapshot.shy });
            this.showToast({
              title: 'Opened in new tab',
              description: prettyHost(params.linkURL),
              variant: 'info',
            });
          },
        },
        {
          label: 'Open Link in Private Tab',
          click: () => {
            this.openUrl(params.linkURL, { foreground: true, shy: true });
            this.showToast({
              title: 'Opened in private tab',
              description: prettyHost(params.linkURL),
              variant: 'info',
            });
          },
        },
        {
          label: 'Open Link in Split View',
          click: () => {
            const newTab = this.openUrl(params.linkURL, { foreground: false, shy: tab.snapshot.shy });
            this.splitTabs(tab.snapshot.id, newTab.snapshot.id);
          },
        },
        { label: 'Peek Link', click: () => this.openPeek(params.linkURL) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' }
      );
    }
    if (params.isEditable || params.selectionText) {
      items.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' }
      );
    }
    items.push(
      { label: 'Back', enabled: tab.snapshot.canGoBack, click: () => this.stepTabHistory(tab, -1) },
      { label: 'Forward', enabled: tab.snapshot.canGoForward, click: () => this.stepTabHistory(tab, 1) },
      { label: 'Reload', click: () => tab.view?.webContents.reload() },
      { type: 'separator' },
      { label: 'Hide Element…', click: () => this.startHideElementPicker() },
      { label: 'Reading Mode', click: () => void this.toggleReaderMode() },
      { label: 'Float Video', click: () => void this.togglePiP() },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => tab.view?.webContents.inspectElement(params.x, params.y) }
    );
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }

  /**
   * Insert a newly made tab where the "Open New Tabs At" preference asks:
   * after the active tab, at the top of the unpinned list, or at the end.
   */
  private insertNewTab(tab: ManagedTab, list = this.tabsBySpace.get(tab.spaceId) ?? this.tabs): void {
    const place = this.services.prefs.current.newTabPlace;
    if (place === 'top') {
      const firstNonPin = list.findIndex((t) => !t.snapshot.pin);
      list.splice(firstNonPin >= 0 ? firstNonPin : list.length, 0, tab);
    } else if (place === 'end') {
      list.push(tab);
    } else {
      const activeIdx = list.findIndex((t) => t.snapshot.id === this.activeTabId);
      list.splice(activeIdx >= 0 ? activeIdx + 1 : list.length, 0, tab);
    }
  }

  openUrl(
    rawUrl: string,
    opts?: {
      foreground?: boolean;
      shy?: boolean;
      bench?: boolean;
      inActiveTab?: boolean;
      spaceId?: string;
      /** Make a new tab even when an internal page of the same kind is open. */
      forceNew?: boolean;
    }
  ): ManagedTab {
    const targetSpace = opts?.spaceId ?? this.currentSpaceId;
    this.ensureSpaceInitialized(targetSpace);
    const list = this.tabsBySpace.get(targetSpace)!;

    const internal = parseInternalPage(rawUrl);
    if (internal) {
      const existing = opts?.forceNew
        ? undefined
        : list.find((t) => t.snapshot.internalPage?.kind === internal.kind);
      if (existing) {
        const nextUrl = internalPageUrl(internal);
        existing.snapshot.internalPage = internal;
        existing.snapshot.url = nextUrl;
        existing.snapshot.title = internalPageTitle(internal.kind);
        existing.snapshot.error = null;
        existing.navStack.replaceCurrent(nextUrl, existing.snapshot.title);
        this.selectTab(existing.snapshot.id);
        this.omniboxOpen = false;
        this.setOverlayActive(false);
        return existing;
      }
    }

    const useActive =
      opts?.inActiveTab ||
      (opts?.foreground !== false &&
        this.activeTab &&
        this.activeTab.snapshot.url === 'about:blank' &&
        !this.activeTab.snapshot.pin &&
        !opts?.shy &&
        !opts?.bench);

    let tab: ManagedTab;
    if (useActive && this.activeTab) {
      tab = this.activeTab;
      const wasExistingWebView = Boolean(tab.view);
      const nextTitle = internal
        ? internalPageTitle(internal.kind)
        : rawUrl === 'about:blank'
          ? 'New Tab'
          : prettyHost(rawUrl);
      tab.navStack.updateCurrentMeta({ scrollY: tab.snapshot.scrollY });
      tab.navStack.push(rawUrl, nextTitle);
      tab.snapshot.url = rawUrl;
      tab.snapshot.internalPage = internal;
      tab.snapshot.title = nextTitle;
      tab.snapshot.security = securityKind(rawUrl);
      tab.snapshot.scrollY = 0;
      tab.snapshot.readerActive = false;
      tab.snapshot.error = null;
      tab.snapshot.canGoBack = tab.navStack.canGoBack();
      tab.snapshot.canGoForward = tab.navStack.canGoForward();
      tab.historyStepActive = false;
      if ((internal || rawUrl === 'about:blank') && tab.view) {
        tab.pendingNavCommit = false;
        tab.lastWcNavIndex = -1;
        tab.lastWcNavLength = 0;
        this.destroyTabView(tab);
      } else if (!internal && rawUrl !== 'about:blank' && wasExistingWebView && tab.view) {
        tab.pendingNavCommit = true;
        tab.snapshot.loading = true;
        tab.snapshot.progress = 0.2;
        void this.loadUrlIntoWebContents(tab.view.webContents, rawUrl);
      } else {
        tab.pendingNavCommit = !internal && rawUrl !== 'about:blank';
      }
    } else {
      tab = this.makeManagedTab({
        spaceId: targetSpace,
        url: rawUrl,
        shy: opts?.shy,
        bench: opts?.bench,
      });
      if (opts?.bench) list.push(tab);
      else this.insertNewTab(tab, list);
    }

    if (opts?.foreground !== false && !opts?.bench) {
      this.selectTab(tab.snapshot.id);
    } else if (tab.snapshot.url !== 'about:blank' && !tab.snapshot.internalPage) {
      void this.wakeTab(tab);
    }

    this.omniboxOpen = false;
    this.setOverlayActive(false);
    this.persistSession(targetSpace);
    this.pushState();
    return tab;
  }

  newTab(opts?: { shy?: boolean; openOmnibox?: boolean; fromSidebar?: boolean }): ManagedTab {
    const tab = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank', shy: Boolean(opts?.shy || this.isPrivate) });
    this.closeSiteCard(false);
    this.insertNewTab(tab, this.tabs);
    const keepFloating = Boolean(opts?.fromSidebar && this.floatingSidebarOpen);
    if (this.floatingSidebarOpen && !keepFloating) {
      this.closeFloatingSidebar();
    }
    this.selectTab(tab.snapshot.id);
    if (opts?.openOmnibox !== false && !keepFloating) {
      this.omniboxOpen = false;
      this.omniboxOverPage = false;
      this.setOverlayActive(false);
      this.win.webContents.focus();
      this.win.webContents.send('browser:focusBlankOmnibox');
      setTimeout(() => {
        if (!this.win.isDestroyed() && this.activeTabId === tab.snapshot.id && !this.overlayActive) {
          this.win.webContents.focus();
          this.win.webContents.send('browser:focusBlankOmnibox');
        }
      }, 50);
    } else if (keepFloating) {
      this.floatingInteractUntil = Date.now() + 500;
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
    return tab;
  }

  selectTab(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab) return;
    if (this.activeTabId !== id) {
      this.closeSiteCard(false);
      if (this.pendingPasskeyPrompt && this.pendingPasskeySourceWcId !== (tab.view?.webContents.id ?? null)) {
        this.cancelPendingPasskey();
      }
    }
    if (this.activeTabId && this.activeTabId !== id) {
      this.previousTabId = this.activeTabId;
      const old = this.tabs.find((t) => t.snapshot.id === this.activeTabId);
      if (old) {
        old.snapshot.lastActiveAt = Date.now();
        void this.captureThumbnail(old);
      }
    }
    this.activeTabId = id;
    tab.snapshot.lastActiveAt = Date.now();
    this.mruIds = [id, ...this.mruIds.filter((x) => x !== id)];

    const split = this.splits.find((s) => s.tabs.includes(id));
    if (split) {
      split.focused = id;
      for (const memberId of split.tabs) {
        const m = this.tabs.find((t) => t.snapshot.id === memberId);
        if (m && !m.snapshot.internalPage && m.snapshot.url !== 'about:blank') {
          void this.wakeTab(m);
        }
      }
    } else if (!tab.snapshot.internalPage && tab.snapshot.url !== 'about:blank') {
      void this.wakeTab(tab);
    }

    this.layoutViews();
    if (tab.snapshot.url === 'about:blank' || tab.snapshot.internalPage) {
      if (!this.floatingSidebarOpen) this.win.webContents.focus();
      if (tab.snapshot.url === 'about:blank' && !tab.snapshot.internalPage && !this.floatingSidebarOpen) {
        this.win.webContents.send('browser:focusBlankOmnibox');
      }
    } else if (tab.view && !this.overlayActive && !this.floatingSidebarOpen) {
      tab.view.webContents.focus();
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  reorderTab(
    id: string,
    beforeId: string | null,
    afterId: string | null = null,
    targetKind?: 'essential' | 'pin' | 'regular'
  ): void {
    const list = this.tabs;
    const fromIdx = list.findIndex((t) => t.snapshot.id === id);
    if (fromIdx < 0 || id === beforeId || id === afterId) return;
    const [moved] = list.splice(fromIdx, 1);
    const applyKind = (kind: 'essential' | 'pin' | 'regular', groupID: string | null) => {
      if (kind === 'essential') {
        if (!moved.snapshot.pin) {
          moved.snapshot.pin = (moved.snapshot.title || prettyHost(moved.snapshot.url) || 'S').charAt(0).toUpperCase();
          moved.snapshot.pinID = moved.snapshot.pinID ?? crypto.randomUUID();
          moved.snapshot.home = moved.snapshot.home ?? moved.snapshot.url;
        }
        moved.snapshot.everywhere = true;
        moved.snapshot.groupID = null;
      } else if (kind === 'pin') {
        if (!moved.snapshot.pin) {
          moved.snapshot.pin = (moved.snapshot.title || prettyHost(moved.snapshot.url) || 'S').charAt(0).toUpperCase();
          moved.snapshot.pinID = moved.snapshot.pinID ?? crypto.randomUUID();
          moved.snapshot.home = moved.snapshot.home ?? moved.snapshot.url;
        }
        moved.snapshot.everywhere = false;
        moved.snapshot.groupID = null;
      } else {
        moved.snapshot.pin = null;
        moved.snapshot.pinID = null;
        moved.snapshot.everywhere = false;
        moved.snapshot.groupID = groupID;
      }
    };
    const insertWithMatch = (targetTab: ManagedTab, index: number) => {
      const inferredKind =
        targetKind ?? (targetTab.snapshot.everywhere ? 'essential' : targetTab.snapshot.pin ? 'pin' : 'regular');
      applyKind(inferredKind, targetTab.snapshot.groupID);
      list.splice(index, 0, moved);
    };
    if (beforeId) {
      const toIdx = list.findIndex((t) => t.snapshot.id === beforeId);
      if (toIdx >= 0) insertWithMatch(list[toIdx], toIdx);
      else list.push(moved);
    } else if (afterId) {
      const afterIdx = list.findIndex((t) => t.snapshot.id === afterId);
      if (afterIdx >= 0) insertWithMatch(list[afterIdx], afterIdx + 1);
      else list.push(moved);
    } else {
      list.push(moved);
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  closeTab(id: string): void {
    const idx = this.tabs.findIndex((t) => t.snapshot.id === id);
    if (idx < 0) return;
    const tab = this.tabs[idx];

    if (!tab.snapshot.shy && !tab.snapshot.bench && tab.snapshot.url !== 'about:blank') {
      this.closedTabs.unshift({
        entry: this.toSessionEntry(tab),
        spaceId: tab.spaceId,
        closedAt: Date.now(),
      });
      this.closedTabs = this.closedTabs.slice(0, 30);
    }

    this.splits = this.splits
      .map((s) => {
        if (!s.tabs.includes(id)) return s;
        const remaining = s.tabs.filter((x) => x !== id);
        if (remaining.length < 2) return null;
        return {
          ...s,
          tabs: remaining,
          sizes: remaining.map(() => 1 / remaining.length),
          focused: remaining.includes(s.focused) ? s.focused : remaining[0],
        };
      })
      .filter((s): s is TabSplit => s !== null);

    this.destroyTabView(tab, true);
    this.tabs.splice(idx, 1);
    this.mruIds = this.mruIds.filter((x) => x !== id);

    if (this.tabs.length === 0) {
      if (this.services.prefs.current.keepWindowOnLastClose) {
        const blank = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank' });
        this.tabs.push(blank);
        this.activeTabId = blank.snapshot.id;
      } else {
        this.persistSession(this.currentSpaceId);
        this.closeCanceled = false;
        this.win.close();
        if (!this.closeCanceled) return;
        const blank = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank' });
        this.tabs.push(blank);
        this.activeTabId = blank.snapshot.id;
      }
    } else if (this.activeTabId === id) {
      const prev =
        this.services.prefs.current.switchToPreviousOnClose && this.previousTabId
          ? this.tabs.find((t) => t.snapshot.id === this.previousTabId)
          : null;
      const next = prev ?? this.tabs[Math.min(idx, this.tabs.length - 1)];
      if (this.floatingSidebarOpen) {
        this.floatingInteractUntil = Date.now() + 500;
      }
      this.selectTab(next.snapshot.id);
    }

    this.layoutViews();
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  reopenClosedTab(): void {
    const rec = this.closedTabs.shift();
    if (!rec) return;
    if (rec.spaceId !== this.currentSpaceId) {
      this.switchSpace(rec.spaceId);
    }
    const entry = rec.entry;
    const tab =
      entry.url === 'about:blank'
        ? this.newTab({ openOmnibox: false })
        : this.openUrl(entry.url, { foreground: true, forceNew: true });
    // A closed tab comes back as it was: pinned, named, grouped, muted, nav history, and scroll position.
    tab.snapshot.pin = entry.pin;
    tab.snapshot.pinID = entry.pinID;
    tab.snapshot.name = entry.name;
    tab.snapshot.groupID = entry.groupID;
    tab.snapshot.home = entry.home;
    tab.snapshot.listed = entry.listed;
    tab.snapshot.everywhere = entry.everywhere;
    tab.snapshot.muted = entry.muted;
    tab.snapshot.scrollY = entry.scrollY;
    if (Array.isArray(entry.navStack) && entry.navStack.length > 0) {
      tab.navStack = new TabNavigationStack(entry.navStack, entry.navIndex);
      tab.snapshot.canGoBack = tab.navStack.canGoBack();
      tab.snapshot.canGoForward = tab.navStack.canGoForward();
    }
    tab.view?.webContents.setAudioMuted(entry.muted);
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  duplicateActiveTab(): void {
    const tab = this.activeTab;
    if (!tab) return;
    if (tab.snapshot.url === 'about:blank') {
      this.newTab({ openOmnibox: false });
      return;
    }
    this.openUrl(tab.snapshot.url, { foreground: true, shy: tab.snapshot.shy, forceNew: true });
  }

  togglePin(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab || tab.snapshot.shy || tab.snapshot.bench) return;
    if (tab.snapshot.pin) {
      tab.snapshot.pin = null;
      tab.snapshot.pinID = null;
      tab.snapshot.home = null;
      tab.snapshot.everywhere = false;
      this.showToast({ title: 'Tab unpinned', variant: 'info' });
    } else {
      const letter = (tab.snapshot.title || prettyHost(tab.snapshot.url) || 'S').charAt(0).toUpperCase();
      tab.snapshot.pin = letter;
      tab.snapshot.pinID = crypto.randomUUID();
      tab.snapshot.home = tab.snapshot.url;
      this.showToast({ title: 'Tab pinned', variant: 'success' });
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  toggleEssential(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab || tab.snapshot.shy || tab.snapshot.bench) return;
    if (tab.snapshot.everywhere) {
      tab.snapshot.everywhere = false;
      this.showToast({ title: 'Removed from Essentials', variant: 'info' });
    } else {
      if (!tab.snapshot.pin) {
        const letter = (tab.snapshot.title || prettyHost(tab.snapshot.url) || 'S').charAt(0).toUpperCase();
        tab.snapshot.pin = letter;
        tab.snapshot.pinID = crypto.randomUUID();
        tab.snapshot.home = tab.snapshot.url;
      }
      tab.snapshot.everywhere = true;
      tab.snapshot.groupID = null;
      this.showToast({ title: 'Added to Essentials', variant: 'success' });
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  toggleMute(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab) return;
    tab.snapshot.muted = !tab.snapshot.muted;
    tab.view?.webContents.setAudioMuted(tab.snapshot.muted);
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  splitTabs(leftId: string, rightId: string): void {
    if (leftId === rightId) return;
    const existing = this.splits.find((s) => s.tabs.includes(leftId) || s.tabs.includes(rightId));
    if (existing) {
      if (!existing.tabs.includes(rightId) && existing.tabs.length < 4) {
        existing.tabs.push(rightId);
        existing.sizes = existing.tabs.map(() => 1 / existing.tabs.length);
      }
      existing.focused = rightId;
    } else {
      this.splits.push({
        id: crypto.randomUUID(),
        tabs: [leftId, rightId],
        axis: 'horizontal',
        sizes: [0.5, 0.5],
        focused: rightId,
      });
    }
    this.selectTab(rightId);
  }

  splitCurrentPage(): void {
    const cur = this.activeTab;
    if (!cur) return;
    const second = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank' });
    this.tabs.push(second);
    this.splitTabs(cur.snapshot.id, second.snapshot.id);
    this.omniboxOpen = false;
    this.omniboxOverPage = false;
    this.setOverlayActive(false);
    this.pushState();
  }

  setSplitSizes(splitId: string, sizes: number[]): void {
    const split = this.splits.find((s) => s.id === splitId);
    if (!split || sizes.length !== split.tabs.length) return;
    const sum = sizes.reduce((a, b) => a + b, 0);
    if (sum <= 0) return;
    split.sizes = normalizeSplitSizes(sizes, 0.15);
    this.layoutViews();
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  moveSplitPane(splitId: string, tabId: string, delta: -1 | 1): void {
    const split = this.splits.find((s) => s.id === splitId);
    if (!split) return;
    const idx = split.tabs.indexOf(tabId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= split.tabs.length) return;
    [split.tabs[idx], split.tabs[nextIdx]] = [split.tabs[nextIdx], split.tabs[idx]];
    [split.sizes[idx], split.sizes[nextIdx]] = [split.sizes[nextIdx], split.sizes[idx]];
    this.layoutViews();
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  leaveSplit(tabId: string): void {
    this.splits = this.splits
      .map((s) => {
        if (!s.tabs.includes(tabId)) return s;
        const remaining = s.tabs.filter((x) => x !== tabId);
        if (remaining.length < 2) return null;
        return {
          ...s,
          tabs: remaining,
          sizes: remaining.map(() => 1 / remaining.length),
          focused: remaining.includes(s.focused) ? s.focused : remaining[0],
        };
      })
      .filter((s): s is TabSplit => s !== null);
    this.layoutViews();
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  moveTabToSpace(id: string, targetSpaceId: string): void {
    if (targetSpaceId === this.currentSpaceId) return;
    const idx = this.tabs.findIndex((t) => t.snapshot.id === id);
    if (idx < 0) return;
    const [moved] = this.tabs.splice(idx, 1);

    this.splits = this.splits
      .map((s) => {
        if (!s.tabs.includes(id)) return s;
        const remaining = s.tabs.filter((x) => x !== id);
        if (remaining.length < 2) return null;
        return {
          ...s,
          tabs: remaining,
          sizes: remaining.map(() => 1 / remaining.length),
          focused: remaining.includes(s.focused) ? s.focused : remaining[0],
        };
      })
      .filter((s): s is TabSplit => s !== null);

    moved.snapshot.groupID = null;
    moved.spaceId = targetSpaceId;

    const space = this.services.spaces.getSpace(targetSpaceId);
    const profile = this.services.spaces.getProfile(space.profile);
    const nextPartition =
      this.isPrivate && this.privatePartition
        ? this.privatePartition
        : this.services.store.partitionFor({
            shy: moved.snapshot.shy,
            spaceId: targetSpaceId,
            profileId: space.profile,
            sharesSignIns: space.sharesSignIns,
            homeSpaceId: profile.home,
          });
    if (nextPartition !== moved.partition) {
      this.destroyTabView(moved);
      moved.partition = nextPartition;
      moved.snapshot.sleeping = Boolean(
        moved.snapshot.url && moved.snapshot.url !== 'about:blank' && !moved.snapshot.internalPage
      );
    }

    this.ensureSpaceInitialized(targetSpaceId);
    this.tabsBySpace.get(targetSpaceId)!.push(moved);

    if (this.tabs.length === 0) {
      this.ensureSpaceInitialized(this.currentSpaceId);
    } else if (this.activeTabId === id) {
      this.selectTab(this.tabs[Math.min(idx, this.tabs.length - 1)].snapshot.id);
    }

    this.persistSession(this.currentSpaceId);
    this.persistSession(targetSpaceId);
    this.layoutViews();
    this.showToast({ title: `Moved tab to ${space.name}`, variant: 'info' });
    this.pushState();
  }

  separateSplit(): void {
    const curId = this.activeTabId;
    if (!curId) return;
    this.splits = this.splits.filter((s) => !s.tabs.includes(curId));
    this.layoutViews();
    this.persistSession(this.currentSpaceId);
    this.pushState();
  }

  switchSpace(spaceId: string): void {
    if (spaceId === this.currentSpaceId) return;
    this.closeSiteCard(false);
    this.ensureSpaceInitialized(spaceId);
    this.currentSpaceId = spaceId;
    const active = this.activeTab;
    if (active && !active.snapshot.internalPage && active.snapshot.url !== 'about:blank') {
      void this.wakeTab(active);
    }
    this.layoutViews();
    this.focusActiveSurface(false);
    this.pushState();
  }

  stepSpace(delta: number): void {
    const spaces = this.services.spaces.allSpaces();
    if (spaces.length <= 1) return;
    const idx = spaces.findIndex((s) => s.id === this.currentSpaceId);
    const next = spaces[(idx + delta + spaces.length) % spaces.length];
    if (!next) return;
    this.switchSpace(next.id);
    const prefs = this.services.prefs.current;
    const sidebarHidden = !prefs.sidebar || prefs.folded || (prefs.sidebarAutoHide && !this.floatingSidebarOpen);
    if (sidebarHidden) {
      this.spaceToastId = this.showToast({
        id: this.spaceToastId ?? 'space-switch-toast',
        title: next.name,
        description: 'Space',
        variant: 'info',
        durationMs: 1400,
      });
    }
  }

  private isActiveTabBlank(): boolean {
    return (
      !this.activeTab ||
      (this.activeTab.snapshot.url === 'about:blank' && !this.activeTab.snapshot.internalPage)
    );
  }

  private openAddressEditor(): void {
    this.closeSiteCard(false);
    if (this.isActiveTabBlank()) {
      this.omniboxOpen = false;
      this.omniboxOverPage = false;
      if (this.floatingSidebarOpen) {
        this.closeFloatingSidebar();
      } else {
        this.setOverlayActive(false);
      }
      this.win.webContents.focus();
      this.pushState();
      this.win.webContents.send('browser:focusBlankOmnibox');
      return;
    }
    if (this.floatingSidebarOpen) {
      this.floatingPinnedUntilEnter = false;
      this.floatingLeavePendingAt = 0;
      this.floatingSidebarOpen = false;
    }
    this.omniboxOpen = true;
    this.omniboxOverPage = true;
    this.setOverlayActive(true, true, 'modal');
    this.pushState();
  }

  submitAddress(input: string, shift = false): { ok: boolean; error?: string } {
    const trimmed = input.trim();
    if (!trimmed) {
      this.win.webContents.send('browser:refusal');
      this.overlayView.webContents.send('browser:refusal');
      return { ok: false, error: 'empty' };
    }

    const prefs = this.services.prefs.current;

    // An address command typed in full runs, exactly as Search's
    // AddressCommand.matching does; near matches stay suggestions only.
    if (prefs.addressCommands) {
      const command = matchExactCommand(trimmed);
      if (command) {
        this.omniboxOpen = false;
        this.omniboxOverPage = false;
        this.setOverlayActive(false);
        void this.executeShortcutCommand(command.id);
        return { ok: true };
      }
    }

    if (prefs.siteShortcuts) {
      const bang = resolveSiteShortcut(trimmed);
      if (bang) {
        this.openUrl(bang.url, { foreground: true, inActiveTab: true });
        return { ok: true };
      }
    }

    const fileUrl = resolveFileInput(trimmed);
    if (fileUrl) {
      this.openUrl(fileUrl, { foreground: true, inActiveTab: true });
      return { ok: true };
    }

    const extUrl = isExternalAppScheme(trimmed);
    if (extUrl) {
      if (extUrl.startsWith('mailto:')) {
        const composed = this.webmailUrlForMailto(extUrl, prefs.webmail);
        if (composed) {
          this.openUrl(composed, { foreground: true, inActiveTab: true });
          return { ok: true };
        }
      }
      void shell.openExternal(extUrl);
      this.omniboxOpen = false;
      this.setOverlayActive(false);
      this.pushState();
      return { ok: true };
    }

    const directUrl = resolveUrlInput(trimmed);
    if (directUrl) {
      this.openUrl(directUrl, { foreground: true, inActiveTab: true });
      return { ok: true };
    }

    const chosenEngine = shift && prefs.shiftEngine !== 'none' ? prefs.shiftEngine : prefs.engine;
    const searchUrl = buildSearchUrl(trimmed, chosenEngine, prefs.customEngine);
    if (searchUrl) {
      this.openUrl(searchUrl, { foreground: true, inActiveTab: true });
      return { ok: true };
    }

    this.win.webContents.send('browser:refusal');
    this.overlayView.webContents.send('browser:refusal');
    return { ok: false, error: 'not-a-url' };
  }

  async toggleReaderMode(): Promise<void> {
    const tab = this.activeTab;
    if (!tab?.view) return;
    const look = this.services.prefs.current.readerFollowsLook
      ? this.isEffectiveDark()
        ? 'dark'
        : 'light'
      : 'light';
    const active = await tab.view.webContents.executeJavaScript(toggleReaderScript(look)).catch(() => false);
    tab.snapshot.readerActive = Boolean(active);
    this.pushState();
  }

  startHideElementPicker(): void {
    const tab = this.activeTab;
    if (!tab?.view) return;
    this.hidingMode = true;
    // Only the bottom banner covers the page: a full-window overlay would
    // swallow the very clicks the picker is waiting for.
    this.setOverlayActive(true, false, 'hiding');
    void tab.view.webContents.executeJavaScript(Curtain.startPickerScript()).catch(() => {});
    this.pushState();
  }

  stopHideElementPicker(): void {
    this.hidingMode = false;
    const tab = this.activeTab;
    if (tab?.view) {
      void tab.view.webContents.executeJavaScript(Curtain.stopPickerScript()).catch(() => {});
    }
    this.setOverlayActive(false);
    this.pushState();
  }

  async togglePiP(): Promise<void> {
    const tab = this.activeTab;
    if (!tab?.view) return;
    await tab.view.webContents
      .executeJavaScript(`(function(){
        var v = document.querySelector('video');
        if (!v) return false;
        if (document.pictureInPictureElement) { document.exitPictureInPicture(); return false; }
        if (v.requestPictureInPicture) { v.requestPictureInPicture().catch(()=>{}); return true; }
        return false;
      })()`)
      .catch(() => {});
  }

  async toggleDuskSite(): Promise<void> {
    const tab = this.activeTab;
    if (!tab) return;
    const host = this.services.dusk.hostOf(tab.snapshot.url);
    if (!host) return;
    const next = !tab.snapshot.duskActive;
    this.services.dusk.setSite(host, next);
    if (tab.view) {
      tab.snapshot.duskActive = await this.services.dusk.applyToPage(
        tab.view.webContents,
        tab.snapshot.url,
        this.isEffectiveDark(),
        this.services.prefs.current.duskMode
      );
    }
    this.pushState();
  }

  openPeek(url: string): void {
    this.closePeek();
    const isShy = Boolean(this.activeTab?.snapshot.shy || this.isPrivate);
    const part =
      this.isPrivate && this.privatePartition
        ? this.privatePartition
        : (this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
    const ses = session.fromPartition(part);
    this.configureSession(ses, isShy);
    this.peekView = new WebContentsView({
      webPreferences: {
        session: ses,
        preload: path.join(__dirname, '..', 'preload', 'page.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.peekView.setBorderRadius(12);
    this.peek = { url, title: prettyHost(url), loading: true };
    this.setOverlayActive(true, false);
    this.win.contentView.addChildView(this.peekView);
    this.peekView.webContents.on('did-navigate', (_e, navUrl) => {
      if (this.peek) {
        this.peek.url = navUrl;
        this.pushState();
      }
    });
    this.peekView.webContents.on('page-title-updated', (_e, title) => {
      if (this.peek) {
        this.peek.title = title;
        this.pushState();
      }
    });
    this.peekView.webContents.on('did-stop-loading', () => {
      if (this.peek) {
        this.peek.loading = false;
        this.pushState();
      }
    });
    this.peekView.webContents.on('update-target-url', (_e, targetUrl) => {
      if (this.peekView && !this.peekView.webContents.isDestroyed()) {
        this.peekView.webContents.send('page:targetUrl', targetUrl || '');
      }
    });
    this.peekView.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && this.handleAccelerator(input)) {
        event.preventDefault();
      } else if (input.type === 'keyUp') {
        this.handleKeyUp(input);
      }
    });
    this.peekView.webContents.setWindowOpenHandler((details) =>
      this.handleWindowOpen(details, ses, this.activeTab?.snapshot.shy || this.isPrivate)
    );
    this.peekView.webContents.on('did-create-window', (childWin) => {
      this.setupPopupWindow(childWin, ses, this.activeTab?.snapshot.shy || this.isPrivate);
    });
    void this.peekView.webContents.loadURL(url).catch(() => {});
    this.layoutViews();
    this.pushState();
  }

  closePeek(): void {
    if (this.peekView) {
      try {
        this.win.contentView.removeChildView(this.peekView);
      } catch {
        // ignore
      }
      this.peekView.webContents.close();
      this.peekView = null;
    }
    this.peek = null;
    this.setOverlayActive(false);
    this.pushState();
  }

  openSidePanel(url: string | null): void {
    if (this.sidePanelView) {
      try {
        this.win.contentView.removeChildView(this.sidePanelView);
      } catch {
        // ignore
      }
      this.sidePanelView.webContents.close();
      this.sidePanelView = null;
    }
    this.sidePanelUrl = url;
    if (url) {
      const isShy = Boolean(this.activeTab?.snapshot.shy || this.isPrivate);
      const part =
        this.isPrivate && this.privatePartition
          ? this.privatePartition
          : (this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
      const ses = session.fromPartition(part);
      this.configureSession(ses, isShy);
      this.sidePanelView = new WebContentsView({
        webPreferences: {
          session: ses,
          preload: path.join(__dirname, '..', 'preload', 'page.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.sidePanelView.webContents.on('update-target-url', (_e, targetUrl) => {
        if (this.sidePanelView && !this.sidePanelView.webContents.isDestroyed()) {
          this.sidePanelView.webContents.send('page:targetUrl', targetUrl || '');
        }
      });
      this.sidePanelView.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && this.handleAccelerator(input)) {
          event.preventDefault();
        } else if (input.type === 'keyUp') {
          this.handleKeyUp(input);
        }
      });
      this.sidePanelView.webContents.setWindowOpenHandler((details) =>
        this.handleWindowOpen(details, ses, this.isPrivate)
      );
      this.sidePanelView.webContents.on('did-create-window', (childWin) => {
        this.setupPopupWindow(childWin, ses, this.isPrivate);
      });
      this.win.contentView.addChildView(this.sidePanelView);
      void this.sidePanelView.webContents.loadURL(url).catch(() => {});
    }
    this.layoutViews();
    this.pushState();
  }

  ownsWebContents(webContentsId: number): boolean {
    if (!this.win.isDestroyed() && this.win.webContents.id === webContentsId) return true;
    if (!this.overlayView.webContents.isDestroyed() && this.overlayView.webContents.id === webContentsId) return true;
    if (this.peekView && !this.peekView.webContents.isDestroyed() && this.peekView.webContents.id === webContentsId) {
      return true;
    }
    if (
      this.sidePanelView &&
      !this.sidePanelView.webContents.isDestroyed() &&
      this.sidePanelView.webContents.id === webContentsId
    ) {
      return true;
    }
    for (const pw of this.popupWindows) {
      if (!pw.isDestroyed() && pw.webContents.id === webContentsId) return true;
    }
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.id === webContentsId) {
          return true;
        }
      }
    }
    return false;
  }

  isChromeOrOverlayWebContents(webContentsId: number): boolean {
    if (!this.win.isDestroyed() && this.win.webContents.id === webContentsId) return true;
    if (!this.overlayView.webContents.isDestroyed() && this.overlayView.webContents.id === webContentsId) return true;
    return false;
  }

  private allActiveSessions(): Session[] {
    const out = new Set<Session>();
    if (this.isPrivate && this.privatePartition) {
      out.add(session.fromPartition(this.privatePartition));
      return Array.from(out);
    }
    out.add(session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`));
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (!tab.snapshot.shy) out.add(session.fromPartition(tab.partition));
      }
    }
    return Array.from(out);
  }

  private currentStageTop(): number {
    const prefs = this.services.prefs.current;
    const stripHeight = !prefs.sidebar && !prefs.folded ? (prefs.compactStrip ? 36 : 52) : 0;
    const showBookmarksBar =
      prefs.bookmarksBar &&
      !(prefs.sidebar && prefs.bookmarksBarInSidebar) &&
      (!prefs.bookmarksBarNewTabOnly || this.activeTab?.snapshot.url === 'about:blank');
    const bookmarksHeight = showBookmarksBar ? 30 : 0;
    const addressTopHeight = prefs.sidebar && prefs.addressLine && prefs.addressPlace === 'top' ? 38 : 0;
    const active = this.activeTabId;
    const split = prefs.splitView && active ? this.splits.find((s) => s.tabs.includes(active)) : undefined;
    const splitBarHeight = prefs.splitView && split && split.tabs.length > 1 && prefs.splitControls ? 30 : 0;
    return stripHeight + bookmarksHeight + addressTopHeight + splitBarHeight;
  }

  private computeOverlayBounds(winW: number, winH: number): Electron.Rectangle {
    const hasToast = this.toasts.length > 0 || Boolean(this.toastMessage);
    if (this.overlayRegion === 'floating') {
      const prefs = this.services.prefs.current;
      const colW = prefs.iconColumn ? 54 : prefs.columnWidth;
      // Reserve horizontal inset + drop-shadow room so .floating-sidebar-wrap is never clipped
      const viewW = Math.min(winW, colW + 24);
      if (hasToast && prefs.sidePosition === 'right') {
        const combinedW = Math.min(winW, Math.max(viewW, 390));
        return { x: Math.max(0, winW - combinedW), y: 0, width: combinedW, height: winH };
      }
      return {
        x: prefs.sidePosition === 'right' ? Math.max(0, winW - viewW) : 0,
        y: 0,
        width: viewW,
        height: winH,
      };
    }
    if (this.overlayRegion === 'find') {
      return {
        x: Math.max(0, winW - (hasToast ? 390 : 380)),
        y: hasToast ? 0 : this.currentStageTop(),
        width: Math.min(hasToast ? 390 : 380, winW),
        height: Math.min(hasToast ? 260 : 58, winH),
      };
    }
    if (this.overlayRegion === 'password') {
      return {
        x: Math.max(0, winW - (hasToast ? 390 : 360)),
        y: hasToast ? 0 : this.currentStageTop(),
        width: Math.min(hasToast ? 390 : 360, winW),
        height: Math.min(hasToast ? 260 : 172, winH),
      };
    }
    if (this.overlayRegion === 'toast') {
      const count = Math.max(1, this.toasts.length);
      const toastH = Math.min(260, count * 70 + 18);
      return {
        x: Math.max(0, winW - 390),
        y: 0,
        width: Math.min(390, winW),
        height: Math.min(toastH, winH),
      };
    }
    if (this.overlayRegion === 'hiding') {
      // Keep the page clickable above the banner, exactly where the picker
      // needs it.
      return {
        x: 0,
        y: Math.max(0, winH - 84),
        width: winW,
        height: Math.min(84, winH),
      };
    }
    return { x: 0, y: 0, width: winW, height: winH };
  }

  setOverlayActive(
    active: boolean,
    focusOverlay = true,
    region: 'modal' | 'floating' | 'find' | 'password' | 'toast' | 'hiding' = 'modal'
  ): void {
    if (!active && !this.overlayActive) return;
    if (!active && (this.toasts.length > 0 || this.toastMessage) && this.overlayRegion !== 'toast') {
      this.setOverlayActive(true, false, 'toast');
      return;
    }
    const alreadySame = active && this.overlayActive && this.overlayRegion === region;
    this.overlayActive = active;
    if (active) {
      this.overlayRegion = region;
      const [winW, winH] = this.win.getContentSize();
      if (!alreadySame) {
        if (this.peekView) this.win.contentView.addChildView(this.peekView);
        this.win.contentView.addChildView(this.overlayView);
        this.overlayView.setVisible(true);
      }
      this.overlayView.setBounds(this.computeOverlayBounds(winW, winH));
      if (focusOverlay) this.overlayView.webContents.focus();
    } else {
      this.overlayRegion = 'modal';
      this.overlayView.setVisible(false);
      this.overlayView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      try {
        this.win.contentView.removeChildView(this.overlayView);
      } catch {
        // ignore if already detached
      }
      this.layoutViews();
      if (this.activeTab?.view && !this.activeTab.snapshot.internalPage && this.activeTab.snapshot.url !== 'about:blank') {
        this.activeTab.view.webContents.focus();
      } else {
        this.win.webContents.focus();
      }
    }
  }

  findInPage(query: string, forward = true): void {
    const tab = this.activeTab;
    this.find = { ...this.find, active: true, query };
    this.setOverlayActive(true, true, 'find');
    if (!tab?.view || !query) {
      tab?.view?.webContents.stopFindInPage('clearSelection');
      this.find = { ...this.find, matchOrdinal: 0, totalMatches: 0 };
      this.pushState();
      return;
    }
    tab.view.webContents.findInPage(query, { forward, findNext: false });
    this.pushState();
  }

  findStep(forward: boolean): void {
    const tab = this.activeTab;
    if (!tab?.view || !this.find.query) return;
    tab.view.webContents.findInPage(this.find.query, { forward, findNext: true });
  }

  closeFind(): void {
    this.activeTab?.view?.webContents.stopFindInPage('clearSelection');
    this.find = { active: false, query: '', matchOrdinal: 0, totalMatches: 0 };
    this.setOverlayActive(false);
    this.pushState();
  }

  toggleFullScreen(): void {
    const next = !this.win.isFullScreen();
    this.win.setFullScreen(next);
    setTimeout(() => {
      if (!this.win.isDestroyed()) {
        this.layoutViews();
        this.pushState();
      }
    }, 80);
  }

  async capturePagePng(tabId?: string, wholeWindow = false): Promise<Buffer | null> {
    if (wholeWindow) {
      const img = await this.win.capturePage();
      return img.toPNG();
    }
    const tab = tabId ? this.tabs.find((t) => t.snapshot.id === tabId) : this.activeTab;
    if (tab?.view) {
      const wasVisible = tab.view.getVisible();
      if (!wasVisible) {
        const [w, h] = this.win.getContentSize();
        tab.view.setBounds({ x: 0, y: 0, width: w, height: h });
        tab.view.setVisible(true);
        this.win.contentView.addChildView(tab.view);
        await new Promise((r) => setTimeout(r, 120));
      }
      const img = await tab.view.webContents.capturePage();
      if (!wasVisible) {
        this.layoutViews();
      }
      return img.toPNG();
    }
    const img = await this.win.webContents.capturePage();
    return img.toPNG();
  }

  async evalInTab(tabId: string | undefined, code: string): Promise<unknown> {
    const tab = tabId ? this.tabs.find((t) => t.snapshot.id === tabId) : this.activeTab;
    if (!tab?.view || tab.view.webContents.isDestroyed()) return null;
    return tab.view.webContents.executeJavaScript(code);
  }

  getLayoutBounds(): {
    window: Electron.Rectangle;
    overlay: Electron.Rectangle | null;
    peek: Electron.Rectangle | null;
    sidePanel: Electron.Rectangle | null;
    tabs: Array<{ id: string; visible: boolean; bounds: Electron.Rectangle }>;
  } {
    const tabs = this.tabs
      .filter((t) => Boolean(t.view))
      .map((t) => ({
        id: t.snapshot.id,
        visible: t.view!.getVisible(),
        bounds: t.view!.getBounds(),
      }));
    return {
      window: this.win.getContentBounds(),
      overlay: this.overlayActive ? this.overlayView.getBounds() : null,
      peek: this.peekView ? this.peekView.getBounds() : null,
      sidePanel: this.sidePanelView ? this.sidePanelView.getBounds() : null,
      tabs,
    };
  }

  async readPageText(tabId?: string): Promise<string> {
    const tab = tabId ? this.tabs.find((t) => t.snapshot.id === tabId) : this.activeTab;
    if (!tab?.view) return '';
    return String(await tab.view.webContents.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => ''));
  }

  async clickSelector(tabId: string | undefined, selector: string): Promise<boolean> {
    const tab = tabId ? this.tabs.find((t) => t.snapshot.id === tabId) : this.activeTab;
    if (!tab?.view) return false;
    return Boolean(
      await tab.view.webContents
        .executeJavaScript(
          `((sel) => { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; })(${JSON.stringify(selector)})`
        )
        .catch(() => false)
    );
  }

  private async captureThumbnail(tab: ManagedTab): Promise<void> {
    if (!tab.view || tab.snapshot.internalPage || tab.snapshot.url === 'about:blank') return;
    try {
      const img = await tab.view.webContents.capturePage();
      const resized = img.resize({ width: 320 });
      tab.snapshot.thumbnailDataUrl = resized.toDataURL();
    } catch {
      // ignore
    }
  }

  private async sleepIdleTabs(): Promise<void> {
    const pace = this.services.prefs.current.sleepPace;
    if (pace === 'never') return;
    // SleepPace in Search: Later 2 hours, Normal 30 minutes, Sooner 10.
    const minutes = pace === 'sooner' ? 10 : pace === 'later' ? 120 : 30;
    const cutoff = Date.now() - minutes * 60 * 1000;
    const visibleIds = new Set(this.visibleTabIds());
    let changed = false;
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (!tab.view) continue;
        if (visibleIds.has(tab.snapshot.id)) continue;
        if (tab.snapshot.keepAwake || tab.snapshot.audible || tab.snapshot.bench) continue;
        if (tab.snapshot.lastActiveAt < cutoff) {
          await this.captureThumbnail(tab);
          this.destroyTabView(tab);
          tab.snapshot.sleeping = true;
          changed = true;
        }
      }
    }
    if (changed) this.pushState();
  }

  private closeExpiredTabs(): void {
    const hours = this.services.prefs.current.tabLife;
    if (!hours) return;
    const cutoff = Date.now() - hours * 3600 * 1000;
    const visibleIds = new Set(this.visibleTabIds());
    let changed = false;
    for (const [spaceId, list] of this.tabsBySpace.entries()) {
      for (let i = list.length - 1; i >= 0; i--) {
        const tab = list[i];
        if (visibleIds.has(tab.snapshot.id)) continue;
        if (tab.snapshot.pin || tab.snapshot.name || tab.snapshot.groupID || tab.snapshot.keepAwake || tab.snapshot.bench) continue;
        if (tab.snapshot.url === 'about:blank') continue;
        if (tab.snapshot.lastActiveAt < cutoff) {
          this.services.sessionStore.archiveTab({
            url: tab.snapshot.url,
            title: tab.snapshot.title,
            archivedAt: Date.now(),
          });
          this.destroyTabView(tab);
          list.splice(i, 1);
          changed = true;
        }
      }
      if (changed) this.persistSession(spaceId);
    }
    if (changed) this.pushState();
  }

  private visibleTabIds(): string[] {
    const active = this.activeTabId;
    if (!active) return [];
    const split = this.services.prefs.current.splitView
      ? this.splits.find((s) => s.tabs.includes(active))
      : undefined;
    return split ? split.tabs : [active];
  }

  /** Whether the non-default active space should draw a colored window outline. */
  private hasActiveSpaceOutline(): boolean {
    const prefs = this.services.prefs.current;
    if (!prefs.spaceDifferentiator || !prefs.usesSpaces) return false;
    if (this.currentSpaceId === FIRST_SPACE_ID) return false;
    const sp = this.services.spaces.allSpaces(this.currentProfileId).find((s) => s.id === this.currentSpaceId);
    return Boolean(sp && sp.colour >= 1 && sp.colour <= 5);
  }

  /** Strip known tracking parameters from a URL when copying clean links. */
  private cleanTrackingUrl(rawUrl: string): { url: string; cleaned: boolean } {
    return Shield.stripTrackingParamsForCopy(rawUrl);
  }

  private copyCleanLink(rawUrl: string): void {
    if (!rawUrl || rawUrl === 'about:blank') {
      this.showToast({ title: 'Nothing to copy', description: 'This tab has no page URL yet.', variant: 'info' });
      return;
    }
    const res = this.cleanTrackingUrl(rawUrl);
    clipboard.writeText(res.url);
    this.showToast({
      title: res.cleaned ? 'Clean link copied' : 'URL copied to clipboard',
      description: res.url,
      variant: 'success',
    });
  }

  private toggleBookmarkForTab(tab: ManagedTab): void {
    const url = tab.view?.webContents.getURL() || tab.snapshot.url;
    if (!url || url === 'about:blank' || tab.snapshot.internalPage) return;
    const bm = this.services.getBookmarks(this.currentProfileId);
    if (bm.contains(url)) {
      bm.removeByUrl(url);
      this.showToast('Bookmark removed');
    } else {
      bm.addSite(tab.snapshot.title || url, url);
      this.showToast('Bookmarked');
    }
    this.pushState();
  }

  private toggleKeepAwakeForTab(tab: ManagedTab): void {
    const url = tab.view?.webContents.getURL() || tab.snapshot.url;
    try {
      const host = withoutWww(new URL(url).hostname);
      if (!host) return;
      const cur = new Set(this.services.prefs.current.keepAwakeHosts);
      if (cur.has(host)) cur.delete(host);
      else cur.add(host);
      this.services.prefs.update({ keepAwakeHosts: Array.from(cur) });
      tab.snapshot.keepAwake = cur.has(host);
      this.pushState();
    } catch {
      // ignore non-HTTP URLs
    }
  }

  private closeSpaceTabs(spaceId: string, predicate: (t: ManagedTab, idx: number, list: ManagedTab[]) => boolean): number {
    const list = this.tabsBySpace.get(spaceId);
    if (!list) return 0;
    const toClose = list.filter((t, i) => predicate(t, i, list));
    if (toClose.length === 0) return 0;
    const closeIds = new Set(toClose.map((t) => t.snapshot.id));

    if (spaceId === this.currentSpaceId && this.activeTabId && closeIds.has(this.activeTabId)) {
      const survivor = list.find((t) => !closeIds.has(t.snapshot.id));
      if (survivor) this.selectTab(survivor.snapshot.id);
    }

    for (const tab of toClose) {
      if (!tab.snapshot.shy && !tab.snapshot.bench && tab.snapshot.url !== 'about:blank') {
        this.closedTabs.unshift({
          entry: this.toSessionEntry(tab),
          spaceId: tab.spaceId,
          closedAt: Date.now(),
        });
      }
      this.destroyTabView(tab, true);
    }
    this.closedTabs = this.closedTabs.slice(0, 30);

    const remaining = list.filter((t) => !closeIds.has(t.snapshot.id));
    const spaceSplits = (this.splitsBySpace.get(spaceId) ?? [])
      .map((s) => {
        if (!s.tabs.some((tid) => closeIds.has(tid))) return s;
        const nextTabs = s.tabs.filter((tid) => !closeIds.has(tid));
        if (nextTabs.length < 2) return null;
        return {
          ...s,
          tabs: nextTabs,
          sizes: nextTabs.map(() => 1 / nextTabs.length),
          focused: nextTabs.includes(s.focused) ? s.focused : nextTabs[0],
        };
      })
      .filter((s): s is TabSplit => s !== null);
    this.splitsBySpace.set(spaceId, spaceSplits);
    this.mruIds = this.mruIds.filter((tid) => !closeIds.has(tid));

    if (remaining.length === 0) {
      const blank = this.makeManagedTab({ spaceId, url: 'about:blank' });
      remaining.push(blank);
      if (spaceId === this.currentSpaceId) this.activeTabId = blank.snapshot.id;
      else this.activeTabBySpace.set(spaceId, blank.snapshot.id);
    } else if (spaceId !== this.currentSpaceId) {
      const prevActive = this.activeTabBySpace.get(spaceId);
      if (!prevActive || closeIds.has(prevActive)) {
        this.activeTabBySpace.set(spaceId, remaining[0].snapshot.id);
      }
    }
    this.tabsBySpace.set(spaceId, remaining);
    this.persistSession(spaceId);
    if (spaceId === this.currentSpaceId) this.layoutViews();
    this.pushState();
    return toClose.length;
  }

  layoutViews(): void {
    if (this.win.isDestroyed()) return;
    const [winW, winH] = this.win.getContentSize();
    if (winW < 100 || winH < 100) {
      logger.warn('window', `layoutViews skipped due to degenerate contentSize ${winW}x${winH}`);
      return;
    }
    if (this.overlayActive) {
      this.overlayView.setBounds(this.computeOverlayBounds(winW, winH));
    }

    const prefs = this.services.prefs.current;
    const isFull = this.win.isFullScreen();
    const sidebarActive = prefs.sidebar && !prefs.folded && !prefs.sidebarAutoHide;
    const colWidth = sidebarActive ? (prefs.iconColumn ? 54 : prefs.columnWidth) : 0;
    const stripHeight = !prefs.sidebar && !prefs.folded ? (prefs.compactStrip ? 36 : 52) : 0;
    const showBookmarksBar =
      prefs.bookmarksBar &&
      !(prefs.sidebar && prefs.bookmarksBarInSidebar) &&
      (!prefs.bookmarksBarNewTabOnly || this.activeTab?.snapshot.url === 'about:blank');
    const bookmarksHeight = showBookmarksBar ? 30 : 0;
    const addressTopHeight = prefs.sidebar && prefs.addressLine && prefs.addressPlace === 'top' ? 38 : 0;

    const active = this.activeTabId;
    const split = prefs.splitView && active ? this.splits.find((s) => s.tabs.includes(active)) : undefined;
    const panes = split
      ? split.tabs.map((id) => this.tabs.find((t) => t.snapshot.id === id)).filter((x): x is ManagedTab => Boolean(x))
      : this.activeTab
        ? [this.activeTab]
        : [];
    const splitBarHeight = prefs.splitView && split && panes.length > 1 && prefs.splitControls ? 30 : 0;

    const useCard = prefs.cardEdge && (!isFull || prefs.keepCardInFullScreen) && (prefs.sidebar || isFull);
    const gap = useCard ? 8 : 0;
    const borderOffset = useCard ? 1 : 0;
    const edgeOutline = !useCard && this.hasActiveSpaceOutline() ? 2 : 0;
    const sidePanelSpace = this.sidePanelUrl ? this.sidePanelWidth + gap : 0;
    const topBar = stripHeight + bookmarksHeight + addressTopHeight + splitBarHeight;

    const leftMargin = (prefs.sidePosition === 'left' && colWidth > 0 ? colWidth : edgeOutline) + gap + borderOffset;
    const rightMargin = (prefs.sidePosition === 'right' && colWidth > 0 ? colWidth : edgeOutline) + gap + borderOffset + sidePanelSpace;
    const stageX = leftMargin;
    const stageY = (topBar > 0 ? topBar : edgeOutline) + gap + borderOffset;
    const stageW = Math.max(100, winW - leftMargin - rightMargin);
    const stageH = Math.max(100, winH - stageY - edgeOutline - gap - borderOffset);

    const visibleIds = new Set(this.visibleTabIds());

    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (!tab.view) continue;
        if (!visibleIds.has(tab.snapshot.id)) {
          tab.view.setVisible(false);
        }
      }
    }

    const radius = useCard ? 12 : 0;

    let cursorX = stageX;
    panes.forEach((tab, idx) => {
      const fraction = split ? (split.sizes[idx] ?? 1 / panes.length) : 1;
      const paneGap = panes.length > 1 && idx < panes.length - 1 ? 6 : 0;
      const isLast = idx === panes.length - 1;
      const paneW = isLast
        ? Math.max(80, stageX + stageW - cursorX)
        : Math.max(80, Math.round(stageW * fraction) - paneGap);
      if (tab.view && !tab.snapshot.internalPage && !tab.snapshot.error && tab.snapshot.url !== 'about:blank') {
        tab.view.setVisible(true);
        tab.view.setBorderRadius(radius);
        tab.view.setBounds({ x: cursorX, y: stageY, width: paneW, height: stageH });
        this.win.contentView.addChildView(tab.view);
      } else if (tab.view) {
        tab.view.setVisible(false);
      }
      cursorX += paneW + paneGap;
    });

    if (this.sidePanelView && this.sidePanelUrl) {
      this.sidePanelView.setVisible(true);
      this.sidePanelView.setBorderRadius(radius);
      this.sidePanelView.setBounds({
        x: stageX + stageW + gap,
        y: stageY,
        width: this.sidePanelWidth,
        height: stageH,
      });
      this.win.contentView.addChildView(this.sidePanelView);
    }

    if (this.peekView && this.peek) {
      const pw = Math.min(920, Math.round(winW * 0.78));
      const ph = Math.min(680, Math.round(winH * 0.8));
      this.peekView.setBounds({
        x: Math.round((winW - pw) / 2),
        y: Math.round((winH - ph) / 2) + 20,
        width: pw,
        height: ph - 40,
      });
    }

    if (this.overlayActive) {
      if (this.peekView) this.win.contentView.addChildView(this.peekView);
      this.win.contentView.addChildView(this.overlayView);
    }
  }

  private computeSwitcherTabIds(): string[] {
    const prefs = this.services.prefs.current;
    const unpinned = this.tabs.filter((t) => !t.snapshot.pin);
    const pool = prefs.switcherLeavesOutPins && unpinned.length > 0 ? unpinned : this.tabs;
    const ids = pool.map((t) => t.snapshot.id);
    if (!prefs.switcherBehindFirst) return ids;
    const poolSet = new Set(ids);
    const mruOrdered = this.mruIds.filter((id) => poolSet.has(id));
    for (const id of ids) {
      if (!mruOrdered.includes(id)) mruOrdered.push(id);
    }
    return mruOrdered;
  }

  openOrStepSwitcher(reverse = false): void {
    const order = this.switcherOpen && this.switcherTabIds.length > 1
      ? this.switcherTabIds
      : this.computeSwitcherTabIds();
    if (order.length <= 1) return;
    if (!this.switcherOpen) {
      this.switcherTabIds = order;
      const activeIdx = this.activeTabId ? order.indexOf(this.activeTabId) : 0;
      const startIdx = activeIdx >= 0 ? activeIdx : 0;
      this.switcherIndex = (startIdx + (reverse ? -1 : 1) + order.length) % order.length;
      this.switcherOpen = true;
      this.setOverlayActive(true, true, 'modal');
      this.pushState();
      return;
    }
    this.switcherIndex = (this.switcherIndex + (reverse ? -1 : 1) + order.length) % order.length;
    this.pushState();
  }

  commitSwitcher(explicitId?: string): void {
    if (!this.switcherOpen && !explicitId) return;
    const targetId = explicitId ?? this.switcherTabIds[this.switcherIndex];
    this.switcherOpen = false;
    this.switcherTabIds = [];
    this.switcherIndex = 0;
    this.setOverlayActive(false);
    if (targetId) {
      this.selectTab(targetId);
    } else {
      this.pushState();
    }
  }

  cancelSwitcher(): void {
    if (!this.switcherOpen) return;
    this.switcherOpen = false;
    this.switcherTabIds = [];
    this.switcherIndex = 0;
    this.setOverlayActive(false);
    this.pushState();
  }

  private handleKeyUp(input: Electron.Input): void {
    if (!this.switcherOpen) return;
    const key = normalizeKeyName(input.key, input.code);
    if (key === 'control' || key === 'ctrl' || !input.control) {
      this.commitSwitcher();
    }
  }

  private handleAccelerator(input: Electron.Input): boolean {
    const prefs = this.services.prefs.current;
    const key = normalizeKeyName(input.key, input.code);

    if (this.switcherOpen) {
      if (key === 'escape') {
        this.cancelSwitcher();
        return true;
      }
      if (key === 'enter') {
        this.commitSwitcher();
        return true;
      }
      if (key === 'tab' || key === 'right' || key === 'down') {
        this.openOrStepSwitcher(Boolean(input.shift));
        return true;
      }
      if (key === 'left' || key === 'up') {
        this.openOrStepSwitcher(true);
        return true;
      }
    }

    if (key === 'escape') {
      if (this.pendingPasskeyPrompt) { this.cancelPendingPasskey(); return true; }
      if (this.pendingPermissionPrompt) { this.resolvePermissionPrompt(this.pendingPermissionPrompt.requestId, false, false); return true; }
      if (this.pendingExternalAppPrompt) { this.respondExternalApp(false); return true; }
      if (this.pendingHttpAuthPrompt) { this.respondHttpAuth(this.pendingHttpAuthPrompt.requestId, null); return true; }
      if (this.pendingPasswordFill) { this.dismissPasswordFill(); return true; }
      if (this.peek) { this.closePeek(); return true; }
      if (this.hidingMode) { this.stopHideElementPicker(); return true; }
      if (this.siteCardOpen) { this.closeSiteCard(true); return true; }
      if (this.omniboxOpen) { this.omniboxOpen = false; this.setOverlayActive(false); this.pushState(); return true; }
      if (this.find.active) { this.closeFind(); return true; }
      if (this.floatingSidebarOpen) { this.floatingSidebarOpen = false; this.setOverlayActive(false); this.pushState(); return true; }
      if (this.win.isFullScreen()) {
        if (prefs.fullscreenEscapeTwice) {
          const now = Date.now();
          if (now - this.lastEscapeInFullScreen > 1500) {
            this.lastEscapeInFullScreen = now;
            this.showToast('Press Esc again to exit full screen');
            return true;
          }
        }
        this.toggleFullScreen();
        return true;
      }
      return false;
    }

    // Reverse switcher shortcut (Ctrl+Shift+Tab)
    if (input.control && input.shift && !input.alt && !input.meta && key === 'tab') {
      this.openOrStepSwitcher(true);
      return true;
    }

    // Match user-editable shortcuts from SHORTCUT_COMMANDS
    for (const cmd of SHORTCUT_COMMANDS) {
      const combo = effectiveCombo(cmd.id, prefs);
      if (matchesCombo(input, combo)) {
        void this.executeShortcutCommand(cmd.id);
        return true;
      }
    }

    // Numbered tab / space switching: Ctrl+1..9 and Alt+1..9
    if (/^[1-9]$/.test(key) && !input.shift && !input.meta) {
      const n = Number(key);
      if (input.control && !input.alt) {
        if (prefs.usesSpaces && prefs.spacesOnCommand) {
          const spaces = this.services.spaces.allSpaces(this.currentProfileId);
          const sp = spaces[n - 1];
          if (sp) this.switchSpace(sp.id);
        } else {
          const target = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1];
          if (target) this.selectTab(target.snapshot.id);
        }
        return true;
      }
      if (input.alt && !input.control) {
        if (prefs.usesSpaces && prefs.spacesOnCommand) {
          const target = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1];
          if (target) this.selectTab(target.snapshot.id);
        } else {
          const spaces = this.services.spaces.allSpaces(this.currentProfileId);
          const sp = spaces[n - 1];
          if (sp) this.switchSpace(sp.id);
        }
        return true;
      }
    }

    return false;
  }

  private async executeShortcutCommand(id: string): Promise<void> {
    switch (id) {
      case 'file.openAddress':
      case 'tabs.search':
      case 'file.editAddressFloating':
        this.openAddressEditor();
        return;
      case 'file.newTab': this.newTab(); return;
      case 'file.newPrivateTab': this.newTab({ shy: true }); return;
      case 'file.closeTab': if (this.activeTabId) this.closeTab(this.activeTabId); return;
      case 'file.reopen': this.reopenClosedTab(); return;
      case 'file.newWindow': this.services.openWindow({ spaceId: this.currentSpaceId, isPrivate: this.isPrivate }); return;
      case 'file.newPrivateWindow': this.services.openWindow({ isPrivate: true }); return;
      case 'file.closeWindow': this.win.close(); return;
      case 'file.print':
        this.activeTab?.view?.webContents.print({}, () => {});
        return;
      case 'file.savePage': {
        const tab = this.activeTab;
        if (!tab?.view) return;
        const save = await dialog.showSaveDialog(this.win, {
          defaultPath: `${(tab.snapshot.title || 'page').replace(/[/\\]/g, '_')}.html`,
          filters: [{ name: 'Web Page, Complete', extensions: ['html', 'htm'] }],
        });
        if (!save.canceled && save.filePath) {
          await tab.view.webContents.savePage(save.filePath, 'HTMLComplete').catch(() => {});
          this.showToast({ title: 'Page saved', description: path.basename(save.filePath), variant: 'success' });
        }
        return;
      }
      case 'app.settings': this.openUrl('breeze://settings', { foreground: true }); return;
      case 'privacy.clearData': this.openUrl('breeze://settings/privacy', { foreground: true }); return;
      case 'app.passwords': this.openUrl('breeze://passwords', { foreground: true }); return;
      case 'file.import': this.openUrl('breeze://import', { foreground: true }); return;
      case 'app.notes': this.openUrl('breeze://release-notes', { foreground: true }); return;
      case 'spaces.new': {
        await this.performAction('view:newSpace');
        return;
      }
      case 'bookmarks.show': this.openUrl('breeze://bookmarks', { foreground: true }); return;
      case 'bookmarks.bar':
        this.services.prefs.update({ bookmarksBar: !this.services.prefs.current.bookmarksBar });
        this.layoutViews();
        this.services.broadcastAll();
        return;
      case 'bookmarks.add':
        await this.performAction('bookmark:toggleActive');
        return;
      case 'history.show': this.openUrl('breeze://history', { foreground: true }); return;
      case 'history.downloads': this.openUrl('breeze://downloads', { foreground: true }); return;
      case 'tabs.copyAddress':
        if (this.activeTab) {
          if (this.services.prefs.current.copyCapturesOnly) {
            await this.performAction('page:copyCleanLink');
          } else {
            const url = this.activeTab.view?.webContents.getURL() || this.activeTab.snapshot.url;
            if (!url || url === 'about:blank') {
              this.showToast({ title: 'Nothing to copy', description: 'This tab has no page URL yet.', variant: 'info' });
            } else {
              clipboard.writeText(url);
              this.showToast({ title: 'URL copied to clipboard', description: url, variant: 'success' });
            }
          }
        }
        return;
      case 'edit.copyCleanLink':
        await this.performAction('page:copyCleanLink');
        return;
      case 'tabs.duplicate': this.duplicateActiveTab(); return;
      case 'tabs.pin': if (this.activeTabId) this.togglePin(this.activeTabId); return;
      case 'tabs.mute': if (this.activeTabId) this.toggleMute(this.activeTabId); return;
      case 'tabs.next': {
        const idx = this.tabs.findIndex((t) => t.snapshot.id === this.activeTabId);
        if (idx >= 0 && this.tabs.length > 1) this.selectTab(this.tabs[(idx + 1) % this.tabs.length].snapshot.id);
        return;
      }
      case 'tabs.previous': {
        const idx = this.tabs.findIndex((t) => t.snapshot.id === this.activeTabId);
        if (idx >= 0 && this.tabs.length > 1) this.selectTab(this.tabs[(idx - 1 + this.tabs.length) % this.tabs.length].snapshot.id);
        return;
      }
      case 'tabs.recentSwitcher':
        this.openOrStepSwitcher(false);
        return;
      case 'tabs.split': this.splitCurrentPage(); return;
      case 'tabs.separateSplit': this.separateSplit(); return;
      case 'view.fold': {
        const prefs = this.services.prefs.current;
        if (prefs.sidebar && prefs.sidebarAutoHide) {
          if (this.floatingSidebarOpen) this.closeFloatingSidebar();
          else this.openFloatingSidebar(false);
          return;
        }
        if (prefs.sidebar && prefs.foldMakesIcons && !prefs.folded) {
          this.services.prefs.update({ iconColumn: !prefs.iconColumn });
        } else {
          this.services.prefs.update({ folded: !prefs.folded });
        }
        this.closeSiteCard(false);
        this.floatingSidebarOpen = false;
        this.setOverlayActive(false);
        this.layoutViews();
        this.focusActiveSurface(false);
        this.services.broadcastAll();
        return;
      }
      case 'view.sidebar':
        this.closeSiteCard(false);
        this.services.prefs.update({ sidebar: !this.services.prefs.current.sidebar, folded: false });
        this.layoutViews();
        this.focusActiveSurface(false);
        this.services.broadcastAll();
        return;
      case 'view.floatingSidebar': {
        const nextAutoHide = !this.services.prefs.current.sidebarAutoHide;
        this.services.prefs.update({
          sidebarAutoHide: nextAutoHide,
          sidebar: true,
          folded: false,
          ...(nextAutoHide ? { iconColumn: false } : {}),
        });
        this.closeFloatingSidebar();
        this.syncFloatingMonitor();
        this.layoutViews();
        this.focusActiveSurface(false);
        this.services.broadcastAll();
        return;
      }
      case 'view.fullscreen': this.toggleFullScreen(); return;
      case 'view.reader': await this.toggleReaderMode(); return;
      case 'view.dusk': await this.toggleDuskSite(); return;
      case 'view.float': await this.togglePiP(); return;
      case 'view.hide': this.startHideElementPicker(); return;
      case 'view.unveil':
        this.setOverlayActive(true);
        this.overlayView.webContents.send('browser:unveil');
        return;
      case 'view.zoomIn': await this.performAction('tab:zoom', { delta: 0.1 }); return;
      case 'view.zoomOut': await this.performAction('tab:zoom', { delta: -0.1 }); return;
      case 'view.actualSize': await this.performAction('tab:zoom', { reset: true }); return;
      case 'tabs.back': this.goBackActiveTab(); return;
      case 'tabs.forward': this.goForwardActiveTab(); return;
      case 'view.reload': this.activeTab?.view?.webContents.reload(); return;
      case 'view.reloadOrigin': this.activeTab?.view?.webContents.reloadIgnoringCache(); return;
      case 'edit.find': this.findInPage(this.find.query); return;
      case 'edit.findNext': this.findStep(true); return;
      case 'edit.findPrev': this.findStep(false); return;
      case 'view.source': {
        const tab = this.activeTab;
        const rawUrl = tab?.view?.webContents.getURL() || tab?.snapshot.url;
        if (rawUrl && (rawUrl.startsWith('http://') || rawUrl.startsWith('https://'))) {
          this.openUrl(`view-source:${rawUrl}`, { foreground: true, shy: tab?.snapshot.shy || this.isPrivate });
        }
        return;
      }
      case 'view.devtools':
      case 'view.devtoolsAlt':
        this.activeTab?.view?.webContents.toggleDevTools();
        return;
      case 'spaces.next':
      case 'spaces.nextAlt':
        this.stepSpace(1);
        return;
      case 'spaces.previous':
      case 'spaces.previousAlt':
        this.stepSpace(-1);
        return;
    }
  }

  private toSessionEntry(tab: ManagedTab): SessionEntry {
    return {
      url: tab.snapshot.url,
      title: tab.snapshot.title,
      pin: tab.snapshot.pin,
      pinID: tab.snapshot.pinID,
      listed: tab.snapshot.listed,
      everywhere: tab.snapshot.everywhere,
      home: tab.snapshot.home,
      name: tab.snapshot.name,
      groupID: tab.snapshot.groupID,
      muted: tab.snapshot.muted,
      touched: tab.snapshot.lastActiveAt,
      scrollY: tab.snapshot.scrollY,
      navStack: tab.navStack.allEntries(),
      navIndex: tab.navStack.activeIndex,
    };
  }

  persistSession(spaceId: string): void {
    if (this.isPrivate || !this.isPrimary) return;
    const list = (this.tabsBySpace.get(spaceId) ?? []).filter((t) => !t.snapshot.shy && !t.snapshot.bench);
    const activeId = this.activeTabBySpace.get(spaceId);
    const activeIdx = list.findIndex((t) => t.snapshot.id === activeId);
    const indexById = new Map<string, number>();
    list.forEach((t, idx) => indexById.set(t.snapshot.id, idx));

    const splits = (this.splitsBySpace.get(spaceId) ?? [])
      .map((s) => {
        const indices = s.tabs.map((id) => indexById.get(id)).filter((i): i is number => i !== undefined);
        if (indices.length < 2) return null;
        return {
          tabs: indices,
          axis: s.axis,
          sizes: s.sizes,
          focused: indexById.get(s.focused),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    this.services.sessionStore.write(spaceId, {
      tabs: list.map((t) => this.toSessionEntry(t)),
      active: activeIdx >= 0 ? activeIdx : 0,
      groups: this.groupsBySpace.get(spaceId) ?? [],
      splits,
    });
  }

  private destroyTabView(tab: ManagedTab, purgeShySession = false): void {
    if (!tab.view) return;
    const oldWcId = !tab.view.webContents.isDestroyed() ? tab.view.webContents.id : null;
    if (oldWcId !== null) {
      this.cancelPasskeysForWebContents(oldWcId);
    }
    try {
      this.win.contentView.removeChildView(tab.view);
    } catch {
      // ignore
    }
    try {
      tab.view.webContents.close();
    } catch {
      // ignore
    }
    tab.view = null;
    if (purgeShySession && tab.snapshot.shy && !this.isPrivate) {
      const ses = session.fromPartition(tab.partition);
      void ses.clearStorageData().catch(() => {});
      void ses.clearCache().catch(() => {});
    }
  }

  private destroyAllViews(): void {
    this.cancelPendingPasskey();
    if (this.extPopupWin && !this.extPopupWin.isDestroyed()) {
      this.extPopupWin.close();
      this.extPopupWin = null;
    }
    for (const pw of Array.from(this.popupWindows)) {
      try {
        if (!pw.isDestroyed()) pw.close();
      } catch {
        // ignore
      }
    }
    this.popupWindows.clear();
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) this.destroyTabView(tab);
    }
    this.closePeek();
    this.openSidePanel(null);
    if (this.isPrivate && this.privatePartition) {
      const ses = session.fromPartition(this.privatePartition);
      void ses.clearStorageData().catch(() => {});
      void ses.clearCache().catch(() => {});
    }
  }

  buildState(): BrowserStatePayload {
    const profileId = this.currentProfileId;
    const effectiveDark = this.isEffectiveDark();
    const theme = getThemeDefinition(this.services.prefs.current.uiTheme);
    const themeTokens = effectiveDark ? theme.dark : theme.light;
    return {
      windowId: this.id,
      isPrivate: this.isPrivate,
      isFullscreen: this.win.isFullScreen(),
      isMaximized: this.win.isMaximized(),
      effectiveDark,
      prefs: this.services.prefs.current,
      spaces: this.services.spaces.allSpaces(),
      currentSpaceId: this.currentSpaceId,
      profiles: this.services.spaces.allProfiles(),
      currentProfileId: profileId,
      tabs: this.tabs.map((t) => ({ ...t.snapshot })),
      activeTabId: this.activeTabId,
      splits: this.splits,
      tabGroups: this.tabGroups,
      bookmarks: this.services.getBookmarks(profileId).all(),
      history: this.services.getHistory(profileId).all().slice(0, 300),
      keptDownloads: this.services.downloads.allKept(),
      activeDownloads: this.services.downloads.allActive(),
      extensions: this.services.extensions.list(),
      curtainByHost: this.services.curtain.snapshot(),
      shieldPausedHosts: this.services.shield.pausedHosts,
      permissionsByOrigin: this.services.permissions.snapshot(),
      duskSites: this.services.dusk.snapshotSites(),
      vaultLogins: this.services.vault.all(),
      passkeys: this.services.passkeys.all(),
      pendingPasskeyPrompt: this.pendingPasskeyPrompt,
      pendingPermissionPrompt: this.pendingPermissionPrompt,
      pendingPasswordFill: this.pendingPasswordFill,
      pendingExternalAppPrompt: this.pendingExternalAppPrompt,
      pendingHttpAuthPrompt: this.pendingHttpAuthPrompt,
      omniboxOpen: this.omniboxOpen,
      omniboxOverPage: this.omniboxOverPage,
      floatingSidebarOpen: this.floatingSidebarOpen,
      siteCardOpen: this.siteCardOpen,
      switcherOpen: this.switcherOpen,
      switcherTabIds: this.switcherTabIds,
      switcherIndex: this.switcherIndex,
      find: this.find,
      peek: this.peek,
      sidePanelUrl: this.sidePanelUrl,
      sidePanelWidth: this.sidePanelWidth,
      hidingMode: this.hidingMode,
      canReopenCount: this.closedTabs.length,
      archivedTabs: this.services.sessionStore.readArchived(),
      pendingPasswordSave: this.pendingPasswordSave,
      toastMessage: this.toastMessage,
      toasts: [...this.toasts],
      themeTokens,
      logFilePath: logger.logPath,
      platformInfo: {
        os: process.platform,
        distro: 'Ubuntu 26.04 LTS',
        chromiumVersion: process.versions.chrome,
        electronVersion: process.versions.electron,
        appVersion: app.getVersion(),
        safeStorageAvailable: this.services.vault.keyringAvailable,
      },
    };
  }

  pushState(): void {
    if (this.win.isDestroyed()) return;
    const payload = this.buildState();
    if (!this.win.webContents.isDestroyed()) {
      this.win.webContents.send('browser:state', payload);
    }
    if (!this.overlayView.webContents.isDestroyed()) {
      this.overlayView.webContents.send('browser:state', payload);
    }
  }

  get editableActiveAddress(): string {
    return this.activeTab ? editableAddress(this.activeTab.snapshot.url) : '';
  }

  async performAction(name: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    switch (name) {
      case 'window:minimize': this.win.minimize(); return true;
      case 'window:maximize':
        if (this.win.isFullScreen()) {
          this.toggleFullScreen();
        } else if (this.win.isMaximized()) {
          this.win.unmaximize();
        } else {
          this.win.maximize();
        }
        return true;
      case 'window:fullscreen': this.toggleFullScreen(); return true;
      case 'window:close': this.win.close(); return true;
      case 'window:new': return this.services.openWindow({ spaceId: this.currentSpaceId, isPrivate: this.isPrivate }).id;
      case 'window:newPrivate': return this.services.openWindow({ isPrivate: true }).id;

      case 'switcher:select':
        this.commitSwitcher(payload.id ? String(payload.id) : undefined);
        return true;
      case 'switcher:cancel':
        this.cancelSwitcher();
        return true;

      case 'log:copyPath':
        clipboard.writeText(logger.logPath);
        this.showToast(`Copied ${logger.logPath}`);
        return true;
      case 'log:open':
        void shell.openPath(logger.logPath);
        return true;

      case 'floatingSidebar:open':
        this.openFloatingSidebar(Boolean(payload.byHover));
        return true;
      case 'floatingSidebar:keepAlive':
        if (this.floatingSidebarOpen) {
          this.floatingInteractUntil = Date.now() + 500;
          this.floatingLeavePendingAt = 0;
        }
        return true;
      case 'floatingSidebar:close':
        this.closeFloatingSidebar();
        return true;

      case 'tab:new':
        return this.newTab({
          shy: Boolean(payload.shy),
          fromSidebar: Boolean(payload.fromSidebar),
        }).snapshot.id;
      case 'tab:select': {
        const targetId = String(payload.id);
        const wasActive = this.activeTabId === targetId;
        const tab = this.tabs.find((t) => t.snapshot.id === targetId);
        if (this.floatingSidebarOpen) {
          this.floatingInteractUntil = Date.now() + 450;
        }
        if (
          payload.fromClick &&
          wasActive &&
          tab?.snapshot.pin &&
          tab.snapshot.home &&
          this.services.prefs.current.pinsGoHome &&
          tab.snapshot.url !== tab.snapshot.home
        ) {
          this.openUrl(tab.snapshot.home, { foreground: true, inActiveTab: true });
          return true;
        }
        this.selectTab(targetId);
        return true;
      }
      case 'tab:reorder':
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 500;
        this.reorderTab(
          String(payload.id),
          payload.beforeId ? String(payload.beforeId) : null,
          payload.afterId ? String(payload.afterId) : null,
          payload.targetKind as 'essential' | 'pin' | 'regular' | undefined
        );
        return true;
      case 'tab:close':
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 500;
        this.closeTab(String(payload.id));
        return true;
      case 'tab:reopen': this.reopenClosedTab(); return true;
      case 'tab:pin':
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 450;
        this.togglePin(String(payload.id));
        return true;
      case 'tab:essential':
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 450;
        this.toggleEssential(String(payload.id));
        return true;
      case 'tab:mute': this.toggleMute(String(payload.id)); return true;
      case 'tab:rename': {
        const tab = this.tabs.find((t) => t.snapshot.id === String(payload.id));
        if (tab) {
          tab.snapshot.name = payload.name ? String(payload.name) : null;
          this.persistSession(this.currentSpaceId);
          this.pushState();
        }
        return true;
      }
      case 'tab:contextMenu': {
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 2500;
        const id = String(payload.id ?? '');
        const tabIndex = this.tabs.findIndex((t) => t.snapshot.id === id);
        if (tabIndex < 0) return false;
        const tab = this.tabs[tabIndex];
        const tabUrl = tab.view?.webContents.getURL() || tab.snapshot.url;
        const isWebPage = Boolean(tabUrl && tabUrl !== 'about:blank' && !tab.snapshot.internalPage);
        const bm = this.services.getBookmarks(this.currentProfileId);
        const isBookmarked = isWebPage && bm.contains(tabUrl);
        const spaces = this.services.spaces.allSpaces(this.currentProfileId);
        const groups = this.services.prefs.current.usesTabGroups ? this.tabGroups : [];
        const otherUnpinnedCount = this.tabs.filter(
          (t) => t.snapshot.id !== id && !t.snapshot.pin && !t.snapshot.everywhere
        ).length;
        const belowUnpinnedCount =
          !tab.snapshot.pin && !tab.snapshot.everywhere
            ? this.tabs.filter((t, idx) => idx > tabIndex && !t.snapshot.pin && !t.snapshot.everywhere).length
            : 0;

        const menuItems: Electron.MenuItemConstructorOptions[] = [
          {
            label: 'Reload Tab',
            enabled: isWebPage,
            click: () => tab.view?.webContents.reload(),
          },
          {
            label: 'Hard Reload (Ignore Cache)',
            enabled: isWebPage,
            click: () => tab.view?.webContents.reloadIgnoringCache(),
          },
          { type: 'separator' },
          {
            label: isBookmarked ? 'Remove Bookmark' : 'Add Bookmark',
            enabled: isWebPage,
            click: () => this.toggleBookmarkForTab(tab),
          },
          {
            label: 'Duplicate Tab',
            click: () => {
              if (tab.snapshot.url === 'about:blank') this.newTab({ openOmnibox: false });
              else this.openUrl(tab.snapshot.url, { foreground: true, shy: tab.snapshot.shy, forceNew: true });
            },
          },
          {
            label: 'Copy Link',
            click: () => {
              clipboard.writeText(tabUrl);
              this.showToast({ title: 'URL copied to clipboard', description: tabUrl, variant: 'success' });
            },
          },
          {
            label: 'Copy Clean Link',
            enabled: isWebPage,
            click: () => this.copyCleanLink(tabUrl),
          },
          { type: 'separator' },
          {
            label: tab.snapshot.everywhere ? 'Remove from Essentials' : 'Add to Essentials',
            click: () => void this.performAction('tab:essential', { id }),
          },
          {
            label: tab.snapshot.pin && !tab.snapshot.everywhere ? 'Unpin Tab' : 'Pin Tab',
            click: () => void this.performAction('tab:pin', { id }),
          },
          {
            label: 'Rename Tab…',
            click: () => void this.performAction('view:renameTab', { id }),
          },
          {
            label: tab.snapshot.muted ? 'Unmute Tab' : 'Mute Tab',
            click: () => void this.performAction('tab:mute', { id }),
          },
          {
            label: tab.snapshot.keepAwake ? 'Allow Tab to Sleep' : 'Keep Site Awake',
            enabled: isWebPage,
            click: () => this.toggleKeepAwakeForTab(tab),
          },
          {
            label: 'Split with Active Tab',
            enabled: Boolean(this.activeTabId && this.activeTabId !== id),
            click: () => { if (this.activeTabId) this.splitTabs(this.activeTabId, id); },
          },
          {
            label: 'Add to New Group',
            click: () => void this.performAction('group:create', { name: tab.snapshot.title.slice(0, 20) || 'Group', tabIds: [id] }),
          },
        ];
        if (groups.length > 0) {
          menuItems.push({
            label: 'Move to Group',
            submenu: [
              ...groups.map((g) => ({
                label: g.name,
                type: 'radio' as const,
                checked: tab.snapshot.groupID === g.id,
                click: () => void this.performAction('group:assign', { tabId: id, groupId: g.id }),
              })),
              ...(tab.snapshot.groupID
                ? [
                    { type: 'separator' as const },
                    { label: 'Remove from Group', click: () => void this.performAction('group:assign', { tabId: id, groupId: null }) },
                  ]
                : []),
            ],
          });
        }
        if (spaces.length > 1) {
          menuItems.push({
            label: 'Move to Space',
            submenu: spaces
              .filter((s) => s.id !== this.currentSpaceId)
              .map((s) => ({
                label: s.name,
                click: () => this.moveTabToSpace(id, s.id),
              })),
          });
        }
        menuItems.push(
          { type: 'separator' },
          {
            label: 'Reopen Closed Tab',
            enabled: this.closedTabs.length > 0,
            click: () => this.reopenClosedTab(),
          },
          {
            label: 'Close Other Unpinned Tabs',
            enabled: otherUnpinnedCount > 0,
            click: () => {
              this.closeSpaceTabs(
                this.currentSpaceId,
                (t) => t.snapshot.id !== id && !t.snapshot.pin && !t.snapshot.everywhere
              );
            },
          },
          {
            label: 'Close Tabs Below',
            enabled: belowUnpinnedCount > 0,
            click: () => {
              this.closeSpaceTabs(
                this.currentSpaceId,
                (t, idx) => idx > tabIndex && !t.snapshot.pin && !t.snapshot.everywhere
              );
            },
          },
          { label: 'Close Tab', click: () => this.closeTab(id) }
        );
        Menu.buildFromTemplate(menuItems).popup({ window: this.win });
        return true;
      }
      case 'tab:back': this.goBackActiveTab(); return true;
      case 'tab:forward': this.goForwardActiveTab(); return true;
      case 'tab:stop': this.activeTab?.view?.webContents.stop(); return true;
      case 'tab:reload':
        if (payload.ignoreCache) this.activeTab?.view?.webContents.reloadIgnoringCache();
        else this.activeTab?.view?.webContents.reload();
        return true;
      case 'tab:zoom': {
        const tab = this.activeTab;
        if (tab) {
          const delta = Number(payload.delta ?? 0);
          const next = payload.reset ? 1 : Math.min(3, Math.max(0.5, Number((tab.snapshot.zoom + delta).toFixed(2))));
          tab.snapshot.zoom = next;
          tab.view?.webContents.setZoomFactor(next);
          this.pushState();
        }
        return true;
      }
      case 'tab:keepAwake': {
        const tab = this.activeTab;
        if (tab) this.toggleKeepAwakeForTab(tab);
        return true;
      }
      case 'tab:openUrl':
        return this.openUrl(String(payload.url), {
          foreground: payload.foreground !== false,
          shy: Boolean(payload.shy),
          inActiveTab: Boolean(payload.inActiveTab),
        }).snapshot.id;

      case 'omnibox:open':
        this.openAddressEditor();
        return true;
      case 'omnibox:close':
        this.omniboxOpen = false;
        this.setOverlayActive(false);
        this.pushState();
        return true;
      case 'omnibox:submit':
        return this.submitAddress(String(payload.text ?? ''), Boolean(payload.shift));

      case 'command:run':
        await this.executeShortcutCommand(String(payload.id ?? ''));
        return true;

      case 'view:siteCard':
        if (this.siteCardOpen) {
          this.closeSiteCard(true);
        } else {
          this.siteCardOpen = true;
          this.setOverlayActive(true, true, 'modal');
          this.pushState();
        }
        return true;
      case 'siteCard:close':
        this.closeSiteCard(true);
        return true;
      case 'view:downloadsPopover':
        this.setOverlayActive(true, true, 'modal');
        this.overlayView.webContents.send('browser:downloadsPopover');
        return true;
      case 'view:newSpace':
        this.setOverlayActive(true, true, 'modal');
        this.overlayView.webContents.send('browser:newSpace');
        return true;
      case 'view:editSpace': {
        const targetId = String(payload.id ?? this.currentSpaceId);
        const space = this.services.spaces.allSpaces(this.currentProfileId).find((s) => s.id === targetId);
        if (!space) return false;
        this.setOverlayActive(true, true, 'modal');
        this.overlayView.webContents.send('browser:editSpace', {
          id: space.id,
          name: space.name,
          colour: space.colour,
          icon: space.icon,
          sharesSignIns: space.sharesSignIns,
          isDefault: space.id === FIRST_SPACE_ID,
        });
        return true;
      }
      case 'view:renameTab': {
        const id = String(payload.id ?? this.activeTabId ?? '');
        const tab = this.tabs.find((t) => t.snapshot.id === id);
        if (!tab) return false;
        this.setOverlayActive(true, true, 'modal');
        this.overlayView.webContents.send('browser:renameTab', {
          id: tab.snapshot.id,
          name: tab.snapshot.name ?? tab.snapshot.title ?? '',
        });
        return true;
      }

      case 'prefs:update': {
        const prev = this.services.prefs.current;
        const patch = { ...(payload as Partial<Prefs>) };
        if (patch.sidebarWidth !== undefined && SIDEBAR_WIDTH_PX[patch.sidebarWidth as SidebarWidthPreset] !== undefined) {
          patch.columnWidth = SIDEBAR_WIDTH_PX[patch.sidebarWidth as SidebarWidthPreset];
        } else if (typeof patch.columnWidth === 'number') {
          patch.sidebarWidth =
            patch.columnWidth <= 264 ? 'small' : patch.columnWidth <= 312 ? 'medium' : 'large';
        }
        if (patch.sidebarAutoHide === true && !prev.sidebarAutoHide) {
          patch.iconColumn = false;
          patch.folded = false;
        } else if (patch.iconColumn === true && !prev.iconColumn) {
          patch.sidebarAutoHide = false;
          patch.folded = false;
        } else if (patch.sidebarAutoHide === true && patch.iconColumn === true) {
          patch.iconColumn = false;
          patch.folded = false;
        }
        if (patch.folded === true || patch.sidebar === false || patch.sidebarAutoHide === false) {
          this.closeFloatingSidebar();
        }
        if (patch.folded === true || patch.sidebar === false || patch.iconColumn === true) {
          this.closeSiteCard(false);
        }
        this.services.prefs.update(patch);
        if (patch.look) nativeTheme.themeSource = patch.look;
        if (patch.uiTheme !== undefined || patch.look !== undefined) {
          const theme = getThemeDefinition(this.services.prefs.current.uiTheme);
          const bg = this.isEffectiveDark() ? theme.dark.ground : theme.light.ground;
          if (!this.win.isDestroyed()) this.win.setBackgroundColor(bg);
        }
        if (patch.shieldEnabled !== undefined) this.services.shield.enabled = patch.shieldEnabled;
        if (patch.stripClickIds !== undefined) this.services.shield.stripClickIds = patch.stripClickIds;
        if (patch.sendGpc !== undefined) this.services.shield.sendGpc = patch.sendGpc;
        if (patch.keepsSignIns !== undefined) this.services.shield.keepsSignIns = patch.keepsSignIns;
        if (patch.duskEnabled !== undefined) this.services.dusk.enabled = patch.duskEnabled;
        if (patch.benchEnabled !== undefined) this.services.setBenchEnabled?.(Boolean(patch.benchEnabled));
        if (patch.sidebarAutoHide !== undefined || patch.sidebar !== undefined || patch.iconColumn !== undefined) {
          this.syncFloatingMonitor();
        }
        if (patch.defaultZoom !== undefined) {
          for (const t of this.tabs) {
            t.snapshot.zoom = patch.defaultZoom;
            t.view?.webContents.setZoomFactor(patch.defaultZoom);
          }
        }
        if (patch.duskEnabled !== undefined || patch.duskMode !== undefined || patch.look !== undefined) {
          for (const t of this.tabs) {
            if (t.view) {
              void this.services.dusk
                .applyToPage(t.view.webContents, t.snapshot.url, this.isEffectiveDark(), this.services.prefs.current.duskMode)
                .then((active) => {
                  t.snapshot.duskActive = active;
                });
            }
          }
        }
        this.layoutViews();
        this.services.broadcastAll();
        return true;
      }

      case 'perf:metrics': {
        return perfTracker.collect(app, {
          total: this.tabs.length,
          awake: this.tabs.filter((t) => Boolean(t.view)).length,
          sleeping: this.tabs.filter((t) => t.snapshot.sleeping).length,
        });
      }

      case 'perf:runSuite': {
        const count = Math.max(2, Math.min(20, Number(payload.count ?? 6)));
        const before = perfTracker.collect(app, {
          total: this.tabs.length,
          awake: this.tabs.filter((t) => Boolean(t.view)).length,
          sleeping: this.tabs.filter((t) => t.snapshot.sleeping).length,
        });
        const tStart = performance.now();
        const prevActive = this.activeTabId;
        const createdIds: string[] = [];
        for (let i = 0; i < count; i++) {
          const url = `data:text/html,${encodeURIComponent(`<!doctype html><title>Bench ${i}</title><h1>Bench ${i}</h1>`)}`;
          const t = this.openUrl(url, { foreground: i === 0, bench: true });
          createdIds.push(t.snapshot.id);
        }
        const avgTabOpenMs = Math.round(((performance.now() - tStart) / count) * 100) / 100;

        const tSw = performance.now();
        for (const id of createdIds) this.selectTab(id);
        const tabSwitchMs = Math.round(((performance.now() - tSw) / count) * 100) / 100;

        const tRel = performance.now();
        for (let i = 0; i < 10; i++) this.layoutViews();
        const relayoutPassMs = Math.round(((performance.now() - tRel) / 10) * 100) / 100;

        const tSwStep = performance.now();
        this.openOrStepSwitcher(false);
        this.openOrStepSwitcher(false);
        this.cancelSwitcher();
        const switcherStepMs = Math.round((performance.now() - tSwStep) * 100) / 100;

        await new Promise((r) => setTimeout(r, 150));
        const after = perfTracker.collect(app, {
          total: this.tabs.length,
          awake: this.tabs.filter((t) => Boolean(t.view)).length,
          sleeping: this.tabs.filter((t) => t.snapshot.sleeping).length,
        });

        for (const id of createdIds) this.closeTab(id);
        if (prevActive) this.selectTab(prevActive);

        const result = {
          startedAt: new Date().toISOString(),
          durationMs: Math.round(performance.now() - tStart),
          tabsCreated: count,
          avgTabOpenMs,
          tabSwitchMs,
          relayoutPassMs,
          switcherStepMs,
          beforeMemoryMB: before.totalWorkingSetMB,
          afterMemoryMB: after.totalWorkingSetMB,
          memoryDeltaMB: Math.round((after.totalWorkingSetMB - before.totalWorkingSetMB) * 10) / 10,
          reportPath: perfTracker.reportPath,
        };
        perfTracker.saveReport({ summary: result, snapshot: after });
        return result;
      }

      case 'prefs:chooseDownloadsDir': {
        const pick = await dialog.showOpenDialog(this.win, {
          title: 'Choose Downloads Folder',
          defaultPath: this.services.prefs.current.downloadsDir,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (pick.canceled || !pick.filePaths[0]) return null;
        this.services.prefs.update({ downloadsDir: pick.filePaths[0] });
        this.services.broadcastAll();
        return pick.filePaths[0];
      }

      case 'toast:dismiss':
        this.dismissToast(String(payload.id ?? ''));
        return true;

      case 'space:switch':
        if (this.floatingSidebarOpen && payload.fromSidebar) {
          this.floatingInteractUntil = Date.now() + 500;
        } else if (this.floatingSidebarOpen) {
          this.floatingSidebarOpen = false;
          this.setOverlayActive(false);
        }
        this.switchSpace(String(payload.id));
        return true;
      case 'space:update': {
        const updated = this.services.spaces.updateSpace(String(payload.id), {
          ...(payload.name !== undefined ? { name: String(payload.name) } : {}),
          ...(payload.icon !== undefined ? { icon: String(payload.icon) } : {}),
          ...(payload.colour !== undefined ? { colour: Number(payload.colour) } : {}),
          ...(payload.sharesSignIns !== undefined ? { sharesSignIns: Boolean(payload.sharesSignIns) } : {}),
        });
        if (updated) {
          this.layoutViews();
          this.services.broadcastAll();
        }
        return updated;
      }
      case 'space:move': {
        const delta = Number(payload.delta) < 0 ? -1 : 1;
        const moved = this.services.spaces.moveSpace(String(payload.id ?? ''), delta);
        if (moved) this.services.broadcastAll();
        return moved;
      }
      case 'space:duplicate': {
        const sourceId = String(payload.id ?? '');
        const src = this.services.spaces.allSpaces(this.currentProfileId).find((s) => s.id === sourceId);
        if (!src) return null;
        const nextColour = src.colour > 0 ? src.colour : 1;
        const copy = this.services.spaces.createSpace({
          name: `${src.name} Copy`,
          colour: nextColour,
          icon: src.icon,
          sharesSignIns: src.sharesSignIns,
          profileId: src.profile,
        });
        const srcTabs = (this.tabsBySpace.get(sourceId) ?? []).filter((t) => !t.snapshot.everywhere);
        const clonedTabs =
          srcTabs.length > 0
            ? srcTabs.map((t) => {
                const cloned = this.makeManagedTab({
                  spaceId: copy.id,
                  url: t.snapshot.url,
                  title: t.snapshot.title,
                  pin: t.snapshot.pin,
                  shy: t.snapshot.shy,
                });
                cloned.snapshot.home = t.snapshot.home;
                cloned.snapshot.name = t.snapshot.name;
                return cloned;
              })
            : [this.makeManagedTab({ spaceId: copy.id, url: 'about:blank' })];
        this.tabsBySpace.set(copy.id, clonedTabs);
        this.activeTabBySpace.set(copy.id, clonedTabs[0].snapshot.id);
        this.persistSession(copy.id);
        this.switchSpace(copy.id);
        this.showToast({ title: `Space “${copy.name}” created`, variant: 'success' });
        return copy;
      }
      case 'space:clearUnpinned': {
        const targetId = String(payload.id ?? this.currentSpaceId);
        const closed = this.closeSpaceTabs(targetId, (t) => !t.snapshot.pin && !t.snapshot.everywhere);
        if (closed > 0) {
          this.showToast({
            title: `Closed ${closed} unpinned tab${closed === 1 ? '' : 's'}`,
            variant: 'info',
          });
        }
        return closed > 0;
      }
      case 'space:contextMenu': {
        if (this.floatingSidebarOpen) this.floatingInteractUntil = Date.now() + 2500;
        const spaceId = String(payload.id ?? '');
        const spaces = this.services.spaces.allSpaces(this.currentProfileId);
        const spaceIdx = spaces.findIndex((s) => s.id === spaceId);
        if (spaceIdx < 0) return false;
        const space = spaces[spaceIdx];
        const isDefault = space.id === FIRST_SPACE_ID;
        const spaceTabs = this.tabsBySpace.get(space.id) ?? [];
        const unpinnedCount = spaceTabs.filter((t) => !t.snapshot.pin && !t.snapshot.everywhere).length;

        const menuItems: Electron.MenuItemConstructorOptions[] = [
          {
            label: 'Switch to Space',
            enabled: space.id !== this.currentSpaceId,
            click: () => this.switchSpace(space.id),
          },
          {
            label: 'New Tab in Space',
            click: () => {
              if (space.id !== this.currentSpaceId) this.switchSpace(space.id);
              this.newTab({ fromSidebar: this.floatingSidebarOpen });
            },
          },
          { type: 'separator' },
          {
            label: 'Edit Space…',
            click: () => void this.performAction('view:editSpace', { id: space.id }),
          },
          {
            label: 'Duplicate Space',
            click: () => void this.performAction('space:duplicate', { id: space.id }),
          },
          {
            label: 'Move Space Left',
            enabled: spaceIdx > 0,
            click: () => void this.performAction('space:move', { id: space.id, delta: -1 }),
          },
          {
            label: 'Move Space Right',
            enabled: spaceIdx < spaces.length - 1,
            click: () => void this.performAction('space:move', { id: space.id, delta: 1 }),
          },
          { type: 'separator' },
          {
            label: `Close Unpinned Tabs${unpinnedCount > 0 ? ` (${unpinnedCount})` : ''}`,
            enabled: unpinnedCount > 0,
            click: () => void this.performAction('space:clearUnpinned', { id: space.id }),
          },
          {
            label: 'Export All Spaces…',
            click: () => void this.performAction('spaces:export'),
          },
          { type: 'separator' },
          {
            label: isDefault ? 'Delete Space (Default)' : 'Delete Space',
            enabled: !isDefault && spaces.length > 1,
            click: () => void this.performAction('space:delete', { id: space.id }),
          },
        ];
        Menu.buildFromTemplate(menuItems).popup({ window: this.win });
        return true;
      }
      case 'space:create': {
        const space = this.services.spaces.createSpace({
          name: String(payload.name ?? 'Space'),
          colour: Number(payload.colour ?? 1),
          icon: String(payload.icon ?? 'briefcase'),
          sharesSignIns: Boolean(payload.sharesSignIns),
          profileId: payload.profileId ? String(payload.profileId) : this.currentProfileId,
        });
        if (!this.services.prefs.current.usesSpaces) {
          this.services.prefs.update({ usesSpaces: true });
        }
        this.ensureSpaceInitialized(space.id);
        this.switchSpace(space.id);
        this.showToast({ title: `Space “${space.name}” created`, variant: 'success' });
        return space;
      }
      case 'space:delete': {
        const targetId = String(payload.id);
        const spaceName = this.services.spaces.allSpaces(this.currentProfileId).find((s) => s.id === targetId)?.name ?? 'Space';
        if (this.services.spaces.deleteSpace(targetId)) {
          const deadTabs = this.tabsBySpace.get(targetId) ?? [];
          for (const t of deadTabs) this.destroyTabView(t);
          this.tabsBySpace.delete(targetId);
          this.activeTabBySpace.delete(targetId);
          this.splitsBySpace.delete(targetId);
          this.groupsBySpace.delete(targetId);
          const deadIds = new Set(deadTabs.map((t) => t.snapshot.id));
          this.mruIds = this.mruIds.filter((tid) => !deadIds.has(tid));
          if (this.currentSpaceId === targetId) this.switchSpace(FIRST_SPACE_ID);
          else this.services.broadcastAll();
          this.showToast({ title: `Space “${spaceName}” deleted`, variant: 'info' });
          return true;
        }
        return false;
      }

      case 'spaces:export': {
        const save = await dialog.showSaveDialog(this.win, {
          defaultPath: 'breeze-spaces.json',
          filters: [{ name: 'Breeze Spaces JSON', extensions: ['json'] }],
        });
        if (save.canceled || !save.filePath) return false;
        const spaces = this.services.spaces.allSpaces();
        const exportData = spaces.map((s) => ({
          space: s,
          session: this.services.sessionStore.read(s.id),
        }));
        fs.writeFileSync(save.filePath, JSON.stringify(exportData, null, 2));
        this.showToast('Spaces exported');
        return true;
      }

      case 'profile:create': {
        const p = this.services.spaces.createProfile(String(payload.name ?? 'Work'));
        this.ensureSpaceInitialized(p.home);
        this.switchSpace(p.home);
        this.services.broadcastAll();
        return p;
      }
      case 'profile:switch': {
        const target = this.services.spaces.getProfile(String(payload.id ?? ''));
        if (!target) return false;
        this.ensureSpaceInitialized(target.home);
        this.switchSpace(target.home);
        this.services.broadcastAll();
        return true;
      }

      case 'group:create': {
        const group: TabGroup = {
          id: crypto.randomUUID(),
          name: String(payload.name ?? 'Group'),
          color: Number(payload.color ?? 1),
          collapsed: false,
        };
        this.tabGroups.push(group);
        if (Array.isArray(payload.tabIds)) {
          for (const id of payload.tabIds) {
            const tab = this.tabs.find((t) => t.snapshot.id === String(id));
            if (tab) tab.snapshot.groupID = group.id;
          }
        }
        this.persistSession(this.currentSpaceId);
        this.pushState();
        return group;
      }
      case 'group:toggle': {
        const g = this.tabGroups.find((x) => x.id === String(payload.id));
        if (g) {
          g.collapsed = !g.collapsed;
          this.persistSession(this.currentSpaceId);
          this.pushState();
        }
        return true;
      }
      case 'group:assign': {
        const tab = this.tabs.find((t) => t.snapshot.id === String(payload.tabId));
        if (tab) {
          tab.snapshot.groupID = payload.groupId ? String(payload.groupId) : null;
          this.persistSession(this.currentSpaceId);
          this.pushState();
        }
        return true;
      }

      case 'split:create': this.splitTabs(String(payload.leftId), String(payload.rightId)); return true;
      case 'split:resize': this.setSplitSizes(String(payload.id), (payload.sizes as number[]) ?? []); return true;
      case 'split:movePane':
        this.moveSplitPane(String(payload.id), String(payload.tabId), Number(payload.delta) < 0 ? -1 : 1);
        return true;
      case 'split:leave':
        this.leaveSplit(String(payload.tabId ?? this.activeTabId ?? ''));
        return true;
      case 'split:separate': this.separateSplit(); return true;

      case 'bookmark:toggleActive': {
        const tab = this.activeTab;
        if (tab) this.toggleBookmarkForTab(tab);
        return true;
      }
      case 'bookmark:addFolder':
        this.services.getBookmarks(this.currentProfileId).addFolder(String(payload.title ?? 'Folder'));
        this.pushState();
        return true;
      case 'bookmark:remove':
        this.services.getBookmarks(this.currentProfileId).remove(String(payload.id));
        this.pushState();
        return true;

      case 'history:clear':
        this.services.getHistory(this.currentProfileId).clear();
        this.services.downloads.forgetAddresses();
        this.pushState();
        return true;
      case 'history:remove':
        this.services.getHistory(this.currentProfileId).remove(String(payload.url));
        this.pushState();
        return true;
      case 'privacy:clearCookies': {
        const ses = session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
        await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb'] });
        this.showToast('Cookies and site data cleared');
        return true;
      }
      case 'privacy:clearCache': {
        const ses = session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
        await ses.clearCache();
        this.showToast('Cache cleared');
        return true;
      }

      case 'download:pause': this.services.downloads.pause(String(payload.id)); return true;
      case 'download:resume': this.services.downloads.resume(String(payload.id)); return true;
      case 'download:cancel': this.services.downloads.cancel(String(payload.id)); return true;
      case 'download:dismiss': this.services.downloads.dismiss(String(payload.id)); return true;
      case 'download:reveal': this.services.downloads.reveal(String(payload.path)); return true;
      case 'download:open': this.services.downloads.open(String(payload.path)); return true;
      case 'download:forget': this.services.downloads.forgetKept(String(payload.path)); return true;
      case 'download:clear': this.services.downloads.forgetAll(); return true;

      case 'shield:toggleHost': {
        const host = String(payload.host ?? '');
        const paused = this.services.shield.isPaused(host);
        this.services.shield.setPaused(host, !paused);
        this.activeTab?.view?.webContents.reload();
        this.pushState();
        return true;
      }

      case 'permission:set': {
        const originUrl = String(payload.origin ?? this.activeTab?.snapshot.url ?? '');
        const perm = String(payload.permission ?? '');
        const rawDecision = payload.decision;
        const decision: PermissionDecision | null =
          rawDecision === 'allow' || rawDecision === 'deny' ? rawDecision : null;
        if (originUrl && perm) {
          this.services.permissions.setPermission(originUrl, perm, decision);
          this.pushState();
          return true;
        }
        return false;
      }
      case 'permission:clearOrigin': {
        const originUrl = String(payload.origin ?? this.activeTab?.snapshot.url ?? '');
        if (originUrl) {
          this.services.permissions.clearOrigin(originUrl);
          this.pushState();
          return true;
        }
        return false;
      }

      case 'curtain:startPicker': this.startHideElementPicker(); return true;
      case 'curtain:stopPicker': this.stopHideElementPicker(); return true;
      case 'curtain:unhide':
        this.services.curtain.unhide(String(payload.host), String(payload.selector));
        this.activeTab?.view?.webContents.reload();
        this.pushState();
        return true;
      case 'curtain:clearHost':
        this.services.curtain.clearHost(String(payload.host));
        this.activeTab?.view?.webContents.reload();
        this.pushState();
        return true;

      case 'reader:toggle': await this.toggleReaderMode(); return true;
      case 'dusk:toggleSite': await this.toggleDuskSite(); return true;
      case 'pip:toggle': await this.togglePiP(); return true;

      case 'vault:acceptPending':
        if (this.pendingPasswordSave) {
          const p = this.pendingPasswordSave;
          this.services.vault.save(p.host, p.user, p.password, p.clear);
          this.pendingPasswordSave = null;
          this.setOverlayActive(false);
          this.showToast(`Saved password for ${p.host}`);
        }
        return true;
      case 'vault:neverPending':
        if (this.pendingPasswordSave) {
          const host = this.pendingPasswordSave.host;
          const never = Array.from(new Set([...this.services.prefs.current.neverSaveHosts, host]));
          this.services.prefs.update({ neverSaveHosts: never });
          this.pendingPasswordSave = null;
          this.setOverlayActive(false);
          this.pushState();
        }
        return true;
      case 'vault:dismissPending':
        this.pendingPasswordSave = null;
        this.setOverlayActive(false);
        this.pushState();
        return true;
      case 'vault:save':
        this.services.vault.save(String(payload.host), String(payload.user ?? ''), String(payload.password ?? ''), Boolean(payload.clear));
        this.pushState();
        return true;
      case 'vault:secret':
        return this.services.vault.secret(String(payload.host), String(payload.user));
      case 'vault:remove':
        this.services.vault.remove(String(payload.host), String(payload.user));
        this.pushState();
        return true;
      case 'vault:importCsv': {
        const pick = await dialog.showOpenDialog(this.win, {
          title: 'Import Passwords CSV',
          filters: [{ name: 'CSV Files', extensions: ['csv'] }],
          properties: ['openFile'],
        });
        if (pick.canceled || !pick.filePaths[0]) return 0;
        const count = this.services.vault.importCsv(fs.readFileSync(pick.filePaths[0], 'utf8'));
        this.showToast(`Imported ${count} passwords`);
        this.pushState();
        return count;
      }

      case 'import:discover':
        return BookmarksStore.discoverLinuxChromiumBookmarks();
      case 'import:bookmarksFile': {
        let target = payload.path ? String(payload.path) : '';
        if (!target) {
          const pick = await dialog.showOpenDialog(this.win, {
            title: 'Import Bookmarks',
            filters: [{ name: 'Bookmarks', extensions: ['json', 'html', 'htm'] }],
            properties: ['openFile'],
          });
          if (pick.canceled || !pick.filePaths[0]) return 0;
          target = pick.filePaths[0];
        }
        const bm = this.services.getBookmarks(this.currentProfileId);
        const count = target.endsWith('.json')
          ? bm.importChromiumFile(target)
          : bm.importHtml(fs.readFileSync(target, 'utf8'));
        this.showToast(`Imported ${count} bookmarks`);
        this.pushState();
        return count;
      }

      case 'ext:installStore': {
        try {
          const ext = await this.services.extensions.installFromStore(String(payload.input));
          for (const ses of this.allActiveSessions()) {
            await this.services.extensions.attachToSession(ses);
          }
          this.showToast(`Installed ${ext.name}`);
          this.pushState();
          return ext;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.showToast(msg);
          return { error: msg };
        }
      }
      case 'ext:installUnpacked': {
        try {
          let folder = payload.path ? String(payload.path) : '';
          if (!folder) {
            const pick = await dialog.showOpenDialog(this.win, {
              title: 'Load Unpacked Extension Folder',
              properties: ['openDirectory'],
            });
            if (pick.canceled || !pick.filePaths[0]) return null;
            folder = pick.filePaths[0];
          }
          const ext = this.services.extensions.installUnpacked(folder);
          for (const ses of this.allActiveSessions()) {
            await this.services.extensions.attachToSession(ses);
          }
          this.showToast(`Loaded ${ext.name}`);
          this.pushState();
          return ext;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.showToast(msg);
          return { error: msg };
        }
      }
      case 'ext:toggle': {
        await this.services.extensions.setEnabled(
          String(payload.id),
          Boolean(payload.enabled),
          this.allActiveSessions()
        );
        this.pushState();
        return true;
      }
      case 'ext:pin':
        this.services.extensions.setPinned(String(payload.id), Boolean(payload.pinned));
        this.pushState();
        return true;
      case 'ext:open': {
        const extId = String(payload.id ?? '');
        const extInfo = this.services.extensions.list().find((e) => e.id === extId);
        if (!extInfo) return false;
        const ses = session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
        const api = (ses as unknown as { extensions?: { getAllExtensions: () => Array<{ name: string; path: string; url?: string; manifest?: Record<string, unknown> }> } }).extensions;
        const loaded = api?.getAllExtensions?.().find((e) => e.path === extInfo.path || e.name === extInfo.name);
        const manifest = loaded?.manifest ?? {};
        const action = (manifest.action ?? manifest.browser_action) as { default_popup?: string } | undefined;
        const options = (manifest.options_ui as { page?: string } | undefined)?.page ?? (manifest.options_page as string | undefined);
        if (loaded?.url && action?.default_popup) {
          const popupUrl = new URL(action.default_popup, loaded.url).toString();
          this.openExtensionPopup(popupUrl, ses, extInfo.name);
        } else if (loaded?.url && options) {
          const targetUrl = new URL(options, loaded.url).toString();
          this.openUrl(targetUrl, { foreground: true });
        } else {
          this.openUrl('breeze://settings', { foreground: true });
        }
        return true;
      }
      case 'ext:remove':
        await this.services.extensions.remove(String(payload.id), this.allActiveSessions());
        this.showToast({ title: 'Extension removed', variant: 'info' });
        this.pushState();
        return true;

      case 'find:query': this.findInPage(String(payload.query ?? ''), true); return true;
      case 'find:step': this.findStep(Boolean(payload.forward)); return true;
      case 'find:close': this.closeFind(); return true;

      case 'peek:open': this.openPeek(String(payload.url)); return true;
      case 'peek:close': this.closePeek(); return true;
      case 'peek:promote':
        if (this.peek) {
          const url = this.peek.url;
          this.closePeek();
          this.openUrl(url, { foreground: true });
        }
        return true;

      case 'sidepanel:set': this.openSidePanel(payload.url ? String(payload.url) : null); return true;

      case 'page:exportPdf': {
        const tab = this.activeTab;
        if (!tab?.view) return false;
        const save = await dialog.showSaveDialog(this.win, {
          defaultPath: `${tab.snapshot.title || 'page'}.pdf`,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (save.canceled || !save.filePath) return false;
        const pdf = await tab.view.webContents.printToPDF({});
        fs.writeFileSync(save.filePath, pdf);
        return true;
      }
      case 'page:devtools':
        this.activeTab?.view?.webContents.toggleDevTools();
        return true;
      case 'page:copyCleanLink':
        if (this.activeTab) {
          const rawUrl = this.activeTab.view?.webContents.getURL() || this.activeTab.snapshot.url;
          this.copyCleanLink(rawUrl);
        }
        return true;

      case 'theme:chooseImage': {
        const pick = await dialog.showOpenDialog(this.win, {
          title: 'Choose New Tab Image',
          filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif'] }],
          properties: ['openFile'],
        });
        if (pick.canceled || !pick.filePaths[0]) return null;
        const destDir = this.services.store.subdir('theme');
        const ext = path.extname(pick.filePaths[0]) || '.png';
        const dest = path.join(destDir, `home${ext}`);
        fs.copyFileSync(pick.filePaths[0], dest);
        this.services.prefs.update({ homeTheme: 'custom', homeImagePath: dest });
        this.services.broadcastAll();
        return dest;
      }

      case 'passkey:confirmCreate': {
        const reqId = String(payload.requestId ?? this.pendingPasskeyPrompt?.requestId ?? '');
        const entry = this.pendingPasskeyResolvers.get(reqId);
        if (!entry || entry.op !== 'create') return false;
        this.pendingPasskeyResolvers.delete(reqId);
        this.pendingPasskeyPrompt = null;
        this.pendingPasskeySourceWcId = null;
        this.setOverlayActive(false);
        try {
          const created = this.services.passkeys.create({
            callerOrigin: entry.callerOrigin,
            crossOrigin: entry.crossOrigin,
            rpId: entry.rpId,
            rpName: entry.rpName,
            userIdB64: entry.userIdB64 || '',
            userName: entry.userName || 'Passkey user',
            userDisplayName: entry.userDisplayName || entry.userName || 'Passkey user',
            challengeB64: entry.challengeB64,
            pubKeyCredParams: entry.pubKeyCredParams,
            excludeCredentialIds: entry.excludeCredentialIds,
            ephemeral: entry.ephemeral,
          });
          if (!entry.ephemeral) {
            this.showToast({ title: `Passkey saved for ${entry.rpId}`, variant: 'success' });
          }
          entry.resolve(created);
        } catch (err) {
          this.resolvePasskeyError(entry, err);
        }
        this.refocusPasskeyPopup(entry.sourcePopupId);
        this.pushState();
        return true;
      }

      case 'passkey:select': {
        const reqId = String(payload.requestId ?? this.pendingPasskeyPrompt?.requestId ?? '');
        const credId = String(payload.credentialId ?? '');
        const entry = this.pendingPasskeyResolvers.get(reqId);
        if (!entry || entry.op !== 'get') return false;
        this.pendingPasskeyResolvers.delete(reqId);
        this.pendingPasskeyPrompt = null;
        this.pendingPasskeySourceWcId = null;
        this.setOverlayActive(false);
        try {
          const assertion = this.services.passkeys.get({
            callerOrigin: entry.callerOrigin,
            crossOrigin: entry.crossOrigin,
            rpId: entry.rpId,
            challengeB64: entry.challengeB64,
            credentialId: credId,
          });
          entry.resolve(assertion);
        } catch (err) {
          this.resolvePasskeyError(entry, err);
        }
        this.refocusPasskeyPopup(entry.sourcePopupId);
        this.pushState();
        return true;
      }

      case 'passkey:useHardwareKey': {
        const reqId = String(payload.requestId ?? this.pendingPasskeyPrompt?.requestId ?? '');
        const entry = this.pendingPasskeyResolvers.get(reqId);
        if (!entry) return false;
        this.pendingPasskeyResolvers.delete(reqId);
        this.activeNativePasskeys.set(reqId, {
          sender: entry.sender,
          sourceWebContentsId: entry.sourceWebContentsId,
          sourcePopupId: entry.sourcePopupId,
          rpId: entry.rpId,
        });
        this.pendingPasskeyPrompt = {
          requestId: reqId,
          mode: 'hardware-waiting',
          hardwareOp: entry.op,
          rpId: entry.rpId,
          rpName: entry.rpName,
          origin: entry.callerOrigin,
          userName: entry.userName,
          userDisplayName: entry.userDisplayName,
          candidates: [],
        };
        this.pendingPasskeySourceWcId = entry.sourceWebContentsId;
        this.setOverlayActive(true, true, 'modal');
        entry.resolve({ fallbackNative: true, requestId: reqId });
        this.pushState();
        return true;
      }

      case 'passkey:cancel':
        this.cancelPendingPasskey();
        return true;

      case 'passkey:remove':
        this.services.passkeys.remove(String(payload.id ?? ''));
        this.pushState();
        return true;

      case 'error:retry': {
        const tab = this.activeTab;
        if (!tab) return false;
        const target = tab.snapshot.error?.url || tab.snapshot.url;
        tab.snapshot.error = null;
        if (tab.view && !tab.view.webContents.isDestroyed()) {
          tab.pendingNavCommit = true;
          tab.snapshot.loading = true;
          void this.loadUrlIntoWebContents(tab.view.webContents, target);
        } else {
          void this.wakeTab(tab);
        }
        this.layoutViews();
        this.pushState();
        return true;
      }

      case 'error:proceedCert': {
        const tab = this.activeTab;
        if (!tab?.snapshot.error?.isCertError || !tab.snapshot.error.certHost) return false;
        this.trustedCertFingerprints.add(tab.snapshot.error.certHost);
        const target = tab.snapshot.error.url || tab.snapshot.url;
        tab.snapshot.error = null;
        if (tab.view && !tab.view.webContents.isDestroyed()) {
          tab.pendingNavCommit = true;
          tab.snapshot.loading = true;
          void this.loadUrlIntoWebContents(tab.view.webContents, target);
        } else {
          void this.wakeTab(tab);
        }
        this.layoutViews();
        this.pushState();
        return true;
      }

      case 'permission:respond':
        this.resolvePermissionPrompt(
          String(payload.requestId ?? this.pendingPermissionPrompt?.requestId ?? ''),
          Boolean(payload.allow),
          Boolean(payload.remember ?? true)
        );
        return true;

      case 'vault:confirmFill':
        this.confirmPasswordFill();
        return true;

      case 'vault:dismissFill':
        this.dismissPasswordFill();
        return true;

      case 'externalApp:respond':
        this.respondExternalApp(Boolean(payload.allow));
        return true;

      case 'httpAuth:respond':
        this.respondHttpAuth(
          String(payload.requestId ?? this.pendingHttpAuthPrompt?.requestId ?? ''),
          payload.submit
            ? { username: String(payload.username ?? ''), password: String(payload.password ?? '') }
            : null
        );
        return true;

      default:
        return null;
    }
  }

  private openExtensionPopup(popupUrl: string, ses: Session, title: string): void {
    if (this.extPopupWin && !this.extPopupWin.isDestroyed()) {
      this.extPopupWin.close();
      this.extPopupWin = null;
    }
    const wb = this.win.getBounds();
    const w = 390;
    const h = 540;
    const win = new BrowserWindow({
      width: w,
      height: h,
      x: Math.max(0, wb.x + 24),
      y: Math.max(0, wb.y + 64),
      parent: this.win,
      resizable: true,
      autoHideMenuBar: true,
      title,
      backgroundColor: this.isEffectiveDark() ? '#0d1117' : '#ffffff',
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.extPopupWin = win;
    win.on('blur', () => {
      if (!win.isDestroyed()) win.close();
    });
    win.on('closed', () => {
      if (this.extPopupWin === win) this.extPopupWin = null;
    });
    void win.loadURL(popupUrl).catch(() => {});
  }

  requestPermissionPrompt(originUrl: string, permission: string): Promise<boolean> {
    const requestId = crypto.randomUUID();
    let displayOrigin = originUrl;
    try {
      displayOrigin = new URL(originUrl).origin;
    } catch {
      // keep raw
    }
    if (this.pendingPermissionPrompt) {
      this.resolvePermissionPrompt(this.pendingPermissionPrompt.requestId, false, false);
    }
    return new Promise<boolean>((resolve) => {
      this.pendingPermissionResolvers.set(requestId, { resolve, origin: originUrl, permission });
      this.pendingPermissionPrompt = {
        requestId,
        origin: displayOrigin,
        permission,
        label: permissionLabel(permission),
        isShy: this.isPrivate || Boolean(this.activeTab?.snapshot.shy),
      };
      this.setOverlayActive(true, true, 'modal');
      this.pushState();
    });
  }

  resolvePermissionPrompt(requestId: string, allow: boolean, remember: boolean): void {
    const entry = this.pendingPermissionResolvers.get(requestId);
    if (entry) {
      this.pendingPermissionResolvers.delete(requestId);
      if (remember) {
        this.services.permissions.setPermission(entry.origin, entry.permission, allow ? 'allow' : 'deny');
      }
      entry.resolve(allow);
    }
    if (this.pendingPermissionPrompt?.requestId === requestId) {
      this.pendingPermissionPrompt = null;
      this.setOverlayActive(false);
      this.pushState();
    }
  }

  offerPasswordFill(
    wc: Electron.WebContents,
    frame: Electron.WebFrameMain | null | undefined,
    host: string,
    user: string
  ): void {
    if (this.isPrivate || this.isSenderShy(wc)) return;
    this.pendingPasswordFillTarget = { wc, frame, host, user };
    this.pendingPasswordFill = {
      requestId: crypto.randomUUID(),
      host,
      user,
    };
    this.setOverlayActive(true, false, 'password');
    this.pushState();
  }

  confirmPasswordFill(): void {
    const target = this.pendingPasswordFillTarget;
    this.pendingPasswordFillTarget = null;
    this.pendingPasswordFill = null;
    this.setOverlayActive(false);
    if (!target || target.wc.isDestroyed()) {
      this.pushState();
      return;
    }
    const secret = this.services.vault.secret(target.host, target.user);
    if (!secret) {
      this.pushState();
      return;
    }
    const script = `(function(){
      var a = document.activeElement;
      if (!a || a.tagName !== 'INPUT') return;
      var f = a.form || document;
      var u = f.querySelector('input[type="email"],input[type="text"],input[autocomplete*="user" i]');
      var p = f.querySelector('input[type="password"]');
      if (u && !u.value) { u.value = ${JSON.stringify(target.user)}; u.dispatchEvent(new Event('input', {bubbles:true})); }
      if (p && !p.value) { p.value = ${JSON.stringify(secret)}; p.dispatchEvent(new Event('input', {bubbles:true})); }
    })()`;
    if (target.frame && !target.frame.isDestroyed()) {
      void target.frame.executeJavaScript(script).catch(() => {});
    } else {
      void target.wc.executeJavaScript(script).catch(() => {});
    }
    this.pushState();
  }

  dismissPasswordFill(): void {
    this.pendingPasswordFillTarget = null;
    if (this.pendingPasswordFill) {
      this.pendingPasswordFill = null;
      this.setOverlayActive(false);
      this.pushState();
    }
  }

  promptExternalApp(url: string, sourceOrigin: string): void {
    const scheme = url.split(':', 1)[0]?.toLowerCase() || 'external';
    this.pendingExternalAppUrl = url;
    this.pendingExternalAppPrompt = {
      requestId: crypto.randomUUID(),
      url,
      scheme,
      sourceOrigin: sourceOrigin || 'This page',
    };
    this.setOverlayActive(true, true, 'modal');
    this.pushState();
  }

  respondExternalApp(allow: boolean): void {
    const url = this.pendingExternalAppUrl;
    this.pendingExternalAppUrl = null;
    this.pendingExternalAppPrompt = null;
    this.setOverlayActive(false);
    if (allow && url) {
      void shell.openExternal(url);
    }
    this.pushState();
  }

  promptHttpAuth(
    url: string,
    authInfo: Electron.AuthInfo,
    callback: (username?: string, password?: string) => void
  ): void {
    let host = authInfo.host || url;
    try {
      host = new URL(url).host || host;
    } catch {
      // keep fallback
    }
    if (this.pendingHttpAuthPrompt) {
      this.respondHttpAuth(this.pendingHttpAuthPrompt.requestId, null);
    }
    const requestId = crypto.randomUUID();
    this.pendingHttpAuthResolvers.set(requestId, { callback });
    this.pendingHttpAuthPrompt = {
      requestId,
      host,
      realm: authInfo.realm || 'Authentication Required',
      isProxy: Boolean(authInfo.isProxy),
    };
    this.setOverlayActive(true, true, 'modal');
    this.pushState();
  }

  respondHttpAuth(requestId: string, creds: { username: string; password: string } | null): void {
    const entry = this.pendingHttpAuthResolvers.get(requestId);
    if (entry) {
      this.pendingHttpAuthResolvers.delete(requestId);
      if (creds) entry.callback(creds.username, creds.password);
      else entry.callback();
    }
    if (this.pendingHttpAuthPrompt?.requestId === requestId) {
      this.pendingHttpAuthPrompt = null;
      this.setOverlayActive(false);
      this.pushState();
    }
  }

  private cancelAllInteractivePrompts(): void {
    for (const [id, entry] of this.pendingPermissionResolvers.entries()) {
      entry.resolve(false);
      this.pendingPermissionResolvers.delete(id);
    }
    this.pendingPermissionPrompt = null;
    for (const [id, entry] of this.pendingHttpAuthResolvers.entries()) {
      entry.callback();
      this.pendingHttpAuthResolvers.delete(id);
    }
    this.pendingHttpAuthPrompt = null;
    this.pendingPasswordFill = null;
    this.pendingPasswordFillTarget = null;
    this.pendingExternalAppPrompt = null;
    this.pendingExternalAppUrl = null;
  }

  isSenderShy(sender: Electron.WebContents): boolean {
    if (this.isPrivate) return true;
    for (const list of this.tabsBySpace.values()) {
      const tab = list.find((t) => t.view && !t.view.webContents.isDestroyed() && t.view.webContents.id === sender.id);
      if (tab) return tab.snapshot.shy;
    }
    return false;
  }

  private findPopupForSender(sender: Electron.WebContents): BrowserWindow | undefined {
    for (const pw of this.popupWindows) {
      if (!pw.isDestroyed() && pw.webContents.id === sender.id) return pw;
    }
    return undefined;
  }

  private refocusPasskeyPopup(sourcePopupId?: number): void {
    if (!sourcePopupId) return;
    for (const pw of this.popupWindows) {
      if (!pw.isDestroyed() && pw.webContents.id === sourcePopupId) {
        pw.focus();
        break;
      }
    }
  }

  private wrapWebAuthnError(err: unknown): { __webauthnError: { name: string; message: string } } {
    const raw = err instanceof Error ? err.message : String(err);
    const match = raw.match(/^(AbortError|NotAllowedError|NotSupportedError|SecurityError|InvalidStateError):\s*(.*)$/);
    return {
      __webauthnError: {
        name: match ? match[1] : 'NotAllowedError',
        message: match ? match[2] || raw : raw,
      },
    };
  }

  private resolvePasskeyError(
    entry: { resolve: (val: unknown) => void },
    err: unknown
  ): void {
    entry.resolve(this.wrapWebAuthnError(err));
  }

  cancelPasskeysForWebContents(wcId: number): void {
    let changed = false;
    for (const [id, entry] of this.pendingPasskeyResolvers.entries()) {
      if (entry.sourceWebContentsId === wcId) {
        this.pendingPasskeyResolvers.delete(id);
        this.resolvePasskeyError(entry, new Error('AbortError: Page navigated or closed'));
        if (this.pendingPasskeyPrompt?.requestId === id) {
          this.pendingPasskeyPrompt = null;
          this.pendingPasskeySourceWcId = null;
          changed = true;
        }
      }
    }
    for (const [id, native] of this.activeNativePasskeys.entries()) {
      if (native.sourceWebContentsId === wcId) {
        this.activeNativePasskeys.delete(id);
        try {
          if (!native.sender.isDestroyed()) {
            native.sender.send('passkey:abortNative', { callId: id });
          }
        } catch {
          // ignore
        }
        if (this.pendingPasskeyPrompt?.requestId === id) {
          this.pendingPasskeyPrompt = null;
          this.pendingPasskeySourceWcId = null;
          changed = true;
        }
      }
    }
    if (changed) {
      this.setOverlayActive(false);
      this.pushState();
    }
  }

  cancelPendingPasskey(): void {
    const reqId = this.pendingPasskeyPrompt?.requestId;
    let sourcePopupId: number | undefined;
    if (reqId) {
      const entry = this.pendingPasskeyResolvers.get(reqId);
      if (entry) {
        sourcePopupId = entry.sourcePopupId;
        this.pendingPasskeyResolvers.delete(reqId);
        this.resolvePasskeyError(entry, new Error('NotAllowedError: Passkey request cancelled by user'));
      }
      const native = this.activeNativePasskeys.get(reqId);
      if (native) {
        sourcePopupId = native.sourcePopupId ?? sourcePopupId;
        this.activeNativePasskeys.delete(reqId);
        try {
          if (!native.sender.isDestroyed()) {
            native.sender.send('passkey:abortNative', { callId: reqId });
          }
        } catch {
          // ignore
        }
      }
    }
    if (this.pendingPasskeyPrompt) {
      this.pendingPasskeyPrompt = null;
      this.pendingPasskeySourceWcId = null;
      this.setOverlayActive(false);
      this.refocusPasskeyPopup(sourcePopupId);
      this.pushState();
    }
  }

  async handlePasskeyRequest(
    sender: Electron.WebContents,
    senderUrl: string,
    payload: Record<string, unknown>
  ): Promise<unknown> {
    try {
      const op = String(payload.op ?? '');
      if (op === 'abort') {
        const abortId = String(payload.abortCallId ?? '');
        if (abortId && this.pendingPasskeyResolvers.has(abortId)) {
          const entry = this.pendingPasskeyResolvers.get(abortId)!;
          this.pendingPasskeyResolvers.delete(abortId);
          this.resolvePasskeyError(entry, new Error('AbortError: The operation was aborted.'));
          if (this.pendingPasskeyPrompt?.requestId === abortId) {
            this.pendingPasskeyPrompt = null;
            this.pendingPasskeySourceWcId = null;
            this.setOverlayActive(false);
            this.refocusPasskeyPopup(entry.sourcePopupId);
            this.pushState();
          }
        }
        return { aborted: true };
      }

      if (op === 'nativeDone') {
        const doneId = String(payload.abortCallId ?? payload.callId ?? '');
        const native = doneId ? this.activeNativePasskeys.get(doneId) : undefined;
        if (doneId) this.activeNativePasskeys.delete(doneId);
        if (this.pendingPasskeyPrompt?.mode === 'hardware-waiting' && (!doneId || this.pendingPasskeyPrompt.requestId === doneId)) {
          this.pendingPasskeyPrompt = null;
          this.pendingPasskeySourceWcId = null;
          this.setOverlayActive(false);
          this.refocusPasskeyPopup(native?.sourcePopupId);
          this.pushState();
        }
        return { done: true };
      }

      const { rpId, origin } = validateWebAuthnRpId(
        senderUrl,
        payload.rpId ? String(payload.rpId) : undefined
      );
      const ephemeral = this.isSenderShy(sender);
      const crossOrigin = Boolean(payload.crossOrigin);
      const sourcePopup = this.findPopupForSender(sender);
      const sourcePopupId = sourcePopup && !sourcePopup.isDestroyed() ? sourcePopup.webContents.id : undefined;
      const sourceWebContentsId = sender.id;
      const requestId = payload.callId ? String(payload.callId) : crypto.randomUUID();

      if (op === 'create') {
        const excludeIds = Array.isArray(payload.excludeCredentialIds)
          ? payload.excludeCredentialIds.map((x) => String(x))
          : [];
        const attachment = payload.authenticatorAttachment ? String(payload.authenticatorAttachment) : undefined;
        const rpName = payload.rpName ? String(payload.rpName) : rpId;
        if (attachment === 'cross-platform') {
          if (this.pendingPasskeyPrompt) this.cancelPendingPasskey();
          this.activeNativePasskeys.set(requestId, {
            sender,
            sourceWebContentsId,
            sourcePopupId,
            rpId,
          });
          this.pendingPasskeyPrompt = {
            requestId,
            mode: 'hardware-waiting',
            hardwareOp: 'create',
            rpId,
            rpName,
            origin,
            candidates: [],
          };
          this.pendingPasskeySourceWcId = sourceWebContentsId;
          this.setOverlayActive(true, true, 'modal');
          this.pushState();
          return { fallbackNative: true, requestId };
        }
        const excluded = this.services.passkeys.hasExcludedCredential(rpId, excludeIds);
        const userName = payload.userName ? String(payload.userName) : 'Passkey user';
        const userDisplayName = payload.userDisplayName ? String(payload.userDisplayName) : userName;

        // Cancel any stale prior prompt before opening the new one
        if (this.pendingPasskeyPrompt) this.cancelPendingPasskey();

        return await new Promise((resolve, reject) => {
          this.pendingPasskeyResolvers.set(requestId, {
            resolve,
            reject,
            op: 'create',
            sender,
            sourceWebContentsId,
            callerOrigin: origin,
            crossOrigin,
            rpId,
            rpName,
            userIdB64: String(payload.userIdB64 ?? ''),
            userName,
            userDisplayName,
            challengeB64: String(payload.challengeB64 ?? ''),
            pubKeyCredParams: Array.isArray(payload.pubKeyCredParams)
              ? (payload.pubKeyCredParams as Array<{ type?: string; alg?: number }>)
              : undefined,
            excludeCredentialIds: excludeIds,
            ephemeral,
            sourcePopupId,
          });
          this.pendingPasskeyPrompt = {
            requestId,
            mode: 'create',
            rpId,
            rpName,
            origin,
            userName,
            userDisplayName,
            candidates: [],
            excluded,
          };
          this.pendingPasskeySourceWcId = sourceWebContentsId;
          this.setOverlayActive(true, true, 'modal');
          if (sourcePopupId && !this.win.isDestroyed()) {
            this.win.show();
            this.win.focus();
          }
          this.pushState();
        });
      }

      if (op === 'get') {
        const allowIds = Array.isArray(payload.allowCredentialIds)
          ? payload.allowCredentialIds.map((x) => String(x))
          : [];
        const candidates = this.services.passkeys.matchingForRp(rpId, allowIds, ephemeral);
        if (this.pendingPasskeyPrompt) this.cancelPendingPasskey();

        return await new Promise((resolve, reject) => {
          this.pendingPasskeyResolvers.set(requestId, {
            resolve,
            reject,
            op: 'get',
            sender,
            sourceWebContentsId,
            callerOrigin: origin,
            crossOrigin,
            rpId,
            rpName: candidates[0]?.rpName || rpId,
            challengeB64: String(payload.challengeB64 ?? ''),
            ephemeral,
            sourcePopupId,
          });
          this.pendingPasskeyPrompt = {
            requestId,
            mode: 'get',
            rpId,
            rpName: candidates[0]?.rpName || rpId,
            origin,
            candidates,
          };
          this.pendingPasskeySourceWcId = sourceWebContentsId;
          this.setOverlayActive(true, true, 'modal');
          if (sourcePopupId && !this.win.isDestroyed()) {
            this.win.show();
            this.win.focus();
          }
          this.pushState();
        });
      }

      return this.wrapWebAuthnError(new Error('NotSupportedError: Unsupported passkey operation'));
    } catch (err) {
      return this.wrapWebAuthnError(err);
    }
  }
}
