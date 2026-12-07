import crypto from 'node:crypto';
import { ChildProcess, spawn } from 'node:child_process';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BrowserStatePayload } from '../src/shared/types';

const PROJECT_DIR = path.resolve(__dirname, '..', '..');

function rpc(sockPath: string, cmd: Record<string, unknown>, timeoutMs = 15000): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(sockPath, () => {
      sock.write(`${JSON.stringify(cmd)}\n`);
    });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`RPC timeout for cmd=${String(cmd.cmd)}`));
    }, timeoutMs);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        clearTimeout(timer);
        sock.end();
        resolve(JSON.parse(buf.slice(0, idx)));
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function waitForFile(p: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(p)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${p}`);
}

async function waitForCondition(fn: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error('Timed out waiting for condition');
}

let primaryServer: http.Server;
let secondaryServer: http.Server;
let primaryPort = 0;
let secondaryPort = 0;
let sockPath = '';
let dataDir = '';
let downloadsDir = '';
let child: ChildProcess | null = null;

const seenHeaders: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
const seenTrackerRequests: string[] = [];

before(async () => {
  primaryServer = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    seenHeaders.push({ url: urlPath, headers: req.headers });

    if (urlPath.startsWith('/pagead/') || urlPath.startsWith('/adserver/')) {
      seenTrackerRequests.push(urlPath);
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('window.__trackerLoaded = true;');
      return;
    }
    if (urlPath.startsWith('/download')) {
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'content-disposition': 'attachment; filename="breeze-test-download.txt"',
      });
      res.end('Breeze download payload OK');
      return;
    }
    if (urlPath.startsWith('/cors-open')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (urlPath.startsWith('/cors-closed')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ secret: true }));
      return;
    }
    if (urlPath.startsWith('/referrer-echo')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ referer: req.headers.referer ?? null }));
      return;
    }
    if (urlPath.startsWith('/article')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Test Article</title></head>
        <body style="background:#ffffff;color:#111111">
          <div id="cookie-banner">Cookie Banner</div>
          <nav><a href="/a">Home</a> <a href="/b">About</a></nav>
          <article>
            <h1>Deep Sea Exploration</h1>
            <p>Modern oceanography relies on autonomous underwater vehicles to map hydrothermal vents across deep trenches and abyssal plains around the world.</p>
            <p>Scientists analyze mineral deposits and extremophile ecosystems thriving without sunlight under crushing hydrostatic pressure.</p>
          </article>
          <p id="needle">FindMeKeyword Alpha FindMeKeyword Beta</p>
          <a id="ext-link" href="https://example.org/docs">Example Docs</a>
        </body></html>`);
      return;
    }
    if (urlPath.startsWith('/login')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Login</title></head><body>
        <form id="login-form">
          <input id="u" type="email" autocomplete="username" />
          <input id="p" type="password" />
          <button type="submit">Sign In</button>
        </form>
      </body></html>`);
      return;
    }
    if (urlPath.startsWith('/page-b')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Page Beta</title></head><body><h1>Page Beta</h1></body></html>');
      return;
    }
    if (urlPath.startsWith('/iframe-cookie-host')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><iframe src="http://127.0.0.1:${secondaryPort}/set-and-echo-cookie"></iframe></body></html>`);
      return;
    }
    if (urlPath.startsWith('/tracker-host')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Tracker Host</title></head><body>
        <h1>Tracker Host</h1>
        <script>
          window.__fetchDone = false;
          window.__fetchBlocked = false;
          fetch('http://127.0.0.1:${secondaryPort}/pagead/ad.js')
            .then(() => { window.__fetchDone = true; })
            .catch(() => { window.__fetchDone = true; window.__fetchBlocked = true; });
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Home Test</title></head><body><h1>Home Test</h1></body></html>');
  });

  secondaryServer = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    if (urlPath.startsWith('/set-and-echo-cookie')) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'breeze_3p=1; Path=/; SameSite=Lax',
      });
      res.end(`<!doctype html><html><body><script>fetch('/cookie-echo').then(r=>r.json()).then(d=>{ window.top.postMessage({ cookieEcho: d.cookie }, '*'); });</script></body></html>`);
      return;
    }
    if (urlPath.startsWith('/cookie-echo')) {
      seenTrackerRequests.push(`cookie:${req.headers.cookie ?? ''}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cookie: req.headers.cookie ?? null }));
      return;
    }
    if (urlPath.startsWith('/pagead/') || urlPath.startsWith('/adserver/')) {
      seenTrackerRequests.push(urlPath);
      res.writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' });
      res.end('window.__trackerLoaded = true;');
      return;
    }
    if (urlPath.startsWith('/cors-closed')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ blocked: true }));
      return;
    }
    if (urlPath.startsWith('/cors-open')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (urlPath.startsWith('/referrer-echo')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify({ referer: req.headers.referer ?? null }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Secondary Origin</title></head><body><h1>Secondary</h1></body></html>');
  });

  await new Promise<void>((resolve) => primaryServer.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => secondaryServer.listen(0, '127.0.0.1', resolve));
  primaryPort = (primaryServer.address() as { port: number }).port;
  secondaryPort = (secondaryServer.address() as { port: number }).port;

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-e2e-data-'));
  downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-e2e-dl-'));
  sockPath = path.join(dataDir, 'breeze-browser-e2e', 'bench.sock');
  const electronBin = path.join(PROJECT_DIR, 'node_modules', '.bin', 'electron');

  child = spawn(electronBin, [PROJECT_DIR, '--no-sandbox', '--ozone-platform=headless', '--disable-gpu'], {
    env: {
      ...process.env,
      XDG_DATA_HOME: dataDir,
      BREEZE_PROBE: 'e2e',
      BREEZE_NO_SANDBOX: '1',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  await waitForFile(sockPath, 15000);
  // Ensure downloads go into isolated temp directory
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { downloadsDir, downloadsAsk: false } });
});

after(async () => {
  try {
    if (sockPath && fs.existsSync(sockPath)) {
      await rpc(sockPath, { cmd: 'quit' }, 3000).catch(() => {});
    }
  } finally {
    primaryServer?.close();
    secondaryServer?.close();
    if (child && !child.killed) {
      setTimeout(() => {
        try {
          child?.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 300);
    }
  }
});

test('E2E [Chrome UI & Security]: renderer enforces strict CSP, blocks inline scripts, and locks window.open', async () => {
  const probe = await rpc(sockPath, { cmd: 'probe' });
  assert.equal(probe.ok, true);
  const state = probe.state as BrowserStatePayload;
  assert.equal(state.isPrivate, false);
  assert.ok(state.tabs.length >= 1);

  const chromeCheck = await rpc(sockPath, {
    cmd: 'uiEval',
    target: 'chrome',
    code: `(() => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      const hasBridge = typeof window.searchUI === 'object' && typeof window.searchUI.action === 'function';
      const popup = window.open('https://example.com');
      return { csp: meta ? meta.getAttribute('content') : null, hasBridge, popupBlocked: popup === null };
    })()`,
  });
  assert.equal(chromeCheck.ok, true);
  assert.match(chromeCheck.value.csp, /script-src 'self'/);
  assert.equal(chromeCheck.value.hasBridge, true);
  assert.equal(chromeCheck.value.popupBlocked, true);
});

test('E2E [Omnibox, Navigation Stack & History]: multi-step back/forward across web, SPA pushState, and internal pages', async () => {
  const urlA = `http://127.0.0.1:${primaryPort}/article`;
  const urlB = `http://127.0.0.1:${primaryPort}/page-b`;

  // Empty omnibox submission refused cleanly
  const emptySubmit = await rpc(sockPath, { cmd: 'action', name: 'omnibox:submit', payload: { text: '   ' } });
  assert.equal(emptySubmit.result.ok, false);

  // Navigate active tab to Article, then Page B, then SPA pushState, then internal history
  const openRes = await rpc(sockPath, { cmd: 'open', url: urlA, foreground: true, bench: false });
  const tabId = openRes.id as string;
  await rpc(sockPath, { cmd: 'wait', id: tabId });

  await rpc(sockPath, { cmd: 'action', name: 'tab:openUrl', payload: { url: urlB, inActiveTab: true, foreground: true } });
  await rpc(sockPath, { cmd: 'wait', id: tabId });

  // SPA pushState updates Breeze navStack via did-navigate-in-page
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: tabId,
    code: `history.pushState({ step: 2 }, '', '/page-b?spa=1'); true`,
  });
  await new Promise((r) => setTimeout(r, 150));

  // Navigate in same tab to internal breeze://history (exercises mixed web <-> internal stack)
  await rpc(sockPath, {
    cmd: 'action',
    name: 'tab:openUrl',
    payload: { url: 'breeze://history', inActiveTab: true, foreground: true },
  });
  let state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  let active = state.tabs.find((t) => t.id === tabId)!;
  assert.equal(active.url, 'breeze://history');
  assert.equal(active.canGoBack, true);

  // Step back -> SPA URL -> Page B -> Article
  await rpc(sockPath, { cmd: 'action', name: 'tab:back' });
  await rpc(sockPath, { cmd: 'wait', id: tabId });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.match(state.tabs.find((t) => t.id === tabId)!.url, /\/page-b\?spa=1$/);

  await rpc(sockPath, { cmd: 'action', name: 'tab:back' });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(state.tabs.find((t) => t.id === tabId)!.url, urlB);

  await rpc(sockPath, { cmd: 'action', name: 'tab:back' });
  await rpc(sockPath, { cmd: 'wait', id: tabId });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(state.tabs.find((t) => t.id === tabId)!.url, urlA);
  assert.equal(state.tabs.find((t) => t.id === tabId)!.canGoForward, true);

  await rpc(sockPath, { cmd: 'action', name: 'tab:forward' });
  await rpc(sockPath, { cmd: 'wait', id: tabId });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(state.tabs.find((t) => t.id === tabId)!.url, urlB);

  // Omnibox exact command "settings" opens breeze://settings
  await rpc(sockPath, { cmd: 'action', name: 'omnibox:submit', payload: { text: 'settings' } });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(state.tabs.find((t) => t.id === state.activeTabId)!.url, 'breeze://settings');
});

