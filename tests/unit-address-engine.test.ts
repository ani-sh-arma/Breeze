import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  ADDRESS_COMMANDS,
  DDG_BANGS,
  editableAddress,
  internalPageTitle,
  internalPageUrl,
  isAllowedWebNavigationUrl,
  isExternalAppScheme,
  isLocalOrLanHost,
  isPrivateIPv4,
  lanName,
  looksLikeHost,
  matchExactCommand,
  matchNearCommands,
  parseInternalPage,
  prettyHost,
  registrableDomain,
  resolveCliTargetUrl,
  resolveFileInput,
  resolveSiteShortcut,
  resolveUrlInput,
  securityKind,
  withoutWww,
} from '../src/main/address';
import { BookmarksStore } from '../src/main/bookmarks';
import {
  SEARCH_ENGINES,
  buildSearchUrl,
  engineTemplate,
  fetchEngineSuggestions,
  isValidEngineTemplate,
  normalizeTemplate,
} from '../src/main/engine';
import { HistoryStore } from '../src/main/history';
import { defaultPrefs } from '../src/main/prefs';
import { Store } from '../src/main/store';
import { buildSuggestions } from '../src/main/suggestions';
import { InternalPageKind, TabSnapshot } from '../src/shared/types';

function tempStore(): Store {
  return new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-unit-addr-')));
}

function makeTabSnapshot(overrides: Partial<TabSnapshot> = {}): TabSnapshot {
  return {
    id: 'tab-1',
    url: 'https://example.com/',
    title: 'Example Domain',
    favicon: null,
    pin: null,
    pinID: null,
    listed: false,
    everywhere: false,
    home: null,
    name: null,
    groupID: null,
    shy: false,
    bench: false,
    muted: false,
    audible: false,
    loading: false,
    progress: 0,
    canGoBack: false,
    canGoForward: false,
    sleeping: false,
    keepAwake: false,
    readerActive: false,
    duskActive: false,
    zoom: 1,
    security: 'https',
    blockedPopups: [],
    internalPage: null,
    lastActiveAt: Date.now(),
    scrollY: 0,
    thumbnailDataUrl: null,
    ...overrides,
  };
}

test('Internal pages: parseInternalPage, internalPageUrl, and internalPageTitle cover all 8 kinds', () => {
  const kinds: InternalPageKind[] = [
    'settings',
    'history',
    'downloads',
    'bookmarks',
    'passwords',
    'archive',
    'import',
    'release-notes',
  ];
  for (const kind of kinds) {
    assert.deepEqual(parseInternalPage(`breeze://${kind}`), { kind });
    assert.deepEqual(parseInternalPage(`search://${kind}`), { kind });
    assert.equal(internalPageUrl({ kind }), `breeze://${kind}`);
    assert.ok(internalPageTitle(kind).length > 0);
  }
  assert.deepEqual(parseInternalPage('breeze://settings/privacy%20controls'), {
    kind: 'settings',
    detail: 'privacy controls',
  });
  assert.equal(internalPageUrl({ kind: 'settings', detail: 'privacy controls' }), 'breeze://settings/privacy%20controls');
  assert.equal(parseInternalPage('breeze://unknown-page'), null);
  assert.equal(parseInternalPage('https://settings'), null);
  assert.equal(parseInternalPage('not a url'), null);
});

