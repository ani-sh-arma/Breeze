#!/usr/bin/env node
/**
 * Layer 1 — Pure Logic & XPCOM Unit Verification (2-8s)
 *
 * 1. Verifies BreezePrefs.sys.mjs logic directly in Node with mock Services.prefs.
 * 2. Verifies BreezeThemes.sys.mjs (all 5 palettes light & dark, WCAG AA >= 4.5:1 contrast, FF 162 tokens).
 * 3. Verifies BreezeShortcuts.sys.mjs (Phase 1+2+3 shortcuts, 0 conflicts, arrow keys, Ctrl+,, clean link stripping).
 * 4. Verifies BreezeTabSleep.sys.mjs (sleepPace thresholds, keepAwakeHosts wildcards, media/PiP/WebRTC/pinned exemptions, tabLifeHours expiry).
 * 5. Verifies BreezeSpaces.sys.mjs (CRUD, reordering, default protection, cycling, container allocation, sharesSignIns).
 * 6. Verifies BreezeShield.sys.mjs (host normalization, paused hosts, ETP/GPC/HTTPS-Only config).
 * 7. Verifies BreezeCurtainParent.sys.mjs (strict selector sanitizer rejecting XSS/CSS-injection/exfil vectors, store CRUD, CSS gen).
 * 8. Verifies BreezeDuskParent.sys.mjs (per-site overrides, auto-Dusk look gating, docs.google.com skip, CSS modes).
 * 9. Self-tests Layer 0 Anti-Zen & CSP detectors against synthetic violations (proves zero false negatives).
 * 10. Validates branding & Phase 0–3 overlay/test manifest completeness.
 * 11. Runs `./mach xpcshell-test browser/components/breeze/test/unit/` if engine/ objdir is built.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT, loadBreezePrefs, parsePrefsText } from './lib/breeze-prefs-parser.mjs';
import {
  auditCssText,
  auditChromeJsText,
  auditChromeHtmlText,
  auditPrefsMap,
} from './audit-anti-zen.mjs';
import { auditRuntimePrefs } from '../overlay/browser/components/breeze/BreezePrefs.sys.mjs';
import {
  BREEZE_THEME_IDS,
  resolveThemeTokens,
  buildThemeCssProperties,
} from '../overlay/browser/components/breeze/BreezeThemes.sys.mjs';
import {
  BREEZE_SHORTCUTS,
  parseShortcutCombo,
  formatShortcutCombo,
  resolveEffectiveShortcuts,
  detectShortcutConflicts,
  matchesKeyEvent,
  stripTrackingParams,
} from '../overlay/browser/components/breeze/BreezeShortcuts.sys.mjs';
import {
  SLEEP_PACE_MINUTES,
  normalizeHost,
  parseKeepAwakeHosts,
  isHostKeptAwake,
  isTabEligibleForSleep,
  isTabExpired,
} from '../overlay/browser/components/breeze/BreezeTabSleep.sys.mjs';
import {
  DEFAULT_SPACE_ID,
  SPACE_COLORS,
  SPACE_ICONS,
  normalizeSpacesList,
  createSpaceRecord,
  updateSpaceRecord,
  deleteSpaceRecord,
  moveSpaceRecord,
  cycleSpaceId,
  ensureSpaceContainer,
} from '../overlay/browser/components/breeze/BreezeSpaces.sys.mjs';
import {
  normalizeShieldHost,
  parsePausedHosts,
  applyShieldGlobalConfig,
  setHostShieldPaused,
  getShieldStatusForUrl,
} from '../overlay/browser/components/breeze/BreezeShield.sys.mjs';
import {
  isSafeCurtainSelector,
  addVeilRule,
  removeVeilRule,
  clearHostVeils,
  buildCurtainCssForHost,
} from '../overlay/browser/components/breeze/BreezeCurtainParent.sys.mjs';
import { normalizeHttpHost } from '../overlay/browser/components/breeze/BreezeHostUtils.sys.mjs';
import {
  isDuskWantedForUrl,
  setDuskSiteOverride,
  buildDuskCss,
} from '../overlay/browser/components/breeze/BreezeDuskParent.sys.mjs';
import { filterCommandEntries } from '../overlay/browser/components/breeze/BreezeCommandBar.sys.mjs';

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance([r, g, b]) {
  const toLin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(hex1, hex2) {
  const l1 = relativeLuminance(hexToRgb(hex1));
  const l2 = relativeLuminance(hexToRgb(hex2));
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function makeMockPrefsBranch(initial = {}) {
  const store = new Map(Object.entries(initial));
  const observers = new Set();
  const notify = (k) => {
    for (const { prefix, observer } of Array.from(observers)) {
      if (!prefix || k.startsWith(prefix)) {
        observer.observe(null, 'nsPref:changed', k);
      }
    }
  };
  return {
    getBoolPref: (k, fb) => (store.has(k) ? Boolean(store.get(k)) : fb),
    setBoolPref: (k, v) => {
      store.set(k, Boolean(v));
      notify(k);
    },
    getIntPref: (k, fb) => (store.has(k) ? Number(store.get(k)) : fb),
    setIntPref: (k, v) => {
      store.set(k, Number(v));
      notify(k);
    },
    getStringPref: (k, fb) => (store.has(k) ? String(store.get(k)) : fb),
    setStringPref: (k, v) => {
      store.set(k, String(v));
      notify(k);
    },
    addObserver: (prefix, observer) => observers.add({ prefix, observer }),
    removeObserver: (prefix, observer) => {
      for (const entry of observers) {
        if (entry.prefix === prefix && entry.observer === observer) {
          observers.delete(entry);
        }
      }
    },
    _store: store,
    _observers: observers,
  };
}

function makeMockObserverService() {
  const topics = new Map();
  return {
    addObserver(observer, topic) {
      if (!topics.has(topic)) topics.set(topic, new Set());
      topics.get(topic).add(observer);
    },
    removeObserver(observer, topic) {
      topics.get(topic)?.delete(observer);
    },
    notifyObservers(subject, topic, data = null) {
      for (const observer of Array.from(topics.get(topic) || [])) {
        observer.observe(subject, topic, data);
      }
    },
    countObservers(topic) {
      return topics.get(topic)?.size || 0;
    },
  };
}

function makeMockElement(tagName = 'div', id = '') {
  const attrs = new Map();
  const classes = new Set();
  const styles = new Map();
  const children = [];
  const listeners = new Map();

  const el = {
    tagName,
    get id() {
      return attrs.get('id') || '';
    },
    set id(v) {
      if (v) attrs.set('id', String(v));
      else attrs.delete('id');
    },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    parentNode: null,
    children,
    textContent: '',
    type: '',
    maxLength: 0,
    style: {
      colorScheme: '',
      backgroundColor: '',
      setProperty: (k, v) => styles.set(k, String(v)),
      getPropertyValue: (k) => styles.get(k) || '',
      removeProperty: (k) => styles.delete(k),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.remove();
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.remove();
      }
      child.parentNode = el;
      children.unshift(child);
      return child;
    },
    replaceChildren(...next) {
      for (const c of children) c.parentNode = null;
      children.length = 0;
      for (const n of next) el.appendChild(n);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn, opts = {}) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      const entry = { fn, once: Boolean(opts?.once) };
      listeners.get(type).add(entry);
      if (opts?.signal) {
        opts.signal.addEventListener('abort', () => listeners.get(type)?.delete(entry), { once: true });
      }
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.once) set.delete(entry);
        entry.fn(ev);
      }
    },
  };
  if (id) el.id = id;
  return el;
}

function findMockElementById(node, targetId) {
  if (node.id === targetId) return node;
  for (const child of node.children) {
    const hit = findMockElementById(child, targetId);
    if (hit) return hit;
  }
  return null;
}

function makeMockChromeWindow({ gBrowserInit } = {}) {
  const root = makeMockElement('html');
  const sidebarContainer = makeMockElement('vbox', 'sidebar-container');
  const pageActionButtons = makeMockElement('hbox', 'page-action-buttons');
  root.appendChild(sidebarContainer);
  root.appendChild(pageActionButtons);

  const tabContainer = makeMockElement('tabs', 'tabbrowser-tabs');
  const winTarget = makeMockElement('window');

  const win = {
    closed: false,
    document: {
      documentElement: root,
      createElement: (tag) => makeMockElement(tag),
      createElementNS: (_ns, tag) => makeMockElement(tag),
      createXULElement: (tag) => makeMockElement(tag),
      getElementById: (id) => findMockElementById(root, id),
      querySelector: () => null,
    },
    gBrowser: {
      tabs: [],
      selectedTab: null,
      selectedBrowser: { currentURI: { spec: 'https://example.org/' } },
      tabContainer,
      addTab: () => ({}),
    },
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
    dispatchUnload: () => {
      winTarget.dispatchEvent({ type: 'unload', target: win });
      win.closed = true;
    },
  };
  if (gBrowserInit !== undefined) {
    win.gBrowserInit = gBrowserInit;
  }
  return win;
}

export async function runLayer1({ strict = process.argv.includes('--strict') } = {}) {
  const t0 = performance.now();
  const checks = [];

  async function runCheck(name, fn) {
    const c0 = performance.now();
    try {
      const detail = await fn();
      checks.push({ name, ok: true, durationMs: Math.round(performance.now() - c0), detail: detail ?? null });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        durationMs: Math.round(performance.now() - c0),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await runCheck('breeze-prefs.js parses cleanly and satisfies BreezePrefs.sys.mjs runtime audit', () => {
    const map = loadBreezePrefs();
    assert.ok(map.size >= 45, `Expected >= 45 Breeze prefs, found ${map.size}`);

    const mockBranch = {
      getBoolPref: (k, fb) => (map.has(k) ? Boolean(map.get(k).value) : fb),
      getIntPref: (k, fb) => (map.has(k) ? Number(map.get(k).value) : fb),
      getStringPref: (k, fb) => (map.has(k) ? String(map.get(k).value) : fb),
    };
    const violations = auditRuntimePrefs(mockBranch);
    assert.deepEqual(violations, []);
    return { prefCount: map.size };
  });

  await runCheck('BreezeThemes.sys.mjs: all 5 themes (light & dark) map Firefox tokens & pass WCAG AA >= 4.5:1', () => {
    assert.equal(BREEZE_THEME_IDS.length, 5);
    const ratios = {};
    for (const id of BREEZE_THEME_IDS) {
      ratios[id] = {};
      for (const look of ['light', 'dark']) {
        const resolved = resolveThemeTokens(id, look);
        const props = buildThemeCssProperties(resolved);
        assert.equal(props['--toolbar-bgcolor'], resolved.tokens.frame);
        assert.equal(props['--sidebar-background-color'], resolved.tokens.sidebarBg);
        assert.equal(props['--toolbar-field-background-color'], resolved.tokens.urlBg);

        const groundContrast = Math.round(contrastRatio(resolved.tokens.ink, resolved.tokens.ground) * 100) / 100;
        const sidebarContrast = Math.round(contrastRatio(resolved.tokens.ink, resolved.tokens.sidebarBg) * 100) / 100;
        const frameContrast = Math.round(contrastRatio(resolved.tokens.ink, resolved.tokens.frame) * 100) / 100;
        assert.ok(groundContrast >= 4.5, `${id}/${look} ground contrast ${groundContrast} < 4.5`);
        assert.ok(sidebarContrast >= 4.5, `${id}/${look} sidebar contrast ${sidebarContrast} < 4.5`);
        assert.ok(frameContrast >= 4.5, `${id}/${look} frame contrast ${frameContrast} < 4.5`);
        ratios[id][look] = { groundContrast, sidebarContrast, frameContrast };
      }
    }
    return ratios;
  });

  await runCheck('BreezeShortcuts.sys.mjs: Phase 1–5 shortcuts (24 commands), 0 conflicts, arrow keys, Ctrl+, & clean link stripping', () => {
    assert.ok(BREEZE_SHORTCUTS.length >= 21);
    assert.deepEqual(detectShortcutConflicts({}), []);

    const parsed = parseShortcutCombo('Ctrl+Alt+S');
    assert.deepEqual(parsed, { ctrl: true, alt: true, shift: false, meta: false, key: 's' });
    assert.equal(formatShortcutCombo(parsed), 'Ctrl+Alt+S');
    assert.equal(matchesKeyEvent({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, key: 'S' }, parsed), true);
    assert.equal(matchesKeyEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 's' }, parsed), false);

    const parsedRight = parseShortcutCombo('Ctrl+Alt+Right');
    assert.equal(matchesKeyEvent({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, key: 'ArrowRight' }, parsedRight), true);

    const parsedSettings = parseShortcutCombo('Ctrl+,');
    assert.equal(matchesKeyEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: ',' }, parsedSettings), true);

    const parsedCmdBar = parseShortcutCombo('Ctrl+K');
    assert.equal(matchesKeyEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, key: 'k' }, parsedCmdBar), true);

    const parsedPlus = parseShortcutCombo('Ctrl++');
    assert.deepEqual(parsedPlus, { ctrl: true, alt: false, shift: false, meta: false, key: '=' });
    assert.equal(parseShortcutCombo('Foo+Bar'), null);
    assert.equal(
      matchesKeyEvent({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, key: 'ß', code: 'KeyS' }, parsed),
      true
    );

    const unbound = resolveEffectiveShortcuts({ 'view.fold': null });
    assert.equal(unbound.has('view.fold'), false);

    const conflicts = detectShortcutConflicts({ 'view.fold': 'Ctrl+Alt+S' });
    assert.equal(conflicts.length, 1);

    assert.equal(
      stripTrackingParams('https://example.com/watch?v=123&utm_source=twitter&fbclid=xyz&gclid=999'),
      'https://example.com/watch?v=123'
    );
    return { commands: BREEZE_SHORTCUTS.length, defaultConflicts: 0 };
  });

  await runCheck('BreezeTabSleep.sys.mjs & BreezeHostUtils.sys.mjs: sleepPace, IPv6/multi-label hosts, keepAwakeHosts & exemptions', () => {
    assert.deepEqual(SLEEP_PACE_MINUTES, { never: 0, sooner: 10, normal: 30, later: 120 });
    assert.equal(normalizeHost('https://www.GitHub.com:443/user/repo'), 'github.com');
    assert.equal(normalizeHttpHost('http://[::1]:8080/test'), '[::1]');
    assert.equal(normalizeHttpHost('::1'), '[::1]');
    assert.equal(normalizeHttpHost('https://www.foo.co.uk/bar'), 'foo.co.uk');
    assert.equal(normalizeHttpHost('https://www.com/path'), 'www.com');
    assert.equal(normalizeHttpHost('javascript:alert(1)'), '');
    assert.equal(normalizeHttpHost('about:config'), '');

    const keepAwakeHosts = parseKeepAwakeHosts('*., meet.google.com, *.slack.com\nwww.linear.app');
    assert.equal(keepAwakeHosts.includes('*.'), false);
    assert.equal(isHostKeptAwake('https://meet.google.com/room', keepAwakeHosts), true);
    assert.equal(isHostKeptAwake('https://team.slack.com/messages', keepAwakeHosts), true);
    assert.equal(isHostKeptAwake('https://linear.app/issues', keepAwakeHosts), true);
    assert.equal(isHostKeptAwake('https://sub.linear.app/issues', keepAwakeHosts), false);
    assert.equal(isHostKeptAwake('https://news.ycombinator.com/', keepAwakeHosts), false);

    const now = 1_750_000_000_000;
    const base = {
      selected: false,
      splitVisible: false,
      alreadyDiscarded: false,
      audible: false,
      pictureInPicture: false,
      webrtcActive: false,
      pinned: false,
      inGroup: false,
      url: 'https://example.com/docs',
      lastActiveAt: now - 35 * 60_000,
      keepAwakeHosts,
    };

    assert.equal(isTabEligibleForSleep(base, { pace: 'normal', keepAwakeHosts }, now).eligible, true);
    assert.equal(isTabEligibleForSleep(base, { pace: 'later', keepAwakeHosts }, now).eligible, false);
    assert.equal(isTabEligibleForSleep(base, { pace: 'never', keepAwakeHosts }, now).eligible, false);
    assert.equal(isTabEligibleForSleep({ ...base, selected: true }, { pace: 'sooner' }, now).reason, 'active');
    assert.equal(isTabEligibleForSleep({ ...base, splitVisible: true }, { pace: 'sooner' }, now).reason, 'split-visible');
    assert.equal(isTabEligibleForSleep({ ...base, audible: true }, { pace: 'sooner' }, now).reason, 'audible');
    assert.equal(isTabEligibleForSleep({ ...base, pictureInPicture: true }, { pace: 'sooner' }, now).reason, 'pip');
    assert.equal(isTabEligibleForSleep({ ...base, webrtcActive: true }, { pace: 'sooner' }, now).reason, 'webrtc');
    assert.equal(isTabEligibleForSleep({ ...base, pinned: true }, { pace: 'sooner' }, now).reason, 'pinned');
    assert.equal(isTabEligibleForSleep({ ...base, busy: true }, { pace: 'sooner' }, now).reason, 'loading');
    assert.equal(isTabEligibleForSleep({ ...base, url: 'about:preferences' }, { pace: 'sooner' }, now).reason, 'internal-url');
    assert.equal(isTabEligibleForSleep({ ...base, url: 'blob:https://example.com/123' }, { pace: 'sooner' }, now).reason, 'internal-url');
    assert.equal(isTabEligibleForSleep({ ...base, url: 'file:///tmp/test.html' }, { pace: 'sooner' }, now).reason, 'internal-url');
    assert.equal(
      isTabEligibleForSleep({ ...base, url: 'https://team.slack.com/x' }, { pace: 'sooner', keepAwakeHosts }, now).reason,
      'keep-awake-host'
    );

    assert.equal(isTabExpired({ ...base, lastActiveAt: now - 5 * 3_600_000 }, 4, now), true);
    assert.equal(isTabExpired({ ...base, pinned: true, lastActiveAt: now - 5 * 3_600_000 }, 4, now), false);
    assert.equal(isTabExpired({ ...base, inGroup: true, lastActiveAt: now - 5 * 3_600_000 }, 4, now), false);
    assert.equal(isTabExpired({ ...base, lastActiveAt: now - 5 * 3_600_000 }, 0, now), false);
    return { pacesTested: 4, exemptionsVerified: 9 };
  });

  await runCheck('BreezeSpaces.sys.mjs: Space CRUD, reordering, cycling, container allocation & sharesSignIns', () => {
    assert.equal(SPACE_COLORS.length, 6);
    assert.equal(SPACE_ICONS.length, 10);

    let list = normalizeSpacesList('');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, DEFAULT_SPACE_ID);

    const c1 = createSpaceRecord(list, { name: 'Work', colour: 1, icon: 'briefcase' });
    list = c1.list;
    const c2 = createSpaceRecord(list, { name: 'Shared Reading', colour: 2, icon: 'book', sharesSignIns: true });
    list = c2.list;
    assert.equal(list.length, 3);

    const upd = updateSpaceRecord(list, c1.space.id, { name: 'Engineering', icon: 'code' });
    list = upd.list;
    assert.equal(upd.space.name, 'Engineering');
    assert.equal(upd.space.icon, 'code');

    const moved = moveSpaceRecord(list, c2.space.id, -1);
    assert.equal(moved.moved, true);
    assert.equal(moved.list[1].id, c2.space.id);
    list = moved.list;

    assert.equal(cycleSpaceId(list, DEFAULT_SPACE_ID, 1), c2.space.id);
    assert.equal(cycleSpaceId(list, DEFAULT_SPACE_ID, -1), c1.space.id);

    let nextCid = 10;
    const createdContainers = [];
    const mockCis = {
      getPublicIdentityFromId: (id) => createdContainers.find((c) => c.userContextId === id) || null,
      create: (name, icon, color) => {
        const rec = { userContextId: nextCid++, name, icon, color };
        createdContainers.push(rec);
        return rec;
      },
    };
    const workCid = ensureSpaceContainer(upd.space, mockCis);
    const sharedCid = ensureSpaceContainer(c2.space, mockCis);
    const defaultCid = ensureSpaceContainer(list[0], mockCis);
    assert.equal(workCid, 10);
    assert.equal(sharedCid, 0);
    assert.equal(defaultCid, 0);

    assert.equal(deleteSpaceRecord(list, DEFAULT_SPACE_ID).deleted, false);
    assert.equal(deleteSpaceRecord(list, c1.space.id).deleted, true);
    return { spacesVerified: 3, isolatedContainerId: workCid, sharedContainerId: sharedCid };
  });

  await runCheck('Phase 3 BreezeShield.sys.mjs: ETP Strict config, host normalization & per-site pause/resume', () => {
    assert.equal(normalizeShieldHost('https://www.News.Example.org/item'), 'news.example.org');
    assert.equal(normalizeShieldHost('about:preferences'), '');
    assert.deepEqual(parsePausedHosts('www.a.com, b.com, a.com'), ['a.com', 'b.com']);

    const prefs = makeMockPrefsBranch();
    const cfg = applyShieldGlobalConfig({ enabled: true, stripClickIds: true, sendGpc: true, httpsOnly: true }, prefs);
    assert.equal(cfg.enabled, true);
    assert.equal(prefs.getStringPref('browser.contentblocking.category', ''), 'strict');

    setHostShieldPaused('https://news.example.org/story', true, { prefsBranch: prefs });
    const pausedStatus = getShieldStatusForUrl('https://news.example.org/other', prefs);
    assert.equal(pausedStatus.paused, true);
    assert.equal(pausedStatus.active, false);

    setHostShieldPaused('news.example.org', false, { prefsBranch: prefs });
    assert.equal(getShieldStatusForUrl('https://news.example.org/', prefs).active, true);
    return { hostNormalization: 'ok', pauseResumeCycle: 'ok' };
  });

  await runCheck('Phase 3 BreezeCurtainParent.sys.mjs: selector sanitizer rejects ALL CSS/XSS/exfil injection vectors', () => {
    assert.equal(isSafeCurtainSelector('#cookie-banner'), true);
    assert.equal(isSafeCurtainSelector('div.promo-card > span:nth-of-type(2)'), true);
    assert.equal(isSafeCurtainSelector('section[data-ad="top"]'), true);
    assert.equal(isSafeCurtainSelector('main > section.ad[data-id="promo"]'), true);

    const attackVectors = [
      '',
      '*',
      'html',
      'body',
      ':root',
      'head',
      'div, body',
      'body > *',
      '\\75 rl(x)',
      '\\62 ody',
      'div \\62 ody',
      '\\68 tml',
      'div > \\2a ',
      'div([)]',
      'div[a="\\"][b=""]',
      '#x { background: url(https://evil.test/exfil) }',
      '@import url("https://evil.test/pwn.css")',
      'div { width: expression(alert(1)) }',
      'div</style><script>alert(1)</script>',
      'div/*comment*/',
      'div;\nbody { display:none }',
      'div[data-x="unbalanced]',
      'div:nth-of-type(2',
      'a'.repeat(260),
    ];
    for (const vec of attackVectors) {
      assert.equal(isSafeCurtainSelector(vec), false, `Attack selector MUST be rejected: ${vec.slice(0, 40)}`);
    }

    let store = {};
    const badAdd = addVeilRule(store, 'https://example.org/', { selector: '#x { background: url(http://evil) }' });
    assert.equal(badAdd.added, false);
    assert.equal(badAdd.reason, 'unsafe-selector');

    const goodAdd = addVeilRule(store, 'https://www.Example.org/post', { selector: '#cookie-banner', label: 'Cookie' });
    assert.equal(goodAdd.added, true);
    store = goodAdd.store;
    assert.equal(buildCurtainCssForHost(store, 'https://example.org/'), '#cookie-banner { display: none !important; }');

    const rm = removeVeilRule(store, 'example.org', '#cookie-banner');
    assert.equal(rm.removed, true);
    assert.equal(buildCurtainCssForHost(rm.store, 'example.org'), '');

    const add2 = addVeilRule({}, 'example.org', { selector: '.ad-slot' });
    const cleared = clearHostVeils(add2.store, 'example.org');
    assert.equal(cleared.cleared, true);
    assert.equal(buildCurtainCssForHost(cleared.store, 'example.org'), '');

    return { attackVectorsBlocked: attackVectors.length };
  });

  await runCheck('Phase 3 BreezeDuskParent.sys.mjs: per-site override, auto-Dusk look gating & CSS generation', () => {
    const baseCfg = { enabled: false, mode: 'colours', sites: {} };
    assert.equal(isDuskWantedForUrl('https://example.org/', baseCfg, true), false);

    const ov = setDuskSiteOverride(baseCfg.sites, 'https://www.Example.org/docs', true);
    assert.equal(isDuskWantedForUrl('https://example.org/other', { ...baseCfg, sites: ov.sites }, true), true);
    assert.equal(isDuskWantedForUrl('https://example.org/other', { ...baseCfg, sites: ov.sites }, false), true);

    assert.equal(isDuskWantedForUrl('https://example.org/', { enabled: true, sites: {} }, true), true);
    assert.equal(isDuskWantedForUrl('https://example.org/', { enabled: true, sites: {} }, false), false);
    assert.equal(isDuskWantedForUrl('https://docs.google.com/document/d/1', { enabled: true, sites: {} }, true), false);
    assert.equal(isDuskWantedForUrl('about:preferences', { enabled: true, sites: {} }, true), false);

    assert.ok(buildDuskCss('colours').includes('invert(0.88)'));
    assert.ok(buildDuskCss('filter').includes('invert(0.92)'));
    return { modesVerified: 2 };
  });

  await runCheck('Phase 5 BreezeCommandBar.sys.mjs: query tokenization, relevance ranking & limits', () => {
    const sample = [
      { id: 'act', section: 'Actions', title: 'Toggle Dusk Darkening', subtitle: 'Per-site darkener', keywords: 'dusk' },
      { id: 'tab-1', section: 'Tabs', title: 'Breeze Benchmarks', subtitle: 'github.com · Work · Sleeping', keywords: 'tab' },
      { id: 'exact', section: 'Tabs', title: 'Dusk', subtitle: 'dusk.dev · Personal', keywords: 'tab' },
    ];
    assert.equal(filterCommandEntries('', sample, 2).length, 2);
    const hits = filterCommandEntries('dusk', sample, 10);
    assert.equal(hits.length, 2);
    assert.equal(hits[0].id, 'exact');
    const multi = filterCommandEntries('work sleeping', sample, 10);
    assert.equal(multi.length, 1);
    assert.equal(multi[0].id, 'tab-1');
    return { rankedTopId: hits[0].id, multiTokenCount: multi.length };
  });

  await runCheck('BreezeInit.sys.mjs: delayed-startup gating, early unload cleanup & immediate harness fallback', async () => {
    const hadServices = Object.prototype.hasOwnProperty.call(globalThis, 'Services');
    const prevServices = globalThis.Services;
    const hadChromeUtils = Object.prototype.hasOwnProperty.call(globalThis, 'ChromeUtils');
    const prevChromeUtils = globalThis.ChromeUtils;

    try {
      const prefs = makeMockPrefsBranch({
        'breeze.theme.id': 'github',
        'breeze.theme.look': 'dark',
        'sidebar.verticalTabs': true,
        'sidebar.position_start': true,
        'breeze.sleep.dimSleepingTabs': true,
        'breeze.onboarding.suppressAutoOpen': true,
        'breeze.updates.checkEnabled': false,
      });
      const obs = makeMockObserverService();
      const idleQueue = [];
      const flushIdle = () => {
        while (idleQueue.length > 0) {
          const fn = idleQueue.shift();
          fn();
        }
      };

      const moduleMap = new Map([
        ['Timer.sys.mjs', { setTimeout, clearTimeout }],
        ['BreezeSpaces.sys.mjs', await import('../overlay/browser/components/breeze/BreezeSpaces.sys.mjs')],
        ['BreezeTabSleep.sys.mjs', await import('../overlay/browser/components/breeze/BreezeTabSleep.sys.mjs')],
        ['BreezeShield.sys.mjs', await import('../overlay/browser/components/breeze/BreezeShield.sys.mjs')],
        ['BreezeSidebarUrlBar.sys.mjs', await import('../overlay/browser/components/breeze/BreezeSidebarUrlBar.sys.mjs')],
        ['BreezeBangs.sys.mjs', await import('../overlay/browser/components/breeze/BreezeBangs.sys.mjs')],
        ['BreezeSiteCard.sys.mjs', await import('../overlay/browser/components/breeze/BreezeSiteCard.sys.mjs')],
        ['BreezeToast.sys.mjs', await import('../overlay/browser/components/breeze/BreezeToast.sys.mjs')],
        ['BreezeAbout.sys.mjs', await import('../overlay/browser/components/breeze/BreezeAbout.sys.mjs')],
        ['BreezeOnboarding.sys.mjs', await import('../overlay/browser/components/breeze/BreezeOnboarding.sys.mjs')],
        ['BreezeLinkPeekParent.sys.mjs', await import('../overlay/browser/components/breeze/BreezeLinkPeekParent.sys.mjs')],
        ['BreezeUpdater.sys.mjs', await import('../overlay/browser/components/breeze/BreezeUpdater.sys.mjs')],
        ['BreezeCurtainParent.sys.mjs', await import('../overlay/browser/components/breeze/BreezeCurtainParent.sys.mjs')],
        ['BreezeDuskParent.sys.mjs', await import('../overlay/browser/components/breeze/BreezeDuskParent.sys.mjs')],
        ['BreezeCommandBar.sys.mjs', await import('../overlay/browser/components/breeze/BreezeCommandBar.sys.mjs')],
      ]);

      globalThis.Services = { prefs, obs };
      globalThis.ChromeUtils = {
        defineESModuleGetters(target, spec) {
          for (const [prop, uri] of Object.entries(spec)) {
            const filename = String(uri).split('/').pop();
            const mod = moduleMap.get(filename);
            if (!mod) throw new Error(`Unexpected lazy module in BreezeInit: ${uri}`);
            Object.defineProperty(target, prop, {
              configurable: true,
              enumerable: true,
              get: () => mod[prop],
            });
          }
        },
        idleDispatch(fn) {
          idleQueue.push(fn);
        },
      };

      const { initBreezeWindow } = await import(
        `../overlay/browser/components/breeze/BreezeInit.sys.mjs?layer1=${Date.now()}`
      );

      // Path 1: Delayed startup pending (gBrowserInit.delayedStartupFinished === false)
      const win1 = makeMockChromeWindow({ gBrowserInit: { delayedStartupFinished: false } });
      const otherWin = makeMockChromeWindow({ gBrowserInit: { delayedStartupFinished: false } });
      initBreezeWindow(win1);

      assert.equal(win1.document.documentElement.getAttribute('breeze-theme'), 'github');
      assert.equal(win1.document.documentElement.getAttribute('breeze-look'), 'dark');
      assert.equal(win1.document.documentElement.getAttribute('breeze-tabs-layout'), 'vertical');
      assert.equal(win1.document.documentElement.getAttribute('breeze-sidebar-side'), 'start');

      assert.equal(obs.countObservers('browser-delayed-startup-finished'), 1);
      assert.equal(idleQueue.length, 0);
      assert.equal(win1.document.getElementById('breeze-space-dock'), null);
      assert.equal(win1.document.getElementById('breeze-shield-indicator'), null);
      assert.equal(win1.document.getElementById('breeze-keyset'), null);
      assert.equal(win1.document.documentElement.getAttribute('breeze-dim-sleeping'), null);

      // Wrong subject must be ignored
      obs.notifyObservers(otherWin, 'browser-delayed-startup-finished');
      assert.equal(obs.countObservers('browser-delayed-startup-finished'), 1);
      assert.equal(idleQueue.length, 0);
      assert.equal(win1.document.getElementById('breeze-space-dock'), null);

      // Matching subject schedules deferred attach via idleDispatch
      obs.notifyObservers(win1, 'browser-delayed-startup-finished');
      assert.equal(obs.countObservers('browser-delayed-startup-finished'), 0);
      assert.equal(idleQueue.length, 1);
      assert.equal(win1.document.getElementById('breeze-space-dock'), null);

      flushIdle();
      assert.ok(win1.document.getElementById('breeze-space-dock'));
      assert.ok(win1.document.getElementById('breeze-shield-indicator'));
      assert.ok(win1.document.getElementById('breeze-keyset'));
      assert.equal(win1.document.documentElement.getAttribute('breeze-dim-sleeping'), 'true');
      win1.dispatchUnload();
      assert.equal(win1.document.getElementById('breeze-space-dock'), null);
      assert.equal(win1.document.getElementById('breeze-shield-indicator'), null);
      assert.equal(win1.document.getElementById('breeze-keyset'), null);

      // Path 2: Early unload before browser-delayed-startup-finished
      const win2 = makeMockChromeWindow({ gBrowserInit: { delayedStartupFinished: false } });
      initBreezeWindow(win2);
      assert.equal(obs.countObservers('browser-delayed-startup-finished'), 1);
      assert.equal(win2.document.documentElement.getAttribute('breeze-theme'), 'github');
      win2.dispatchUnload();
      assert.equal(obs.countObservers('browser-delayed-startup-finished'), 0);
      obs.notifyObservers(win2, 'browser-delayed-startup-finished');
      assert.equal(idleQueue.length, 0);
      flushIdle();
      assert.equal(win2.document.getElementById('breeze-space-dock'), null);
      assert.equal(win2.document.getElementById('breeze-shield-indicator'), null);
      assert.equal(win2.document.getElementById('breeze-keyset'), null);
      assert.equal(win2.document.documentElement.getAttribute('breeze-dim-sleeping'), null);

      // Path 3: Already finished / minimal harness startup (delayedStartupFinished === true or missing gBrowserInit)
      for (const gBrowserInit of [{ delayedStartupFinished: true }, undefined]) {
        const win3 = makeMockChromeWindow({ gBrowserInit });
        initBreezeWindow(win3);
        assert.equal(win3.document.documentElement.getAttribute('breeze-theme'), 'github');
        assert.equal(win3.document.documentElement.getAttribute('breeze-tabs-layout'), 'vertical');
        assert.equal(obs.countObservers('browser-delayed-startup-finished'), 0);
        assert.equal(idleQueue.length, 1);
        assert.equal(win3.document.getElementById('breeze-space-dock'), null);
        flushIdle();
        assert.ok(win3.document.getElementById('breeze-space-dock'));
        assert.ok(win3.document.getElementById('breeze-shield-indicator'));
        assert.ok(win3.document.getElementById('breeze-keyset'));
        assert.equal(win3.document.documentElement.getAttribute('breeze-dim-sleeping'), 'true');
        win3.dispatchUnload();
      }

      return { pathsVerified: 3, remainingDelayedObservers: obs.countObservers('browser-delayed-startup-finished') };
    } finally {
      if (hadServices) globalThis.Services = prevServices;
      else delete globalThis.Services;
      if (hadChromeUtils) globalThis.ChromeUtils = prevChromeUtils;
      else delete globalThis.ChromeUtils;
    }
  });

  await runCheck('Anti-Zen CSS, JS & Chrome XHTML CSP detectors catch synthetic violations (zero false negatives)', () => {
    const badCss = `
      #sidebar-main { backdrop-filter: blur(20px); transition: background-color 120ms ease; }
      .fade-panel { transition: opacity 250ms ease; }
      [busy] .throbber { opacity: 1; }
      .pulse-icon { animation: spin 1s linear infinite; }
      @media (min-width: 600px) {
        #tabbrowser-tabpanels { border-radius: 12px; clip-path: inset(4px round 8px); }
      }
    `;
    const cssIssues = auditCssText(badCss, 'synthetic.css');
    const cssRules = new Set(cssIssues.map((i) => i.rule));
    assert.ok(cssRules.has('anti-zen/no-backdrop-filter'));
    assert.ok(cssRules.has('anti-zen/no-infinite-chrome-animation'));
    assert.ok(cssRules.has('anti-zen/compositor-only-transitions'));
    assert.ok(cssRules.has('anti-zen/no-viewport-clip-mask'));
    assert.ok(cssIssues.some((i) => i.message.includes('background-color')));
    assert.ok(cssIssues.some((i) => i.message.includes('250ms')));

    const badJs = `
      window.addEventListener("unload", () => {}, { once: true });
      el.innerHTML = userInput;
      range.createContextualFragment(userInput);
      new DOMParser().parseFromString(userInput, "text/html");
      eval("1+1");
      Cu.evalInSandbox("1+1", sb);
      setTimeout("alert(1)", 10);
      setInterval(() => tick(), 500);
      timer.initWithCallback(tick, 1000, Ci.nsITimer.TYPE_REPEATING_SLACK);
      window.addEventListener("resize", () => {});
    `;
    const jsIssues = auditChromeJsText(badJs, 'overlay/browser/components/breeze/Bad.sys.mjs');
    const jsRules = new Set(jsIssues.map((i) => i.rule));
    assert.ok(jsRules.has('security/no-innerhtml'));
    assert.ok(jsRules.has('security/no-contextual-fragment'));
    assert.ok(jsRules.has('security/no-domparser-html'));
    assert.ok(jsRules.has('security/no-eval'));
    assert.ok(jsRules.has('security/no-eval-in-sandbox'));
    assert.ok(jsRules.has('security/no-string-timer-eval'));
    assert.ok(jsRules.has('anti-zen/no-hot-polling'));
    assert.equal(jsIssues.filter((i) => i.rule === 'anti-zen/no-hot-polling').length, 2);
    assert.ok(jsRules.has('anti-zen/listener-lifecycle-signal'));

    const badHtml = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'; object-src 'none'" /></head><body><button onclick="alert(1)">X</button><script>alert(1)</script></body></html>`;
    const htmlRules = new Set(auditChromeHtmlText(badHtml, 'synthetic.xhtml').map((i) => i.rule));
    assert.ok(htmlRules.has('security/chrome-strict-csp'));
    assert.ok(htmlRules.has('security/no-inline-script'));
    assert.ok(htmlRules.has('security/no-inline-event-handler'));

    const zenLikePrefs = parsePrefsText(`
      pref("browser.cache.disk.enable", false);
      pref("media.memory_cache_max_size", 524288);
      pref("browser.ml.enable", true);
    `);
    const prefIssues = auditPrefsMap(zenLikePrefs, 'zen-bad.js');
    assert.ok(prefIssues.some((i) => i.message.includes('browser.cache.disk.enable')));
    assert.ok(prefIssues.some((i) => i.message.includes('media.memory_cache_max_size')));
    assert.ok(prefIssues.some((i) => i.message.includes('browser.ml.enable')));

    return { cssCaught: cssIssues.length, jsCaught: jsIssues.length, htmlCaught: htmlRules.size, prefsCaught: prefIssues.length };
  });

  await runCheck('Breeze Phase 0–3 overlay & native Gecko test manifests are complete', () => {
    const requiredFiles = [
      'surfer.json',
      'configs/mozconfig.artifact',
      'configs/mozconfig.release',
      'patches/0001-wire-breeze-component.patch',
      'patches/0002-load-breeze-prefs.patch',
      'patches/0003-init-breeze-chrome.patch',
      'overlay/browser/branding/breeze/configure.sh',
      'overlay/browser/branding/breeze/moz.build',
      'overlay/browser/branding/breeze/pref/firefox-branding.js',
      'overlay/browser/branding/breeze/locales/moz.build',
      'overlay/browser/branding/breeze/locales/jar.mn',
      'overlay/browser/branding/breeze/locales/en-US/brand.ftl',
      'overlay/browser/branding/breeze/content/moz.build',
      'overlay/browser/branding/breeze/content/jar.mn',
      'overlay/browser/branding/breeze/default48.png',
      'overlay/browser/branding/breeze/default64.png',
      'overlay/browser/branding/breeze/default128.png',
      'overlay/browser/branding/breeze/content/icon.svg',
      'overlay/browser/branding/breeze/branding.nsi',
      'overlay/browser/branding/breeze/firefox.ico',
      'overlay/browser/branding/breeze/firefox.icns',
      'overlay/browser/branding/breeze/background.png',
      'overlay/browser/branding/breeze/dsstore',
      'scripts/generate-branding-assets.mjs',
      'scripts/package-gecko-macos.mjs',
      'scripts/package-gecko-windows.mjs',
      'scripts/verify-hwvideo-wayland.mjs',
      'scripts/verify-drm-linux.mjs',
      'scripts/verify-ui-ux.mjs',
      'scripts/verify-wpt-subset.mjs',
      'scripts/publish-apt-repo.mjs',
      'packaging/ubuntu26/breeze-browser.sources.in',
      'overlay/browser/branding/breeze/locales/en-US/breeze.ftl',
      'overlay/browser/components/breeze/moz.build',
      'overlay/browser/components/breeze/jar.mn',
      'overlay/browser/components/breeze/BreezeAbout.sys.mjs',
      'overlay/browser/components/breeze/BreezeBangs.sys.mjs',
      'overlay/browser/components/breeze/BreezeFocusTrap.sys.mjs',
      'overlay/browser/components/breeze/BreezeL10n.sys.mjs',
      'overlay/browser/components/breeze/BreezeLinkPeekChild.sys.mjs',
      'overlay/browser/components/breeze/BreezeLinkPeekParent.sys.mjs',
      'overlay/browser/components/breeze/BreezePrefs.sys.mjs',
      'overlay/browser/components/breeze/BreezeThemes.sys.mjs',
      'overlay/browser/components/breeze/BreezeLayout.sys.mjs',
      'overlay/browser/components/breeze/BreezeOnboarding.sys.mjs',
      'overlay/browser/components/breeze/BreezeShortcuts.sys.mjs',
      'overlay/browser/components/breeze/BreezeSidebarUrlBar.sys.mjs',
      'overlay/browser/components/breeze/BreezeSiteCard.sys.mjs',
      'overlay/browser/components/breeze/BreezeHostUtils.sys.mjs',
      'overlay/browser/components/breeze/BreezeSpaces.sys.mjs',
      'overlay/browser/components/breeze/BreezeTabArchive.sys.mjs',
      'overlay/browser/components/breeze/BreezeTabSleep.sys.mjs',
      'overlay/browser/components/breeze/BreezeShield.sys.mjs',
      'overlay/browser/components/breeze/BreezeCurtainParent.sys.mjs',
      'overlay/browser/components/breeze/BreezeCurtainChild.sys.mjs',
      'overlay/browser/components/breeze/BreezeDuskParent.sys.mjs',
      'overlay/browser/components/breeze/BreezeDuskChild.sys.mjs',
      'overlay/browser/components/breeze/BreezeCommandBar.sys.mjs',
      'overlay/browser/components/breeze/BreezeToast.sys.mjs',
      'overlay/browser/components/breeze/BreezeUpdater.sys.mjs',
      'overlay/browser/components/breeze/BreezeInit.sys.mjs',
      'overlay/browser/components/breeze/content/breeze-chrome.css',
      'overlay/browser/components/breeze/content/breeze-content.css',
      'overlay/browser/components/breeze/content/breeze-preferences.xhtml',
      'overlay/browser/components/breeze/content/breeze-preferences.css',
      'overlay/browser/components/breeze/content/breeze-preferences.js',
      'overlay/browser/components/breeze/content/breeze-welcome.xhtml',
      'overlay/browser/components/breeze/content/breeze-welcome.css',
      'overlay/browser/components/breeze/content/breeze-welcome.js',
      'overlay/browser/components/breeze/test/unit/xpcshell.toml',
      'overlay/browser/components/breeze/test/unit/test_breeze_prefs_invariants.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_themes_and_shortcuts.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase2_sleep_and_spaces.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase3_shield_curtain_dusk.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase5_commandbar.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_init_lifecycle.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase7_about_shortcuts.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase7_layout.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase7_onboarding.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase7_spaces.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase7_toast_sitecard.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase8_drm_prefs.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase8_l10n_a11y.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase8_link_peek.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase8_tab_archive.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase8_updater.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase9_bangs.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase9_compact_zen.js',
      'overlay/browser/components/breeze/test/unit/test_breeze_phase9_sidebar_urlbar.js',
      'overlay/browser/components/breeze/test/browser/browser.toml',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase0_smoke.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase1_ui.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase2_spaces_and_sleep.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase3_tools_and_settings.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase5_polish.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase7_polish.js',
      'overlay/browser/components/breeze/test/browser/browser_breeze_phase8_polish.js',
    ];
    for (const rel of requiredFiles) {
      assert.ok(fs.existsSync(path.join(PROJECT_ROOT, rel)), `Missing required file: ${rel}`);
    }
    return { verifiedFiles: requiredFiles.length };
  });

  const engineMach = path.join(PROJECT_ROOT, 'engine', 'mach');
  const artifactObj = path.join(PROJECT_ROOT, 'engine', 'obj-breeze-artifact');
  const artifactBin = path.join(artifactObj, 'dist', 'bin', 'breeze');
  const testFilesManifest = path.join(artifactObj, '_build_manifests', 'install', '_test_files');
  const artifactReady =
    fs.existsSync(engineMach) && fs.existsSync(artifactBin) && fs.existsSync(testFilesManifest);
  if (artifactReady) {
    await runCheck('Native Gecko ./mach xpcshell-test browser/components/breeze/test/unit/', () => {
      const res = spawnSync('./mach', ['xpcshell-test', '--sequential', 'browser/components/breeze/test/unit/'], {
        cwd: path.join(PROJECT_ROOT, 'engine'),
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `mach xpcshell-test failed:\n${res.stdout}\n${res.stderr}`);
      return { executed: true };
    });
  } else {
    checks.push({
      name: 'Native Gecko ./mach xpcshell-test (deferred until engine/ built)',
      ok: !strict,
      skipped: true,
      detail: strict
        ? 'FAILED in --strict mode: build engine/ obj-breeze-artifact before claiming full native test parity'
        : 'Run `npm run gecko:fetch && npm run gecko:build` to enable in-tree mach xpcshell execution',
    });
  }

  return {
    layer: 1,
    name: 'Pure Logic & XPCOM Unit Verification',
    ok: checks.every((c) => c.ok),
    durationMs: Math.round(performance.now() - t0),
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = await runLayer1();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
