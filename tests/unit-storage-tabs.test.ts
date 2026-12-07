import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BookmarksStore } from '../src/main/bookmarks';
import { DownloadsStore } from '../src/main/downloads';
import { ExtensionsManager, extractZipSafe } from '../src/main/extensions';
import { HistoryStore } from '../src/main/history';
import { BrowserLogger } from '../src/main/logger';
import { TabNavigationStack } from '../src/main/nav-stack';
import { PerfTracker } from '../src/main/perf';
import { PrefsStore, defaultPrefs } from '../src/main/prefs';
import { SessionStore } from '../src/main/session';
import { FIRST_SPACE_ID, PERSONAL_PROFILE_ID, SpacesAndProfiles } from '../src/main/spaces';
import { Store } from '../src/main/store';
import { SHORTCUT_COMMANDS, effectiveCombo, formatCombo, matchesCombo, normalizeKeyName, parseCombo } from '../src/shared/shortcuts';
import { normalizeSplitSizes } from '../src/shared/splits';
import { DEFAULT_UI_THEME_ID, UI_THEMES, getThemeDefinition } from '../src/shared/themes';

function tempDir(prefix = 'breeze-unit-store-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Store: XDG paths, atomic write with 0600 mode, corrupt JSON quarantine, and partitions', () => {
  const dir = tempDir();
  const store = new Store(dir);
  assert.equal(store.testing, true);
  store.writeJson('prefs.json', { a: 1 });
  const stat = fs.statSync(store.file('prefs.json'));
  assert.equal(stat.mode & 0o777, 0o600);

  // Corrupt JSON quarantined on read
  fs.writeFileSync(store.file('broken.json'), '{bad json');
  const fallback = store.readJson('broken.json', { ok: true });
  assert.deepEqual(fallback, { ok: true });
  assert.equal(fs.existsSync(store.file('broken.json')), false);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('broken.json.corrupt-')));

  // Subdir & removeFile
  const sub = store.subdir('cache');
  assert.equal(fs.existsSync(sub), true);
  store.removeFile('prefs.json');
  assert.equal(fs.existsSync(store.file('prefs.json')), false);

  // Partition isolation
  const shy = store.partitionFor({
    shy: true,
    spaceId: 's1',
    profileId: PERSONAL_PROFILE_ID,
    sharesSignIns: false,
    homeSpaceId: FIRST_SPACE_ID,
  });
  assert.equal(shy.startsWith('persist:'), false);
  const shared = store.partitionFor({
    shy: false,
    spaceId: 's2',
    profileId: PERSONAL_PROFILE_ID,
    sharesSignIns: true,
    homeSpaceId: FIRST_SPACE_ID,
  });
  const home = store.partitionFor({
    shy: false,
    spaceId: FIRST_SPACE_ID,
    profileId: PERSONAL_PROFILE_ID,
    sharesSignIns: false,
    homeSpaceId: FIRST_SPACE_ID,
  });
  const isolated = store.partitionFor({
    shy: false,
    spaceId: 's2',
    profileId: PERSONAL_PROFILE_ID,
    sharesSignIns: false,
    homeSpaceId: FIRST_SPACE_ID,
  });
  assert.equal(shared, home);
  assert.notEqual(isolated, home);
  assert.match(isolated, /^persist:/);
});

test('HistoryStore: identity normalization, frecency ranking, removal, and clearing', () => {
  const store = new Store(tempDir());
  const history = new HistoryStore(store);

  assert.equal(HistoryStore.identity('https://www.Example.COM/docs/?q=1'), 'example.com/docs?q=1');
  history.record('breeze://settings', 'Settings');
  history.record('file:///tmp/a.html', 'Local');
  assert.equal(history.all().length, 0);

  history.record('https://www.github.com/trending', 'GitHub Trending');
  history.record('https://github.com/trending', 'Trending Repositories');
  history.record('https://docs.rs/', 'Docs.rs');
  assert.equal(history.all().length, 2);
  assert.equal(history.search('github')[0].count, 2);
  assert.equal(history.search('github')[0].title, 'Trending Repositories');

  history.remove('https://docs.rs/');
  assert.equal(history.all().length, 1);
  history.clear();
  assert.equal(history.all().length, 0);
});

