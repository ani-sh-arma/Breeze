import fs from 'node:fs';
import path from 'node:path';
import { Menu, app, ipcMain, nativeTheme, safeStorage } from 'electron';
import { SHORTCUT_COMMANDS } from '../shared/shortcuts';
import { UI_THEMES } from '../shared/themes';
import { isAllowedWebNavigationUrl, resolveCliTargetUrl } from './address';
import { BenchHandler, BenchServer } from './bench';
import { BookmarksStore } from './bookmarks';
import { SearchWindow, SharedServices } from './browser-window';
import { Curtain } from './curtain';
import { DownloadsStore } from './downloads';
import { Dusk } from './dusk';
import { ExtensionsManager } from './extensions';
import { HistoryStore } from './history';
import { logger } from './logger';
import { PasskeyVault } from './passkeys';
import { perfTracker } from './perf';
import { PermissionsManager } from './permissions';
import { PrefsStore } from './prefs';
import { SessionStore } from './session';
import { Shield, cleanUserAgent } from './shield';
import { PERSONAL_PROFILE_ID, SpacesAndProfiles } from './spaces';
import { Store } from './store';
import { buildSuggestions } from './suggestions';
import { Vault } from './vault';

app.setName('Breeze');
if (process.platform === 'linux') {
  const appAny = app as unknown as { setDesktopName?: (name: string) => void };
  appAny.setDesktopName?.('breeze-browser.desktop');
  app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform,WebAuthenticationPermitEnterpriseAttestation');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  if (
    process.env.BREEZE_NO_SANDBOX === '1' ||
    process.env.SEARCH_NO_SANDBOX === '1' ||
    process.argv.includes('--no-sandbox')
  ) {
    app.commandLine.appendSwitch('no-sandbox');
  }
}

logger.installProcessHandlers(app);

const store = new Store();
const prefs = new PrefsStore(store);
if (!prefs.current.smoothWheel) {
  app.commandLine.appendSwitch('disable-smooth-scrolling');
}
const shield = new Shield(store);
shield.enabled = prefs.current.shieldEnabled;
shield.stripClickIds = prefs.current.stripClickIds;
shield.sendGpc = prefs.current.sendGpc;
shield.keepsSignIns = prefs.current.keepsSignIns;
const curtain = new Curtain(store);
const dusk = new Dusk(store);
dusk.enabled = prefs.current.duskEnabled;
const vault = new Vault(store, safeStorage);
const passkeys = new PasskeyVault(store, safeStorage);
const permissions = new PermissionsManager(store);
const spaces = new SpacesAndProfiles(store);
const sessionStore = new SessionStore(store);
const extensions = new ExtensionsManager(store);

const histories = new Map<string, HistoryStore>();
const bookmarks = new Map<string, BookmarksStore>();
const windows: SearchWindow[] = [];

const downloads = new DownloadsStore(
  store,
  () => broadcastAll(),
  () => prefs.current.downloadsDir,
  () => prefs.current.downloadsAsk
);

function getHistory(profileId: string): HistoryStore {
  let h = histories.get(profileId);
  if (!h) {
    h = new HistoryStore(store, profileId === PERSONAL_PROFILE_ID ? 'history.json' : `history-${profileId}.json`);
    histories.set(profileId, h);
  }
  return h;
}

function getBookmarks(profileId: string): BookmarksStore {
  let b = bookmarks.get(profileId);
  if (!b) {
    b = new BookmarksStore(store, profileId === PERSONAL_PROFILE_ID ? 'bookmarks.json' : `bookmarks-${profileId}.json`);
    bookmarks.set(profileId, b);
  }
  return b;
}

function broadcastAll(): void {
  for (const w of windows) w.pushState();
}

const services: SharedServices = {
  store,
  prefs,
  shield,
  curtain,
  dusk,
  vault,
  passkeys,
  permissions,
  spaces,
  sessionStore,
  extensions,
  downloads,
  histories,
  bookmarks,
  getHistory,
  getBookmarks,
  broadcastAll,
  openWindow: (opts?: { spaceId?: string; isPrivate?: boolean }) => createWindow({ ...opts, isPrimary: false }),
  setBenchEnabled: (enabled: boolean) => {
    if (enabled || store.testing || process.env.BREEZE_BENCH === '1' || process.env.SEARCH_BENCH === '1') {
      benchServer.start();
    } else {
      benchServer.stop();
    }
  },
};