test('E2E [Tabs, Pin, Mute, Zoom, Split View, Peek, SidePanel & Find]: full window layout and tab controls', async () => {
  const urlA = `http://127.0.0.1:${primaryPort}/article`;
  const urlB = `http://127.0.0.1:${primaryPort}/page-b`;

  const t1 = (await rpc(sockPath, { cmd: 'open', url: urlA, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: t1 });
  const t2 = (await rpc(sockPath, { cmd: 'open', url: urlB, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: t2 });

  // Pin, rename, mute, zoom on t1
  await rpc(sockPath, { cmd: 'action', name: 'tab:select', payload: { id: t1 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:pin', payload: { id: t1 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:rename', payload: { id: t1, name: 'MyPinnedArticle' } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:mute', payload: { id: t1 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:zoom', payload: { delta: 0.25 } });

  let state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  const tab1 = state.tabs.find((t) => t.id === t1)!;
  assert.ok(tab1.pin);
  assert.equal(tab1.name, 'MyPinnedArticle');
  assert.equal(tab1.muted, true);
  assert.equal(tab1.zoom, 1.25);

  await rpc(sockPath, { cmd: 'action', name: 'tab:zoom', payload: { reset: true } });

  // Find in page on t1 (verify state & find overlay bounds, then step & close)
  await rpc(sockPath, { cmd: 'action', name: 'find:query', payload: { query: 'FindMeKeyword' } });
  let findState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(findState.find.active, true);
  assert.equal(findState.find.query, 'FindMeKeyword');
  const findBounds = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  assert.ok(findBounds.overlay && (findBounds.overlay.width === 380 || findBounds.overlay.width === 390) && findBounds.overlay.height >= 58);
  await rpc(sockPath, { cmd: 'action', name: 'find:step', payload: { forward: true } });
  await rpc(sockPath, { cmd: 'action', name: 'find:close' });
  findState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(findState.find.active, false);
  assert.equal(findState.find.query, '');

  // Split View & real WebContentsView bounds checks
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { sidebar: true, folded: false } });
  await rpc(sockPath, { cmd: 'action', name: 'split:create', payload: { leftId: t1, rightId: t2 } });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(state.splits.length, 1);

  let layout = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  const b1 = layout.tabs.find((x: any) => x.id === t1);
  const b2 = layout.tabs.find((x: any) => x.id === t2);
  assert.equal(b1.visible, true);
  assert.equal(b2.visible, true);
  assert.ok(b1.bounds.x < b2.bounds.x);

  // Resize split 30% / 70%
  await rpc(sockPath, { cmd: 'action', name: 'split:resize', payload: { id: state.splits[0].id, sizes: [0.3, 0.7] } });
  layout = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  const rb1 = layout.tabs.find((x: any) => x.id === t1);
  const rb2 = layout.tabs.find((x: any) => x.id === t2);
  assert.ok(rb1.bounds.width < rb2.bounds.width);

  // Separate split & toggle Top Strip
  await rpc(sockPath, { cmd: 'action', name: 'split:separate' });
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { sidebar: false } });
  layout = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  const singleTab = layout.tabs.find((x: any) => x.id === t2);
  assert.ok(singleTab.bounds.y >= 40); // room for top strip

  // Peek & Side Panel
  await rpc(sockPath, { cmd: 'action', name: 'peek:open', payload: { url: urlA } });
  layout = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  assert.ok(layout.peek && layout.peek.width > 200);
  await rpc(sockPath, { cmd: 'action', name: 'peek:close' });

  await rpc(sockPath, { cmd: 'action', name: 'sidepanel:set', payload: { url: urlB } });
  layout = (await rpc(sockPath, { cmd: 'bounds' })).bounds;
  assert.ok(layout.sidePanel && layout.sidePanel.width === 340);
  await rpc(sockPath, { cmd: 'action', name: 'sidepanel:set', payload: { url: null } });

  // Close & Reopen closed tab preserves pinned/named/muted attributes
  await rpc(sockPath, { cmd: 'action', name: 'tab:close', payload: { id: t1 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:reopen' });
  state = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  const reopened = state.tabs.find((t) => t.name === 'MyPinnedArticle');
  assert.ok(reopened);
  assert.equal(reopened!.muted, true);
  assert.ok(reopened!.pin);
});

test('E2E [Shield, GPC, UA/Client-Hints, Reader, Dusk & Curtain]: real request interception & DOM transformations', async () => {
  seenHeaders.length = 0;
  seenTrackerRequests.length = 0;

  // Click-ID stripping on mainFrame navigation
  const trackedUrl = `http://127.0.0.1:${primaryPort}/article?item=42&fbclid=fb123&gclid=gg456`;
  const tabId = (await rpc(sockPath, { cmd: 'open', url: trackedUrl, foreground: true, bench: true })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tabId });

  const finalHref = (await rpc(sockPath, { cmd: 'pageEval', id: tabId, code: 'location.href' })).value as string;
  assert.equal(finalHref, `http://127.0.0.1:${primaryPort}/article?item=42`);

  // Verify Sec-GPC: 1 and clean User-Agent sent on HTTP request
  const articleReq = seenHeaders.find((r) => r.url.startsWith('/article'));
  assert.ok(articleReq);
  assert.equal(articleReq!.headers['sec-gpc'], '1');
  assert.equal(String(articleReq!.headers['user-agent']).includes('Electron/'), false);
  assert.equal(String(articleReq!.headers['user-agent']).includes('breeze-browser/'), false);

  // Verify W3C GPC DOM API and sanitized navigator.userAgentData in page world
  const navSignals = (
    await rpc(sockPath, {
      cmd: 'pageEval',
      id: tabId,
      code: `({
        gpc: navigator.globalPrivacyControl,
        brands: navigator.userAgentData ? navigator.userAgentData.brands.map(b => b.brand) : [],
        hasChromeObj: typeof window.chrome === 'object'
      })`,
    })
  ).value;
  assert.equal(navSignals.gpc, true);
  assert.ok(navSignals.brands.includes('Google Chrome'));
  assert.equal(navSignals.brands.includes('Electron'), false);
  assert.equal(navSignals.hasChromeObj, true);

  // Shield blocks third-party /pagead/ subresource request (localhost -> 127.0.0.1)
  const trackerTab = (
    await rpc(sockPath, { cmd: 'open', url: `http://localhost:${primaryPort}/tracker-host`, foreground: true, bench: false })
  ).id as string;
  await rpc(sockPath, { cmd: 'wait', id: trackerTab });
  await waitForCondition(async () => {
    const r = await rpc(sockPath, { cmd: 'pageEval', id: trackerTab, code: 'Boolean(window.__fetchDone)' });
    return r.value === true;
  });
  const blocked = (await rpc(sockPath, { cmd: 'pageEval', id: trackerTab, code: 'window.__fetchBlocked' })).value;
  assert.equal(blocked, true);
  assert.equal(seenTrackerRequests.length, 0);

  // Pausing Shield for localhost allows the third-party request after reload
  await rpc(sockPath, { cmd: 'action', name: 'shield:toggleHost', payload: { host: 'localhost' } });
  await rpc(sockPath, { cmd: 'wait', id: trackerTab });
  await waitForCondition(async () => {
    const r = await rpc(sockPath, { cmd: 'pageEval', id: trackerTab, code: 'Boolean(window.__fetchDone)' });
    return r.value === true;
  });
  const blockedAfterPause = (await rpc(sockPath, { cmd: 'pageEval', id: trackerTab, code: 'window.__fetchBlocked' })).value;
  assert.equal(blockedAfterPause, false);
  assert.equal(seenTrackerRequests.length, 1);
  // Restore Shield for localhost
  await rpc(sockPath, { cmd: 'action', name: 'shield:toggleHost', payload: { host: 'localhost' } });

  // Reader Mode toggles #office-reader in real DOM
  await rpc(sockPath, { cmd: 'action', name: 'tab:select', payload: { id: tabId } });
  await rpc(sockPath, { cmd: 'action', name: 'reader:toggle' });
  const readerPresent = (
    await rpc(sockPath, { cmd: 'pageEval', id: tabId, code: 'Boolean(document.getElementById("office-reader"))' })
  ).value;
  assert.equal(readerPresent, true);
  await rpc(sockPath, { cmd: 'action', name: 'reader:toggle' });

  // Dusk dark mode injects #__search-dusk-style and per-site toggle disables/re-enables it
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { look: 'dark', duskEnabled: true } });
  await waitForCondition(async () => {
    const r = await rpc(sockPath, { cmd: 'pageEval', id: tabId, code: 'Boolean(document.getElementById("__search-dusk-style"))' });
    return r.value === true;
  });
  await rpc(sockPath, { cmd: 'action', name: 'dusk:toggleSite' });
  await new Promise((r) => setTimeout(r, 100));
  const duskOff = (await rpc(sockPath, { cmd: 'pageEval', id: tabId, code: 'Boolean(document.getElementById("__search-dusk-style"))' })).value;
  assert.equal(duskOff, false);
  await rpc(sockPath, { cmd: 'action', name: 'dusk:toggleSite' });
  await new Promise((r) => setTimeout(r, 100));
  const duskBackOn = (await rpc(sockPath, { cmd: 'pageEval', id: tabId, code: 'Boolean(document.getElementById("__search-dusk-style"))' })).value;
  assert.equal(duskBackOn, true);

  // Curtain: pick #cookie-banner -> persists veil -> reload hides #cookie-banner via user CSS -> clearHost restores it
  await rpc(sockPath, { cmd: 'action', name: 'curtain:startPicker' });
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: tabId,
    code: `(() => {
      const el = document.getElementById('cookie-banner');
      const r = el.getBoundingClientRect();
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + 5, clientY: r.top + 5, bubbles: true }));
      document.dispatchEvent(new MouseEvent('click', { clientX: r.left + 5, clientY: r.top + 5, bubbles: true }));
      return true;
    })()`,
  });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return !s.hidingMode && (s.curtainByHost['127.0.0.1']?.length ?? 0) === 1;
  });
  await rpc(sockPath, { cmd: 'action', name: 'tab:reload' });
  await rpc(sockPath, { cmd: 'wait', id: tabId });
  const hiddenDisplay = (
    await rpc(sockPath, {
      cmd: 'pageEval',
      id: tabId,
      code: 'getComputedStyle(document.getElementById("cookie-banner")).display',
    })
  ).value;
  assert.equal(hiddenDisplay, 'none');
  await rpc(sockPath, { cmd: 'action', name: 'curtain:clearHost', payload: { host: '127.0.0.1' } });
  await rpc(sockPath, { cmd: 'wait', id: tabId });

  // Web content isolation: page world cannot access chrome searchUI bridge or open breeze://settings
  const isolation = (
    await rpc(sockPath, {
      cmd: 'pageEval',
      id: tabId,
      code: `({
        hasSearchUI: typeof window.searchUI !== 'undefined',
        hasRequire: typeof require !== 'undefined',
        privPopup: window.open('breeze://settings') === null
      })`,
    })
  ).value;
  assert.equal(isolation.hasSearchUI, false);
  assert.equal(isolation.hasRequire, false);
  assert.equal(isolation.privPopup, true);
});