test('BookmarksStore: folders, search, Chromium JSON import, and Netscape HTML import', () => {
  const store = new Store(tempDir());
  const bm = new BookmarksStore(store);

  const folder = bm.addFolder('Dev');
  const sub = bm.addFolder('Docs', folder.id);
  bm.addSite('MDN', 'https://developer.mozilla.org/', sub.id);
  bm.addSite('', 'https://www.rust-lang.org/');
  assert.equal(bm.flatSites().length, 2);
  assert.equal(bm.contains('https://developer.mozilla.org/'), true);
  assert.equal(bm.search('mozilla developer').length, 1);

  // Import Chromium bookmarks JSON with nested folders and duplicate URL
  const chromeFile = path.join(tempDir(), 'Bookmarks');
  fs.writeFileSync(
    chromeFile,
    JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [
            { type: 'url', name: 'MDN Dup', url: 'https://developer.mozilla.org/' },
            {
              type: 'folder',
              name: 'Linux',
              children: [{ type: 'url', name: 'Ubuntu', url: 'https://ubuntu.com/' }],
            },
          ],
        },
      },
    })
  );
  assert.equal(bm.importChromiumFile(chromeFile), 1);
  assert.equal(bm.contains('https://ubuntu.com/'), true);

  // Import Netscape HTML format
  const html = `<DL><DT><A HREF="https://kernel.org/">Linux Kernel</A><DT><A HREF="https://ubuntu.com/">Dup</A></DL>`;
  assert.equal(bm.importHtml(html), 1);
  assert.equal(bm.contains('https://kernel.org/'), true);

  bm.removeByUrl('https://ubuntu.com/');
  assert.equal(bm.contains('https://ubuntu.com/'), false);
  bm.remove(folder.id);
  assert.equal(bm.contains('https://developer.mozilla.org/'), false);
});

test('DownloadsStore: filename sanitization blocks path traversal and mock session download lifecycle works', () => {
  assert.equal(DownloadsStore.sanitizeFilename('../../.bashrc'), 'bashrc');
  assert.equal(DownloadsStore.sanitizeFilename('..\\..\\Windows\\System32\\cmd.exe'), 'cmd.exe');
  assert.equal(DownloadsStore.sanitizeFilename('..'), 'download');
  assert.equal(DownloadsStore.sanitizeFilename('\0\x01'), 'download');
  assert.equal(DownloadsStore.sanitizeFilename('report-2026.pdf'), 'report-2026.pdf');

  assert.equal(DownloadsStore.sanitizeAddress('https://user:secret@example.com/file.zip?a=1'), 'https://example.com/file.zip?a=1');
  assert.equal(DownloadsStore.sanitizeAddress('file:///tmp/x'), null);

  const dir = tempDir();
  const dlDir = path.join(dir, 'downloads');
  const store = new Store(dir);
  let changes = 0;
  const downloads = new DownloadsStore(store, () => { changes++; }, () => dlDir, () => false);

  // Mock Electron Session and DownloadItem
  const fakeSession = new EventEmitter() as unknown as Electron.Session;
  downloads.attachSession(fakeSession, false);

  const item = new EventEmitter() as unknown as Electron.DownloadItem & {
    _savePath: string;
    _received: number;
    _paused: boolean;
  };
  item._savePath = '';
  item._received = 0;
  item._paused = false;
  item.getFilename = () => '../../evil.txt';
  item.setSavePath = (p: string) => { item._savePath = p; };
  item.getURLChain = () => ['https://user:pass@cdn.example.com/evil.txt'];
  item.getURL = () => 'https://cdn.example.com/evil.txt';
  item.getTotalBytes = () => 100;
  item.getReceivedBytes = () => item._received;
  item.isPaused = () => item._paused;
  item.pause = () => { item._paused = true; };
  item.resume = () => { item._paused = false; };
  item.canResume = () => true;
  item.cancel = () => {};

  fakeSession.emit('will-download', {}, item);
  assert.ok(item._savePath.startsWith(path.resolve(dlDir) + path.sep));
  assert.equal(path.basename(item._savePath), 'evil.txt');
  assert.equal(downloads.allActive().length, 1);
  assert.equal(downloads.allActive()[0].url, 'https://cdn.example.com/evil.txt');

  const activeId = downloads.allActive()[0].id;
  downloads.pause(activeId);
  assert.equal(downloads.allActive()[0].state, 'paused');
  downloads.resume(activeId);
  assert.equal(downloads.allActive()[0].state, 'downloading');

  item._received = 50;
  item.emit('updated', {}, 'progressing');
  assert.equal(downloads.allActive()[0].fraction, 0.5);

  fs.writeFileSync(item._savePath, 'hello');
  item.emit('done', {}, 'completed');
  assert.equal(downloads.allActive().length, 0);
  assert.equal(downloads.allKept().length, 1);
  assert.equal(downloads.allKept()[0].exists, true);
  assert.ok(changes >= 4);

  downloads.forgetAddresses();
  assert.equal(downloads.allKept()[0].address, null);
  downloads.forgetKept(item._savePath);
  assert.equal(downloads.allKept().length, 0);
});

