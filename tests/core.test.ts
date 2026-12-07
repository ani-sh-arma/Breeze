import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DDG_BANGS,
  editableAddress,
  matchExactCommand,
  parseInternalPage,
  prettyHost,
  registrableDomain,
  resolveSiteShortcut,
  resolveUrlInput,
  securityKind,
} from '../src/main/address';
import { normalizeSplitSizes } from '../src/shared/splits';
import { BookmarksStore } from '../src/main/bookmarks';
import { Curtain } from '../src/main/curtain';
import { Dusk } from '../src/main/dusk';
import { buildSearchUrl, isValidEngineTemplate, normalizeTemplate } from '../src/main/engine';
import { ExtensionsManager } from '../src/main/extensions';
import { HistoryStore } from '../src/main/history';
import { BrowserLogger } from '../src/main/logger';
import { TabNavigationStack } from '../src/main/nav-stack';
import { PasskeyVault, cborEncode, fromBase64Url, validateWebAuthnRpId } from '../src/main/passkeys';
import { PerfTracker } from '../src/main/perf';
import { SessionStore } from '../src/main/session';
import { Shield, cleanSecChUa, cleanUserAgent } from '../src/main/shield';
import { FIRST_SPACE_ID, SpacesAndProfiles } from '../src/main/spaces';
import { Store } from '../src/main/store';
import { SecretBackend, Vault } from '../src/main/vault';
import { PrefsStore, defaultPrefs } from '../src/main/prefs';
import { SIDEBAR_WIDTH_PX } from '../src/shared/types';
import { DEFAULT_UI_THEME_ID, UI_THEMES, getThemeDefinition } from '../src/shared/themes';
import { effectiveCombo, formatCombo, matchesCombo, SHORTCUT_COMMANDS } from '../src/shared/shortcuts';

function tempStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-linux-test-'));
  return new Store(dir);
}

test('Address resolution matches Search rules (local http vs public https vs words)', () => {
  assert.equal(resolveUrlInput('example.com'), 'https://example.com/');
  assert.equal(resolveUrlInput('localhost:3000'), 'http://localhost:3000/');
  assert.equal(resolveUrlInput('192.168.1.10:8080'), 'http://192.168.1.10:8080/');
  assert.equal(resolveUrlInput('0.0.0.0:5173'), 'http://localhost:5173/');
  assert.equal(resolveUrlInput('printer.local'), 'http://printer.local/');
  assert.equal(resolveUrlInput('hello world'), null);
  assert.equal(resolveUrlInput('user@example.com'), null);
  assert.equal(resolveUrlInput('breeze://settings/privacy'), 'breeze://settings/privacy');
  assert.equal(resolveUrlInput('search://settings/privacy'), 'search://settings/privacy');
  assert.equal(editableAddress('https://example.com/'), 'example.com');
  assert.equal(prettyHost('https://www.github.com/driceroland/Search'), 'github.com');
  assert.equal(securityKind('https://github.com'), 'https');
  assert.equal(securityKind('http://localhost:3000'), 'local');
  assert.equal(securityKind('http://example.com'), 'http');
  assert.deepEqual(parseInternalPage('breeze://settings/privacy'), { kind: 'settings', detail: 'privacy' });
  assert.deepEqual(parseInternalPage('search://settings/privacy'), { kind: 'settings', detail: 'privacy' });
});

test('Search engine templates and address commands', () => {
  assert.equal(normalizeTemplate('kagi.com/search?q={searchTerms}'), 'https://kagi.com/search?q=%s');
  assert.equal(isValidEngineTemplate('https://kagi.com/search?q=%s'), true);
  assert.equal(isValidEngineTemplate('javascript:alert(1)//%s'), false);
  assert.equal(buildSearchUrl('ubuntu 26 lts', 'duckduckgo', ''), 'https://duckduckgo.com/?q=ubuntu%2026%20lts');
  assert.equal(matchExactCommand('Settings')?.id, 'app.settings');
  assert.equal(matchExactCommand('settings for gmail'), null);
});