test('IPv4 private/reserved, LAN suffixes, IPv6, IDN/Punycode, and URL resolution rules', () => {
  // RFC 1918, loopback, link-local, CGNAT
  assert.equal(isPrivateIPv4('10.0.0.1'), true);
  assert.equal(isPrivateIPv4('127.0.0.1'), true);
  assert.equal(isPrivateIPv4('169.254.169.254'), true);
  assert.equal(isPrivateIPv4('100.64.0.1'), true);
  assert.equal(isPrivateIPv4('100.127.255.254'), true);
  assert.equal(isPrivateIPv4('100.128.0.1'), false);
  assert.equal(isPrivateIPv4('172.16.0.1'), true);
  assert.equal(isPrivateIPv4('172.31.255.255'), true);
  assert.equal(isPrivateIPv4('172.32.0.1'), false);
  assert.equal(isPrivateIPv4('192.168.1.50'), true);
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
  assert.equal(isPrivateIPv4('999.1.1.1'), false);

  // LAN names
  for (const suffix of ['local', 'lan', 'home', 'home.arpa', 'localdomain', 'internal']) {
    assert.equal(lanName(`nas.${suffix}`), true);
    assert.equal(isLocalOrLanHost(`nas.${suffix}`), true);
  }
  assert.equal(isLocalOrLanHost('sub.localhost'), true);
  assert.equal(isLocalOrLanHost('[::1]'), true);
  assert.equal(isLocalOrLanHost('example.com'), false);

  // Host validation including Punycode & Unicode IDNs
  assert.equal(looksLikeHost('xn--bcher-kva.xn--p1ai'), true);
  assert.equal(looksLikeHost('münchen.de'), true);
  assert.equal(looksLikeHost('[::1]'), true);
  assert.equal(looksLikeHost('-bad.com'), false);
  assert.equal(looksLikeHost('bad-.com'), false);
  assert.equal(looksLikeHost('singleword'), false);

  // resolveUrlInput
  assert.equal(resolveUrlInput('   '), null);
  assert.equal(resolveUrlInput('two words'), null);
  assert.equal(resolveUrlInput('dev.localhost:5173/app'), 'http://dev.localhost:5173/app');
  assert.equal(resolveUrlInput('[::1]:3000/api'), 'http://[::1]:3000/api');
  assert.equal(resolveUrlInput('10.0.0.5:8080'), 'http://10.0.0.5:8080/');
  assert.equal(resolveUrlInput('münchen.de'), 'https://xn--mnchen-3ya.de/');
  assert.equal(resolveUrlInput('about:blank'), 'about:blank');
  assert.equal(resolveUrlInput('data:text/plain,hello'), 'data:text/plain,hello');
  assert.equal(resolveUrlInput('javascript:alert(1)'), null);
  assert.equal(resolveUrlInput('mailto:user@example.com'), null);

  // securityKind handles IPv6 [::1], *.localhost, private IPs, file, internal, insecure
  assert.equal(securityKind(''), 'internal');
  assert.equal(securityKind('about:blank'), 'internal');
  assert.equal(securityKind('breeze://passwords'), 'internal');
  assert.equal(securityKind('http://[::1]:3000/'), 'local');
  assert.equal(securityKind('http://app.localhost:8080/'), 'local');
  assert.equal(securityKind('http://192.168.1.1/'), 'local');
  assert.equal(securityKind('file:///tmp/index.html'), 'local');
  assert.equal(securityKind('https://example.com'), 'https');
  assert.equal(securityKind('http://example.com'), 'http');
  assert.equal(securityKind('ftp://example.com'), 'insecure');
});

test('External app schemes and web navigation URL safety boundaries', () => {
  // Safe external schemes (both with and without //)
  assert.equal(isExternalAppScheme('mailto:alice@example.com'), 'mailto:alice@example.com');
  assert.equal(isExternalAppScheme('tel:+15551234567'), 'tel:+15551234567');
  assert.equal(isExternalAppScheme('magnet:?xt=urn:btih:12345'), 'magnet:?xt=urn:btih:12345');
  assert.equal(isExternalAppScheme('vscode://file/tmp/a.ts'), 'vscode://file/tmp/a.ts');

  // Must NOT treat host:port or dangerous/internal schemes as external apps
  assert.equal(isExternalAppScheme('localhost:3000'), null);
  assert.equal(isExternalAppScheme('javascript:alert(1)'), null);
  assert.equal(isExternalAppScheme('vbscript:msgbox(1)'), null);
  assert.equal(isExternalAppScheme('data:text/html,<h1>x</h1>'), null);
  assert.equal(isExternalAppScheme('blob:https://example.com/123'), null);
  assert.equal(isExternalAppScheme('file:///etc/passwd'), null);
  assert.equal(isExternalAppScheme('breeze://settings'), null);
  assert.equal(isExternalAppScheme('https://example.com'), null);

  // Web content navigation whitelist prevents web pages opening privileged schemes
  assert.equal(isAllowedWebNavigationUrl('https://example.com/a'), true);
  assert.equal(isAllowedWebNavigationUrl('http://localhost:3000'), true);
  assert.equal(isAllowedWebNavigationUrl('about:blank'), true);
  assert.equal(isAllowedWebNavigationUrl('blob:https://example.com/1'), true);
  assert.equal(isAllowedWebNavigationUrl('data:text/html,<h1>spoof</h1>'), false);
  assert.equal(isAllowedWebNavigationUrl('data:text/html,<h1>ok</h1>', true), true);
  assert.equal(isAllowedWebNavigationUrl('breeze://settings'), false);
  assert.equal(isAllowedWebNavigationUrl('search://passwords'), false);
  assert.equal(isAllowedWebNavigationUrl('file:///etc/passwd'), false);
  assert.equal(isAllowedWebNavigationUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedWebNavigationUrl('chrome-extension://abcd/popup.html'), false);
});

