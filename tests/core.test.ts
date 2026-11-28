import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  editableAddress,
  matchExactCommand,
  parseInternalPage,
  prettyHost,
  resolveUrlInput,
  securityKind,
} from '../src/main/address';
import { BookmarksStore } from '../src/main/bookmarks';
import { Curtain } from '../src/main/curtain';
import { buildSearchUrl, isValidEngineTemplate, normalizeTemplate } from '../src/main/engine';
import { ExtensionsManager } from '../src/main/extensions';
import { HistoryStore } from '../src/main/history';
import { SessionStore } from '../src/main/session';
import { Shield } from '../src/main/shield';
import { FIRST_SPACE_ID, SpacesAndProfiles } from '../src/main/spaces';
import { Store } from '../src/main/store';
import { SecretBackend, Vault } from '../src/main/vault';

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
  assert.equal(resolveUrlInput('search://settings/privacy'), 'search://settings/privacy');
  assert.equal(editableAddress('https://example.com/'), 'example.com');
  assert.equal(prettyHost('https://www.github.com/driceroland/Search'), 'github.com');
  assert.equal(securityKind('https://github.com'), 'https');
  assert.equal(securityKind('http://localhost:3000'), 'local');
  assert.equal(securityKind('http://example.com'), 'http');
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