test('E2E [Web Platform Standards & WebAuthn Passkeys]: WebAuthn, CORS, Referrer-Policy, WebCrypto, and Storage', async () => {
  // Open localhost (W3C Secure Context!) for WebAuthn & Web Platform APIs
  const localUrl = `http://localhost:${primaryPort}/article`;
  const tabId = (await rpc(sockPath, { cmd: 'open', url: localUrl, foreground: true, bench: true })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tabId });

  // 1. Web Platform APIs: WebCrypto SHA-256, CORS open vs closed, Referrer-Policy across cross-origin port
  const wpt = (
    await rpc(sockPath, {
      cmd: 'pageEval',
      id: tabId,
      code: `(async () => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('breeze'));
        const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');

        const corsOk = await fetch('http://127.0.0.1:${secondaryPort}/cors-open').then(r => r.json());
        let corsBlocked = false;
        try {
          await fetch('http://127.0.0.1:${secondaryPort}/cors-closed');
        } catch (e) {
          corsBlocked = true;
        }
        const refCross = await fetch('http://127.0.0.1:${secondaryPort}/referrer-echo').then(r => r.json());
        const refSame = await fetch('/referrer-echo').then(r => r.json());
        return {
          isSecureContext: window.isSecureContext,
          sha256Len: hex.length,
          corsOk: corsOk.ok,
          corsBlocked,
          refCross: refCross.referer,
          refSame: refSame.referer
        };
      })()`,
    })
  ).value;

  assert.equal(wpt.isSecureContext, true);
  assert.equal(wpt.sha256Len, 64);
  assert.equal(wpt.corsOk, true);
  assert.equal(wpt.corsBlocked, true);
  // strict-origin-when-cross-origin: cross-origin receives origin only (no /article path), same-origin receives full URL
  assert.equal(wpt.refCross, `http://localhost:${primaryPort}/`);
  assert.equal(wpt.refSame, localUrl);

  // 2. W3C WebAuthn Passkeys full roundtrip in page world
  const createPromise = rpc(sockPath, {
    cmd: 'pageEval',
    id: tabId,
    code: `(async () => {
      const ch = new Uint8Array(32);
      crypto.getRandomValues(ch);
      const uid = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const cred = await navigator.credentials.create({
        publicKey: {
          rp: { id: 'localhost', name: 'Localhost RP' },
          user: { id: uid, name: 'alice@localhost', displayName: 'Alice' },
          challenge: ch,
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }]
        }
      });
      const json = cred.toJSON();
      return {
        id: cred.id,
        type: cred.type,
        isInstance: cred instanceof PublicKeyCredential,
        hasGetPublicKey: typeof cred.response.getPublicKey === 'function',
        publicKeyLen: cred.response.getPublicKey().byteLength,
        transports: cred.response.getTransports(),
        jsonId: json.id
      };
    })()`,
  });

  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasskeyPrompt?.mode === 'create';
  });
  await rpc(sockPath, { cmd: 'action', name: 'passkey:confirmCreate' });

  const created = (await createPromise).value;
  assert.equal(created.type, 'public-key');
  assert.equal(created.isInstance, true);
  assert.equal(created.hasGetPublicKey, true);
  assert.ok(created.publicKeyLen > 32);
  assert.deepEqual(created.transports, ['internal']);
  assert.equal(created.jsonId, created.id);

  // Assert with navigator.credentials.get
  const getPromise = rpc(sockPath, {
    cmd: 'pageEval',
    id: tabId,
    code: `(async () => {
      const ch = new Uint8Array(32);
      crypto.getRandomValues(ch);
      const assertion = await navigator.credentials.get({
        publicKey: {
          rpId: 'localhost',
          challenge: ch
        }
      });
      return {
        id: assertion.id,
        sigLen: assertion.response.signature.byteLength,
        authDataLen: assertion.response.authenticatorData.byteLength
      };
    })()`,
  });

  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasskeyPrompt?.mode === 'get';
  });
  await rpc(sockPath, { cmd: 'action', name: 'passkey:select', payload: { credentialId: created.id } });

  const got = (await getPromise).value;
  assert.equal(got.id, created.id);
  assert.ok(got.sigLen >= 64);
  assert.ok(got.authDataLen >= 37);
});