test('resolveFileInput, editableAddress, withoutWww, prettyHost, and registrableDomain', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-file-test-'));
  const htmlPath = path.join(dir, 'hello world.html');
  fs.writeFileSync(htmlPath, '<h1>Hi</h1>');

  assert.equal(resolveFileInput(htmlPath), `file://${encodeURI(htmlPath)}`);
  assert.equal(resolveFileInput(dir), null);
  assert.equal(resolveFileInput(path.join(dir, 'missing.html')), null);
  assert.equal(resolveFileInput('//network/share'), null);

  assert.equal(editableAddress('https://example.com/'), 'example.com');
  assert.equal(editableAddress('https://example.com/docs?q=1'), 'example.com/docs?q=1');
  assert.equal(editableAddress('http://example.com/'), 'http://example.com/'); // does not roundtrip to http
  assert.equal(editableAddress('breeze://settings'), 'breeze://settings');

  assert.equal(withoutWww('WWW.Example.COM'), 'example.com');
  assert.equal(prettyHost('breeze://bookmarks'), 'Bookmarks');
  assert.equal(prettyHost('file:///tmp/my%20file.pdf'), 'my file.pdf');
  assert.equal(registrableDomain(''), '');
  assert.equal(registrableDomain('::1'), '::1');
  assert.equal(registrableDomain('a.b.vercel.app'), 'b.vercel.app');
  assert.equal(registrableDomain('app1.onrender.com'), 'app1.onrender.com');
  assert.equal(registrableDomain('app2.fly.dev'), 'app2.fly.dev');
  assert.equal(registrableDomain('portal.azurewebsites.net'), 'portal.azurewebsites.net');
  assert.equal(registrableDomain('uni.ac.in'), 'uni.ac.in');
});

test('Site @shortcuts, !bangs, exact commands, and near commands', () => {
  assert.equal(resolveSiteShortcut(''), null);
  assert.equal(resolveSiteShortcut('!unknownbang query'), null);
  assert.equal(resolveSiteShortcut('@unknown query'), null);

  for (const bang of Object.keys(DDG_BANGS)) {
    const res = resolveSiteShortcut(`!${bang} hello`);
    assert.ok(res && res.url.startsWith('https://'));
  }

  assert.ok(ADDRESS_COMMANDS.length >= 20);
  assert.equal(matchExactCommand('  SETTINGS ')?.id, 'app.settings');
  assert.equal(matchExactCommand('private window')?.id, 'file.newPrivateWindow');
  assert.equal(matchExactCommand(''), null);
  assert.equal(matchNearCommands('hi').length, 0);
  const near = matchNearCommands('sidebar');
  assert.ok(near.length > 0 && near.length <= 3);
});

test('Search engine templates validate origins and fetchEngineSuggestions handles HTTP/errors/timeouts', async () => {
  for (const id of Object.keys(SEARCH_ENGINES) as Array<keyof typeof SEARCH_ENGINES>) {
    if (id !== 'custom') {
      assert.equal(isValidEngineTemplate(SEARCH_ENGINES[id].template), true);
    }
  }
  assert.equal(normalizeTemplate('example.com?q={searchTerms}'), 'https://example.com?q=%s');
  assert.equal(isValidEngineTemplate('https://%s.evil.com/search'), false);
  assert.equal(isValidEngineTemplate('https://%s@evil.com/search'), false);
  assert.equal(isValidEngineTemplate('ftp://example.com/?q=%s'), false);
  assert.equal(isValidEngineTemplate('https://example.com/no-placeholder'), false);
  assert.equal(engineTemplate('custom', 'invalid'), SEARCH_ENGINES.google.template);
  assert.equal(engineTemplate('custom', 'https://kagi.com/search?q=%s'), 'https://kagi.com/search?q=%s');
  assert.equal(buildSearchUrl('   ', 'google', ''), null);

  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/ok')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(['breeze', ['breeze browser', 'breeze linux', 'breeze ubuntu']]));
    } else if (req.url?.startsWith('/err')) {
      res.writeHead(500);
      res.end('fail');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not-json');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const ok = await fetchEngineSuggestions('breeze', 'custom', `http://127.0.0.1:${port}/ok?q=%s`);
    assert.deepEqual(ok, ['breeze browser', 'breeze linux', 'breeze ubuntu']);

    const tooShort = await fetchEngineSuggestions('a', 'custom', `http://127.0.0.1:${port}/ok?q=%s`);
    assert.deepEqual(tooShort, []);

    const errRes = await fetchEngineSuggestions('breeze', 'custom', `http://127.0.0.1:${port}/err?q=%s`);
    assert.deepEqual(errRes, []);

    const badJson = await fetchEngineSuggestions('breeze', 'custom', `http://127.0.0.1:${port}/bad?q=%s`);
    assert.deepEqual(badJson, []);
  } finally {
    server.close();
  }
});

