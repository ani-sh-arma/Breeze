import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BaseWindow,
  BrowserWindow,
  Menu,
  Session,
  WebContentsView,
  app,
  clipboard,
  dialog,
  nativeTheme,
  session,
  shell,
} from 'electron';
import {
  BrowserStatePayload,
  FindState,
  InternalPage,
  PeekState,
  Prefs,
  Space,
  TabGroup,
  TabSnapshot,
  TabSplit,
} from '../shared/types';
import {
  editableAddress,
  internalPageTitle,
  internalPageUrl,
  isExternalAppScheme,
  parseInternalPage,
  prettyHost,
  resolveFileInput,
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
import { PrefsStore } from './prefs';
import { toggleReaderScript } from './reader';
import { ArchivedTab, SessionEntry, SessionStore } from './session';
import { Shield } from './shield';
import { FIRST_SPACE_ID, PERSONAL_PROFILE_ID, SpacesAndProfiles } from './spaces';
import { Store } from './store';
import { Vault } from './vault';

interface ManagedTab {
  snapshot: TabSnapshot;
  view: WebContentsView | null;
  spaceId: string;
  partition: string;
  historyIds: number[];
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
  spaces: SpacesAndProfiles;
  sessionStore: SessionStore;
  extensions: ExtensionsManager;
  downloads: DownloadsStore;
  histories: Map<string, HistoryStore>;
  bookmarks: Map<string, BookmarksStore>;
  getHistory(profileId: string): HistoryStore;
  getBookmarks(profileId: string): BookmarksStore;
  broadcastAll(): void;
}

export class SearchWindow {
  readonly id: number;
  readonly win: BaseWindow;
  readonly uiView: WebContentsView;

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
  overlayActive = false;
  hidingMode = false;
  sidePanelUrl: string | null = null;
  sidePanelWidth = 340;
  private sidePanelView: WebContentsView | null = null;

  find: FindState = { active: false, query: '', matchOrdinal: 0, totalMatches: 0 };
  peek: PeekState | null = null;
  private peekView: WebContentsView | null = null;
  private pipWin: BrowserWindow | null = null;

  private sleepTimer: NodeJS.Timeout | null = null;
  private autoCloseTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly services: SharedServices,
    opts?: { spaceId?: string; isPrimary?: boolean; width?: number; height?: number }
  ) {
    this.currentSpaceId = opts?.spaceId ?? FIRST_SPACE_ID;
    const isDark = this.isEffectiveDark();

    this.win = new BaseWindow({
      width: opts?.width ?? 1180,
      height: opts?.height ?? 780,
      minWidth: 640,
      minHeight: 420,
      frame: false,
      titleBarStyle: 'hidden',
      backgroundColor: isDark ? '#1c1c1c' : '#ffffff',
      show: !this.services.store.testing || process.argv.includes('--ozone-platform=headless'),
      title: 'Search',
    });
    this.id = this.win.id;

    this.uiView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'chrome.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        transparent: true,
      },
    });
    this.uiView.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.uiView);

    const rendererHtml = path.join(__dirname, '..', 'renderer', 'index.html');
    void this.uiView.webContents.loadFile(rendererHtml);

    this.uiView.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && this.handleAccelerator(input)) {
        event.preventDefault();
      }
    });

    this.win.on('resize', () => this.layoutViews());
    this.win.on('enter-full-screen', () => {
      this.layoutViews();
      this.pushState();
    });
    this.win.on('leave-full-screen', () => {
      this.layoutViews();
      this.pushState();
    });
    this.win.on('closed', () => {
      if (this.sleepTimer) clearInterval(this.sleepTimer);
      if (this.autoCloseTimer) clearInterval(this.autoCloseTimer);
      this.destroyAllViews();
    });

    if (opts?.isPrimary) {
      this.restoreSpaces();
    } else {
      this.ensureSpaceInitialized(this.currentSpaceId);
    }

    this.sleepTimer = setInterval(() => void this.sleepIdleTabs(), 60_000);
    this.sleepTimer.unref();
    this.autoCloseTimer = setInterval(() => this.closeExpiredTabs(), 60_000);
    this.autoCloseTimer.unref();

    this.layoutViews();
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

  private restoreSpaces(): void {
    const spaces = this.services.spaces.allSpaces();
    if (this.services.prefs.current.freshWindow) {
      this.services.sessionStore.startFresh(spaces.map((s) => s.id));
    }
    for (const space of spaces) {
      this.restoreSpace(space.id);
    }
    this.ensureSpaceInitialized(this.currentSpaceId);
    const active = this.activeTab;
    if (active && !active.snapshot.internalPage && active.snapshot.url !== 'about:blank') {
      void this.wakeTab(active);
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
      return {
        snapshot: {
          id,
          url: entry.url,
          title: entry.title || (internal ? internalPageTitle(internal.kind) : prettyHost(entry.url)),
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
          canGoBack: false,
          canGoForward: false,
          sleeping: Boolean(entry.url && entry.url !== 'about:blank' && !internal),
          keepAwake: this.isHostKeepAwake(entry.url),
          readerActive: false,
          duskActive: false,
          zoom: 1,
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
        historyIds: [],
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
    const shy = Boolean(opts.shy);
    const partition = this.services.store.partitionFor({
      shy,
      spaceId: opts.spaceId,
      profileId: space.profile,
      sharesSignIns: space.sharesSignIns,
      homeSpaceId: profile.home,
    });
    return {
      snapshot: {
        id: crypto.randomUUID(),
        url,
        title: opts.title ?? (internal ? internalPageTitle(internal.kind) : url === 'about:blank' ? 'New Tab' : prettyHost(url)),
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
        zoom: 1,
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
      historyIds: [],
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

  private configureSession(ses: Session, isShy: boolean): void {
    this.services.shield.attachSession(ses);
    this.services.downloads.attachSession(ses, isShy);
    if (!isShy) {
      void this.services.extensions.attachToSession(ses);
    }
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
    view.setBorderRadius(this.services.prefs.current.cardEdge && this.services.prefs.current.sidebar ? 10 : 0);

    const wc = view.webContents;
    wc.setAudioMuted(tab.snapshot.muted);
    wc.setZoomFactor(tab.snapshot.zoom);

    wc.on('did-start-loading', () => {
      tab.snapshot.loading = true;
      tab.snapshot.progress = 0.2;
      tab.snapshot.readerActive = false;
      this.pushState();
    });

    wc.on('did-stop-loading', () => {
      tab.snapshot.loading = false;
      tab.snapshot.progress = 1;
      tab.snapshot.canGoBack = wc.navigationHistory.canGoBack();
      tab.snapshot.canGoForward = wc.navigationHistory.canGoForward();
      if (tab.snapshot.scrollY > 0) {
        void wc.executeJavaScript(`window.scrollTo(0, ${Math.floor(tab.snapshot.scrollY)})`).catch(() => {});
      }
      this.pushState();
    });

    wc.on('did-navigate', (_e, navUrl) => {
      this.onTabNavigated(tab, navUrl);
    });

    wc.on('did-navigate-in-page', (_e, navUrl) => {
      this.onTabNavigated(tab, navUrl);
    });

    wc.on('page-title-updated', (_e, title) => {
      tab.snapshot.title = title || prettyHost(tab.snapshot.url);
      if (!tab.snapshot.shy && !tab.snapshot.bench) {
        this.services.getHistory(this.currentProfileId).record(tab.snapshot.url, tab.snapshot.title);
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
      void this.services.shield.applyToPage(wc, currentUrl);
      void this.services.curtain.applyToPage(wc, currentUrl);
      void this.services.dusk.applyToPage(wc, currentUrl, this.isEffectiveDark()).then((active) => {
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

    wc.setWindowOpenHandler((details) => {
      if (details.disposition === 'foreground-tab' || details.disposition === 'background-tab') {
        this.openUrl(details.url, { foreground: details.disposition === 'foreground-tab', shy: tab.snapshot.shy });
        return { action: 'deny' };
      }
      if (details.disposition === 'new-window') {
        this.openUrl(details.url, { foreground: true, shy: tab.snapshot.shy });
        return { action: 'deny' };
      }
      tab.snapshot.blockedPopups = [...tab.snapshot.blockedPopups.slice(-4), details.url];
      this.pushState();
      return { action: 'deny' };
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
          // Let page consume Backspace in inputs; otherwise navigate back via quick check
          void wc
            .executeJavaScript(
              `(() => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable); })()`
            )
            .then((inField) => {
              if (!inField && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
            })
            .catch(() => {});
        }
      }
    });

    this.win.contentView.addChildView(view);
    if (tab.snapshot.url && tab.snapshot.url !== 'about:blank') {
      void this.loadUrlIntoWebContents(wc, tab.snapshot.url);
    }
    this.layoutViews();
    return view;
  }

  private async loadUrlIntoWebContents(wc: Electron.WebContents, rawUrl: string): Promise<void> {
    let target = rawUrl;
    if (this.services.prefs.current.httpsFirst && target.startsWith('http://')) {
      try {
        const u = new URL(target);
        const h = u.hostname.toLowerCase();
        const isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local');
        if (!isLocal) {
          const upgraded = `https://${target.slice('http://'.length)}`;
          try {
            await wc.loadURL(upgraded);
            return;
          } catch {
            // Fall back to plain HTTP if HTTPS fails
          }
        }
      } catch {
        // ignore
      }
    }
    await wc.loadURL(target).catch(() => {});
  }

  private onTabNavigated(tab: ManagedTab, navUrl: string): void {
    tab.snapshot.url = navUrl;
    tab.snapshot.security = securityKind(navUrl);
    tab.snapshot.keepAwake = this.isHostKeepAwake(navUrl);
    tab.snapshot.canGoBack = tab.view?.webContents.navigationHistory.canGoBack() ?? false;
    tab.snapshot.canGoForward = tab.view?.webContents.navigationHistory.canGoForward() ?? false;
    tab.snapshot.blockedPopups = [];
    if (!tab.snapshot.shy && !tab.snapshot.bench) {
      this.services.getHistory(this.currentProfileId).record(navUrl, tab.snapshot.title);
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
          click: () => this.openUrl(params.linkURL, { foreground: false, shy: tab.snapshot.shy }),
        },
        {
          label: 'Open Link in Private Tab',
          click: () => this.openUrl(params.linkURL, { foreground: true, shy: true }),
        },
        {
          label: 'Open Link in Split View',
          click: () => {
            const newTab = this.openUrl(params.linkURL, { foreground: false, shy: tab.snapshot.shy });
            this.splitTabs(tab.snapshot.id, newTab.snapshot.id);
          },
        },
        {
          label: 'Peek Link',
          click: () => this.openPeek(params.linkURL),
        },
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
      { label: 'Back', enabled: tab.snapshot.canGoBack, click: () => tab.view?.webContents.navigationHistory.goBack() },
      { label: 'Forward', enabled: tab.snapshot.canGoForward, click: () => tab.view?.webContents.navigationHistory.goForward() },
      { label: 'Reload', click: () => tab.view?.webContents.reload() },
      { type: 'separator' },
      { label: 'Hide Element…', click: () => this.startHideElementPicker() },
      { label: 'Reading Mode', click: () => void this.toggleReaderMode() },
      { label: 'Float Video', click: () => void this.togglePiP() },
      { type: 'separator' },
      {
        label: 'Inspect Element',
        click: () => tab.view?.webContents.inspectElement(params.x, params.y),
      }
    );
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }

  openUrl(
    rawUrl: string,
    opts?: { foreground?: boolean; shy?: boolean; bench?: boolean; inActiveTab?: boolean; spaceId?: string }
  ): ManagedTab {
    const targetSpace = opts?.spaceId ?? this.currentSpaceId;
    this.ensureSpaceInitialized(targetSpace);
    const list = this.tabsBySpace.get(targetSpace)!;

    const internal = parseInternalPage(rawUrl);
    if (internal) {
      // Reuse existing internal tab of same kind in this window/space
      const existing = list.find((t) => t.snapshot.internalPage?.kind === internal.kind);
      if (existing) {
        existing.snapshot.internalPage = internal;
        existing.snapshot.url = internalPageUrl(internal);
        this.selectTab(existing.snapshot.id);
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
      tab.snapshot.url = rawUrl;
      tab.snapshot.internalPage = internal;
      tab.snapshot.title = internal ? internalPageTitle(internal.kind) : rawUrl === 'about:blank' ? 'New Tab' : prettyHost(rawUrl);
      tab.snapshot.security = securityKind(rawUrl);
      tab.snapshot.scrollY = 0;
      tab.snapshot.readerActive = false;
      if ((internal || rawUrl === 'about:blank') && tab.view) {
        this.destroyTabView(tab);
      } else if (!internal && rawUrl !== 'about:blank' && wasExistingWebView && tab.view) {
        tab.snapshot.loading = true;
        tab.snapshot.progress = 0.2;
        void this.loadUrlIntoWebContents(tab.view.webContents, rawUrl);
      }
    } else {
      tab = this.makeManagedTab({
        spaceId: targetSpace,
        url: rawUrl,
        shy: opts?.shy,
        bench: opts?.bench,
      });
      const place = this.services.prefs.current.newTabPlace;
      if (place === 'top') {
        const firstNonPin = list.findIndex((t) => !t.snapshot.pin);
        list.splice(firstNonPin >= 0 ? firstNonPin : list.length, 0, tab);
      } else if (place === 'end' || opts?.bench) {
        list.push(tab);
      } else {
        const activeIdx = list.findIndex((t) => t.snapshot.id === this.activeTabId);
        list.splice(activeIdx >= 0 ? activeIdx + 1 : list.length, 0, tab);
      }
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

  newTab(opts?: { shy?: boolean; openOmnibox?: boolean }): ManagedTab {
    const tab = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank', shy: opts?.shy });
    const list = this.tabs;
    const activeIdx = list.findIndex((t) => t.snapshot.id === this.activeTabId);
    list.splice(activeIdx >= 0 ? activeIdx + 1 : list.length, 0, tab);
    this.selectTab(tab.snapshot.id);
    if (opts?.openOmnibox !== false) {
      this.omniboxOpen = false;
      this.omniboxOverPage = false;
      this.setOverlayActive(false);
      this.uiView.webContents.focus();
    }
    this.persistSession(this.currentSpaceId);
    this.pushState();
    return tab;
  }

  selectTab(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab) return;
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
      this.uiView.webContents.focus();
    } else if (tab.view) {
      tab.view.webContents.focus();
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

    // Remove from any split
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

    this.destroyTabView(tab);
    this.tabs.splice(idx, 1);
    this.mruIds = this.mruIds.filter((x) => x !== id);

    if (this.tabs.length === 0) {
      if (this.services.prefs.current.keepWindowOnLastClose) {
        const blank = this.makeManagedTab({ spaceId: this.currentSpaceId, url: 'about:blank' });
        this.tabs.push(blank);
        this.activeTabId = blank.snapshot.id;
      } else {
        this.persistSession(this.currentSpaceId);
        this.win.close();
        return;
      }
    } else if (this.activeTabId === id) {
      const prev =
        this.services.prefs.current.switchToPreviousOnClose && this.previousTabId
          ? this.tabs.find((t) => t.snapshot.id === this.previousTabId)
          : null;
      const next = prev ?? this.tabs[Math.min(idx, this.tabs.length - 1)];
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
    this.openUrl(rec.entry.url, { foreground: true });
  }

  duplicateActiveTab(): void {
    const tab = this.activeTab;
    if (!tab) return;
    this.openUrl(tab.snapshot.url, { foreground: true, shy: tab.snapshot.shy });
  }

  togglePin(id: string): void {
    const tab = this.tabs.find((t) => t.snapshot.id === id);
    if (!tab || tab.snapshot.shy || tab.snapshot.bench) return;
    if (tab.snapshot.pin) {
      tab.snapshot.pin = null;
      tab.snapshot.home = null;
    } else {
      const letter = (tab.snapshot.title || prettyHost(tab.snapshot.url) || 'S').charAt(0).toUpperCase();
      tab.snapshot.pin = letter;
      tab.snapshot.home = tab.snapshot.url;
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
    this.omniboxOpen = true;
    this.omniboxOverPage = false;
    this.setOverlayActive(true);
    this.pushState();
  }

  setSplitSizes(splitId: string, sizes: number[]): void {
    const split = this.splits.find((s) => s.id === splitId);
    if (!split || sizes.length !== split.tabs.length) return;
    const sum = sizes.reduce((a, b) => a + b, 0);
    if (sum <= 0) return;
    split.sizes = sizes.map((x) => Math.max(0.15, x / sum));
    this.layoutViews();
    this.persistSession(this.currentSpaceId);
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
    this.ensureSpaceInitialized(spaceId);
    this.currentSpaceId = spaceId;
    const active = this.activeTab;
    if (active && !active.snapshot.internalPage && active.snapshot.url !== 'about:blank') {
      void this.wakeTab(active);
    }
    this.layoutViews();
    this.pushState();
  }

  submitAddress(input: string): { ok: boolean; error?: string } {
    const trimmed = input.trim();
    if (!trimmed) {
      this.uiView.webContents.send('browser:refusal');
      return { ok: false, error: 'empty' };
    }

    const fileUrl = resolveFileInput(trimmed);
    if (fileUrl) {
      this.openUrl(fileUrl, { foreground: true, inActiveTab: true });
      return { ok: true };
    }

    const extUrl = isExternalAppScheme(trimmed);
    if (extUrl) {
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

    if (this.services.prefs.current.searchOnType) {
      const searchUrl = buildSearchUrl(
        trimmed,
        this.services.prefs.current.engine,
        this.services.prefs.current.customEngine
      );
      if (searchUrl) {
        this.openUrl(searchUrl, { foreground: true, inActiveTab: true });
        return { ok: true };
      }
    }

    this.uiView.webContents.send('browser:refusal');
    return { ok: false, error: 'not-a-url' };
  }

  async toggleReaderMode(): Promise<void> {
    const tab = this.activeTab;
    if (!tab?.view) return;
    const active = await tab.view.webContents
      .executeJavaScript(toggleReaderScript(this.services.prefs.current.look))
      .catch(() => false);
    tab.snapshot.readerActive = Boolean(active);
    this.pushState();
  }

  startHideElementPicker(): void {
    const tab = this.activeTab;
    if (!tab?.view) return;
    this.hidingMode = true;
    void tab.view.webContents.executeJavaScript(Curtain.startPickerScript()).catch(() => {});
    this.pushState();
  }

  stopHideElementPicker(): void {
    this.hidingMode = false;
    const tab = this.activeTab;
    if (tab?.view) {
      void tab.view.webContents.executeJavaScript(Curtain.stopPickerScript()).catch(() => {});
    }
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
        this.isEffectiveDark()
      );
    }
    this.pushState();
  }

  openPeek(url: string): void {
    this.closePeek();
    const ses = session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
    this.configureSession(ses, this.activeTab?.snapshot.shy ?? false);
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
    this.win.contentView.addChildView(this.peekView);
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
    void this.peekView.webContents.loadURL(url).catch(() => {});
    this.layoutViews();
    this.pushState();
  }

  closePeek(): void {
    if (this.peekView) {
      this.win.contentView.removeChildView(this.peekView);
      this.peekView.webContents.close();
      this.peekView = null;
    }
    this.peek = null;
    this.pushState();
  }

  openSidePanel(url: string | null): void {
    if (this.sidePanelView) {
      this.win.contentView.removeChildView(this.sidePanelView);
      this.sidePanelView.webContents.close();
      this.sidePanelView = null;
    }
    this.sidePanelUrl = url;
    if (url) {
      const ses = session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`);
      this.configureSession(ses, false);
      this.sidePanelView = new WebContentsView({
        webPreferences: {
          session: ses,
          preload: path.join(__dirname, '..', 'preload', 'page.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.win.contentView.addChildView(this.sidePanelView);
      void this.sidePanelView.webContents.loadURL(url).catch(() => {});
    }
    this.layoutViews();
    this.pushState();
  }

  setOverlayActive(active: boolean): void {
    this.overlayActive = active;
    if (active) {
      // Bring UI WebContentsView on top so omnibox/menus/popovers capture pointer & focus cleanly
      this.win.contentView.addChildView(this.uiView);
      this.uiView.webContents.focus();
    } else {
      this.layoutViews();
      if (this.activeTab?.view && !this.activeTab.snapshot.internalPage && this.activeTab.snapshot.url !== 'about:blank') {
        this.activeTab.view.webContents.focus();
      }
    }
  }

  findInPage(query: string, forward = true): void {
    const tab = this.activeTab;
    this.find = { ...this.find, active: true, query };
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
    this.pushState();
  }

  async capturePagePng(tabId?: string, wholeWindow = false): Promise<Buffer | null> {
    if (wholeWindow) {
      const img = await this.uiView.webContents.capturePage();
      return img.toPNG();
    }
    const tab = tabId ? this.tabs.find((t) => t.snapshot.id === tabId) : this.activeTab;
    if (tab?.view) {
      const wasVisible = tab.view.getVisible();
      if (!wasVisible) {
        const [w, h] = this.win.getContentSize();
        tab.view.setBounds({ x: 0, y: 0, width: w, height: h });
        tab.view.setVisible(true);
        this.win.contentView.addChildView(tab.view, 0);
        await new Promise((r) => setTimeout(r, 120));
      }
      const img = await tab.view.webContents.capturePage();
      if (!wasVisible) {
        this.layoutViews();
      }
      return img.toPNG();
    }
    const img = await this.uiView.webContents.capturePage();
    return img.toPNG();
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
    const cutoff = Date.now() - 30 * 60 * 1000;
    const visibleIds = new Set(this.visibleTabIds());
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (!tab.view) continue;
        if (visibleIds.has(tab.snapshot.id)) continue;
        if (tab.snapshot.keepAwake || tab.snapshot.audible || tab.snapshot.bench) continue;
        if (tab.snapshot.lastActiveAt < cutoff) {
          await this.captureThumbnail(tab);
          this.destroyTabView(tab);
          tab.snapshot.sleeping = true;
        }
      }
    }
    this.pushState();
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

  layoutViews(): void {
    const [winW, winH] = this.win.getContentSize();
    this.uiView.setBounds({ x: 0, y: 0, width: winW, height: winH });

    const prefs = this.services.prefs.current;
    const isFull = this.win.isFullScreen();
    const sidebarActive = prefs.sidebar && !prefs.folded;
    const colWidth = sidebarActive ? (prefs.iconColumn ? 54 : prefs.columnWidth) : 0;
    const stripHeight = !prefs.sidebar && !prefs.folded ? (prefs.compactStrip ? 36 : 52) : 0;
    const showBookmarksBar =
      prefs.bookmarksBar && (!prefs.bookmarksBarNewTabOnly || this.activeTab?.snapshot.url === 'about:blank');
    const bookmarksHeight = showBookmarksBar ? 30 : 0;
    const gap = prefs.sidebar && prefs.cardEdge && !isFull ? 8 : 0;
    const borderOffset = gap > 0 ? 1 : 0;
    const sidePanelSpace = this.sidePanelUrl ? this.sidePanelWidth + gap : 0;

    const stageX = (prefs.sidePosition === 'left' ? colWidth : 0) + gap + borderOffset;
    const stageY = stripHeight + bookmarksHeight + gap + borderOffset;
    const stageW = Math.max(100, winW - colWidth - (gap + borderOffset) * 2 - sidePanelSpace);
    const stageH = Math.max(100, winH - stageY - gap - borderOffset);

    const visibleIds = new Set(this.visibleTabIds());

    // Hide all non-visible tab views
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) {
        if (!tab.view) continue;
        if (!visibleIds.has(tab.snapshot.id)) {
          tab.view.setVisible(false);
        }
      }
    }

    const active = this.activeTabId;
    const split = prefs.splitView && active ? this.splits.find((s) => s.tabs.includes(active)) : undefined;
    const panes = split
      ? split.tabs.map((id) => this.tabs.find((t) => t.snapshot.id === id)).filter((x): x is ManagedTab => Boolean(x))
      : this.activeTab
        ? [this.activeTab]
        : [];

    const radius = prefs.sidebar && prefs.cardEdge && !isFull ? 10 : 0;

    let cursorX = stageX;
    panes.forEach((tab, idx) => {
      if (!tab.view || tab.snapshot.internalPage || tab.snapshot.url === 'about:blank') {
        if (tab.view) tab.view.setVisible(false);
        return;
      }
      const fraction = split ? (split.sizes[idx] ?? 1 / panes.length) : 1;
      const paneGap = panes.length > 1 && idx < panes.length - 1 ? 6 : 0;
      const paneW = Math.max(80, Math.round(stageW * fraction) - paneGap);
      tab.view.setVisible(true);
      tab.view.setBorderRadius(radius);
      tab.view.setBounds({ x: cursorX, y: stageY, width: paneW, height: stageH });
      if (!this.overlayActive) {
        this.win.contentView.addChildView(tab.view);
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
      if (!this.overlayActive) this.win.contentView.addChildView(this.sidePanelView);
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
      this.win.contentView.addChildView(this.peekView);
    }

    if (this.overlayActive) {
      this.win.contentView.addChildView(this.uiView);
    }
  }

  private handleAccelerator(input: Electron.Input): boolean {
    const ctrl = input.control && !input.meta;
    const alt = input.alt;
    const shift = input.shift;
    const key = input.key.toLowerCase();

    if (key === 'escape') {
      if (this.peek) { this.closePeek(); return true; }
      if (this.hidingMode) { this.stopHideElementPicker(); return true; }
      if (this.omniboxOpen) { this.omniboxOpen = false; this.setOverlayActive(false); this.pushState(); return true; }
      if (this.find.active) { this.closeFind(); return true; }
      return false;
    }

    if (key === 'f12' || (ctrl && shift && key === 'i')) {
      this.activeTab?.view?.webContents.toggleDevTools();
      return true;
    }

    if (ctrl && !alt && !shift) {
      if (key === 'l') {
        const isBlank = !this.activeTab || this.activeTab.snapshot.url === 'about:blank';
        this.omniboxOpen = !isBlank;
        this.omniboxOverPage = !isBlank;
        this.setOverlayActive(!isBlank);
        this.uiView.webContents.focus();
        this.pushState();
        return true;
      }
      if (key === 't') { this.newTab(); return true; }
      if (key === 'w') { if (this.activeTabId) this.closeTab(this.activeTabId); return true; }
      if (key === 'r') { this.activeTab?.view?.webContents.reload(); return true; }
      if (key === 'd') { this.duplicateActiveTab(); return true; }
      if (key === 'f') { this.findInPage(this.find.query); this.setOverlayActive(true); return true; }
      if (key === 'h') { this.openUrl('search://history', { foreground: true }); return true; }
      if (key === ',') { this.openUrl('search://settings', { foreground: true }); return true; }
      if (key === 's') {
        const cur = this.services.prefs.current.folded;
        this.services.prefs.update({ folded: !cur });
        this.layoutViews();
        this.pushState();
        return true;
      }
      if (key === 'k') {
        this.omniboxOpen = true;
        this.omniboxOverPage = true;
        this.setOverlayActive(true);
        this.pushState();
        return true;
      }
      if (key === 'tab') {
        this.setOverlayActive(true);
        this.uiView.webContents.send('browser:tabSwitcher', true);
        return true;
      }
      if (key === '[' || key === 'arrowleft') {
        this.activeTab?.view?.webContents.navigationHistory.goBack();
        return true;
      }
      if (key === ']' || key === 'arrowright') {
        this.activeTab?.view?.webContents.navigationHistory.goForward();
        return true;
      }
      if (/^[1-9]$/.test(key)) {
        const n = Number(key);
        const target = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1];
        if (target) this.selectTab(target.snapshot.id);
        return true;
      }
    }

    if (ctrl && shift && !alt) {
      if (key === 'n') { this.newTab({ shy: true }); return true; }
      if (key === 't') { this.reopenClosedTab(); return true; }
      if (key === 's') {
        const cur = this.services.prefs.current.sidebar;
        this.services.prefs.update({ sidebar: !cur });
        this.layoutViews();
        this.pushState();
        return true;
      }
      if (key === 'r') { void this.toggleReaderMode(); return true; }
      if (key === 'h') { this.startHideElementPicker(); return true; }
      if (key === 'u') { this.setOverlayActive(true); this.uiView.webContents.send('browser:unveil'); return true; }
      if (key === 'p') { void this.togglePiP(); return true; }
      if (key === 'd') { void this.toggleDuskSite(); return true; }
      if (key === 'j') { this.openUrl('search://downloads', { foreground: true }); return true; }
      if (key === 'o') { this.openUrl('search://bookmarks', { foreground: true }); return true; }
      if (key === 'b') {
        const tab = this.activeTab;
        if (tab && tab.snapshot.url !== 'about:blank' && !tab.snapshot.internalPage) {
          const bm = this.services.getBookmarks(this.currentProfileId);
          if (bm.contains(tab.snapshot.url)) bm.removeByUrl(tab.snapshot.url);
          else bm.addSite(tab.snapshot.title, tab.snapshot.url);
          this.pushState();
        }
        return true;
      }
      if (key === 'c') {
        if (this.activeTab) clipboard.writeText(this.activeTab.snapshot.url);
        return true;
      }
      if (key === 'v') {
        const text = clipboard.readText();
        if (text) this.submitAddress(text);
        return true;
      }
      if (key === 'm') {
        if (this.activeTabId) this.toggleMute(this.activeTabId);
        return true;
      }
    }

    if (ctrl && alt && !shift) {
      if (key === 'n') { this.splitCurrentPage(); return true; }
      if (key === 'l') { this.openUrl('search://passwords', { foreground: true }); return true; }
      if (key === 'r') { this.activeTab?.view?.webContents.reloadIgnoringCache(); return true; }
      if (/^[1-9]$/.test(key)) {
        const spaces = this.services.spaces.allSpaces(this.currentProfileId);
        const space = spaces[Number(key) - 1];
        if (space) this.switchSpace(space.id);
        return true;
      }
    }

    return false;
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
    };
  }

  persistSession(spaceId: string): void {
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

  private destroyTabView(tab: ManagedTab): void {
    if (!tab.view) return;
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
  }

  private destroyAllViews(): void {
    for (const list of this.tabsBySpace.values()) {
      for (const tab of list) this.destroyTabView(tab);
    }
    this.closePeek();
    this.openSidePanel(null);
    this.pipWin?.close();
  }

  buildState(): BrowserStatePayload {
    const profileId = this.currentProfileId;
    return {
      windowId: this.id,
      isFullscreen: this.win.isFullScreen(),
      effectiveDark: this.isEffectiveDark(),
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
      duskSites: this.services.dusk.snapshotSites(),
      vaultLogins: this.services.vault.all(),
      omniboxOpen: this.omniboxOpen,
      omniboxOverPage: this.omniboxOverPage,
      find: this.find,
      peek: this.peek,
      sidePanelUrl: this.sidePanelUrl,
      sidePanelWidth: this.sidePanelWidth,
      hidingMode: this.hidingMode,
      canReopenCount: this.closedTabs.length,
      archivedTabs: this.services.sessionStore.readArchived(),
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
    if (this.win.isDestroyed() || this.uiView.webContents.isDestroyed()) return;
    this.uiView.webContents.send('browser:state', this.buildState());
  }

  get editableActiveAddress(): string {
    return this.activeTab ? editableAddress(this.activeTab.snapshot.url) : '';
  }

  async performAction(name: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    switch (name) {
      case 'window:minimize': this.win.minimize(); return true;
      case 'window:maximize':
        if (this.win.isMaximized()) this.win.unmaximize();
        else this.win.maximize();
        return true;
      case 'window:close': this.win.close(); return true;
      case 'window:moveBy': {
        const [x, y] = this.win.getPosition();
        this.win.setPosition(x + Math.round(Number(payload.dx ?? 0)), y + Math.round(Number(payload.dy ?? 0)));
        return true;
      }
      case 'window:new': return null; // handled by top-level controller

      case 'tab:contextMenu': {
        const id = String(payload.id ?? '');
        const tab = this.tabs.find((t) => t.snapshot.id === id);
        if (!tab) return false;
        const spaces = this.services.spaces.allSpaces(this.currentProfileId);
        const menuItems: Electron.MenuItemConstructorOptions[] = [
          { label: tab.snapshot.pin ? 'Unpin Tab' : 'Pin Tab', click: () => void this.performAction('tab:pin', { id }) },
          { label: 'Duplicate Tab', click: () => this.openUrl(tab.snapshot.url, { foreground: true, shy: tab.snapshot.shy }) },
          {
            label: tab.snapshot.muted ? 'Unmute Tab' : 'Mute Tab',
            click: () => void this.performAction('tab:mute', { id }),
          },
          {
            label: 'Split with Active Tab',
            enabled: Boolean(this.activeTabId && this.activeTabId !== id),
            click: () => {
              if (this.activeTabId) this.splitTabs(this.activeTabId, id);
            },
          },
        ];
        if (spaces.length > 1) {
          menuItems.push({
            label: 'Move to Space',
            submenu: spaces
              .filter((s) => s.id !== this.currentSpaceId)
              .map((s) => ({
                label: s.name,
                click: () => {
                  const idx = this.tabs.findIndex((t) => t.snapshot.id === id);
                  if (idx < 0) return;
                  const [moved] = this.tabs.splice(idx, 1);
                  moved.spaceId = s.id;
                  this.ensureSpaceInitialized(s.id);
                  this.tabsBySpace.get(s.id)!.push(moved);
                  if (this.tabs.length === 0) this.ensureSpaceInitialized(this.currentSpaceId);
                  else if (this.activeTabId === id) this.selectTab(this.tabs[0].snapshot.id);
                  this.persistSession(this.currentSpaceId);
                  this.persistSession(s.id);
                  this.layoutViews();
                  this.pushState();
                },
              })),
          });
        }
        menuItems.push({ type: 'separator' }, { label: 'Close Tab', click: () => this.closeTab(id) });
        Menu.buildFromTemplate(menuItems).popup({ window: this.win });
        return true;
      }

      case 'tab:new': return this.newTab({ shy: Boolean(payload.shy) }).snapshot.id;
      case 'tab:select': this.selectTab(String(payload.id)); return true;
      case 'tab:close': this.closeTab(String(payload.id)); return true;
      case 'tab:reopen': this.reopenClosedTab(); return true;
      case 'tab:pin': this.togglePin(String(payload.id)); return true;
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
      case 'tab:back': this.activeTab?.view?.webContents.navigationHistory.goBack(); return true;
      case 'tab:forward': this.activeTab?.view?.webContents.navigationHistory.goForward(); return true;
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
        if (tab) {
          try {
            const host = withoutWww(new URL(tab.snapshot.url).hostname);
            const cur = new Set(this.services.prefs.current.keepAwakeHosts);
            if (cur.has(host)) cur.delete(host);
            else cur.add(host);
            this.services.prefs.update({ keepAwakeHosts: Array.from(cur) });
            tab.snapshot.keepAwake = cur.has(host);
            this.pushState();
          } catch {
            // ignore
          }
        }
        return true;
      }
      case 'tab:openUrl':
        return this.openUrl(String(payload.url), {
          foreground: payload.foreground !== false,
          shy: Boolean(payload.shy),
          inActiveTab: Boolean(payload.inActiveTab),
        }).snapshot.id;

      case 'omnibox:open':
        this.omniboxOpen = true;
        this.omniboxOverPage = Boolean(payload.overPage);
        this.setOverlayActive(true);
        this.pushState();
        return true;
      case 'omnibox:close':
        this.omniboxOpen = false;
        this.setOverlayActive(false);
        this.pushState();
        return true;
      case 'omnibox:submit':
        return this.submitAddress(String(payload.text ?? ''));

      case 'command:run': {
        const id = String(payload.id ?? '');
        this.omniboxOpen = false;
        this.setOverlayActive(false);
        if (id === 'app.settings') this.openUrl('search://settings', { foreground: true });
        else if (id === 'file.newTab') this.newTab();
        else if (id === 'file.newPrivateTab') this.newTab({ shy: true });
        else if (id === 'bookmarks.show') this.openUrl('search://bookmarks', { foreground: true });
        else if (id === 'history.show') this.openUrl('search://history', { foreground: true });
        else if (id === 'history.downloads') this.openUrl('search://downloads', { foreground: true });
        else if (id === 'app.passwords') this.openUrl('search://passwords', { foreground: true });
        else if (id === 'file.import') this.openUrl('search://import', { foreground: true });
        else if (id === 'app.notes') this.openUrl('search://release-notes', { foreground: true });
        else if (id === 'view.sidebar') {
          this.services.prefs.update({ sidebar: !this.services.prefs.current.sidebar });
          this.layoutViews();
        } else if (id === 'view.fold') {
          this.services.prefs.update({ folded: !this.services.prefs.current.folded });
          this.layoutViews();
        } else if (id === 'view.reader') await this.toggleReaderMode();
        else if (id === 'view.hide') this.startHideElementPicker();
        else if (id === 'view.unveil') { this.setOverlayActive(true); this.uiView.webContents.send('browser:unveil'); }
        else if (id === 'view.float') await this.togglePiP();
        else if (id === 'view.dusk') await this.toggleDuskSite();
        else if (id === 'view.devtools') this.activeTab?.view?.webContents.toggleDevTools();
        else if (id === 'tabs.split') this.splitCurrentPage();
        this.pushState();
        return true;
      }

      case 'prefs:update': {
        const patch = payload as Partial<Prefs>;
        this.services.prefs.update(patch);
        if (patch.look) {
          nativeTheme.themeSource = patch.look;
        }
        if (patch.shieldEnabled !== undefined) {
          this.services.shield.enabled = patch.shieldEnabled;
        }
        if (patch.duskEnabled !== undefined) {
          this.services.dusk.enabled = patch.duskEnabled;
        }
        this.layoutViews();
        this.services.broadcastAll();
        return true;
      }

      case 'space:switch':
        this.switchSpace(String(payload.id));
        return true;
      case 'space:create': {
        const space = this.services.spaces.createSpace({
          name: String(payload.name ?? 'Space'),
          colour: Number(payload.colour ?? 1),
          icon: String(payload.icon ?? 'briefcase'),
          sharesSignIns: Boolean(payload.sharesSignIns),
          profileId: payload.profileId ? String(payload.profileId) : this.currentProfileId,
        });
        this.ensureSpaceInitialized(space.id);
        this.switchSpace(space.id);
        return space;
      }
      case 'space:delete': {
        const targetId = String(payload.id);
        if (this.services.spaces.deleteSpace(targetId)) {
          this.tabsBySpace.delete(targetId);
          if (this.currentSpaceId === targetId) this.switchSpace(FIRST_SPACE_ID);
          else this.services.broadcastAll();
          return true;
        }
        return false;
      }

      case 'profile:create': {
        const p = this.services.spaces.createProfile(String(payload.name ?? 'Work'));
        this.ensureSpaceInitialized(p.home);
        this.services.broadcastAll();
        return p;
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

      case 'split:create':
        this.splitTabs(String(payload.leftId), String(payload.rightId));
        return true;
      case 'split:resize':
        this.setSplitSizes(String(payload.id), (payload.sizes as number[]) ?? []);
        return true;
      case 'split:separate':
        this.separateSplit();
        return true;

      case 'bookmark:toggleActive': {
        const tab = this.activeTab;
        if (tab && tab.snapshot.url !== 'about:blank' && !tab.snapshot.internalPage) {
          const bm = this.services.getBookmarks(this.currentProfileId);
          if (bm.contains(tab.snapshot.url)) bm.removeByUrl(tab.snapshot.url);
          else bm.addSite(tab.snapshot.title, tab.snapshot.url);
          this.pushState();
        }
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

      case 'download:pause': this.services.downloads.pause(String(payload.id)); return true;
      case 'download:resume': this.services.downloads.resume(String(payload.id)); return true;
      case 'download:cancel': this.services.downloads.cancel(String(payload.id)); return true;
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

      case 'vault:save':
        this.services.vault.save(
          String(payload.host),
          String(payload.user ?? ''),
          String(payload.password ?? ''),
          Boolean(payload.clear)
        );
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
        this.pushState();
        return count;
      }

      case 'ext:installStore': {
        const ext = await this.services.extensions.installFromStore(String(payload.input));
        await this.services.extensions.attachToSession(session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`));
        this.pushState();
        return ext;
      }
      case 'ext:installUnpacked': {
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
        await this.services.extensions.attachToSession(session.fromPartition(this.activeTab?.partition ?? `persist:profile-${this.currentProfileId}`));
        this.pushState();
        return ext;
      }
      case 'ext:toggle': {
        const activeSessions = [session.defaultSession];
        await this.services.extensions.setEnabled(String(payload.id), Boolean(payload.enabled), activeSessions);
        this.pushState();
        return true;
      }
      case 'ext:pin':
        this.services.extensions.setPinned(String(payload.id), Boolean(payload.pinned));
        this.pushState();
        return true;
      case 'ext:remove':
        await this.services.extensions.remove(String(payload.id), [session.defaultSession]);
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
          try {
            const u = new URL(this.activeTab.snapshot.url);
            for (const k of Array.from(u.searchParams.keys())) {
              if (/^(utm_|fbclid|gclid|mc_|igshid|_hs|ref$)/i.test(k)) u.searchParams.delete(k);
            }
            clipboard.writeText(u.toString());
          } catch {
            clipboard.writeText(this.activeTab.snapshot.url);
          }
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

      default:
        return null;
    }
  }
}