function createWindow(opts?: { spaceId?: string; isPrimary?: boolean; isPrivate?: boolean }): SearchWindow {
  logger.info('app', 'createWindow', opts);
  const sw = new SearchWindow(services, opts);
  windows.push(sw);
  sw.win.webContents.on('ipc-message', (_e, channel, data) => {
    if (channel === 'browser:newWindowRequest') {
      const req = (data as { private?: boolean } | undefined) ?? {};
      createWindow({ spaceId: sw.currentSpaceId, isPrimary: false, isPrivate: Boolean(req.private ?? sw.isPrivate) });
    }
  });
  sw.win.on('closed', () => {
    logger.info('app', `window closed id=${sw.id}`);
    const idx = windows.indexOf(sw);
    if (idx >= 0) windows.splice(idx, 1);
  });
  return sw;
}

function windowForSender(sender: Electron.WebContents): SearchWindow | undefined {
  return windows.find((w) => w.ownsWebContents(sender.id)) ?? windows[0];
}

function windowForPageSender(sender: Electron.WebContents): SearchWindow | undefined {
  return windows.find((w) => w.ownsWebContents(sender.id));
}

const CHROME_HTML_PATH = path.resolve(__dirname, '..', 'renderer', 'index.html');

function isPrivilegedChromeSender(sender: Electron.WebContents, frame?: Electron.WebFrameMain | null): boolean {
  const owner = windows.find((w) => w.isChromeOrOverlayWebContents(sender.id));
  if (!owner) return false;
  const rawUrl = frame?.url || sender.getURL();
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'file:' && path.resolve(decodeURIComponent(parsed.pathname)) === CHROME_HTML_PATH;
  } catch {
    return false;
  }
}

function getCliTargetUrl(argv: string[]): string | undefined {
  return resolveCliTargetUrl(argv, {
    defaultApp: Boolean(process.defaultApp),
    appPath: app.getAppPath(),
    mainScriptPath: __filename,
  });
}

const benchHandler: BenchHandler = {
  async handle(cmd) {
    const targetWindowId = cmd.windowId !== undefined ? Number(cmd.windowId) : undefined;
    const w =
      targetWindowId !== undefined
        ? windows.find((win) => win.id === targetWindowId)
        : windows[0];
    const action = String(cmd.cmd ?? '');
    if (action === 'windows') {
      return {
        ok: true,
        windows: windows.map((win) => ({
          id: win.id,
          isPrivate: win.isPrivate,
          isPrimary: win.isPrimary,
          currentSpaceId: win.currentSpaceId,
          activeTabId: win.activeTabId,
          tabCount: win.tabs.length,
        })),
      };
    }
    if (!w) return { ok: false, error: 'no window' };
    if (action === 'probe') {
      return { ok: true, state: w.buildState() };
    }
    if (action === 'open') {
      const id = w.openUrl(String(cmd.url ?? 'https://example.com'), {
        foreground: cmd.foreground !== undefined ? Boolean(cmd.foreground) : false,
        shy: Boolean(cmd.shy),
        inActiveTab: Boolean(cmd.inActiveTab),
        bench: cmd.bench !== undefined ? Boolean(cmd.bench) : true,
      }).snapshot.id;
      return { ok: true, id };
    }
    if (action === 'wait') {
      const id = cmd.id ? String(cmd.id) : w.activeTabId;
      const deadline = Date.now() + Number(cmd.timeoutMs ?? 15000);
      while (Date.now() < deadline) {
        const tab = w.tabs.find((t) => t.snapshot.id === id);
        if (tab && !tab.snapshot.loading) return { ok: true, url: tab.snapshot.url, title: tab.snapshot.title };
        await new Promise((r) => setTimeout(r, 100));
      }
      return { ok: false, error: 'timeout' };
    }
    if (action === 'text') {
      const text = await w.readPageText(cmd.id ? String(cmd.id) : undefined);
      return { ok: true, text };
    }
    if (action === 'click') {
      const ok = await w.clickSelector(cmd.id ? String(cmd.id) : undefined, String(cmd.selector ?? ''));
      return { ok };
    }
    if (action === 'shot') {
      const target = cmd.id === 'ui' || cmd.id === 'window' ? undefined : cmd.id ? String(cmd.id) : undefined;
      const png = await w.capturePagePng(target, cmd.id === 'window');
      if (!png) return { ok: false, error: 'capture failed' };
      const outPath = String(cmd.path ?? 'shot.png');
      fs.writeFileSync(outPath, png);
      return { ok: true, path: outPath };
    }
    if (action === 'uiEval') {
      const targetWc = cmd.target === 'overlay' ? w.overlayView.webContents : w.win.webContents;
      const value = await targetWc.executeJavaScript(String(cmd.code ?? 'null'));
      return { ok: true, value };
    }
    if (action === 'pageEval') {
      const value = await w.evalInTab(cmd.id ? String(cmd.id) : undefined, String(cmd.code ?? 'null'));
      return { ok: true, value };
    }
    if (action === 'bounds') {
      return { ok: true, bounds: w.getLayoutBounds() };
    }
    if (action === 'action') {
      const result = await w.performAction(String(cmd.name), (cmd.payload as Record<string, unknown>) ?? {});
      return { ok: true, result };
    }
    if (action === 'metrics' || action === 'perf') {
      const metrics = await w.performAction('perf:metrics', {});
      return { ok: true, metrics };
    }
    if (action === 'run-suite') {
      const suite = await w.performAction('perf:runSuite', { count: Number(cmd.count ?? 6) });
      return { ok: true, suite };
    }
    if (action === 'close') {
      if (cmd.id === 'all') {
        const benchIds = w.tabs.filter((t) => t.snapshot.bench).map((t) => t.snapshot.id);
        for (const id of benchIds) w.closeTab(id);
        return { ok: true, closed: benchIds.length };
      }
      if (cmd.id) {
        w.closeTab(String(cmd.id));
        return { ok: true };
      }
    }
    if (action === 'quit') {
      setTimeout(() => app.quit(), 50);
      return { ok: true };
    }
    return { ok: false, error: `unknown command: ${action}` };
  },
};