test('Shield blocks third-party trackers, skips first-party, respects per-site pause', () => {
  const store = tempStore();
  const shield = new Shield(store);
  assert.equal(shield.shouldBlockRequest('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'https://news.ycombinator.com/'), true);
  assert.equal(shield.shouldBlockRequest('https://news.ycombinator.com/app.js', 'https://news.ycombinator.com/'), false);
  // YouTube anti-wall ad_status.js allowed on YouTube, but ad stats blocked
  assert.equal(shield.shouldBlockRequest('https://static.doubleclick.net/instream/ad_status.js', 'https://www.youtube.com/watch?v=1'), false);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/api/stats/ads?v=1', 'https://www.youtube.com/watch?v=1'), true);

  shield.setPaused('news.ycombinator.com', true);
  assert.equal(shield.shouldBlockRequest('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'https://www.news.ycombinator.com/'), false);
});

test('Curtain persists per-host hidden selectors and generates CSS', () => {
  const store = tempStore();
  const curtain = new Curtain(store);
  curtain.hide('www.example.com', { selector: '#cookie-banner', label: 'Cookie Banner', date: 1000 });
  assert.equal(curtain.veilsFor('example.com').length, 1);
  assert.match(curtain.cssFor('https://www.example.com/about') ?? '', /#cookie-banner \{ display: none !important; \}/);
  curtain.unhide('example.com', '#cookie-banner');
  assert.equal(curtain.veilsFor('example.com').length, 0);
});

test('Vault encrypts via secret backend, matches subdomains, and imports CSV', () => {
  const store = tempStore();
  const fakeBackend: SecretBackend = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`ENC:${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').replace(/^ENC:/, ''),
  };
  const vault = new Vault(store, fakeBackend);
  assert.equal(vault.save('accounts.example.com', 'alice', 's3cr3t'), true);
  assert.equal(vault.secret('accounts.example.com', 'alice'), 's3cr3t');
  assert.equal(vault.matching('app.example.com', true).length, 1);
  assert.equal(vault.matching('app.example.com', false).length, 0);

  const imported = vault.importCsv('name,url,username,password\nGitHub,https://github.com/login,bob,hunter2\n');
  assert.equal(imported, 1);
  assert.equal(vault.secret('github.com', 'bob'), 'hunter2');
});

test('History, Bookmarks, Spaces, and Session fresh-start behave like Search', () => {
  const store = tempStore();
  const history = new HistoryStore(store);
  history.record('https://ubuntu.com/download', 'Download Ubuntu');
  assert.equal(history.search('ubuntu').length, 1);

  const bm = new BookmarksStore(store);
  bm.addSite('Ubuntu', 'https://ubuntu.com/download');
  assert.equal(bm.contains('https://ubuntu.com/download'), true);

  const sp = new SpacesAndProfiles(store);
  const work = sp.createSpace({ name: 'Work', colour: 2 });
  assert.equal(sp.allSpaces().length, 2);
  assert.notEqual(
    store.partitionFor({ shy: false, spaceId: work.id, profileId: sp.allProfiles()[0].id, sharesSignIns: false, homeSpaceId: FIRST_SPACE_ID }),
    store.partitionFor({ shy: false, spaceId: FIRST_SPACE_ID, profileId: sp.allProfiles()[0].id, sharesSignIns: false, homeSpaceId: FIRST_SPACE_ID })
  );

  const sess = new SessionStore(store);
  sess.write(FIRST_SPACE_ID, {
    tabs: [
      { url: 'https://mail.google.com', title: 'Gmail', pin: 'G', pinID: 'p1', listed: false, everywhere: false, home: 'https://mail.google.com', name: null, groupID: null, muted: false, touched: 1, scrollY: 0 },
      { url: 'https://news.ycombinator.com', title: 'HN', pin: null, pinID: null, listed: false, everywhere: false, home: null, name: null, groupID: null, muted: false, touched: 1, scrollY: 0 },
    ],
    active: 1,
    groups: [],
    splits: [],
  });
  sess.startFresh([FIRST_SPACE_ID]);
  const after = sess.read(FIRST_SPACE_ID);
  assert.equal(after.tabs.length, 1);
  assert.equal(after.tabs[0].pin, 'G');
  assert.equal(after.active, -1);
});

test('Extensions ID parsing and CRX3 container parsing', () => {
  const url = 'https://chromewebstore.google.com/detail/ublock-origin-lite/ddkjiahejlhfcafbddmgiahcphecmpfh';
  assert.equal(ExtensionsManager.storeIdFromUrl(url), 'ddkjiahejlhfcafbddmgiahcphecmpfh');
  assert.equal(ExtensionsManager.extractId('ddkjiahejlhfcafbddmgiahcphecmpfh'), 'ddkjiahejlhfcafbddmgiahcphecmpfh');

  // Minimal valid CRX3 container: Cr24 + v3 + 0-byte header + zip bytes
  const header = Buffer.alloc(12);
  header.write('Cr24', 0, 'ascii');
  header.writeUInt32LE(3, 4);
  header.writeUInt32LE(0, 8);
  const fakeZip = Buffer.from('PK\x03\x04test');
  const crx = Buffer.concat([header, fakeZip]);
  const parsed = ExtensionsManager.extractZipFromCrx3(crx);
  assert.equal(parsed.zip.toString('utf8'), fakeZip.toString('utf8'));
});

test('Shortcuts catalog uses Zen defaults, overrides, and parses combos accurately', () => {
  assert.ok(SHORTCUT_COMMANDS.length >= 30);
  const prefs = { ...defaultPrefs(true), shortcuts: {} as Record<string, string | null> };
  assert.equal(effectiveCombo('view.fold', prefs), 'Ctrl+B');
  assert.equal(effectiveCombo('tabs.copyAddress', prefs), 'Ctrl+Shift+C');
  assert.equal(effectiveCombo('view.floatingSidebar', prefs), 'Ctrl+Shift+E');
  assert.equal(effectiveCombo('file.editAddressFloating', prefs), 'Alt+E');
  assert.equal(effectiveCombo('spaces.previousAlt', prefs), 'Alt+A');
  assert.equal(effectiveCombo('spaces.nextAlt', prefs), 'Alt+S');
  assert.equal(effectiveCombo('view.fullscreen', prefs), 'F11');

  assert.equal(
    matchesCombo({ key: 'e', code: 'KeyE', control: false, shift: false, alt: true, meta: false }, 'Alt+E'),
    true
  );
  assert.equal(
    matchesCombo({ key: 'a', code: 'KeyA', control: false, shift: false, alt: true, meta: false }, 'Alt+A'),
    true
  );
  assert.equal(
    matchesCombo({ key: 's', code: 'KeyS', control: false, shift: false, alt: true, meta: false }, 'Alt+S'),
    true
  );
  assert.equal(effectiveCombo('tabs.back', prefs), 'Alt+Left');
  assert.equal(effectiveCombo('tabs.forward', prefs), 'Alt+Right');
  assert.equal(
    matchesCombo({ key: 'ArrowLeft', code: 'ArrowLeft', control: false, shift: false, alt: true, meta: false }, 'Alt+Left'),
    true
  );
  assert.equal(
    matchesCombo({ key: 'ArrowRight', code: 'ArrowRight', control: false, shift: false, alt: true, meta: false }, 'Alt+Right'),
    true
  );

  assert.equal(
    matchesCombo({ key: 'c', code: 'KeyC', control: true, shift: true, alt: false, meta: false }, 'Ctrl+Shift+C'),
    true
  );
  assert.equal(
    matchesCombo({ key: 'c', code: 'KeyC', control: true, shift: false, alt: false, meta: false }, 'Ctrl+Shift+C'),
    false
  );
  assert.equal(
    formatCombo({ key: 'b', code: 'KeyB', control: true, shift: false, alt: false, meta: false }),
    'Ctrl+B'
  );

  const customPrefs = { ...defaultPrefs(true), shortcuts: { 'view.fold': 'Ctrl+Alt+B', 'view.reader': null } };
  assert.equal(effectiveCombo('view.fold', customPrefs), 'Ctrl+Alt+B');
  assert.equal(effectiveCombo('view.reader', customPrefs), null);
});

test('UI theme catalog has 5+ themes defaulting to github with complete light/dark tokens', () => {
  assert.equal(DEFAULT_UI_THEME_ID, 'github');
  assert.equal(defaultPrefs(false).uiTheme, 'github');
  assert.ok(UI_THEMES.length >= 5);
  assert.equal(UI_THEMES[0].id, 'github');
  for (const t of UI_THEMES) {
    assert.ok(t.light.sidebarBg && t.light.ground && t.light.accent && t.light.newTabGradient);
    assert.ok(t.dark.sidebarBg && t.dark.ground && t.dark.accent && t.dark.newTabGradient);
  }
  assert.equal(getThemeDefinition('nonexistent').id, 'github');
  assert.equal(getThemeDefinition('ocean-slate').id, 'ocean-slate');
});

test('Shield strips tracking click IDs and protects YouTube from ads while keeping ad_status', () => {
  assert.equal(
    Shield.stripClickTrackingParams('https://example.com/post?id=42&fbclid=abc123&msclkid=xyz'),
    'https://example.com/post?id=42'
  );
  assert.equal(Shield.stripClickTrackingParams('https://example.com/clean?page=2'), null);

  const store = tempStore();
  const shield = new Shield(store);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/pagead/viewthroughconversion', 'https://www.youtube.com/'), true);
  assert.equal(shield.shouldBlockRequest('https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'https://www.youtube.com/'), true);
  assert.equal(shield.shouldBlockRequest('https://static.doubleclick.net/instream/ad_status.js', 'https://www.youtube.com/'), false);
  assert.equal(shield.shouldBlockRequest('https://bat.bing.com/bat.js', 'https://example.org/'), true);
  assert.equal(shield.shouldBlockRequest('https://px.ads.linkedin.com/collect/', 'https://example.org/'), true);
  assert.equal(shield.shouldBlockRequest('https://popads.net/pop.js', 'https://example.org/'), true);
  assert.equal(
    Shield.stripClickTrackingParams('https://example.org/?a=1&ttclid=x&mkt_tok=y'),
    'https://example.org/?a=1'
  );
  assert.match(Shield.youtubeScrubberScript(), /adPlacements/);
  assert.match(Shield.youtubeSkipperScript(), /playbackRate\s*=\s*16/);
});

test('BrowserLogger writes session banner, errors, and crash entries to tmp file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-log-test-'));
  const logFile = path.join(dir, 'breeze-browser.log');
  const log = new BrowserLogger(logFile);
  log.info('window', 'created test window');
  log.error('ipc', 'boom', new Error('test error'));
  log.crash('renderer', 'render-process-gone', { reason: 'crashed' });
  const text = fs.readFileSync(logFile, 'utf8');
  assert.match(text, /Breeze session start/);
  assert.match(text, /\[INFO\] \[window\] created test window/);
  assert.match(text, /\[ERROR\] \[ipc\] boom Error: test error/);
  assert.match(text, /\[CRASH\] \[renderer\] render-process-gone/);
});

test('Site @shortcuts and Dusk mode styles work as expected', () => {
  assert.equal(resolveSiteShortcut('@gh electron')?.url, 'https://github.com/search?q=electron');
  assert.equal(resolveSiteShortcut('@mdn flex')?.url, 'https://developer.mozilla.org/en-US/search?q=flex');
  assert.equal(resolveSiteShortcut('plain words'), null);
  assert.match(Dusk.script(true, 'colours'), /contrast\(0\.92\)/);
  assert.match(Dusk.script(true, 'filter'), /invert\(0\.92\)/);
});

test('PerfTracker records startup marks and collects resource metrics', () => {
  const perf = new PerfTracker();
  perf.mark('boot');
  const snap = perf.collect(undefined, { total: 4, awake: 2, sleeping: 2 });
  assert.ok(snap.marksMs.boot >= 0);
  assert.ok(snap.totalWorkingSetMB > 0);
  assert.equal(snap.tabs?.total, 4);
  assert.equal(snap.tabs?.sleeping, 2);
});

test('Registrable domain handles public suffixes, IPs, and subdomain matching', () => {
  assert.equal(registrableDomain('app.example.co.uk'), 'example.co.uk');
  assert.equal(registrableDomain('auth.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(registrableDomain('user.github.io'), 'user.github.io');
  assert.equal(registrableDomain('192.168.1.10'), '192.168.1.10');
  assert.equal(registrableDomain('localhost'), 'localhost');

  const store = tempStore();
  const vault = new Vault(store, {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString('utf8'),
  });
  vault.save('login.foo.co.uk', 'alice', 'pw1');
  vault.save('login.bar.co.uk', 'bob', 'pw2');
  const matches = vault.matching('app.foo.co.uk');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].user, 'alice');
});

test('Split normalization clamps to min and sums to 1.0, and Zoom Ctrl+Shift+= matches Ctrl+=', () => {
  const s1 = normalizeSplitSizes([0.02, 0.98], 0.15);
  assert.ok(Math.abs(s1[0] - 0.15) < 1e-9);
  assert.ok(Math.abs(s1[1] - 0.85) < 1e-9);
  assert.ok(Math.abs(s1.reduce((a, b) => a + b, 0) - 1) < 1e-9);

  const s2 = normalizeSplitSizes([0.05, 0.05, 0.9], 0.15);
  assert.ok(s2.every((v) => v >= 0.15 - 1e-9));
  assert.ok(Math.abs(s2.reduce((a, b) => a + b, 0) - 1) < 1e-9);

  assert.equal(
    matchesCombo({ key: '+', code: 'Equal', control: true, shift: true, alt: false, meta: false }, 'Ctrl+='),
    true
  );
  assert.equal(normalizeTemplate('example.com/search?q={search}'), 'https://example.com/search?q=%s');
});

test('Shield respects keepsSignIns for cross-site third-party cookie stripping', () => {
  const store = tempStore();
  const shield = new Shield(store);
  // Default keepsSignIns = true -> does not strip
  assert.equal(
    shield.shouldStripThirdPartyCookies('https://cdn.other.com/embed.js', 'https://app.example.co.uk/'),
    false
  );
  shield.keepsSignIns = false;
  assert.equal(
    shield.shouldStripThirdPartyCookies('https://cdn.other.com/embed.js', 'https://app.example.co.uk/'),
    true
  );
  // Same registrable site allowed even when keepsSignIns is false
  assert.equal(
    shield.shouldStripThirdPartyCookies('https://api.example.co.uk/auth', 'https://app.example.co.uk/'),
    false
  );
  shield.setPaused('app.example.co.uk', true);
  assert.equal(
    shield.shouldStripThirdPartyCookies('https://cdn.other.com/embed.js', 'https://app.example.co.uk/'),
    false
  );
});

test('DDG_BANGS includes 50+ bangs and resolves !bang, trailing !bang, standalone !bang, and @shortcut', () => {
  assert.ok(Object.keys(DDG_BANGS).length >= 50);

  const g = resolveSiteShortcut('!g electron linux');
  assert.ok(g);
  assert.equal(g.bang, '!g');
  assert.equal(g.url, 'https://www.google.com/search?q=electron%20linux');

  const yt = resolveSiteShortcut('!yt rust async tutorial');
  assert.ok(yt);
  assert.equal(yt.url, 'https://www.youtube.com/results?search_query=rust%20async%20tutorial');

  const w = resolveSiteShortcut('!w alan turing');
  assert.ok(w);
  assert.equal(w.url, 'https://en.wikipedia.org/w/index.php?search=alan%20turing');

  const gh = resolveSiteShortcut('!gh playwright');
  assert.ok(gh);
  assert.equal(gh.url, 'https://github.com/search?q=playwright');

  const so = resolveSiteShortcut('!so node test runner');
  assert.ok(so);
  assert.equal(so.url, 'https://stackoverflow.com/search?q=node%20test%20runner');

  const amz = resolveSiteShortcut('!amz mechanical keyboard');
  assert.ok(amz);
  assert.equal(amz.url, 'https://www.amazon.com/s?k=mechanical%20keyboard');

  const maps = resolveSiteShortcut('!maps berlin');
  assert.ok(maps);
  assert.equal(maps.url, 'https://www.google.com/maps/search/berlin');

  // Trailing bang syntax
  const trailing = resolveSiteShortcut('zen browser !yt');
  assert.ok(trailing);
  assert.equal(trailing.bang, '!yt');
  assert.equal(trailing.url, 'https://www.youtube.com/results?search_query=zen%20browser');

  // Standalone bang -> opens site home
  const standalone = resolveSiteShortcut('!gh');
  assert.ok(standalone);
  assert.equal(standalone.bang, '!gh');
  assert.equal(standalone.url, 'https://github.com/');

  // Legacy @shortcut syntax
  const legacy = resolveSiteShortcut('@gh electron');
  assert.ok(legacy);
  assert.equal(legacy.url, 'https://github.com/search?q=electron');
});

test('TabNavigationStack handles multi-step back/forward, branching, replaceCurrent, and scroll metadata', () => {
  const stack = new TabNavigationStack([{ url: 'about:blank', title: 'New Tab', scrollY: 0 }]);
  assert.equal(stack.canGoBack(), false);
  assert.equal(stack.canGoForward(), false);

  stack.push('https://example.com/', 'Example');
  stack.push('https://example.com/1', 'Page 1');
  stack.push('breeze://settings', 'Settings');
  stack.push('https://github.com/', 'GitHub');
  stack.push('https://github.com/explore', 'Explore');
  stack.updateCurrentMeta({ scrollY: 420 });

  assert.equal(stack.length, 6);
  assert.equal(stack.activeIndex, 5);
  assert.equal(stack.canGoBack(), true);
  assert.equal(stack.canGoForward(), false);

  // Step backward 4 steps across web -> internal -> web
  assert.equal(stack.goBack()?.url, 'https://github.com/');
  assert.equal(stack.goBack()?.url, 'breeze://settings');
  assert.equal(stack.goBack()?.url, 'https://example.com/1');
  assert.equal(stack.goBack()?.url, 'https://example.com/');
  assert.equal(stack.canGoBack(), true);
  assert.equal(stack.canGoForward(), true);

  // Step forward 2 steps
  assert.equal(stack.goForward()?.url, 'https://example.com/1');
  assert.equal(stack.goForward()?.url, 'breeze://settings');

  // Pushing a new URL truncates forward entries from index 3 onwards
  stack.push('https://news.ycombinator.com/', 'HN');
  assert.equal(stack.length, 5);
  assert.equal(stack.canGoForward(), false);
  assert.equal(stack.goBack()?.url, 'breeze://settings');
  assert.equal(stack.goForward()?.url, 'https://news.ycombinator.com/');

  // Redirect replacement updates URL in place without growing stack
  stack.replaceCurrent('https://news.ycombinator.com/news', 'Hacker News');
  assert.equal(stack.length, 5);
  assert.equal(stack.current()?.url, 'https://news.ycombinator.com/news');
});

test('PasskeyVault creates valid WebAuthn ES256 credentials, verifies signatures, and enforces RP ID rules', () => {
  const store = tempStore();
  const fakeBackend: SecretBackend = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`ENC:${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').replace(/^ENC:/, ''),
  };
  const pk = new PasskeyVault(store, fakeBackend);

  // RP ID validation
  assert.deepEqual(validateWebAuthnRpId('https://login.github.com', 'github.com'), {
    rpId: 'github.com',
    origin: 'https://login.github.com',
  });
  assert.throws(() => validateWebAuthnRpId('http://github.com', 'github.com'), /SecurityError/);
  assert.throws(() => validateWebAuthnRpId('https://login.github.com', 'evil.com'), /SecurityError/);
  assert.throws(() => validateWebAuthnRpId('https://app.bbc.co.uk', 'co.uk'), /SecurityError/);

  // Create passkey
  const regChallenge = crypto.randomBytes(32).toString('base64');
  const userId = crypto.randomBytes(16).toString('base64');
  const created = pk.create({
    callerOrigin: 'https://github.com',
    rpId: 'github.com',
    rpName: 'GitHub',
    userIdB64: userId,
    userName: 'alice@example.com',
    userDisplayName: 'Alice',
    challengeB64: regChallenge,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  });

  assert.equal(created.type, 'public-key');
  assert.equal(created.alg, -7);
  assert.equal(pk.all().length, 1);
  assert.equal(pk.hasExcludedCredential('github.com', [created.id]), true);

  // Assert passkey & verify ECDSA signature against exported SPKI public key
  const authChallenge = crypto.randomBytes(32).toString('base64');
  const assertion = pk.get({
    callerOrigin: 'https://gist.github.com',
    rpId: 'github.com',
    challengeB64: authChallenge,
    credentialId: created.id,
  });

  const authData = Buffer.from(assertion.authenticatorDataB64, 'base64');
  const clientDataJSON = Buffer.from(assertion.clientDataJSONB64, 'base64');
  const clientData = JSON.parse(clientDataJSON.toString('utf8')) as { type: string; origin: string };
  assert.equal(clientData.type, 'webauthn.get');
  assert.equal(clientData.origin, 'https://gist.github.com');

  const clientDataHash = crypto.createHash('sha256').update(clientDataJSON).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const signature = Buffer.from(assertion.signatureB64, 'base64');
  const spki = Buffer.from(created.publicKeySpkiB64, 'base64');
  const pubKey = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
  assert.equal(crypto.verify('sha256', signedData, pubKey, signature), true);

  // CBOR determinism sanity check & credential removal
  const encoded = cborEncode(new Map([[1, 2], [-1, 1]]));
  assert.ok(encoded.length > 0);
  assert.ok(fromBase64Url(created.id).length === 32);
  assert.equal(pk.remove(created.id), true);
  assert.equal(pk.all().length, 0);
});

test('OAuth User-Agent sanitization strips Electron & app tokens and defaults disable sidebar tab numbers', () => {
  const rawUa =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) breeze-browser/1.0.0 Chrome/134.0.6998.88 Electron/35.7.5 Safari/537.36';
  const cleaned = cleanUserAgent(rawUa, '134.0.6998.88');
  assert.equal(cleaned.includes('Electron/'), false);
  assert.equal(cleaned.includes('breeze-browser/'), false);
  assert.match(cleaned, /Chrome\/134\.0\.6998\.88/);

  const rawCh = '"Electron";v="35", "Chromium";v="134", "Not:A-Brand";v="24"';
  const cleanedCh = cleanSecChUa(rawCh, '134');
  assert.equal(cleanedCh.includes('Electron'), false);
  assert.match(cleanedCh, /"Google Chrome";v="134"/);

  const rawChromiumOnly = '"Not:A-Brand";v="24", "Chromium";v="134"';
  assert.match(cleanSecChUa(rawChromiumOnly, '134'), /"Google Chrome";v="134"/);

  const rawFull = '"Not:A-Brand";v="24.0.0.0", "Chromium";v="134.0.6998.205"';
  assert.match(cleanSecChUa(rawFull, '134', '134.0.6998.205'), /"Google Chrome";v="134\.0\.6998\.205"/);

  assert.equal(defaultPrefs(false).showTabNumbers, false);
});

test('Sidebar width presets default to medium (288px), migrate legacy prefs, and default spaceDifferentiator on', () => {
  assert.deepEqual(SIDEBAR_WIDTH_PX, { small: 248, medium: 288, large: 336 });
  const d = defaultPrefs(false);
  assert.equal(d.sidebarWidth, 'medium');
  assert.equal(d.columnWidth, 288);
  assert.equal(d.spaceDifferentiator, true);

  const store = tempStore();
  // Simulate an older prefs file without sidebarWidth (old 248px default).
  store.writeJson('prefs.json', { columnWidth: 248, sidebar: true });
  const loaded = new PrefsStore(store);
  assert.equal(loaded.current.sidebarWidth, 'medium');
  assert.equal(loaded.current.columnWidth, 288);
  assert.equal(loaded.current.spaceDifferentiator, true);
});

test('SpacesAndProfiles moveSpace reorders spaces left and right within bounds', () => {
  const store = tempStore();
  const sp = new SpacesAndProfiles(store);
  const work = sp.createSpace({ name: 'Work', colour: 1 });
  const research = sp.createSpace({ name: 'Research', colour: 2 });

  assert.deepEqual(
    sp.allSpaces().map((s) => s.id),
    [FIRST_SPACE_ID, work.id, research.id]
  );

  // Moving first left or last right is a no-op
  assert.equal(sp.moveSpace(FIRST_SPACE_ID, -1), false);
  assert.equal(sp.moveSpace(research.id, 1), false);

  // Move Research left past Work
  assert.equal(sp.moveSpace(research.id, -1), true);
  assert.deepEqual(
    sp.allSpaces().map((s) => s.id),
    [FIRST_SPACE_ID, research.id, work.id]
  );

  // Move Research back right
  assert.equal(sp.moveSpace(research.id, 1), true);
  assert.deepEqual(
    sp.allSpaces().map((s) => s.id),
    [FIRST_SPACE_ID, work.id, research.id]
  );
});