test('E2E [Spaces, Private Isolation, Bookmarks, Vault, Downloads & Extensions]: full feature & storage boundaries', async () => {
  const url = `http://127.0.0.1:${primaryPort}/article`;
  const tSpace1 = (await rpc(sockPath, { cmd: 'open', url, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tSpace1 });

  // Bookmark & Vault
  await rpc(sockPath, { cmd: 'action', name: 'bookmark:toggleActive' });
  await rpc(sockPath, { cmd: 'action', name: 'vault:save', payload: { host: 'example.com', user: 'e2e', password: 'pw!' } });
  const secretRes = await rpc(sockPath, { cmd: 'action', name: 'vault:secret', payload: { host: 'example.com', user: 'e2e' } });
  assert.equal(secretRes.result, 'pw!');

  // Set localStorage in Space 1, then verify isolated in Private tab & Space 2
  await rpc(sockPath, { cmd: 'pageEval', id: tSpace1, code: `localStorage.setItem('breeze_iso', 'space1'); true` });

  const tShy = (await rpc(sockPath, { cmd: 'open', url, foreground: true, shy: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tShy });
  const shyVal = (await rpc(sockPath, { cmd: 'pageEval', id: tShy, code: `localStorage.getItem('breeze_iso')` })).value;
  assert.equal(shyVal, null);
  await rpc(sockPath, { cmd: 'action', name: 'tab:close', payload: { id: tShy } });

  // Create Space 2 (sharesSignIns: false) and verify storage partition isolation
  const sp2 = (
    await rpc(sockPath, {
      cmd: 'action',
      name: 'space:create',
      payload: { name: 'Isolated Work', colour: 2, sharesSignIns: false },
    })
  ).result;
  const tSpace2 = (await rpc(sockPath, { cmd: 'open', url, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tSpace2 });
  const sp2Val = (await rpc(sockPath, { cmd: 'pageEval', id: tSpace2, code: `localStorage.getItem('breeze_iso')` })).value;
  assert.equal(sp2Val, null);
  await rpc(sockPath, { cmd: 'action', name: 'space:delete', payload: { id: sp2.id } });

  // Trigger real HTTP download & verify file saved in isolated downloadsDir
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: tSpace1,
    code: `(() => { const a = document.createElement('a'); a.href = '/download'; a.click(); return true; })()`,
  }).catch(() => {});
  // Also initiate via navigation in a background tab so Chromium triggers will-download deterministically
  await rpc(sockPath, { cmd: 'open', url: `http://127.0.0.1:${primaryPort}/download`, foreground: false, bench: true });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.keptDownloads.some((d) => d.name.startsWith('breeze-test-download'));
  });
  const dlState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  const dl = dlState.keptDownloads.find((d) => d.name.startsWith('breeze-test-download'))!;
  assert.ok(dl.path.startsWith(downloadsDir));
  assert.equal(fs.readFileSync(dl.path, 'utf8'), 'Breeze download payload OK');

  // Unpacked MV3 Extension install / toggle / remove
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-e2e-ext-'));
  fs.writeFileSync(
    path.join(extDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'E2E Test Ext', version: '0.1.0', permissions: ['storage'] })
  );
  const installedExt = (
    await rpc(sockPath, { cmd: 'action', name: 'ext:installUnpacked', payload: { path: extDir } })
  ).result;
  assert.equal(installedExt.name, 'E2E Test Ext');
  await rpc(sockPath, { cmd: 'action', name: 'ext:toggle', payload: { id: installedExt.id, enabled: false } });
  await rpc(sockPath, { cmd: 'action', name: 'ext:remove', payload: { id: installedExt.id } });

  // Private Window lifecycle
  const privWinId = (await rpc(sockPath, { cmd: 'action', name: 'window:newPrivate' })).result as number;
  const winsRes = await rpc(sockPath, { cmd: 'windows' });
  assert.ok(winsRes.windows.some((w: any) => w.id === privWinId && w.isPrivate === true));
  await rpc(sockPath, { cmd: 'action', windowId: privWinId, name: 'window:close' });

  // Permissions IPC actions
  await rpc(sockPath, {
    cmd: 'action',
    name: 'permission:set',
    payload: { origin: `http://localhost:${primaryPort}`, permission: 'usb', decision: 'allow' },
  });
  let pState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(pState.permissionsByOrigin[`http://localhost:${primaryPort}`]?.usb, 'allow');
  await rpc(sockPath, {
    cmd: 'action',
    name: 'permission:clearOrigin',
    payload: { origin: `http://localhost:${primaryPort}` },
  });
  pState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(pState.permissionsByOrigin[`http://localhost:${primaryPort}`], undefined);

  // Verify Bookmark & History persisted
  assert.ok(pState.bookmarks.some((b) => b.url === url));
  assert.ok(pState.history.some((h) => h.url === url));
  assert.ok(crypto.randomBytes(4).length === 4);
});

