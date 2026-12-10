---
name: gecko-firefox-architecture
description: Modern Firefox/Gecko frontend and chrome architecture for Breeze: *.sys.mjs ES modules, JSWindowActor IPC, gBrowser, ContextualIdentityService, SessionStore, moz.build, jar.mn, and Fluent (.ftl) localization. Use whenever writing or modifying Breeze Gecko modules in overlay/browser/components/breeze/.
---

# Gecko & Firefox Chrome Architecture (Breeze)

Breeze builds a **minimal overlay** directly on top of modern Firefox (162+). Never re-implement features Gecko already provides natively.

## 1. Module Format (`*.sys.mjs`)

Firefox replaced legacy `.jsm` modules with standard ES modules (`*.sys.mjs`).
- Place Breeze modules in `overlay/browser/components/breeze/`.
- Register them in `overlay/browser/components/breeze/moz.build`:
  ```python
  EXTRA_JS_MODULES.breeze += [
      "BreezePrefs.sys.mjs",
      "BreezeThemes.sys.mjs",
      "BreezeSpaces.sys.mjs",
      "BreezeTabSleep.sys.mjs",
  ]
  ```
- Import via `resource:///modules/breeze/BreezePrefs.sys.mjs` (or lazily via `ChromeUtils.defineESModuleGetters`):
  ```js
  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
    ContentBlockingAllowList: "resource://gre/modules/ContentBlockingAllowList.sys.mjs",
  });
  ```
- **Firefox 162+ Note:** `ContextualIdentityService` is exposed directly on browser chrome `window` (`globalThis.ContextualIdentityService`), and the native vertical tab strip element ID is `#vertical-tabs`.
- **Lazy-first startup:** Never do disk I/O or full DOM scans synchronously during `browser-delayed-startup-finished`. Defer non-critical init with `ChromeUtils.idleDispatch(() => ...)`.

## 2. Core Native Firefox APIs to Reuse

| Feature | Native API / Pref | Never Build Custom |
|---|---|---|
| Tabs & discarding | `gBrowser.tabs`, `gBrowser.discardBrowser(tab, true)` (clears `tab.linkedPanel` & sets `pending`), `gBrowser.hideTab(tab)`, `gBrowser.showTab(tab)` | Custom tab process manager |
| Vertical tabs & sidebar | `#vertical-tabs`, `sidebar.verticalTabs`, `sidebar.revamp`, `sidebar.visibility` (`always-show` / `hide-sidebar` / `expand-on-hover`), `sidebar.position_start` | Custom sidebar window/iframe |
| Split View | `browser.tabs.splitView.enabled` (native since FF 149) | Custom dual-WebContents layout engine |
| Tab Groups | `browser.tabs.groups.enabled` (keep `browser.tabs.groups.smart.enabled = false`) | Custom group container DOM |
| Spaces isolation | `window.ContextualIdentityService.create(...)` / `userContextId` + `gBrowser.hideTab()`/`showTab()` | Custom cookie jars / sessions |
| Session persistence | `SessionStore.setTabValue(tab, key, val)` / `setWindowValue(win, key, val)` | Custom debounced `session.json` writer |
| Tracker / Query blocking | Native ETP Strict + `privacy.query_stripping.enabled` + `ContentBlockingAllowList` | JS `webRequest.onBeforeRequest` filter |
| Reader Mode | Native `AboutReader` (`about:reader`) styled via CSS variables | Custom Readability extractor |
| Prefs & Observers | `Services.prefs`, `Services.obs`, `Services.wm` | Custom JSON preference store |
| Structured logging | `console.createInstance({ prefix: "Breeze", maxLogLevelPref: "breeze.log.level" })` | Raw `dump()` or silent `catch {}` |

## 3. Parent ↔ Content Isolation (`JSWindowActor`)

For features that touch web page DOM (Curtain element zapper, Dusk per-site darkening):
1. Register a `JSWindowActor` pair (`BreezeCurtainParent.sys.mjs` + `BreezeCurtainChild.sys.mjs`) with `ChromeUtils.registerWindowActor(...)`.
2. Scope `matches` / `allFrames` / `events` narrowly — never run a persistent `MutationObserver` on every page load.
3. Treat every message from `*Child.sys.mjs` as **untrusted**: validate hostnames, CSS selectors, types, and lengths in `*Parent.sys.mjs`.

## 4. Packaging Chrome Assets (`jar.mn`) & Fluent (`.ftl`)

- Register stylesheets, XHTML fragments, and icons in `overlay/browser/components/breeze/jar.mn`:
  ```text
  browser.jar:
  % content breeze %content/breeze/
    content/breeze/breeze-chrome.css (content/breeze-chrome.css)
  ```
- Reference via `chrome://breeze/content/breeze-chrome.css`.
- Store user-visible strings in Fluent `.ftl` files under `locales/en-US/` and attach via `data-l10n-id` (never construct localized HTML strings with `innerHTML`).

## 5. Window Lifecycle Hygiene

Every Breeze controller attached to a `ChromeWindow` MUST:
1. Store per-window state in a `WeakMap<ChromeWindow, Controller>`.
2. Create one `this._abortController = new AbortController()` per window.
3. Pass `{ signal: this._abortController.signal }` to every `addEventListener`.
4. Call `this._abortController.abort()` and clear any `nsITimer` / `Services.prefs.removeObserver` on window `unload`.
