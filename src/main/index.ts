import fs from 'node:fs';
import { app, ipcMain, nativeTheme, safeStorage } from 'electron';
import { BenchHandler, BenchServer } from './bench';
import { BookmarksStore } from './bookmarks';
import { SearchWindow, SharedServices } from './browser-window';
import { Curtain } from './curtain';
import { DownloadsStore } from './downloads';
import { Dusk } from './dusk';
import { ExtensionsManager } from './extensions';
import { HistoryStore } from './history';
import { PrefsStore } from './prefs';
import { SessionStore } from './session';
import { Shield } from './shield';
import { PERSONAL_PROFILE_ID, SpacesAndProfiles } from './spaces';
import { Store } from './store';
import { buildSuggestions } from './suggestions';
import { Vault } from './vault';

// Ubuntu 26.04 LTS Wayland/Ozone & sandbox ergonomics:
// Enable Wayland IME & auto-detect Ozone platform when running under a GNOME Wayland session.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform,WaylandWindowDecorations');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  if (process.env.SEARCH_NO_SANDBOX === '1' || process.argv.includes('--no-sandbox')) {
    app.commandLine.appendSwitch('no-sandbox');
  }
}

const store = new Store();
const prefs = new PrefsStore(store);
const shield = new Shield(store);
shield.enabled = prefs.current.shieldEnabled;
const curtain = new Curtain(store);
const dusk = new Dusk(store);
dusk.enabled = prefs.current.duskEnabled;
const vault = new Vault(store, safeStorage);
const spaces = new SpacesAndProfiles(store);
const sessionStore = new SessionStore(store);
const extensions = new ExtensionsManager(store);

const histories = new Map<string, HistoryStore>();
const bookmarks = new Map<string, BookmarksStore>();
const windows: SearchWindow[] = [];

const downloads = new DownloadsStore(
  store,
  () => broadcastAll(),
  () => prefs.current.downloadsDir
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
  spaces,
  sessionStore,
  extensions,
  downloads,
  histories,
  bookmarks,
  getHistory,
  getBookmarks,
  broadcastAll,
};

function createWindow(opts?: { spaceId?: string; isPrimary?: boolean }): SearchWindow {
  const sw = new SearchWindow(services, opts);
  windows.push(sw);
  sw.win.on('closed', () => {
    const idx = windows.indexOf(sw);
    if (idx >= 0) windows.splice(idx, 1);
  });
  return sw;
}

function windowForSender(sender: Electron.WebContents): SearchWindow | undefined {
  return (
    windows.find((w) => w.uiView.webContents.id === sender.id) ??
    windows.find((w) => w.tabs.some((t) => t.view?.webContents.id === sender.id)) ??
    windows[0]
  );
}

const benchHandler: BenchHandler = {
  async handle(cmd) {
    const w = windows[0];
    if (!w) return { ok: false, error: 'no window' };
    const action = String(cmd.cmd ?? '');
    if (action === 'probe') {
      return { ok: true, state: w.buildState() };
    }
    if (action === 'open') {
      const id = w.openUrl(String(cmd.url ?? 'https://example.com'), {
        foreground: Boolean(cmd.foreground),
        bench: true,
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
      const target = cmd.id === 'ui' ? undefined : (cmd.id ? String(cmd.id) : undefined);
      const png = await w.capturePagePng(target, cmd.id === 'window');
      if (!png) return { ok: false, error: 'capture failed' };
      const outPath = String(cmd.path ?? 'shot.png');
      fs.writeFileSync(outPath, png);
      return { ok: true, path: outPath };
    }
    if (action === 'uiEval') {
      const value = await w.uiView.webContents.executeJavaScript(String(cmd.code ?? 'null'));
      return { ok: true, value };
    }
    if (action === 'action') {
      const result = await w.performAction(String(cmd.name), (cmd.payload as Record<string, unknown>) ?? {});
      return { ok: true, result };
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
    const targetUrl = argv.find((a) => /^https?:\/\//i.test(a) || a.startsWith('file://'));
    const front = windows[0] ?? createWindow({ isPrimary: true });
    if (front.win.isMinimized()) front.win.restore();
    front.win.focus();
    if (targetUrl) front.openUrl(targetUrl, { foreground: true });
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = prefs.current.look;
    nativeTheme.on('updated', () => broadcastAll());

    ipcMain.handle('browser:getState', (e) => windowForSender(e.sender)?.buildState() ?? null);
    ipcMain.handle('browser:action', async (e, name: string, payload?: Record<string, unknown>) => {
      if (name === 'window:new') {
        const w = createWindow({ isPrimary: false });
        return w.id;
      }
      const w = windowForSender(e.sender);
      return w ? w.performAction(name, payload) : null;
    });
    ipcMain.handle('browser:overlayActive', (e, active: boolean) => {
      windowForSender(e.sender)?.setOverlayActive(Boolean(active));
    });
    ipcMain.handle('browser:suggest', async (e, typed: string) => {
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

    ipcMain.on('page:hoverLink', (e, href: string) => {
      const w = windowForSender(e.sender);
      w?.uiView.webContents.send('browser:hoverLink', href);
    });
    ipcMain.on('page:peek', (e, href: string) => {
      windowForSender(e.sender)?.openPeek(href);
    });
    ipcMain.on('page:scroll', (e, y: number) => {
      const w = windowForSender(e.sender);
      const tab = w?.tabs.find((t) => t.view?.webContents.id === e.sender.id);
      if (tab) tab.snapshot.scrollY = Number(y) || 0;
    });
    ipcMain.on('page:loginSubmit', (_e, data: { host: string; user: string; password: string; clear: boolean }) => {
      if (data?.host && data?.password) {
        vault.save(data.host, data.user ?? '', data.password, Boolean(data.clear));
        broadcastAll();
      }
    });
    ipcMain.on('curtain:picked', (e, data: { selector: string; label: string; note?: string }) => {
      const w = windowForSender(e.sender);
      if (!w) return;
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
      w.pushState();
    });
    ipcMain.on('curtain:cancelled', (e) => {
      const w = windowForSender(e.sender);
      if (w) {
        w.hidingMode = false;
        w.pushState();
      }
    });

    if (store.testing || process.env.SEARCH_BENCH === '1') {
      benchServer.start();
    }

    const mainWin = createWindow({ isPrimary: true });
    const cliUrl = process.argv.find((a) => /^https?:\/\//i.test(a) || a.startsWith('file://'));
    if (cliUrl) mainWin.openUrl(cliUrl, { foreground: true });
  });

  app.on('window-all-closed', () => {
    benchServer.stop();
    app.quit();
  });
}