test('buildSuggestions integrates open tabs, history, bookmarks, commands, shortcuts, and prefs', async () => {
  const store = tempStore();
  const history = new HistoryStore(store);
  const bookmarks = new BookmarksStore(store);
  const prefs = defaultPrefs(false);

  history.record('https://docs.python.org/3/', 'Python 3 Docs');
  history.record('https://example.com/', 'Example Domain');
  bookmarks.addSite('Arch Wiki', 'https://wiki.archlinux.org/');

  const tabs: TabSnapshot[] = [
    makeTabSnapshot({ id: 't1', url: 'https://example.com/', title: 'Example Domain', pin: 'E' }),
    makeTabSnapshot({ id: 't2', url: 'about:blank', title: 'New Tab' }),
    makeTabSnapshot({ id: 't3', url: 'https://bench.local/', title: 'Bench', bench: true }),
  ];

  // Empty query lists open non-blank non-bench tabs + deduplicated history
  const emptyList = await buildSuggestions({ typed: '', tabs, history, bookmarks, prefs });
  assert.equal(emptyList[0].kind, 'open');
  assert.equal(emptyList[0].tabId, 't1');
  assert.ok(emptyList.some((s) => s.kind === 'visited' && s.url === 'https://docs.python.org/3/'));
  assert.equal(emptyList.filter((s) => s.url === 'https://example.com/').length, 1);
  assert.equal(emptyList.some((s) => s.url === 'https://bench.local/'), false);

  // !bang shortcut
  const bangList = await buildSuggestions({ typed: '!w turing', tabs, history, bookmarks, prefs });
  assert.equal(bangList[0].shortcut, '!w');

  // Exact command
  const cmdList = await buildSuggestions({ typed: 'settings', tabs, history, bookmarks, prefs });
  assert.equal(cmdList[0].kind, 'command');
  assert.equal(cmdList[0].commandId, 'app.settings');

  // Bookmark & search fallback
  const bmList = await buildSuggestions({ typed: 'arch', tabs, history, bookmarks, prefs });
  assert.ok(bmList.some((s) => s.kind === 'bookmark' && s.url === 'https://wiki.archlinux.org/'));
  assert.ok(bmList.some((s) => s.kind === 'search'));

  // Respect disabled toggles
  const mutedPrefs = { ...prefs, siteShortcuts: false, addressCommands: false, searchOnType: false };
  const restricted = await buildSuggestions({ typed: '!w turing', tabs, history, bookmarks, prefs: mutedPrefs });
  assert.equal(restricted.length, 0);
});

test('resolveCliTargetUrl skips Electron defaultApp entrypoint script', () => {
  const tmpFile = path.join(os.tmpdir(), `breeze-cli-arg-${Date.now()}.html`);
  fs.writeFileSync(tmpFile, '<h1>cli</h1>');
  try {
    const mainScript = path.resolve('dist/main/index.js');
    assert.equal(
      resolveCliTargetUrl(['electron', mainScript], {
        defaultApp: true,
        appPath: process.cwd(),
        mainScriptPath: mainScript,
      }),
      undefined
    );
    assert.equal(
      resolveCliTargetUrl(['electron', '.', mainScript], {
        defaultApp: true,
        appPath: process.cwd(),
        mainScriptPath: mainScript,
      }),
      undefined
    );
    assert.equal(
      resolveCliTargetUrl(['electron', '.', 'https://github.com/login'], {
        defaultApp: true,
        appPath: process.cwd(),
        mainScriptPath: mainScript,
      }),
      'https://github.com/login'
    );
    assert.equal(
      resolveCliTargetUrl(['electron', '.', tmpFile], {
        defaultApp: true,
        appPath: process.cwd(),
        mainScriptPath: mainScript,
      }),
      `file://${encodeURI(tmpFile)}`
    );
  } finally {
    fs.unlinkSync(tmpFile);
  }
});
