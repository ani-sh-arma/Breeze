import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  editableAddress,
  isExternalAppScheme,
  registrableDomain,
  resolveSiteShortcut,
  resolveUrlInput,
} from '../src/main/address';
import { BookmarksStore } from '../src/main/bookmarks';
import { DownloadsStore } from '../src/main/downloads';
import { isValidEngineTemplate } from '../src/main/engine';
import { ExtensionsManager } from '../src/main/extensions';
import { TabNavigationStack } from '../src/main/nav-stack';
import { cborEncode } from '../src/main/passkeys';
import { PerfTracker } from '../src/main/perf';
import { Shield } from '../src/main/shield';
import { Store } from '../src/main/store';
import { Vault } from '../src/main/vault';
import { normalizeSplitSizes } from '../src/shared/splits';

/** Deterministic PRNG (Mulberry32) so fuzz tests are 100% reproducible. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomString(rng: () => number, maxLen = 96): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.:/?#&=@!%_-+\\"\'\n\0 []<>';
  const len = Math.floor(rng() * maxLen);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return out;
}

test('Fuzz: URL, domain, shortcut, engine, and filename parsers never crash on arbitrary inputs', () => {
  const rng = makeRng(0xbeef2026);
  const edgeCases = [
    '',
    '   ',
    '://',
    'http://[::1]:999999/',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '../../../../etc/passwd',
    'file://\0/etc/shadow',
    'https://user:pass@example.com:443/a?fbclid=1&x=2#h',
    'a'.repeat(5000),
  ];

  for (let i = 0; i < 400; i++) {
    const sample = i < edgeCases.length ? edgeCases[i] : randomString(rng, 160);
    assert.doesNotThrow(() => resolveUrlInput(sample));
    assert.doesNotThrow(() => isExternalAppScheme(sample));
    assert.doesNotThrow(() => registrableDomain(sample));
    assert.doesNotThrow(() => editableAddress(sample));
    assert.doesNotThrow(() => resolveSiteShortcut(sample));
    assert.doesNotThrow(() => isValidEngineTemplate(sample));
    assert.doesNotThrow(() => Shield.stripClickTrackingParams(sample));
    assert.doesNotThrow(() => Shield.stripTrackingParamsForCopy(sample));
    const safeName = DownloadsStore.sanitizeFilename(sample);
    assert.ok(safeName.length > 0 && !safeName.includes('/') && !safeName.includes('\\') && !safeName.includes('\0'));
    assert.notEqual(safeName, '.');
    assert.notEqual(safeName, '..');
  }
});

test('Fuzz: CRX3 binary parser rejects malformed buffers cleanly without crashes', () => {
  const rng = makeRng(0xcafe1234);
  for (let i = 0; i < 250; i++) {
    const len = Math.floor(rng() * 128);
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
    if (i % 3 === 0 && len >= 12) {
      buf.write('Cr24', 0, 'ascii');
      buf.writeUInt32LE(3, 4);
      buf.writeUInt32LE(Math.floor(rng() * 512), 8);
    }
    try {
      const res = ExtensionsManager.extractZipFromCrx3(buf);
      assert.ok(Buffer.isBuffer(res.zip));
      assert.ok(Array.isArray(res.publicKeys));
    } catch (err) {
      assert.ok(err instanceof Error);
    }
  }
});

test('Fuzz: CSV password importer & HTML bookmark importer survive arbitrary malformed payloads', () => {
  const rng = makeRng(0xdeadbabe);
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-fuzz-imp-')));
  const vault = new Vault(store, {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString('utf8'),
  });
  const bm = new BookmarksStore(store);

  for (let i = 0; i < 200; i++) {
    const csv = `${randomString(rng, 40)}\n${randomString(rng, 80)}\n${randomString(rng, 80)}`;
    const n1 = vault.importCsv(csv);
    assert.ok(Number.isInteger(n1) && n1 >= 0);

    const html = `<A HREF="${randomString(rng, 40)}">${randomString(rng, 30)}</A>${randomString(rng, 40)}`;
    const n2 = bm.importHtml(html);
    assert.ok(Number.isInteger(n2) && n2 >= 0);
  }
});

test('Property: TabNavigationStack & normalizeSplitSizes preserve mathematical invariants under random sequences', () => {
  const rng = makeRng(0x1337c0de);
  const stack = new TabNavigationStack([{ url: 'about:blank', title: 'New Tab', scrollY: 0 }]);

  for (let step = 0; step < 300; step++) {
    const op = Math.floor(rng() * 5);
    if (op === 0 || op === 1) {
      stack.push(`https://example.com/${Math.floor(rng() * 40)}`, `Page ${step}`);
    } else if (op === 2) {
      stack.goBack();
    } else if (op === 3) {
      stack.goForward();
    } else {
      stack.replaceCurrent(`https://redirect.example.com/${step}`, `Redir ${step}`);
    }

    assert.ok(stack.length >= 1 && stack.length <= 200);
    assert.ok(stack.activeIndex >= 0 && stack.activeIndex < stack.length);
    assert.equal(stack.canGoBack(), stack.activeIndex > 0);
    assert.equal(stack.canGoForward(), stack.activeIndex < stack.length - 1);
  }

  for (let i = 0; i < 200; i++) {
    const count = 1 + Math.floor(rng() * 6);
    const raw = Array.from({ length: count }, () => (rng() < 0.1 ? -1 : rng() * 100));
    const min = 0.15;
    const norm = normalizeSplitSizes(raw, min);
    assert.equal(norm.length, count);
    const sum = norm.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6, `Expected sum 1, got ${sum}`);
    assert.ok(norm.every((v) => Number.isFinite(v) && v > 0));
    if (count * min < 1) {
      assert.ok(norm.every((v) => v >= min - 1e-6));
    }
  }
});

test('Perf & CBOR stress: PerfTracker and cborEncode execute within tight latency bounds', () => {
  const perf = new PerfTracker();
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    const m = new Map<number, unknown>([
      [1, i],
      [-1, 'val'],
      [3, Buffer.alloc(32, i & 0xff)],
    ]);
    const encoded = cborEncode(m);
    assert.ok(encoded.length > 32);
  }
  const cborElapsed = performance.now() - t0;
  assert.ok(cborElapsed < 500, `CBOR encoding took too long: ${cborElapsed}ms`);

  const snap = perf.collect(undefined, { total: 10, awake: 5, sleeping: 5 });
  assert.ok(snap.mainRssMB > 0);
  assert.ok(snap.mainHeapUsedMB > 0);
});
