#!/usr/bin/env node
/**
 * Breeze Accessibility, Keyboard Focus & Reduced-Motion Gate
 *
 * Launches a single sequential Gecko BiDi session (14 GiB RAM safe) with a local
 * fixture page and runs 4 strict accessibility & keyboard-ergonomics checks:
 *   1. Accessible Name & ARIA State Audit (Live Chrome)
 *   2. Modal Focus Trap & Escape Focus Restoration (#breeze-site-card, #breeze-space-menu, floating #urlbar)
 *   3. Live Firefox #mainKeyset vs BreezeShortcuts Collision Matrix
 *   4. Reduced-Motion Zero-Transition Proof (breeze.ui.reduceAnimations)
 *
 * Also verifies 0 ghost windows via nsIMemoryReporterManager before closing.
 *
 * Usage:
 *   node scripts/eval-a11y-keys.mjs [--json-out=<path>]
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchGeckoBiDi } from './lib/gecko-bidi.mjs';

const SACRED_RESERVED_COMBOS = Object.freeze([
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+X',
  'Ctrl+Z',
  'Ctrl+A',
  'Ctrl+F',
  'Ctrl+R',
  'Ctrl+W',
  'Ctrl+T',
  'Ctrl+N',
  'Ctrl+Shift+I',
  'Ctrl+Shift+C',
  'Ctrl+Shift+T',
  'Alt+1',
  'Alt+2',
  'Alt+3',
  'Alt+4',
  'Alt+5',
  'Alt+6',
  'Alt+7',
  'Alt+8',
  'Alt+9',
]);

// Explicitly documented intentional Breeze overrides against Firefox's #mainKeyset.
const ALLOWED_MAINKEYSET_OVERRIDES = Object.freeze({
  'tabs.search': Object.freeze({
    combos: Object.freeze(['Ctrl+K']),
    reason: 'Intentional Breeze override: unified command & tab search in floating #urlbar',
  }),
  'view.floatingUrlBar': Object.freeze({
    combos: Object.freeze(['Ctrl+L', 'Alt+E']),
    reason: 'Intentional Breeze override: summons floating #urlbar modal when #nav-bar is collapsed',
  }),
  'view.fold': Object.freeze({
    combos: Object.freeze(['Ctrl+B']),
    reason: 'Intentional Breeze override: toggles vertical sidebar instead of legacy Bookmarks sidebar',
  }),
});

function parseArgs(argv) {
  let jsonOut = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length).trim() || null;
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i].trim() || null;
    }
  }
  return { jsonOut };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startFixtureServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Breeze A11y Fixture</title>
  <style>
    html, body {
      margin: 0;
      padding: 32px;
      background: #0d1117;
      color: #e6edf3;
      font-family: system-ui, sans-serif;
    }
    a { color: #58a6ff; }
    input {
      margin-top: 12px;
      padding: 8px 12px;
      border-radius: 6px;
      border: 1px solid #30363d;
      background: #161b22;
      color: #e6edf3;
    }
  </style>
</head>
<body>
  <main>
    <h1>Breeze Accessibility Fixture</h1>
    <p><a id="fixture-link" href="#top">Fixture link</a></p>
    <input id="fixture-input" type="text" placeholder="Fixture input" />
  </main>
</body>
</html>`);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/fixture`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

async function waitForDelayedStartup(gecko, timeoutMs = 5000) {
  await gecko.chromeEval(
    `(async () => {
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (window.gBrowser && window.gBrowser.selectedBrowser && window.gURLBar) {
          return true;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    })()`,
    { awaitPromise: true }
  );
}

async function bidiPressKey(gecko, context, keyValue, { alt = false, ctrl = false, shift = false } = {}) {
  const actions = [];
  if (ctrl) actions.push({ type: 'keyDown', value: '\uE009' });
  if (alt) actions.push({ type: 'keyDown', value: '\uE00A' });
  if (shift) actions.push({ type: 'keyDown', value: '\uE008' });
  actions.push({ type: 'keyDown', value: keyValue });
  actions.push({ type: 'keyUp', value: keyValue });
  if (shift) actions.push({ type: 'keyUp', value: '\uE008' });
  if (alt) actions.push({ type: 'keyUp', value: '\uE00A' });
  if (ctrl) actions.push({ type: 'keyUp', value: '\uE009' });

  await gecko.send('input.performActions', {
    context,
    actions: [{ type: 'key', id: 'keyboard', actions }],
  });
}

function isZeroDurationValue(raw) {
  const parts = String(raw ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const match = part.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(m?s)$/i);
    if (!match) return false;
    return Number.parseFloat(match[1]) === 0;
  });
}

async function readActiveElementProbe(gecko, containerSelector) {
  const raw = await gecko.chromeEval(
    `(() => {
      const doc = window.document;
      const deepActive = () => {
        let el = doc.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
          el = el.shadowRoot.activeElement;
        }
        return el;
      };
      const el = deepActive();
      const container = ${JSON.stringify(containerSelector)}
        ? doc.querySelector(${JSON.stringify(containerSelector)})
        : null;
      const nodeContains = (root, target) => {
        if (!root || !target) return false;
        let cur = target;
        while (cur) {
          if (cur === root) return true;
          if (typeof root.contains === "function" && root.contains(cur)) return true;
          const rn = typeof cur.getRootNode === "function" ? cur.getRootNode() : null;
          const next = rn && rn !== cur && rn.host ? rn.host : cur.parentNode || null;
          if (!next || next === cur) break;
          cur = next;
        }
        return false;
      };
      const style = el ? window.getComputedStyle(el) : null;
      const outlineWidth = style ? parseFloat(style.outlineWidth) || 0 : 0;
      const outlineStyle = style ? style.outlineStyle : "none";
      const outlineColor = style ? style.outlineColor : "rgba(0, 0, 0, 0)";
      const hasOutline =
        outlineStyle !== "none" &&
        outlineStyle !== "hidden" &&
        outlineWidth > 0 &&
        outlineColor !== "rgba(0, 0, 0, 0)" &&
        outlineColor !== "transparent";
      const boxShadow = style ? style.boxShadow : "none";
      const hasBoxShadow = Boolean(boxShadow && boxShadow !== "none");
      const borderWidth = style
        ? Math.max(
            parseFloat(style.borderTopWidth) || 0,
            parseFloat(style.borderRightWidth) || 0,
            parseFloat(style.borderBottomWidth) || 0,
            parseFloat(style.borderLeftWidth) || 0
          )
        : 0;
      const borderColor = style ? style.borderTopColor : "rgba(0, 0, 0, 0)";
      const hasBorder =
        borderWidth > 0 &&
        borderColor !== "rgba(0, 0, 0, 0)" &&
        borderColor !== "transparent";
      let matchesFocusVisible = false;
      try {
        matchesFocusVisible = Boolean(el && el.matches && el.matches(":focus-visible"));
      } catch {}
      const tag = el ? String(el.tagName || "").toLowerCase() : "";
      const insideTabpanels = nodeContains(doc.getElementById("tabbrowser-tabpanels"), el);
      const isBrowser = tag === "browser";
      const isBody = tag === "body" || tag === "window" || tag === "html";
      const inContainer = container ? nodeContains(container, el) : false;
      return JSON.stringify({
        exists: Boolean(el),
        id: el?.id || "",
        tag,
        className: typeof el?.className === "string" ? el.className : "",
        inContainer,
        containerExists: Boolean(container),
        insideTabpanels,
        isBrowser,
        isBody,
        outlineStyle,
        outlineWidth,
        outlineColor,
        boxShadow,
        borderColor,
        borderWidth,
        matchesFocusVisible,
        hasVisibleIndicator: hasOutline || hasBoxShadow || (matchesFocusVisible && hasBorder),
      });
    })()`
  );
  return JSON.parse(raw);
}

async function runModalFocusTrapCheck(gecko, { label, selector, openScript, closeCheckScript }) {
  const openInfoRaw = await gecko.chromeEval(openScript, { awaitPromise: true });
  const openInfo = JSON.parse(openInfoRaw);
  assert.equal(openInfo.opened, true, `[${label}] failed to open modal ${selector}: ${openInfoRaw}`);

  await sleep(80);
  const initialProbe = await readActiveElementProbe(gecko, selector);
  assert.equal(
    initialProbe.inContainer,
    true,
    `[${label}] initial focus is not inside ${selector}: ${JSON.stringify(initialProbe)}`
  );
  assert.equal(
    initialProbe.insideTabpanels || initialProbe.isBrowser,
    false,
    `[${label}] initial focus leaked to content browser: ${JSON.stringify(initialProbe)}`
  );

  const tabSteps = [];
  for (let i = 0; i < 6; i++) {
    await bidiPressKey(gecko, gecko.chromeContext, '\uE004');
    await sleep(45);
    const probe = await readActiveElementProbe(gecko, selector);
    tabSteps.push({ key: 'Tab', step: i + 1, ...probe });
    assert.equal(
      probe.inContainer,
      true,
      `[${label}] Tab #${i + 1} escaped ${selector}: ${JSON.stringify(probe)}`
    );
    assert.equal(
      probe.insideTabpanels || probe.isBrowser,
      false,
      `[${label}] Tab #${i + 1} leaked to web content: ${JSON.stringify(probe)}`
    );
    assert.equal(
      probe.hasVisibleIndicator,
      true,
      `[${label}] Tab #${i + 1} focused element lacks visible focus indicator: ${JSON.stringify(probe)}`
    );
  }

  // Verify Shift+Tab also stays trapped inside modal and shows visible focus indicator.
  const shiftTabSteps = [];
  for (let i = 0; i < 2; i++) {
    await bidiPressKey(gecko, gecko.chromeContext, '\uE004', { shift: true });
    await sleep(45);
    const probe = await readActiveElementProbe(gecko, selector);
    shiftTabSteps.push({ key: 'Shift+Tab', step: i + 1, ...probe });
    assert.equal(
      probe.inContainer,
      true,
      `[${label}] Shift+Tab #${i + 1} escaped ${selector}: ${JSON.stringify(probe)}`
    );
    assert.equal(
      probe.insideTabpanels || probe.isBrowser,
      false,
      `[${label}] Shift+Tab #${i + 1} leaked to web content: ${JSON.stringify(probe)}`
    );
    assert.equal(
      probe.hasVisibleIndicator,
      true,
      `[${label}] Shift+Tab #${i + 1} focused element lacks visible focus indicator: ${JSON.stringify(probe)}`
    );
  }

  // Press Escape and verify modal closes and focus restores to chrome.
  await bidiPressKey(gecko, gecko.chromeContext, '\uE00C');
  await sleep(100);
  const afterCloseRaw = await gecko.chromeEval(closeCheckScript, { awaitPromise: true });
  const afterClose = JSON.parse(afterCloseRaw);
  assert.equal(
    afterClose.isClosed,
    true,
    `[${label}] Escape did not close ${selector}: ${afterCloseRaw}`
  );
  const restoredProbe = await readActiveElementProbe(gecko, null);
  assert.equal(
    restoredProbe.insideTabpanels || restoredProbe.isBrowser,
    false,
    `[${label}] After Escape, focus fell into web content: ${JSON.stringify(restoredProbe)}`
  );
  assert.equal(
    restoredProbe.isBody,
    false,
    `[${label}] After Escape, focus fell onto body/document root: ${JSON.stringify(restoredProbe)}`
  );

  return {
    selector,
    triggerId: openInfo.triggerId || null,
    initialFocus: { id: initialProbe.id, tag: initialProbe.tag },
    tabStepsCount: tabSteps.length,
    shiftTabStepsCount: shiftTabSteps.length,
    allIndicatorsVisible: true,
    closedOnEscape: true,
    restoredFocus: { id: restoredProbe.id, tag: restoredProbe.tag },
    expectedRestoreId: openInfo.triggerId || null,
  };
}

export async function runA11yKeysEval() {
  const t0 = performance.now();
  const checks = [];
  const runCheck = async (name, fn) => {
    const start = performance.now();
    try {
      const details = await fn();
      checks.push({
        name,
        ok: true,
        durationMs: Math.round(performance.now() - start),
        details,
      });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        durationMs: Math.round(performance.now() - start),
        error: err?.message || String(err),
      });
    }
  };

  const fixture = await startFixtureServer();
  const gecko = await launchGeckoBiDi({
    name: 'eval-a11y-keys',
    applyBreezePrefs: true,
    loadBreezeOverlayCss: true,
    extraPrefs: {
      'breeze.onboarding.completed': true,
      'breeze.onboarding.suppressAutoOpen': true,
      'remote.prefs.recommended': false,
    },
  });

  let ghostWindows = null;

  try {
    const moduleBase = await gecko.registerBreezeModules();
    const modSpec = (name) => JSON.stringify(`${moduleBase}${name}`);

    await gecko.navigate(gecko.contentContext, fixture.url);
    await waitForDelayedStartup(gecko, 5000);

    // Attach Breeze chrome modules in a single clean docked vertical-sidebar state.
    await gecko.chromeEval(
      `(async () => {
        const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
        const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
        const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
        const shieldMod = ChromeUtils.importESModule(${modSpec('BreezeShield.sys.mjs')});
        const sbUrlbarMod = ChromeUtils.importESModule(${modSpec('BreezeSidebarUrlBar.sys.mjs')});

        Services.prefs.setStringPref("breeze.theme.look", "dark");
        Services.prefs.setBoolPref("sidebar.verticalTabs", true);
        Services.prefs.setBoolPref("breeze.ui.compactToolbar", false);
        Services.prefs.setStringPref("sidebar.visibility", "always-show");
        Services.prefs.setBoolPref("sidebar.position_start", true);
        Services.prefs.setStringPref("breeze.ui.sidebarWidth", "m");
        Services.prefs.setBoolPref("breeze.ui.sidebarUrlBar", true);
        Services.prefs.setBoolPref("breeze.ui.reduceAnimations", false);

        themesMod.attachThemeController(window);
        layoutMod.attachLayoutController(window);
        spacesMod.attachSpacesController(window);
        shieldMod.attachShieldController(window);
        sbUrlbarMod.attachSidebarUrlBarController?.(window);

        themesMod.applyThemeToWindow(window, { themeId: "github", look: "dark", reduceAnimations: false });
        layoutMod.syncLayoutAttributes(window);
        layoutMod.hideFloatingSidebar(window, { immediate: true });
        await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 200))));
        return true;
      })()`,
      { awaitPromise: true }
    );

    // =========================================================================
    // Check 1 — Accessible Name & ARIA State Audit (Live Chrome)
    // =========================================================================
    await runCheck('Check 1: Accessible Name & ARIA State Audit (Live Chrome)', async () => {
      const auditRaw = await gecko.chromeEval(
        `(async () => {
          const doc = window.document;
          const root = doc.documentElement;
          const topBar = doc.getElementById("breeze-top-window-bar");
          const hasCustomTitlebar = root.hasAttribute("customtitlebar");
          let topBarRevealedForAudit = false;
          if (topBar && hasCustomTitlebar) {
            const firstTopBtn = topBar.querySelector("button");
            if (firstTopBtn) {
              firstTopBtn.focus();
              topBarRevealedForAudit = true;
              await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            }
          }

          const containerSelectors = [
            "#breeze-sidebar-urlbar",
            "#breeze-space-header",
            "#breeze-space-dock",
            "#breeze-top-window-bar",
          ];
          const interactiveSelector = 'button, toolbarbutton, [role="button"], [role="tab"]';
          const seen = new Set();
          const candidates = [];

          for (const sel of containerSelectors) {
            const container = doc.querySelector(sel);
            if (!container) continue;
            for (const el of container.querySelectorAll(interactiveSelector)) {
              if (!seen.has(el)) {
                seen.add(el);
                candidates.push({ el, source: sel });
              }
            }
          }

          for (const el of doc.querySelectorAll('[id^="breeze-"] button, [id^="breeze-"] toolbarbutton, button[id^="breeze-"], toolbarbutton[id^="breeze-"]')) {
            if (!seen.has(el)) {
              seen.add(el);
              candidates.push({ el, source: "breeze-prefix" });
            }
          }

          const resolveAccessibleName = (el) => {
            const ariaLabel = (el.getAttribute("aria-label") || "").trim();
            if (ariaLabel) return { name: ariaLabel, via: "aria-label" };

            const labelledBy = (el.getAttribute("aria-labelledby") || "").trim();
            if (labelledBy) {
              const resolved = labelledBy
                .split(/\\s+/)
                .map((id) => (doc.getElementById(id)?.textContent || "").trim())
                .filter(Boolean)
                .join(" ");
              if (resolved) return { name: resolved, via: "aria-labelledby" };
            }

            const tooltiptext = (el.getAttribute("tooltiptext") || "").trim();
            if (tooltiptext) return { name: tooltiptext, via: "tooltiptext" };

            const title = (el.getAttribute("title") || "").trim();
            if (title) return { name: title, via: "title" };

            const labelAttr = (el.getAttribute("label") || "").trim();
            if (labelAttr) return { name: labelAttr, via: "label" };

            const text = (el.textContent || "").trim();
            if (text) return { name: text, via: "textContent" };

            return { name: "", via: null };
          };

          const audited = [];
          const missingNames = [];
          for (const { el, source } of candidates) {
            if (el.hidden || el.hasAttribute("hidden")) continue;
            const style = window.getComputedStyle(el);
            if (!style || style.display === "none" || style.visibility === "hidden") continue;
            const rect = el.getBoundingClientRect();
            if (!(rect.width > 0 && rect.height > 0)) continue;

            const info = resolveAccessibleName(el);
            const entry = {
              id: el.id || "",
              tag: String(el.tagName || "").toLowerCase(),
              source,
              name: info.name,
              via: info.via,
            };
            audited.push(entry);
            if (!info.name) {
              missingNames.push(entry);
            }
          }

          if (topBarRevealedForAudit && doc.activeElement?.blur) {
            doc.activeElement.blur();
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 60))));
          }

          // ARIA state toggling: #breeze-sb-pin (aria-pressed)
          const pinBtn = doc.getElementById("breeze-sb-pin");
          let pinToggle = null;
          if (pinBtn) {
            const before = pinBtn.getAttribute("aria-pressed");
            pinBtn.click();
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            const afterToggle = pinBtn.getAttribute("aria-pressed");
            pinBtn.click();
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            const afterRestore = pinBtn.getAttribute("aria-pressed");
            pinToggle = { before, afterToggle, afterRestore };
          }

          // ARIA state toggling: #breeze-sb-shield (aria-expanded) opening #breeze-site-card
          const shieldBtn = doc.getElementById("breeze-sb-shield");
          let shieldToggle = null;
          if (shieldBtn) {
            const before = shieldBtn.getAttribute("aria-expanded") || "false";
            shieldBtn.click();
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            const afterOpen = shieldBtn.getAttribute("aria-expanded");
            const cardOpen = Boolean(doc.getElementById("breeze-site-card"));
            shieldBtn.click();
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            const afterClose = shieldBtn.getAttribute("aria-expanded");
            const cardClosed = !doc.getElementById("breeze-site-card");
            shieldToggle = { before, afterOpen, cardOpen, afterClose, cardClosed };
          }

          return JSON.stringify({
            hasCustomTitlebar,
            topBarPresent: Boolean(topBar),
            topBarRevealedForAudit,
            auditedButtons: audited.length,
            missingNames,
            auditedSample: audited.slice(0, 12),
            pinToggle,
            shieldToggle,
          });
        })()`,
        { awaitPromise: true }
      );
      const audit = JSON.parse(auditRaw);

      assert.ok(
        audit.auditedButtons >= 8,
        `Expected auditedButtons >= 8, got ${audit.auditedButtons}`
      );
      assert.equal(
        audit.missingNames.length,
        0,
        `Found ${audit.missingNames.length} visible Breeze button(s) without accessible name: ${JSON.stringify(audit.missingNames)}`
      );
      assert.ok(audit.pinToggle, '#breeze-sb-pin not found for aria-pressed toggle check');
      assert.notEqual(
        audit.pinToggle.before,
        audit.pinToggle.afterToggle,
        `#breeze-sb-pin aria-pressed did not flip: ${JSON.stringify(audit.pinToggle)}`
      );
      assert.equal(
        audit.pinToggle.afterRestore,
        audit.pinToggle.before,
        `#breeze-sb-pin aria-pressed did not restore cleanly: ${JSON.stringify(audit.pinToggle)}`
      );
      assert.ok(audit.shieldToggle, '#breeze-sb-shield not found for aria-expanded toggle check');
      assert.equal(
        audit.shieldToggle.cardOpen,
        true,
        `#breeze-site-card did not open from #breeze-sb-shield click: ${JSON.stringify(audit.shieldToggle)}`
      );
      assert.equal(
        audit.shieldToggle.afterOpen,
        'true',
        `#breeze-sb-shield aria-expanded did not flip to "true": ${JSON.stringify(audit.shieldToggle)}`
      );
      assert.equal(
        audit.shieldToggle.cardClosed,
        true,
        `#breeze-site-card did not close on second #breeze-sb-shield click: ${JSON.stringify(audit.shieldToggle)}`
      );
      assert.equal(
        audit.shieldToggle.afterClose,
        'false',
        `#breeze-sb-shield aria-expanded did not restore to "false": ${JSON.stringify(audit.shieldToggle)}`
      );

      return {
        auditedButtons: audit.auditedButtons,
        missingNamesCount: audit.missingNames.length,
        hasCustomTitlebar: audit.hasCustomTitlebar,
        topBarRevealedForAudit: audit.topBarRevealedForAudit,
        pinToggle: audit.pinToggle,
        shieldToggle: audit.shieldToggle,
      };
    });

    // =========================================================================
    // Check 2 — Modal Focus Trap & Escape Focus Restoration
    // =========================================================================
    await runCheck('Check 2: Modal Focus Trap & Escape Focus Restoration', async () => {
      // 2a. #breeze-site-card opened via #breeze-sb-shield
      const siteCardResult = await runModalFocusTrapCheck(gecko, {
        label: 'site-card',
        selector: '#breeze-site-card',
        openScript: `(async () => {
          const shield = window.document.getElementById("breeze-sb-shield");
          if (!shield) return JSON.stringify({ opened: false, reason: "missing #breeze-sb-shield" });
          shield.focus();
          shield.click();
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
          const card = window.document.getElementById("breeze-site-card");
          return JSON.stringify({ opened: Boolean(card), triggerId: "breeze-sb-shield" });
        })()`,
        closeCheckScript: `JSON.stringify({ isClosed: !window.document.getElementById("breeze-site-card") })`,
      });
      assert.equal(
        siteCardResult.restoredFocus.id,
        'breeze-sb-shield',
        `[site-card] Expected focus to restore to #breeze-sb-shield, got ${JSON.stringify(siteCardResult.restoredFocus)}`
      );

      // 2b. #breeze-space-menu (if openable)
      const spaceMenuRaw = await gecko.chromeEval(
        `(() => {
          const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
          const spaces = typeof spacesMod.loadSpaces === "function" ? spacesMod.loadSpaces() : [];
          return JSON.stringify({
            canOpen: typeof spacesMod.openSpaceContextMenu === "function" && spaces.length > 0,
            spaceId: spaces[0]?.id || null,
          });
        })()`
      );
      const spaceMenuMeta = JSON.parse(spaceMenuRaw);
      let spaceMenuResult = null;
      if (spaceMenuMeta.canOpen && spaceMenuMeta.spaceId) {
        spaceMenuResult = await runModalFocusTrapCheck(gecko, {
          label: 'space-menu',
          selector: '#breeze-space-menu',
          openScript: `(async () => {
            const spacesMod = ChromeUtils.importESModule(${modSpec('BreezeSpaces.sys.mjs')});
            const dockBtn =
              window.document.querySelector("#breeze-space-dock .breeze-space-dot.active") ||
              window.document.querySelector("#breeze-space-dock .breeze-space-dot");
            if (dockBtn) dockBtn.focus();
            const opened = Boolean(spacesMod.openSpaceContextMenu(window, ${JSON.stringify(spaceMenuMeta.spaceId)}));
            await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
            return JSON.stringify({
              opened: opened && Boolean(window.document.getElementById("breeze-space-menu")),
              triggerId: dockBtn?.id || null,
            });
          })()`,
          closeCheckScript: `JSON.stringify({ isClosed: !window.document.getElementById("breeze-space-menu") })`,
        });
      }

      // 2c. Floating #urlbar modal (openFloatingUrlBar -> focus inside #urlbar-input -> Escape closes cleanly)
      const urlbarOpenRaw = await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          const trigger = window.document.getElementById("breeze-sidebar-url-trigger");
          if (trigger) trigger.focus();
          const opened = Boolean(layoutMod.openFloatingUrlBar(window));
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 140))));
          const isAttrOpen = window.document.documentElement.getAttribute("breeze-floating-urlbar") === "true";
          const backdropOpen = Boolean(window.document.getElementById("breeze-floating-urlbar-backdrop"));
          const active = window.document.activeElement;
          const urlbar = window.document.getElementById("urlbar");
          const urlbarInput = window.document.getElementById("urlbar-input");
          const focusedInUrlbar = Boolean(
            active &&
            (active === urlbarInput || active === urlbar || (urlbar && typeof urlbar.contains === "function" && urlbar.contains(active)))
          );
          return JSON.stringify({
            opened,
            isAttrOpen,
            backdropOpen,
            focusedInUrlbar,
            activeId: active?.id || "",
            activeTag: String(active?.tagName || "").toLowerCase(),
          });
        })()`,
        { awaitPromise: true }
      );
      const urlbarOpen = JSON.parse(urlbarOpenRaw);
      assert.equal(urlbarOpen.opened, true, `[floating-urlbar] openFloatingUrlBar failed: ${urlbarOpenRaw}`);
      assert.equal(urlbarOpen.isAttrOpen, true, `[floating-urlbar] breeze-floating-urlbar attr not set: ${urlbarOpenRaw}`);
      assert.equal(urlbarOpen.backdropOpen, true, `[floating-urlbar] backdrop missing: ${urlbarOpenRaw}`);
      assert.equal(
        urlbarOpen.focusedInUrlbar,
        true,
        `[floating-urlbar] focus did not land inside #urlbar / #urlbar-input: ${urlbarOpenRaw}`
      );

      await bidiPressKey(gecko, gecko.chromeContext, '\uE00C');
      await sleep(120);
      const urlbarCloseRaw = await gecko.chromeEval(
        `(() => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          return JSON.stringify({
            isAttrCleared: window.document.documentElement.getAttribute("breeze-floating-urlbar") !== "true",
            backdropRemoved: !window.document.getElementById("breeze-floating-urlbar-backdrop"),
            isOpenApiFalse: !layoutMod.isFloatingUrlBarOpen(window),
          });
        })()`
      );
      const urlbarClose = JSON.parse(urlbarCloseRaw);
      assert.equal(
        urlbarClose.isAttrCleared && urlbarClose.backdropRemoved && urlbarClose.isOpenApiFalse,
        true,
        `[floating-urlbar] Escape did not close floating URL bar cleanly: ${urlbarCloseRaw}`
      );

      return {
        siteCard: siteCardResult,
        spaceMenu: spaceMenuResult || { skipped: true, reason: 'openSpaceContextMenu unavailable' },
        floatingUrlBar: { ...urlbarOpen, ...urlbarClose },
      };
    });

    // =========================================================================
    // Check 3 — Live Firefox #mainKeyset vs BreezeShortcuts Collision Matrix
    // =========================================================================
    await runCheck('Check 3: Live #mainKeyset vs BreezeShortcuts Collision Matrix', async () => {
      const matrixRaw = await gecko.chromeEval(
        `(() => {
          const scMod = ChromeUtils.importESModule(${modSpec('BreezeShortcuts.sys.mjs')});
          const isMac = typeof scMod.isMacPlatform === "function" ? scMod.isMacPlatform() : false;
          const overrides = typeof scMod.loadShortcutOverrides === "function"
            ? scMod.loadShortcutOverrides(Services.prefs)
            : {};
          const rawList =
            (typeof scMod.getShortcuts === "function" && scMod.getShortcuts()) ||
            scMod.BREEZE_SHORTCUTS ||
            scMod.DEFAULT_SHORTCUTS ||
            [];
          const effective = scMod.resolveEffectiveShortcuts(overrides, { isMac });
          const internalConflicts = typeof scMod.detectShortcutConflicts === "function"
            ? scMod.detectShortcutConflicts(overrides, { isMac })
            : [];

          const breezeEntries = [];
          for (const [id, parsed] of effective.entries()) {
            const combo = scMod.formatShortcutCombo(parsed, { isMac });
            if (combo) {
              breezeEntries.push({ id, combo, parsed });
            }
          }

          const normalizeKeycode = (raw) => {
            const s = String(raw || "").trim().toUpperCase();
            if (!s) return "";
            const stripped = s.startsWith("VK_") ? s.slice(3) : s;
            const aliasMap = {
              RETURN: "Enter",
              ESCAPE: "Escape",
              SPACE: "Space",
              BACK: "Backspace",
              DELETE: "Delete",
              TAB: "Tab",
              LEFT: "Left",
              RIGHT: "Right",
              UP: "Up",
              DOWN: "Down",
              PAGE_UP: "PageUp",
              PAGE_DOWN: "PageDown",
              PLUS: "=",
              MINUS: "-",
              COMMA: ",",
              PERIOD: ".",
              SLASH: "/",
            };
            if (aliasMap[stripped]) return aliasMap[stripped];
            if (/^F([1-9]|1[0-9]|2[0-4])$/.test(stripped)) return stripped;
            if (stripped.length === 1) return stripped;
            return stripped.charAt(0) + stripped.slice(1).toLowerCase();
          };

          const normalizeXulKey = (keyEl) => {
            const rawMod = String(keyEl.getAttribute("modifiers") || "").trim().toLowerCase();
            const modTokens = rawMod.split(/[\\s,]+/).filter(Boolean);
            let ctrl = false;
            let alt = false;
            let shift = false;
            let meta = false;
            for (const m of modTokens) {
              if (m === "accel") {
                if (isMac) meta = true;
                else ctrl = true;
              } else if (m === "control" || m === "ctrl") {
                ctrl = true;
              } else if (m === "alt") {
                alt = true;
              } else if (m === "shift") {
                shift = true;
              } else if (m === "meta") {
                meta = true;
              } else if (m === "access" || m === "any") {
                // Skip non-standard/wildcard modifier masks
                return null;
              }
            }
            const rawKey = keyEl.getAttribute("key");
            const rawKeycode = keyEl.getAttribute("keycode");
            let key = "";
            if (rawKey && rawKey.trim()) {
              const trimmed = rawKey.trim();
              key = trimmed.length === 1 ? trimmed.toUpperCase() : trimmed;
              if (key === "+") key = "=";
            } else if (rawKeycode && rawKeycode.trim()) {
              key = normalizeKeycode(rawKeycode);
            }
            if (!key) return null;
            return scMod.formatShortcutCombo(
              { ctrl, alt, shift, meta, key: key.toLowerCase() },
              { isMac }
            );
          };

          const keyset = window.document.getElementById("mainKeyset");
          const keyEls = keyset
            ? Array.from(keyset.querySelectorAll("key[modifiers][key], key[modifiers][keycode]"))
            : [];
          const mainKeysetEntries = [];
          for (const keyEl of keyEls) {
            if (keyEl.getAttribute("disabled") === "true") continue;
            const combo = normalizeXulKey(keyEl);
            if (!combo) continue;
            mainKeysetEntries.push({
              id: keyEl.id || "",
              command: keyEl.getAttribute("command") || keyEl.getAttribute("oncommand") || "",
              combo,
            });
          }

          return JSON.stringify({
            isMac,
            mainKeysetExists: Boolean(keyset),
            declaredBreezeCount: rawList.length,
            breezeEntries,
            internalConflicts,
            mainKeysetEntries,
          });
        })()`
      );
      const matrix = JSON.parse(matrixRaw);

      assert.equal(matrix.mainKeysetExists, true, '#mainKeyset missing from Firefox chrome DOM');
      assert.ok(
        matrix.mainKeysetEntries.length >= 10,
        `Expected >= 10 live #mainKeyset entries, got ${matrix.mainKeysetEntries.length}`
      );
      assert.ok(
        matrix.breezeEntries.length >= 15,
        `Expected >= 15 enabled Breeze shortcuts, got ${matrix.breezeEntries.length}`
      );
      assert.equal(
        matrix.internalConflicts.length,
        0,
        `Found internal Breeze shortcut conflicts: ${JSON.stringify(matrix.internalConflicts)}`
      );

      const sacredSet = new Set(SACRED_RESERVED_COMBOS.map((c) => c.toLowerCase()));
      const isAllowedOverride = (id, combo) => {
        const allow = ALLOWED_MAINKEYSET_OVERRIDES[id];
        if (!allow) return false;
        return allow.combos.some((c) => c.toLowerCase() === combo.toLowerCase());
      };

      const sacredCollisions = [];
      for (const entry of matrix.breezeEntries) {
        if (sacredSet.has(entry.combo.toLowerCase())) {
          sacredCollisions.push(entry);
        }
      }

      const mainByCombo = new Map();
      for (const entry of matrix.mainKeysetEntries) {
        const key = entry.combo.toLowerCase();
        if (!mainByCombo.has(key)) mainByCombo.set(key, []);
        mainByCombo.get(key).push(entry);
      }

      const allowlistedOverrides = [];
      const unexpectedMainKeysetCollisions = [];
      for (const entry of matrix.breezeEntries) {
        const hits = mainByCombo.get(entry.combo.toLowerCase());
        if (!hits) continue;
        const collision = {
          breezeId: entry.id,
          combo: entry.combo,
          mainKeyset: hits.map((h) => ({ id: h.id, command: h.command })),
        };
        if (isAllowedOverride(entry.id, entry.combo)) {
          allowlistedOverrides.push({
            ...collision,
            reason: ALLOWED_MAINKEYSET_OVERRIDES[entry.id].reason,
          });
        } else {
          unexpectedMainKeysetCollisions.push(collision);
        }
      }

      assert.equal(
        sacredCollisions.length,
        0,
        `Breeze shortcuts collided with sacred reserved combos: ${JSON.stringify(sacredCollisions)}`
      );
      assert.equal(
        unexpectedMainKeysetCollisions.length,
        0,
        `Found unintended Breeze vs #mainKeyset shortcut collision(s): ${JSON.stringify(unexpectedMainKeysetCollisions)}`
      );

      return {
        isMac: matrix.isMac,
        breezeShortcutCount: matrix.breezeEntries.length,
        mainKeysetCount: matrix.mainKeysetEntries.length,
        internalConflictsCount: matrix.internalConflicts.length,
        sacredCollisionsCount: sacredCollisions.length,
        allowlistedOverrides,
        unexpectedMainKeysetCollisionsCount: unexpectedMainKeysetCollisions.length,
      };
    });

    // =========================================================================
    // Check 4 — Reduced-Motion Zero-Transition Proof
    // =========================================================================
    await runCheck('Check 4: Reduced-Motion Zero-Transition Proof', async () => {
      const rmRaw = await gecko.chromeEval(
        `(async () => {
          const layoutMod = ChromeUtils.importESModule(${modSpec('BreezeLayout.sys.mjs')});
          const themesMod = ChromeUtils.importESModule(${modSpec('BreezeThemes.sys.mjs')});
          const doc = window.document;
          const root = doc.documentElement;

          Services.prefs.setBoolPref("breeze.ui.reduceAnimations", true);
          layoutMod.syncLayoutAttributes(window);
          if (typeof themesMod.applyThemeToWindow === "function") {
            themesMod.applyThemeToWindow(window);
          } else if (typeof themesMod.applyTheme === "function") {
            themesMod.applyTheme(window);
          }

          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 120))));
          const attrWhenReduced = root.getAttribute("breeze-reduce-animations");

          const selectors = [
            "#sidebar-main",
            "sidebar-main",
            "#breeze-sidebar-urlbar",
            "#breeze-top-window-bar",
            "#urlbar",
            ".tabbrowser-tab",
            "#breeze-space-dock",
            "#breeze-space-header",
            "#breeze-floating-urlbar-backdrop",
          ];

          const seen = new Set();
          const nodes = [];
          for (const sel of selectors) {
            const matches = doc.querySelectorAll(sel);
            for (const el of matches) {
              if (seen.has(el)) continue;
              seen.add(el);
              const style = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              nodes.push({
                selector: sel,
                id: el.id || "",
                tag: String(el.tagName || "").toLowerCase(),
                visible: style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0,
                transitionDuration: style.transitionDuration,
                animationDuration: style.animationDuration,
              });
            }
          }

          // Restore breeze.ui.reduceAnimations = false cleanly
          Services.prefs.setBoolPref("breeze.ui.reduceAnimations", false);
          layoutMod.syncLayoutAttributes(window);
          if (typeof themesMod.applyThemeToWindow === "function") {
            themesMod.applyThemeToWindow(window);
          } else if (typeof themesMod.applyTheme === "function") {
            themesMod.applyTheme(window);
          }
          await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setTimeout(r, 80))));
          const attrAfterRestore = root.getAttribute("breeze-reduce-animations");

          return JSON.stringify({
            attrWhenReduced,
            attrAfterRestore,
            nodes,
          });
        })()`,
        { awaitPromise: true }
      );
      const rm = JSON.parse(rmRaw);

      assert.equal(
        rm.attrWhenReduced,
        'true',
        `Expected breeze-reduce-animations="true", got ${JSON.stringify(rm.attrWhenReduced)}`
      );
      assert.equal(
        rm.attrAfterRestore,
        'false',
        `Expected breeze-reduce-animations="false" after restore, got ${JSON.stringify(rm.attrAfterRestore)}`
      );

      assert.ok(
        rm.nodes.length >= 5,
        `Expected checkedNodes >= 5 for reduced-motion proof, got ${rm.nodes.length}`
      );

      const violations = [];
      for (const node of rm.nodes) {
        if (!isZeroDurationValue(node.transitionDuration) || !isZeroDurationValue(node.animationDuration)) {
          violations.push(node);
        }
      }
      assert.equal(
        violations.length,
        0,
        `Non-zero transition/animation duration detected with reduceAnimations=true: ${JSON.stringify(violations)}`
      );

      return {
        attrWhenReduced: rm.attrWhenReduced,
        attrAfterRestore: rm.attrAfterRestore,
        checkedNodes: rm.nodes.length,
        visibleNodes: rm.nodes.filter((n) => n.visible).length,
        violationCount: violations.length,
        sample: rm.nodes.slice(0, 8),
      };
    });

    // =========================================================================
    // Cleanup — Zero Ghost Windows Gate
    // =========================================================================
    await runCheck('Cleanup: Zero ghost windows gate', async () => {
      ghostWindows = await gecko.chromeEval(
        `(async () => {
          for (let i = 0; i < 3; i++) {
            Cu.forceGC();
            Cu.forceCC();
            await new Promise((r) => setTimeout(r, 120));
          }
          return Cc["@mozilla.org/memory-reporter-manager;1"]
            .getService(Ci.nsIMemoryReporterManager)
            .ghostWindows;
        })()`,
        { awaitPromise: true }
      );
      assert.equal(ghostWindows, 0, `Expected 0 ghost windows, found ${ghostWindows}`);
      return { ghostWindows };
    });
  } finally {
    await gecko.close();
    await fixture.close();
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    durationMs: Math.round(performance.now() - t0),
    checks,
    summary: {
      totalChecks: checks.length,
      passed,
      failed,
      ghostWindows,
    },
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const report = await runA11yKeysEval();
  const payload = `${JSON.stringify(report, null, 2)}\n`;
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), payload, 'utf8');
  }
  process.stdout.write(payload);
  process.exit(report.ok ? 0 : 1);
}