test('ExtensionsManager: CRX3 protobuf key extraction, unpacked loading, and session toggling', async () => {
  const store = new Store(tempDir());
  const mgr = new ExtensionsManager(store);

  // Build protobuf AsymmetricKeyProof (field 2 = RSA proof, inner field 1 = pubKey bytes)
  const pubKey = Buffer.from('test-public-key-der');
  const inner = Buffer.concat([Buffer.from([0x0a, pubKey.length]), pubKey]);
  const headerProto = Buffer.concat([Buffer.from([0x12, inner.length]), inner]);
  const prefix = Buffer.alloc(12);
  prefix.write('Cr24', 0, 'ascii');
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(headerProto.length, 8);
  const zipData = Buffer.from('PK\x03\x04payload');
  const crx = Buffer.concat([prefix, headerProto, zipData]);

  const extracted = ExtensionsManager.extractZipFromCrx3(crx);
  assert.equal(extracted.zip.toString('utf8'), 'PK\x03\x04payload');
  assert.equal(extracted.publicKeys.length, 1);
  assert.deepEqual(extracted.publicKeys[0], pubKey);
  const derivedId = ExtensionsManager.lettersIdFromPublicKey(pubKey);
  assert.match(derivedId, /^[a-p]{32}$/);

  assert.throws(() => ExtensionsManager.extractZipFromCrx3(Buffer.from('NOPE')), /Cr24/);
  const v2 = Buffer.alloc(16);
  v2.write('Cr24', 0, 'ascii');
  v2.writeUInt32LE(2, 4);
  assert.throws(() => ExtensionsManager.extractZipFromCrx3(v2), /Unsupported CRX version 2/);

  // Store URL variants
  assert.equal(
    ExtensionsManager.storeIdFromUrl('https://chrome.google.com/webstore/detail/test/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  );
  assert.equal(
    ExtensionsManager.storeIdFromUrl('http://chromewebstore.google.com/detail/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    null
  );

  // Unpacked extension + theme rejection + mock session attach/toggle/remove
  const extDir = tempDir('breeze-ext-');
  fs.writeFileSync(
    path.join(extDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'Test Ext', version: '1.2.3', permissions: ['storage'] })
  );
  const ext = mgr.installUnpacked(extDir);
  assert.equal(ext.name, 'Test Ext');
  assert.equal(mgr.list().length, 1);

  const removedIds: string[] = [];
  const fakeSession = {
    extensions: {
      loadExtension: async () => ({ id: 'runtime-id-1' }),
      removeExtension: (rid: string) => { removedIds.push(rid); },
    },
  } as unknown as Electron.Session;

  await mgr.attachToSession(fakeSession);
  await mgr.setEnabled(ext.id, false, [fakeSession]);
  assert.deepEqual(removedIds, ['runtime-id-1']);
  mgr.setPinned(ext.id, true);
  assert.equal(mgr.list()[0].pinned, true);
  await mgr.remove(ext.id, [fakeSession]);
  assert.equal(mgr.list().length, 0);

  const themeDir = tempDir('breeze-theme-ext-');
  fs.writeFileSync(path.join(themeDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Theme', theme: {} }));
  assert.throws(() => mgr.installUnpacked(themeDir), /themes aren't supported/i);

  // Pure-Node extractZipSafe: extracts stored entries and blocks Zip Slip path traversal
  const buildStoredZip = (entries: Array<{ name: string; data: Buffer }>): Buffer => {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const ent of entries) {
      const nameBuf = Buffer.from(ent.name, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length + ent.data.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 8);
      local.writeUInt32LE(ent.data.length, 18);
      local.writeUInt32LE(ent.data.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      ent.data.copy(local, 30 + nameBuf.length);
      locals.push(local);

      const cd = Buffer.alloc(46 + nameBuf.length);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(0, 10);
      cd.writeUInt32LE(ent.data.length, 20);
      cd.writeUInt32LE(ent.data.length, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt32LE(offset, 42);
      nameBuf.copy(cd, 46);
      centrals.push(cd);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  };

  const outZipDir = tempDir('breeze-unzip-ok-');
  const goodZip = buildStoredZip([{ name: 'manifest.json', data: Buffer.from('{"name":"ZipOK"}') }]);
  extractZipSafe(goodZip, outZipDir);
  assert.equal(fs.readFileSync(path.join(outZipDir, 'manifest.json'), 'utf8'), '{"name":"ZipOK"}');

  const evilZip = buildStoredZip([{ name: '../../escape.txt', data: Buffer.from('pwn') }]);
  assert.throws(() => extractZipSafe(evilZip, tempDir('breeze-unzip-evil-')), /Blocked unsafe ZIP entry path/);
});

test('TabNavigationStack, SessionStore, SpacesAndProfiles, PrefsStore, BrowserLogger, PerfTracker, and Shared helpers', () => {
  // Nav stack 200 entry cap & stepBy/goToIndex
  const stack = new TabNavigationStack();
  for (let i = 0; i < 250; i++) {
    stack.push(`https://example.com/${i}`, `Page ${i}`);
  }
  assert.equal(stack.length, 200);
  assert.equal(stack.goToIndex(10)?.url, 'https://example.com/60');
  assert.equal(stack.stepBy(-5)?.url, 'https://example.com/55');
  assert.equal(stack.stepBy(-999), null);
  assert.equal(stack.goToIndex(999), null);

  // SessionStore startFresh split remapping & archive cap
  const store = new Store(tempDir());
  const sess = new SessionStore(store);
  sess.write(FIRST_SPACE_ID, {
    tabs: [
      { url: 'https://temp.com', title: 'Temp', pin: null, pinID: null, listed: false, everywhere: false, home: null, name: null, groupID: null, muted: false, touched: 1, scrollY: 0 },
      { url: 'https://pinned.com', title: 'Pin', pin: 'P', pinID: 'p1', listed: false, everywhere: false, home: 'https://pinned.com', name: null, groupID: null, muted: false, touched: 1, scrollY: 0 },
      { url: 'https://named.com', title: 'Named', pin: null, pinID: null, listed: false, everywhere: false, home: null, name: 'Docs', groupID: null, muted: false, touched: 1, scrollY: 0 },
    ],
    active: 0,
    groups: [],
    splits: [
      { tabs: [0, 1], axis: 'horizontal', sizes: [0.5, 0.5], focused: 0 },
      { tabs: [1, 2], axis: 'horizontal', sizes: [0.5, 0.5], focused: 2 },
    ],
  });
  sess.startFresh([FIRST_SPACE_ID]);
  const after = sess.read(FIRST_SPACE_ID);
  assert.equal(after.tabs.length, 2);
  assert.equal(after.splits.length, 1);
  assert.deepEqual(after.splits[0].tabs, [0, 1]);
  assert.equal(after.splits[0].focused, 1);
  sess.archiveTab({ url: 'https://old.com', title: 'Old', archivedAt: 1 });
  assert.equal(sess.readArchived().length, 1);
  sess.clearArchived();
  assert.equal(sess.readArchived().length, 0);

  // Spaces & Profiles
  const sp = new SpacesAndProfiles(store);
  assert.equal(sp.deleteSpace(FIRST_SPACE_ID), false);
  const work = sp.createSpace({ name: 'Work', colour: 3 });
  sp.updateSpace(work.id, { name: 'Engineering' });
  assert.equal(sp.getSpace(work.id).name, 'Engineering');
  assert.equal(sp.deleteSpace(work.id), true);
  const prof = sp.createProfile('Client');
  assert.equal(sp.allSpaces(prof.id).length, 1);

  // PrefsStore update & reload
  const prefs = new PrefsStore(store);
  assert.equal(defaultPrefs(true).sidebar, false);
  assert.equal(defaultPrefs(false).sidebar, true);
  prefs.update({ engine: 'kagi', duskEnabled: true });
  const reloadedPrefs = new PrefsStore(store);
  assert.equal(reloadedPrefs.current.engine, 'kagi');
  assert.equal(reloadedPrefs.current.duskEnabled, true);

  // BrowserLogger rotation & circular object serialization
  const logDir = tempDir('breeze-log-rot-');
  const logPath = path.join(logDir, 'breeze.log');
  fs.writeFileSync(logPath, 'x'.repeat(5 * 1024 * 1024 + 10));
  const logger = new BrowserLogger(logPath);
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  logger.warn('test', 'circular payload', circular);
  assert.equal(fs.existsSync(`${logPath}.prev`), true);
  assert.match(fs.readFileSync(logPath, 'utf8'), /\[WARN\] \[test\] circular payload/);

  // PerfTracker with mock Electron getAppMetrics
  const perf = new PerfTracker();
  perf.mark('alpha');
  perf.mark('alpha'); // idempotent
  const snap = perf.collect(
    {
      getAppMetrics: () => [
        { pid: 100, type: 'Browser', cpu: { percentCPUUsage: 2.5 }, memory: { workingSetSize: 102400, privateBytes: 51200 } },
        { pid: 101, type: 'Tab', cpu: { percentCPUUsage: 5.0 }, memory: { workingSetSize: 204800, privateBytes: 102400 } },
      ],
    },
    { total: 3, awake: 2, sleeping: 1 }
  );
  assert.equal(snap.processCount, 2);
  assert.equal(snap.totalWorkingSetMB, 300);
  assert.equal(snap.totalCpuPercent, 7.5);

  // Shortcuts, Splits, Themes
  const ids = new Set(SHORTCUT_COMMANDS.map((c) => c.id));
  assert.equal(ids.size, SHORTCUT_COMMANDS.length);
  assert.equal(normalizeKeyName('ArrowLeft'), 'left');
  assert.equal(normalizeKeyName(' ', 'Space'), 'space');
  assert.equal(formatCombo({ key: 'Control', control: true, shift: false, alt: false, meta: false }), null);
  assert.equal(formatCombo({ key: 'F11', control: false, shift: false, alt: false, meta: false }), 'F11');
  assert.deepEqual(parseCombo('Ctrl+Alt+Shift+T'), { ctrl: true, alt: true, shift: true, meta: false, key: 't' });
  assert.equal(effectiveCombo('unknown.cmd', reloadedPrefs.current), null);
  assert.equal(matchesCombo({ key: 'a', control: false, shift: false, alt: false, meta: false }, null), false);
  assert.deepEqual(normalizeSplitSizes([], 0.15), []);
  assert.deepEqual(normalizeSplitSizes([0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2], 0.2), Array(7).fill(1 / 7));
  assert.equal(getThemeDefinition(DEFAULT_UI_THEME_ID).id, 'github');
  assert.ok(UI_THEMES.every((t) => /^#[0-9a-f]{6}$/i.test(t.light.accent) && /^#[0-9a-f]{6}$/i.test(t.dark.accent)));
});