test('E2E [Security, Standards & Bug Fixes]: permissions prompt, click-to-fill vault, data: block, Dusk body check, Reader listener preservation, Switcher & Error page', async () => {
  const localArticle = `http://localhost:${primaryPort}/article`;
  const localPageB = `http://localhost:${primaryPort}/page-b`;

  // 1. Reader mode restores live DOM nodes & event listeners without wiping JS closures
  const readerTab = (await rpc(sockPath, { cmd: 'open', url: localArticle, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: readerTab });
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: readerTab,
    code: `(() => {
      window.__listenerAlive = false;
      document.getElementById('needle').addEventListener('click', () => { window.__listenerAlive = true; });
      return true;
    })()`,
  });
  await rpc(sockPath, { cmd: 'action', name: 'reader:toggle' });
  await rpc(sockPath, { cmd: 'action', name: 'reader:toggle' });
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: readerTab,
    code: `document.getElementById('needle').click(); true`,
  });
  const alive = (await rpc(sockPath, { cmd: 'pageEval', id: readerTab, code: 'Boolean(window.__listenerAlive)' })).value;
  assert.equal(alive, true);

  // 2. Dusk skips sites with dark <body> background even when <html> background is transparent
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { look: 'dark', duskEnabled: true } });
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: readerTab,
    code: `document.documentElement.style.background = 'transparent'; document.body.style.background = '#111111'; true`,
  });
  await rpc(sockPath, { cmd: 'action', name: 'dusk:toggleSite' }); // clear any cached override if needed
  await rpc(sockPath, { cmd: 'action', name: 'dusk:toggleSite' });
  // Ensure fresh Dusk evaluation via prefs toggle
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { duskEnabled: false } });
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { duskEnabled: true } });
  await new Promise((r) => setTimeout(r, 120));
  const darkSiteInverted = (
    await rpc(sockPath, { cmd: 'pageEval', id: readerTab, code: 'Boolean(document.getElementById("__search-dusk-style"))' })
  ).value;
  assert.equal(darkSiteInverted, false);
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { duskEnabled: false, look: 'system' } });

  // 3. Content-initiated data: window.open is blocked
  const dataPopupBlocked = (
    await rpc(sockPath, { cmd: 'pageEval', id: readerTab, code: `window.open('data:text/html,<h1>spoof</h1>') === null` })
  ).value;
  assert.equal(dataPopupBlocked, true);

  // 4. PermissionsManager blocks silent Notification grant and prompts user interactively
  const notifPromise = rpc(sockPath, {
    cmd: 'pageEval',
    id: readerTab,
    code: `Notification.requestPermission()`,
  });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPermissionPrompt?.permission === 'notifications';
  });
  await rpc(sockPath, {
    cmd: 'action',
    name: 'permission:respond',
    payload: { allow: false, remember: true },
  });
  const notifResult = (await notifPromise).value;
  assert.equal(notifResult, 'denied');
  await rpc(sockPath, {
    cmd: 'action',
    name: 'permission:clearOrigin',
    payload: { origin: `http://localhost:${primaryPort}` },
  });

  // 5. Ctrl+Tab switcher overlay opens & switches tabs on commit
  const tab2 = (await rpc(sockPath, { cmd: 'open', url: localPageB, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: tab2 });
  await rpc(sockPath, { cmd: 'action', name: 'command:run', payload: { id: 'tabs.recentSwitcher' } });
  let swState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(swState.switcherOpen, true);
  assert.ok(swState.switcherTabIds.length >= 2);
  await rpc(sockPath, { cmd: 'action', name: 'switcher:select', payload: { id: readerTab } });
  swState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(swState.switcherOpen, false);
  assert.equal(swState.activeTabId, readerTab);

  // 6. Reopen closed tab preserves TabNavigationStack
  await rpc(sockPath, { cmd: 'action', name: 'tab:select', payload: { id: tab2 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:openUrl', payload: { url: localArticle, inActiveTab: true, foreground: true } });
  await rpc(sockPath, { cmd: 'wait', id: tab2 });
  await rpc(sockPath, { cmd: 'action', name: 'tab:close', payload: { id: tab2 } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:reopen' });
  const reopenedState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  const reopenedActive = reopenedState.tabs.find((t) => t.id === reopenedState.activeTabId)!;
  assert.equal(reopenedActive.url, localArticle);
  assert.equal(reopenedActive.canGoBack, true);

  // 7. Failed navigation populates tab.snapshot.error cleanly
  const errTab = (await rpc(sockPath, { cmd: 'open', url: 'http://127.0.0.1:1/unreachable', foreground: true, bench: true })).id as string;
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return Boolean(s.tabs.find((t) => t.id === errTab)?.error);
  });
  const errState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.ok(errState.tabs.find((t) => t.id === errTab)?.error);

  // 8. Click-to-fill password vault: focus offers banner (does NOT silently fill), confirm fills, shy tab never offers
  await rpc(sockPath, { cmd: 'action', name: 'vault:save', payload: { host: 'localhost', user: 'alice', password: 'secret-pw-123' } });
  const loginTab = (await rpc(sockPath, { cmd: 'open', url: `http://localhost:${primaryPort}/login`, foreground: true, bench: true })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: loginTab });
  await rpc(sockPath, { cmd: 'pageEval', id: loginTab, code: `document.getElementById('p').focus(); true` });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasswordFill?.host === 'localhost' && s.pendingPasswordFill?.user === 'alice';
  });
  // Before user clicks Fill, password input MUST still be empty (prevents silent harvesting)
  const beforeFill = (await rpc(sockPath, { cmd: 'pageEval', id: loginTab, code: `document.getElementById('p').value` })).value;
  assert.equal(beforeFill, '');
  await rpc(sockPath, { cmd: 'action', name: 'vault:confirmFill' });
  await waitForCondition(async () => {
    const v = (await rpc(sockPath, { cmd: 'pageEval', id: loginTab, code: `document.getElementById('p').value` })).value;
    return v === 'secret-pw-123';
  });
  // Shy tab in normal window never offers password fill
  const shyLoginTab = (await rpc(sockPath, { cmd: 'open', url: `http://localhost:${primaryPort}/login`, foreground: true, shy: true, bench: true })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: shyLoginTab });
  await rpc(sockPath, { cmd: 'pageEval', id: shyLoginTab, code: `document.getElementById('p').focus(); true` });
  await new Promise((r) => setTimeout(r, 150));
  const shyState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(shyState.pendingPasswordFill, null);

  // 9. External app scheme opens confirmation prompt instead of silent launch
  await rpc(sockPath, {
    cmd: 'pageEval',
    id: loginTab,
    code: `window.open('magnet:?xt=urn:btih:12345'); true`,
  });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingExternalAppPrompt?.scheme === 'magnet';
  });
  await rpc(sockPath, { cmd: 'action', name: 'externalApp:respond', payload: { allow: false } });
  const afterExtApp = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(afterExtApp.pendingExternalAppPrompt, null);

  // 10. Shield strips third-party cookies even inside a third-party iframe when keepsSignIns is false
  seenTrackerRequests.length = 0;
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { keepsSignIns: false } });
  const cookieHostTab = (
    await rpc(sockPath, { cmd: 'open', url: `http://localhost:${primaryPort}/iframe-cookie-host`, foreground: true, bench: true })
  ).id as string;
  await waitForCondition(async () => seenTrackerRequests.some((x) => x.startsWith('cookie:')));
  const seenCookieLine = seenTrackerRequests.find((x) => x.startsWith('cookie:'));
  assert.equal(seenCookieLine, 'cookie:');
  await rpc(sockPath, { cmd: 'action', name: 'prefs:update', payload: { keepsSignIns: true } });
  await rpc(sockPath, { cmd: 'action', name: 'tab:close', payload: { id: cookieHostTab } });

  // 11. Space split isolation, Bookmark folder, Profile switch, & Shortcuts
  const spExtra = (await rpc(sockPath, { cmd: 'action', name: 'space:create', payload: { name: 'SplitCheck', colour: 4 } })).result;
  const spHomeId = (await rpc(sockPath, { cmd: 'probe' })).state.spaces[0].id as string;
  await rpc(sockPath, { cmd: 'action', name: 'space:switch', payload: { id: spHomeId } });
  const sA = (await rpc(sockPath, { cmd: 'open', url: localArticle, foreground: true, bench: false })).id as string;
  const sB = (await rpc(sockPath, { cmd: 'open', url: localPageB, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'action', name: 'split:create', payload: { leftId: sA, rightId: sB } });
  await rpc(sockPath, { cmd: 'action', name: 'space:clearUnpinned', payload: { id: spExtra.id } });
  const afterClear = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.ok(afterClear.splits.some((sp) => sp.tabs.includes(sA) && sp.tabs.includes(sB)));
  await rpc(sockPath, { cmd: 'action', name: 'split:separate' });
  await rpc(sockPath, { cmd: 'action', name: 'space:delete', payload: { id: spExtra.id } });

  await rpc(sockPath, { cmd: 'action', name: 'bookmark:addFolder', payload: { title: 'DevDocs' } });
  const prof2 = (await rpc(sockPath, { cmd: 'action', name: 'profile:create', payload: { name: 'WorkProf' } })).result;
  await rpc(sockPath, { cmd: 'action', name: 'profile:switch', payload: { id: prof2.id } });
  let profState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(profState.currentProfileId, prof2.id);
  const defaultProfId = profState.profiles[0].id;
  await rpc(sockPath, { cmd: 'action', name: 'profile:switch', payload: { id: defaultProfId } });
  profState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.ok(profState.bookmarks.some((b) => b.url === null && b.title === 'DevDocs'));

  await rpc(sockPath, { cmd: 'action', name: 'command:run', payload: { id: 'privacy.clearData' } });
  const privSettingsState = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  const privSettingsTab = privSettingsState.tabs.find((t) => t.id === privSettingsState.activeTabId);
  assert.equal(privSettingsTab?.url, 'breeze://settings/privacy');

  // 12. CLI --private flag launches directly into a Private Window
  const privDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-e2e-priv-'));
  const privSock = path.join(privDataDir, 'breeze-browser-privcli', 'bench.sock');
  const electronBin = path.join(PROJECT_DIR, 'node_modules', '.bin', 'electron');
  const privChild = spawn(electronBin, [PROJECT_DIR, '--private', '--no-sandbox', '--ozone-platform=headless', '--disable-gpu'], {
    env: {
      ...process.env,
      XDG_DATA_HOME: privDataDir,
      BREEZE_PROBE: 'privcli',
      BREEZE_NO_SANDBOX: '1',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  try {
    await waitForFile(privSock, 15000);
    const privProbe = (await rpc(privSock, { cmd: 'probe' })).state as BrowserStatePayload;
    assert.equal(privProbe.isPrivate, true);
    await rpc(privSock, { cmd: 'quit' }, 3000).catch(() => {});
  } finally {
    try { privChild.kill('SIGKILL'); } catch {}
  }

  // 13. Passkey hardware-waiting mode cleanly aborts native get & unlocks overlay/sidebar
  const pkTab = (await rpc(sockPath, { cmd: 'open', url: localArticle, foreground: true, bench: false })).id as string;
  await rpc(sockPath, { cmd: 'wait', id: pkTab });
  const caps = (
    await rpc(sockPath, {
      cmd: 'pageEval',
      id: pkTab,
      code: `(async () => PublicKeyCredential.getClientCapabilities ? await PublicKeyCredential.getClientCapabilities() : null)()`,
    })
  ).value as Record<string, boolean> | null;
  if (caps) {
    assert.equal(caps.hybridTransport, false);
    assert.equal(caps.passkeyPlatformAuthenticator, true);
    assert.equal(caps.userVerifyingPlatformAuthenticator, true);
  }
  const getPendingPromise = rpc(sockPath, {
    cmd: 'pageEval',
    id: pkTab,
    code: `(async () => {
      try {
        await navigator.credentials.get({
          publicKey: {
            challenge: new Uint8Array(16).buffer,
            rpId: 'localhost',
            allowCredentials: [{ type: 'public-key', id: new Uint8Array(16).buffer }],
            timeout: 30000
          }
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, name: e.name, message: e.message };
      }
    })()`,
  });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasskeyPrompt?.mode === 'get';
  });
  const sWait1 = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  await rpc(sockPath, {
    cmd: 'action',
    name: 'passkey:useHardwareKey',
    payload: { requestId: sWait1.pendingPasskeyPrompt!.requestId },
  });
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasskeyPrompt?.mode === 'hardware-waiting';
  });
  await rpc(sockPath, { cmd: 'action', name: 'passkey:cancel' });
  const hwCancelled = (await getPendingPromise).value as { ok: boolean; name: string };
  assert.equal(hwCancelled.ok, false);
  assert.ok(hwCancelled.name === 'NotAllowedError' || hwCancelled.name === 'AbortError');
  const sAfterCancel = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(sAfterCancel.pendingPasskeyPrompt, null);

  // 14. Navigating away while a passkey modal is open automatically cancels it cleanly
  const navGetPromise = rpc(sockPath, {
    cmd: 'pageEval',
    id: pkTab,
    code: `(async () => {
      try {
        await navigator.credentials.get({
          publicKey: {
            challenge: new Uint8Array(16).buffer,
            rpId: 'localhost',
            allowCredentials: [],
            timeout: 30000
          }
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, name: e.name };
      }
    })()`,
  }).catch(() => ({ value: { ok: false, name: 'NavigatedAway' } }));
  await waitForCondition(async () => {
    const s = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
    return s.pendingPasskeyPrompt?.mode === 'get';
  });
  await rpc(sockPath, { cmd: 'open', url: localPageB, inActiveTab: true, foreground: true, bench: false });
  await rpc(sockPath, { cmd: 'wait', id: pkTab });
  await navGetPromise;
  const sAfterNav = (await rpc(sockPath, { cmd: 'probe' })).state as BrowserStatePayload;
  assert.equal(sAfterNav.pendingPasskeyPrompt, null);
  await rpc(sockPath, { cmd: 'action', name: 'tab:close', payload: { id: pkTab } });
});