const benchServer = new BenchServer(store, benchHandler);

const gotLock = store.testing ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const targetUrl = getCliTargetUrl(argv);
    const wantsPrivate = argv.includes('--private');
    const front = wantsPrivate
      ? createWindow({ isPrimary: false, isPrivate: true })
      : windows[0] ?? createWindow({ isPrimary: true });
    if (front.win.isMinimized()) front.win.restore();
    front.win.focus();
    if (targetUrl) front.openUrl(targetUrl, { foreground: true });
  });

  app.whenReady().then(() => {
    perfTracker.mark('app_ready');
    Menu.setApplicationMenu(null);
    app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
    nativeTheme.themeSource = prefs.current.look;
    nativeTheme.on('updated', () => broadcastAll());

    ipcMain.on('shield:shouldProtectPage', (e, pageUrl: string) => {
      let host = '';
      try {
        host = new URL(pageUrl).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const active = shield.enabled && !shield.isPaused(host);
      e.returnValue = {
        enabled: active,
        sendGpc: shield.sendGpc,
        autoscroll: prefs.current.autoscroll,
        youtubeScript: active && Shield.YOUTUBE_HOSTS.has(host) ? Shield.youtubeScrubberScript() : '',
        cosmeticCss: active ? shield.cosmeticCssFor(pageUrl) ?? '' : '',
      };
    });

    ipcMain.handle('browser:shortcuts', (e) => {
      if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) return [];
      return SHORTCUT_COMMANDS;
    });
    ipcMain.handle('browser:themes', (e) => {
      if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) return [];
      return UI_THEMES;
    });
    ipcMain.handle('browser:getState', (e) => {
      if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) return null;
      return windowForSender(e.sender)?.buildState() ?? null;
    });
    ipcMain.handle('browser:action', async (e, name: string, payload?: Record<string, unknown>) => {
      try {
        if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) {
          logger.warn('ipc', `rejected unauthorized browser:action from wc=${e.sender.id}`);
          return null;
        }
        if (name === 'window:new') {
          const senderWin = windowForSender(e.sender);
          const w = createWindow({ isPrimary: false, isPrivate: Boolean(senderWin?.isPrivate) });
          return w.id;
        }
        if (name === 'window:newPrivate') {
          const w = createWindow({ isPrimary: false, isPrivate: true });
          return w.id;
        }
        const w = windowForSender(e.sender);
        if (!w) {
          logger.warn('ipc', `action dropped (no window): ${name}`);
          return null;
        }
        return await w.performAction(name, payload);
      } catch (err) {
        logger.error('ipc', `browser:action failed name=${name}`, err);
        return null;
      }
    });
    ipcMain.handle(
      'browser:overlayActive',
      (
        e,
        active: boolean,
        focusOverlay = true,
        region: 'modal' | 'floating' | 'find' | 'password' | 'toast' | 'hiding' = 'modal'
      ) => {
        if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) return;
        windowForSender(e.sender)?.setOverlayActive(Boolean(active), Boolean(focusOverlay), region);
      }
    );
    ipcMain.handle('browser:suggest', async (e, typed: string) => {
      if (!isPrivilegedChromeSender(e.sender, e.senderFrame)) return [];
      const w = windowForSender(e.sender);
      if (!w) return [];
      const st = w.buildState();
      return buildSuggestions({
        typed,
        tabs: st.tabs,
        history: getHistory(w.currentProfileId),
        bookmarks: getBookmarks(w.currentProfileId),
        prefs: prefs.current,
      });
    });

    ipcMain.on('page:peek', (e, data: { url: string; alt?: boolean } | string) => {
      const w = windowForPageSender(e.sender);
      if (!w) return;
      const choice = prefs.current.peekChoice;
      if (choice === 'off') return;
      const href = typeof data === 'string' ? data : data.url;
      if (!href || !isAllowedWebNavigationUrl(href)) return;
      const alt = typeof data === 'string' ? false : Boolean(data.alt);
      if (choice === 'altShift' && !alt) return;
      w.openPeek(href);
    });
    ipcMain.on('page:altSplit', (e, data: { url: string }) => {
      const w = windowForPageSender(e.sender);
      if (!w || !prefs.current.altClickSplits || !w.activeTabId || !data?.url) return;
      if (!isAllowedWebNavigationUrl(data.url)) return;
      const created = w.openUrl(data.url, { foreground: false, shy: w.isSenderShy(e.sender) });
      w.splitTabs(w.activeTabId, created.snapshot.id);
    });
    ipcMain.on('page:scroll', (e, y: number) => {
      const w = windowForPageSender(e.sender);
      const tab = w?.tabs.find((t) => t.view?.webContents.id === e.sender.id);
      if (tab) tab.snapshot.scrollY = Number(y) || 0;
    });
    ipcMain.on('page:loginFocus', (e, _data: { host?: string; isPassword?: boolean }) => {
      const w = windowForPageSender(e.sender);
      if (!w || w.isPrivate || w.isSenderShy(e.sender) || !prefs.current.passwordsFill) return;
      const frameUrl = e.senderFrame?.url || e.sender.getURL();
      let parsed: URL;
      try {
        parsed = new URL(frameUrl);
      } catch {
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const frameHost = parsed.hostname.toLowerCase();
      if (!frameHost) return;
      const matches = vault.matching(frameHost, parsed.protocol === 'https:');
      if (!matches.length) return;
      const cred = matches[0];
      w.offerPasswordFill(e.sender, e.senderFrame, cred.host, cred.user);
    });
    ipcMain.on('page:loginSubmit', (e, data: { host?: string; user: string; password: string; clear?: boolean }) => {
      const w = windowForPageSender(e.sender);
      if (!w || w.isPrivate || w.isSenderShy(e.sender) || !prefs.current.passwordsSave) return;
      const frameUrl = e.senderFrame?.url || e.sender.getURL();
      let parsed: URL;
      try {
        parsed = new URL(frameUrl);
      } catch {
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const frameHost = parsed.hostname.toLowerCase();
      if (frameHost && data?.password && !prefs.current.neverSaveHosts.includes(frameHost)) {
        w.pendingPasswordSave = {
          host: frameHost,
          user: data.user ?? '',
          password: data.password,
          clear: parsed.protocol === 'http:',
        };
        w.setOverlayActive(true, false, 'password');
        w.pushState();
      }
    });
    ipcMain.on('curtain:picked', (e, data: { selector: string; label: string; note?: string }) => {
      const w = windowForPageSender(e.sender);
      if (!w || !w.hidingMode) return;
      const tab = w.tabs.find((t) => t.view?.webContents.id === e.sender.id) ?? w.activeTab;
      const host = tab ? curtain.hostOf(tab.snapshot.url) : null;
      if (host && data?.selector) {
        curtain.hide(host, {
          selector: data.selector,
          label: data.label || data.selector,
          note: data.note,
          date: Date.now(),
        });
      }
      w.hidingMode = false;
      w.setOverlayActive(false);
      w.pushState();
    });
    ipcMain.on('curtain:cancelled', (e) => {
      const w = windowForPageSender(e.sender);
      if (w && w.hidingMode) {
        w.hidingMode = false;
        w.setOverlayActive(false);
        w.pushState();
      }
    });

    ipcMain.handle('passkey:request', async (e, payload: Record<string, unknown>) => {
      const w = windowForPageSender(e.sender) ?? windowForSender(e.sender);
      if (!w) {
        throw new Error('NotAllowedError: No active browser window');
      }
      const senderUrl = e.senderFrame?.url || e.sender.getURL();
      return w.handlePasskeyRequest(e.sender, senderUrl, payload ?? {});
    });

    if (store.testing || process.env.BREEZE_BENCH === '1' || process.env.SEARCH_BENCH === '1' || prefs.current.benchEnabled) {
      benchServer.start();
    }

    logger.info('app', 'whenReady complete', {
      logPath: logger.logPath,
      testing: store.testing,
      sidebar: prefs.current.sidebar,
      useSystemTitlebar: prefs.current.useSystemTitlebar,
    });
    const startPrivate = process.argv.includes('--private');
    const mainWin = createWindow({ isPrimary: !startPrivate, isPrivate: startPrivate });
    perfTracker.mark('first_window');
    const cliUrl = getCliTargetUrl(process.argv);
    if (cliUrl) mainWin.openUrl(cliUrl, { foreground: true });
  });

  app.on('window-all-closed', () => {
    logger.info('app', 'window-all-closed -> quitting');
    benchServer.stop();
    app.quit();
  });
}
