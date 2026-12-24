# Breeze → Lean, Performance-First Gecko Fork: Migration & Verification Plan

This document is the master technical blueprint for migrating **Breeze** from its Electron prototype (`src/`, ~22.3k LOC) to a **lean, minimal, high-efficiency Firefox/Gecko fork** that avoids every resource and architectural pitfall of heavy Firefox forks like Zen Browser.

---

## 1. Strategic Architecture Choices (2026)

| Decision | Choice | Rationale |
|---|---|---|
| **Upstream Base** | **`mozilla-firefox/firefox`** (GitHub, canonical since Apr 2025) pinned to **Firefox ≥ 153 Release** (or ≥ 153 ESR once cut) | Gives us **native Split View** (FF 149+), **native Vertical Tabs + collapsible sidebar** (FF 136–157), **native Tab Groups** (FF 137+), **native Tab Unloading** (FF 140+), **Linux Vulkan Video decoding** (FF 153+), and **WebDriver BiDi Chrome Scope (`moz:scope: "chrome"`)** (FF 148+). |
| **Fork Build Tooling** | **`@zen-browser/surfer`** (or a minimal Surfer-compatible Node patch/overlay script) + **`./mach` Artifact Builds** locally | Keeps Breeze's Git repo tiny (< 5 MB of `patches/` + `overlay/` + `scripts/`). Surfer handles tarball download, patch application, branding, and CI packaging cleanly. |
| **Local Dev Loop (14 GiB RAM / 8 cores)** | **`ac_add_options --enable-artifact-builds`** + **`./mach build faster`** | Downloads Mozilla's precompiled C++/Rust binaries; rebuilds JS/CSS/XHTML/tests in **2–10 seconds** with < 2 GB RAM. Zero local C++ compilation needed. |
| **Release Builds** | **GitHub Actions CI** with Mozilla release flags (**LTO + PGO**) | Produces native Ubuntu `.deb`, `.tar.xz`, and AppImage (plus optional macOS/Windows cross-platform artifacts later) with peak SpiderMonkey/Gecko performance and no Snap/Flatpak VA-API overhead. |
| **UI Philosophy** | **Native-First, Solid-Surface Minimalism** | Reuse Firefox's native XUL/HTML vertical tab sidebar, split view, and toolbar structure. Style with Breeze's 5 solid palettes from `src/shared/themes.ts` with **zero `backdrop-filter`, zero OS transparency/Mica, zero infinite animations**. |

---

## 2. Feature Migration Matrix (22.3k LOC Electron → ~3.5k LOC Gecko Overlay)

### A. Replaced 100% by Native Gecko / Prefs (~15,000+ LOC Eliminated)

| Legacy Breeze File(s) | Native Gecko Replacement | Configuration / Notes |
|---|---|---|
| `src/main/nav-stack.ts`, `src/main/session.ts` | `gBrowser`, `SHistory`, `SessionStore` | Native lazy session restore (`browser.sessionstore.restore_on_demand = true`) |
| `src/main/bookmarks.ts`, `src/main/history.ts`, `src/main/suggestions.ts` | `PlacesUtils` (SQLite) + `UrlbarController` | Disable sponsored/Mozilla Suggest telemetry; keep local history/bookmark/open-tab suggestions |
| `src/main/downloads.ts` | `Downloads.sys.mjs` | Native Linux XDG downloads & popover/panel |
| `src/main/extensions.ts` | Native WebExtensions (MV2 + MV3) | Full AMO + **uBlock Origin (MV2)** works natively out of the box |
| `src/main/vault.ts`, `src/main/passkeys.ts` | `LoginManager` + `authenticator-rs` | Native GNOME Keyring/libsecret & hardware/platform WebAuthn Passkeys |
| `src/main/permissions.ts`, `src/main/engine.ts` | `SitePermissions` + `SearchService` | Native permission prompts, HTTPS-Only, search engine prefs |
| `src/main/reader.ts` | Native `AboutReader` (Readability.js) | Inject Breeze theme CSS tokens into `about:reader` |
| `src/shared/splits.ts` | Native Firefox Split View | `browser.tabs.splitView.enabled = true`, wire `Ctrl+Alt+N` |
| Vertical Tabs, Floating Sidebar, Tab Groups | Native Sidebar & Tab Groups | `sidebar.verticalTabs = true`, `sidebar.revamp = true`, `sidebar.visibility`, `browser.tabs.groups.enabled = true`, `browser.tabs.groups.smart.enabled = false` |
| PiP, Find, Print, DevTools, Cert/Auth/Protocol dialogs | Native Firefox | Zero custom glue required |

### B. Rebuilt as Lean Breeze Chrome Modules (`overlay/browser/components/breeze/`)

| Breeze Module | Responsibility | Anti-Zen Design Constraint |
|---|---|---|
| **`breeze-prefs.js`** | Default efficiency, privacy, & bloat-stripping preferences | Disk cache ON, media cache ≤ 64 MB, Fission prelaunch = 1, ML/AI/Telemetry/Pocket OFF, VA-API + Vulkan Video ON |
| **`BreezeThemes.sys.mjs` + `breeze-chrome.css`** | Ports the 5 Breeze palettes (`github`, `ocean-slate`, `tokyo-night`, `nord`, `rose-pine`) light/dark/system + compact chrome polish | Pure CSS custom properties mapped onto Firefox's `--toolbar-*`/`--sidebar-*` tokens; **0 `backdrop-filter`, 0 infinite animations, 0 rounded viewport clip-masks** |
| **`BreezeSpaces.sys.mjs`** | Workspaces backed directly by `ContextualIdentityService` (Firefox Containers) + `gBrowser.hideTab()`/`showTab()` + `Alt+A`/`Alt+S` cycling | Zero duplicate web processes, zero hidden iframe windows, `WeakMap` window state, `AbortController` cleanup |
| **`BreezeTabSleep.sys.mjs`** | Ports `sleepPace` (`never`/`later`/`normal`/`sooner`), `lazyBackgroundTabs`, `dimSleepingTabs`, `keepAwakeHosts` onto native `gBrowser.discardBrowser(tab)` | Single 60-second `nsITimer` (zero per-tab timers); never discards active, audible, PiP, WebRTC, or `keepAwakeHosts` tabs |
| **`BreezeShield.sys.mjs`** | Clean UI indicator & per-site toggle wrapping native ETP Strict + `privacy.query_stripping.enabled` + `ContentBlockingAllowList` + GPC | Zero JS `onBeforeRequest` bottleneck — runs in native Gecko C++/Rust networking layer! |
| **`BreezeCurtainParent/Child.sys.mjs`** | Element Zapper (`Ctrl+Shift+H` / `Ctrl+Shift+U`) using `JSWindowActor` + per-host `nsIStyleSheetService` / actor CSS | Zero persistent `MutationObserver`; selector validated strictly in parent actor |
| **`BreezeDuskParent/Child.sys.mjs`** | Per-site darkening (`Ctrl+Shift+D`) preferring native `prefers-color-scheme` first, lightweight CSS fallback per opted-in host | Applied only to explicitly enabled hosts; zero cost on normal browsing |
| **`BreezeShortcuts.sys.mjs`** | Ports customizable `SHORTCUT_COMMANDS` from `src/shared/shortcuts.ts` onto Firefox `<keyset>` | Declarative pref-driven rebinding; zero global `keydown` capture spam |
| **`BreezeSettings` (`about:preferences#breeze`)** | Native pane inside Firefox Settings for Breeze Theme, Sidebar/Layout, Spaces, Tab Sleep Pace, Curtain/Dusk, Shortcuts | Uses Firefox's native Fluent `.ftl` + XUL/HTML preferences components (zero extra SPA bundle!) |

---

## 3. Phased Migration Roadmap

### Phase 0 — Repo Scaffold, Toolchain & Automated Guardrails (Days 1–3)
**Goal:** Boot a clean, branded, artifact-built "Breeze" Firefox binary locally in < 5 minutes and lock down Anti-Zen guardrails before writing any UI code.

- [x] Preserve Electron reference on a `legacy/electron-v1` tag/branch (keep `src/shared/` readable during migration).
- [x] Add `surfer.json` (or `scripts/breeze-gecko.mjs`) pinning upstream `mozilla-firefox/firefox` release tag (≥ 153 — pinned to Firefox `162.0`).
- [x] Configure local `mozconfig.artifact` (`ac_add_options --enable-artifact-builds`, `ac_add_options --with-branding=browser/branding/breeze`) and CI `mozconfig.release` (LTO + PGO, official branding, no debug symbols in package).
- [x] Generate `overlay/browser/branding/breeze/` from existing `assets/breeze-icon.svg` and icons.
- [x] Create `overlay/browser/app/profile/breeze-prefs.js` with the complete Anti-Zen Efficiency & Bloat-Stripping Prefs set.
- [x] Implement **`scripts/audit-anti-zen.mjs`** (Layer 0 static linter) and **`scripts/verify-perf-gecko.mjs`** (Layer 4 memory/CPU/ghost-window gate) and run them against stock Firefox to record our **local baseline numbers**!
- **Exit Criteria:** `audit-anti-zen` and Layers 0–5 `--strict` harnesses pass cleanly against the built Firefox 162 Artifact Binary (`engine/obj-breeze-artifact`).

### Phase 1 — Minimal Chrome, Native Layout & Breeze Themes (Days 4–8)
**Goal:** Make Breeze look and feel unmistakably like Breeze while keeping WebRender frame pacing spotless.

- [x] Register `overlay/browser/components/breeze/` via minimal `patches/` hooks in `browser/components/moz.build` and `browser/base/content/browser.xhtml` / `browser-init.js`.
- [x] Implement `BreezeThemes.sys.mjs` + `breeze-chrome.css` porting all 5 themes (`github`, `ocean-slate`, `tokyo-night`, `nord`, `rose-pine`) in light/dark/system modes.
- [x] Configure native vertical tabs (`sidebar.verticalTabs = true`), right/left sidebar toggle, collapsible/expand-on-hover floating sidebar (`sidebar.visibility`), clean compact URL bar, and optional top-strip switch (`Ctrl+Alt+S`).
- [x] Style `about:newtab` (minimal solid/subtle gradient canvas, zero Pocket/sponsored cards) and `about:reader` with Breeze theme tokens.
- [x] Wire `BreezeShortcuts.sys.mjs` for core navigation, view, and split-view shortcuts (`Ctrl+B`, `Ctrl+Alt+S`, `Ctrl+Shift+E`, `Ctrl+Alt+N`, `Alt+R`, etc.).
- **Exit Criteria:** Layer 1–3 tests, in-tree `./mach mochitest` suites (`5/5`), and visual screenshots verified across light/dark; idle CPU < 1% and 0 WebRender slow-path warnings.

### Phase 2 — Tab Sleep Engine & Spaces (Days 9–14)
**Goal:** Deliver Breeze's signature low-RAM long-session superpower and Container-backed Spaces.

- [x] Implement `BreezeTabSleep.sys.mjs` mapping `sleepPace`, `lazyBackgroundTabs`, `dimSleepingTabs`, and `keepAwakeHosts` to `gBrowser.discardBrowser(tab)` with a single 60s `nsITimer` + audio/PiP/WebRTC guards.
- [x] Implement `BreezeSpaces.sys.mjs` backed by `ContextualIdentityService`:
  - Per-Space cookie/storage isolation (with optional shared-session Space flag).
  - Tab filtering via native `gBrowser.hideTab()` / `showTab()` + Space switcher strip in sidebar + `Alt+A`/`Alt+S` & `Ctrl+Alt+Left/Right` cycling.
  - Session persistence via `SessionStore` tab/window values (zero custom JSON write storms).
- [x] Add `xpcshell` unit tests + `mochitest-browser` tests for Space isolation, session restore, and Tab Sleep discarding/reloading.
- **Exit Criteria:** 15-tab memory test shows ≥ 35% RSS/PSS reduction after sleep triggers; cross-Space cookie isolation test passes; ghost windows == `0` after 20 space switches and 5 window close cycles.

### Phase 3 — Shield, Curtain, Dusk & Breeze Settings Pane (Days 15–20)
**Goal:** Complete Breeze's signature power-user tools cleanly on Gecko primitives.

- [x] Implement `BreezeShield.sys.mjs` bridging native ETP Strict, GPC, HTTPS-Only, and query-param stripping (`privacy.query_stripping.enabled`) with a clean per-site pause toggle (`ContentBlockingAllowList`).
- [x] Implement `BreezeCurtainParent.sys.mjs` + `BreezeCurtainChild.sys.mjs` (interactive DOM picker `Ctrl+Shift+H`, unveil panel `Ctrl+Shift+U`, strict parent-side CSS selector sanitization).
- [x] Implement `BreezeDuskParent.sys.mjs` + `BreezeDuskChild.sys.mjs` (per-host darkening `Ctrl+Shift+D`, preferring native color scheme before lightweight CSS fallback).
- [x] Add `about:preferences#breeze` native Settings pane exposing Theme, Layout/Sidebar, Spaces, Tab Sleep, Privacy/Shield, Dusk/Curtain, and Shortcuts customization.
- **Exit Criteria:** Full Layer 0–3 automated verification passes (`audit:static` reports 0 errors).

### Phase 4 — Ubuntu 26.04 Packaging, CI Release Builds & Cross-Platform Readiness (Days 21–26)
**Goal:** Ship a real, fast, sandboxed Ubuntu 26.04 `.deb` (and AppImage/tarball) built with LTO + PGO, plus automated upstream rebase workflow.

- [x] Adapt `packaging/ubuntu26/breeze-browser.apparmor` (`abi <abi/4.0>`, `userns`) and `breeze-browser.desktop` for the Gecko binary (`/opt/breeze-browser/breeze`).
- [x] Create GitHub Actions CI workflows:
  - `pr-verify.yml`: Artifact build + Layers 0–5 automated verification on every PR.
  - `release-linux.yml`: Full LTO+PGO x86_64 Linux build + `.deb` / `.tar.xz` / AppImage packaging.
  - `upstream-rebase-check.yml`: Weekly check applying `patches/` against the latest Firefox tag and opening an automated report on conflicts.
- [x] Run head-to-head Ubuntu 26.04 benchmark: **Breeze (Gecko) vs. Stock Firefox vs. Breeze (Legacy Electron)** (`scripts/bench-gecko.mjs` -> `docs/BENCHMARKS.md`) across cold start, 1-tab RSS/PSS, 15-tab active/sleeping PSS, idle CPU, and hardware video capability.
- [x] Once Linux release is solid, add optional macOS/Windows matrices in GitHub Actions (delivered in Phase 6).

### Phase 5 — UX Polish, Promo Suppression, Command Bar & Local Artifact Build Parity
**Goal:** Eliminate remaining upstream onboarding clutter, add keyboard-first Space & tab ergonomics, and enable zero-friction local Artifact Builds.

- [x] Dismiss Firefox onboarding/welcome flows and vertical-tab drag-to-pin promo (`sidebar.verticalTabs.dragToPinPromo.dismissed = true`, `browser.aboutwelcome.enabled = false`) and enable MRU `Ctrl+Tab` cycling (`browser.ctrlTab.sortByRecentlyUsed = true`).
- [x] Add Space Dock quick actions: right-click context menu (rename, change color/icon, delete) and Dock Settings gear button opening `about:preferences#breeze`.
- [x] Implement `BreezeCommandBar.sys.mjs` (`Ctrl+K`) for fast keyboard jumping across open tabs, Spaces, and Breeze actions (strictly flat chrome surface, zero `backdrop-filter`).
- [x] Auto-wire `MOZ_ARTIFACT_REVISION` from `engine/sourcestamp.txt` in `scripts/breeze-gecko.mjs` and harden `obj-breeze-artifact` readiness checks in Layer 1 & Layer 2 verifiers.
- [x] Install host GNU `make` and run full local Artifact Build (`npm run gecko:build`), verify fast incremental rebuild (`npm run gecko:build:faster`, ~11–13s), pass `npm run verify:gecko -- --strict` (Layers 0–5 including `6/6` native `./mach xpcshell-test` and `5/5` native `./mach mochitest`), pass `npm run verify:hwvideo:gecko`, and refresh `docs/BENCHMARKS.md` against the compiled `built-breeze` Artifact Binary.

### Phase 6 — Cross-Platform Matrices, Hardware Video Decode & Release Hardening
**Goal:** Validate production LTO+PGO builds on Ubuntu 26.04 and expand CI/packaging beyond Linux.

- [x] Add automated non-headless Wayland WebRender & VA-API/Vulkan Video verification harness (`npm run verify:hwvideo:gecko`) and confirm hardware WebRender + VA-API decode on Ubuntu 26.04 Wayland.
- [ ] Run GitHub Actions `release-linux.yml` LTO+PGO build remotely and install the produced `.deb` on Ubuntu 26.04 with AppArmor enforcing.
- [x] Add macOS (`.dmg`) and Windows (`.exe` / `.zip`) branding assets, packagers (`scripts/package-gecko-macos.mjs`, `scripts/package-gecko-windows.mjs`), and GitHub Actions release matrices.
- [x] Add interactive rule-list management in `about:preferences#breeze` for saved Curtain selectors, Dusk host overrides, and Space ordering.
- [x] Add automated `./mach wpt` conformance subset runner (`npm run verify:wpt:gecko`) and enforce strict verification inside `pr-verify.yml` (`9/9` WPT tests passed locally via `npm run verify:wpt:gecko -- --strict` with `0` unexpected failures).

### Phase 7 — Zen-Grade Daily-Driver Polish
**Goal:** Deliver daily-driver ergonomics (compact mode, essentials, unified site controls, native `about:breeze`, cross-platform `Accel` shortcuts, and first-run onboarding) with **zero new upstream patches** and strict Anti-Zen compliance.

- [x] **True Zen Compact Mode & Floating URL Bar (`BreezeLayout.sys.mjs`, `breeze-chrome.css`):** Auto-hiding `#navigator-toolbox` (`breeze.ui.compactToolbar`, compositor-only `opacity`/`transform <= 110ms`, zero blur), floating `Alt+E` address bar reusing native `#urlbar`, sidebar width presets (`S`/`M`/`L` via `breeze.ui.sidebarWidth`, zero `width` transition), and `Accel+B` compact icon rail (`breeze.ui.foldToRail`).
- [x] **Zen Essentials Grid & Direct Space Ergonomics (`BreezeSpaces.sys.mjs`, `breeze-chrome.css`):** Compact `38x38` icon tile grid over native `#pinned-tabs-container[orient="vertical"]` (`breeze.ui.essentialsGrid`), `Alt+1..9` direct Space switching (`switchSpaceByIndex`), drag-tab-to-Space dock support (`moveTabToSpace` + `.breeze-space-drop-target`), and optional `breeze.tabs.pinsGoHome`.
- [x] **Unified Breeze Site Card & Action Toasts (`BreezeSiteCard.sys.mjs`, `BreezeToast.sys.mjs`, `BreezeShield.sys.mjs`):** Solid-surface `#breeze-site-card` popover unifying Shield status/pause, Dusk toggle, Curtain hide/unveil count, Keep Awake toggle, and site permissions summary, backed by lightweight non-animated toast confirmations (`breeze.ui.showToasts`).
- [x] **Native `about:breeze` Entry Point & Cross-Platform `Accel` Shortcuts (`BreezeAbout.sys.mjs`, `BreezeShortcuts.sys.mjs`):** Dynamic JS `nsIAboutModule` registration for `about:breeze` and `about:breeze-welcome` (`ALLOW_SCRIPT | IS_SECURE_CHROME_UI`, never `URI_SAFE_FOR_UNTRUSTED_CONTENT`), App Menu `"Breeze Settings"` entry, and `Accel`/`CmdOrCtrl` mapping (`Cmd` on macOS, `Ctrl` on Linux/Windows) plus Phase 7 shortcut bindings. Switched `breeze-preferences.xhtml` and `breeze-welcome.xhtml` assets to absolute `chrome://breeze/content/` URIs so opaque `about:` loads resolve cleanly.
- [x] **Minimal First-Run Onboarding & Browser Import (`BreezeOnboarding.sys.mjs`, `breeze-welcome.{xhtml,css,js}`):** Strict-CSP, automation-safe single-screen welcome page (Theme + Look + Layout picker, native `moz-src:///browser/components/migration/MigrationUtils.sys.mjs` importer, optional uBlock Origin AMO link), plus Settings UI controls and native `xpcshell` + `browser-chrome` tests verified via `npm run verify:gecko -- --strict`.

### Phase 8 — Commercial Readiness & Power-User Polish
**Goal:** Ship a production Ubuntu update/distribution path, Linux Widevine DRM readiness, and selective power-user polish while preserving the 3-patch architecture and zero-blur Anti-Zen budgets.

- [x] **Ubuntu Signed APT Repository, AppImage zsync & Privacy-First Update Checker (`scripts/publish-apt-repo.mjs`, `packaging/ubuntu26/breeze-browser.sources.in`, `BreezeUpdater.sys.mjs`):** Generates Ubuntu 26.04 DEB822 `.sources` + `Packages`/`Packages.gz`/`Release` (and GPG-signed `Release.gpg`/`InRelease` when `BREEZE_APT_GPG_PRIVATE_KEY` is configured in `release-linux.yml`), embeds GitHub Releases `zsync` update metadata in `package-gecko-linux.mjs`, and adds a zero-telemetry 24h GitHub Releases check + solid-surface dismissible banner (`breeze.updates.checkEnabled`).
- [x] **Link Peek (`Shift+Click`) & `Alt+Click` Split View (`BreezeLinkPeekChild.sys.mjs`, `BreezeLinkPeekParent.sys.mjs`):** Hardened `JSWindowActor` pair with strict parent-side HTTP(S)-only URL validation, solid-surface modal preview hosting a remote content `<browser>` loaded with Null Principal (zero System Principal exposure, `0` ghost windows), and `Alt+Click` native Split View launcher.
- [x] **Recoverable Tab Archive (`BreezeTabArchive.sys.mjs`, `BreezeTabSleep.sys.mjs`):** Captures tabs auto-closed by `tabLifeHours` into a bounded 50-entry HTTP(S)-only archive (`breeze.sleep.archivedTabs`, strictly skipping Private Browsing) with Settings UI restore/clear controls.
- [x] **Linux Widevine DRM & EME Readiness (`breeze-prefs.js`, `scripts/verify-drm-linux.mjs`):** Explicitly enables `media.eme.enabled = true` and `media.gmp-widevinecdm.enabled = true` (fixing unofficial-branded builds where EME defaulted to `false`), verified live on the compiled Breeze Linux binary (`org.w3.clearkey` + `com.widevine.alpha` access granted via `npm run verify:drm:gecko`).
- [x] **Fluent `.ftl` Localization & ARIA Focus-Trap Audit (`overlay/browser/branding/breeze/locales/en-US/breeze.ftl`, `BreezeL10n.sys.mjs`, `BreezeFocusTrap.sys.mjs`):** Extracts 44 Breeze UI strings into `branding/breeze.ftl` bundled natively in Gecko `Localization`, and enforces `aria-modal="true"` + `Tab`/`Shift+Tab` keyboard focus trapping and focus restoration across `BreezeCommandBar`, `BreezeSiteCard`, `BreezeCurtainParent` (Unveil), `BreezeSpaces` (Space Editor), and `BreezeLinkPeekParent`.
- [x] **True Zero-Strip Compact Zen, Sidebar URL Bar, Top 50 `!Bangs` & UI Geometry Gate (`BreezeLayout.sys.mjs`, `BreezeSidebarUrlBar.sys.mjs`, `BreezeBangs.sys.mjs`, `scripts/verify-ui-ux.mjs`):** Eliminates the idle left strip (`0px`) in Compact Zen / floating sidebar mode, adds a `10px` edge-trigger hover zone (`clientX = 0` reliable reveal + 180ms hide grace delay), embeds nav controls + clickable URL pill inside the vertical sidebar (collapsing top `#navigator-toolbox` to `0px`), centers the native `#urlbar` modal on click / `Alt+E` / `Ctrl+L` with `.urlbarView` suggestions directly below, adds top 50 `!bangs` with live URL bar badge + `Ctrl+K` integration, unifies `6/8/10/12px` radii & tab contrast across chrome/settings/welcome, and enforces all geometry invariants + screenshots via `npm run verify:ui:gecko`.

---

## 4. Six-Layer Autonomous Agent Testing & Verification Architecture

To let coding agents iterate rapidly and verify **UI, logic, compliance, security, behavior, visual polish, and performance** without manual hand-holding, Breeze enforces a **6-layer verification pyramid**:

```
Layer 5: Standards, Privacy, Security & Packaging  (WPT subset, ETP/GPC/HTTPS-Only, AppArmor, .deb)
Layer 4: Performance, Memory & WebRender Gate      (RSS, Idle CPU < 1%, 0 Ghost Windows, VA-API/WR)
Layer 3: E2E & Visual UI Verification              (WebDriver BiDi moz:scope="chrome" + Screenshots)
Layer 2: Privileged UI & Behavior Integration      (./mach mochitest --headless browser_*.js)
Layer 1: Pure Logic & XPCOM Unit Tests             (./mach xpcshell-test test_*.js)
Layer 0: Static Hygiene, Anti-Zen & Security Lint  (CSS/JS/Prefs/Patch static auditor — < 2s)
```

### Layer 0 — Static Hygiene, Anti-Zen & Security Audit (`npm run audit:static`, < 2s)
A fast Node script (`scripts/audit-anti-zen.mjs`) + Mozilla ESLint config that runs on every edit and fails fast on:
- **CSS Anti-Zen rules:**
  - Any `backdrop-filter` or `-webkit-backdrop-filter` in `overlay/**/*.css`.
  - Any `animation-iteration-count: infinite` or infinite `animation:` shorthand outside explicitly allowlisted `[busy]` throbber selectors.
  - Non-composited `transition` properties (`width`, `height`, `top`, `left`, `margin`, `padding`, `box-shadow`, `filter`) on chrome UI.
  - `border-radius` / `clip-path` applied to `#tabbrowser-tabpanels` or `<browser>`.
- **JS Leak & Security rules:**
  - `eslint-plugin-mozilla` chrome rules (`no-unsanitized/method`, `no-unsanitized/property`, no `eval`, no `new Function`).
  - Every `addEventListener(` in `overlay/browser/components/breeze/` must include a `signal` option or matching `removeEventListener` in `unload`/`destroy`.
  - Zero `setInterval` with interval `< 5000ms` in chrome modules.
- **Prefs Policy check:**
  - Parses `breeze-prefs.js` and asserts required Anti-Zen invariants (`browser.cache.disk.enable === true`, `media.memory_cache_max_size <= 65536`, `browser.ml.enable === false`, `browser.tabs.groups.smart.enabled === false`, `toolkit.telemetry.enabled === false`, `dom.ipc.processPrelaunch.fission.number <= 1`).
- **Patch Cleanliness check:**
  - `git apply --check` verifies all `patches/*.patch` apply cleanly with zero fuzz.

### Layer 1 — Pure Logic & XPCOM Unit Tests (`./mach xpcshell-test`, 2–8s)
Headless JavaScript tests running inside Gecko's real SpiderMonkey + XPCOM environment without launching a window:
- `test_breeze_themes.js` — Theme token completeness, contrast ratios (WCAG AA ≥ 4.5:1 for primary text), light/dark/system resolution.
- `test_breeze_tab_sleep.js` — `sleepPace` thresholds, `keepAwakeHosts` wildcard/host matching, audio/PiP/pinned exemption logic.
- `test_breeze_curtain_sanitizer.js` — CSS selector validation/sanitization (rejects `@import`, `url()`, `expression()`, malformed braces, oversized rules).
- `test_breeze_shortcuts.js` — Default shortcut mapping, conflict detection, user override serialization, unbinding (`null`).
- `test_breeze_prefs_invariants.js` — Verifies runtime `Services.prefs` defaults inside a real Gecko runtime match `breeze-prefs.js`.

### Layer 2 — Privileged UI & Behavior Tests (`./mach mochitest --headless`, 10–30s)
Real Firefox browser-window tests (`browser_*.js`) using `BrowserTestUtils`, `EventUtils.synthesizeKey`, and `SpecialPowers`:
- `browser_breeze_sidebar_and_themes.js` — Switches all 5 themes, toggles sidebar fold (`Ctrl+B`), top-strip switch (`Ctrl+Alt+S`), floating auto-hide (`Ctrl+Shift+E`), verifies computed CSS variables and zero `backdrop-filter` in live `getComputedStyle`.
- `browser_breeze_spaces.js` — Creates Spaces, opens tabs in Space A and Space B, sets `document.cookie` / `localStorage` in Space A, verifies Space B cannot read them (`ContextualIdentityService` isolation), cycles via `Alt+A`/`Alt+S`, verifies tab visibility & session restore.
- `browser_breeze_tab_sleep.js` — Opens background tabs, triggers sleep sweep, asserts `tab.linkedPanel === null` / discarded state + dimmed UI attribute, verifies audible & `keepAwakeHosts` tabs remain awake, clicks sleeping tab and verifies clean reload.
- `browser_breeze_split_view.js` — Triggers `Ctrl+Alt+N` native Split View, checks focus switching and separation.
- `browser_breeze_curtain_and_dusk.js` — Activates Curtain (`Ctrl+Shift+H`), hides `#cookie-banner`, reloads page and verifies element stays hidden, unveils (`Ctrl+Shift+U`) and verifies restoration; toggles Dusk (`Ctrl+Shift+D`) and verifies per-host persistence.
- `browser_breeze_shield.js` — Loads local fixture with tracker script + tracking query params (`?fbclid=...&utm_source=...`), verifies tracker blocked, query params stripped, `Sec-GPC: 1` header sent, and per-host Shield pause restores access.
- `browser_breeze_leak_check.js` — Opens 3 browser windows, runs Breeze UI actions in each, closes all extra windows, runs `Cu.forceGC(); Cu.forceCC();`, queries `nsIMemoryReporterManager` and asserts `ghost-windows === 0`.

### Layer 3 — End-to-End Black-Box & Visual UI Verification (`npm run test:e2e:gecko`, 15–45s)
Drives the packaged/built Breeze binary externally via **WebDriver BiDi (`moz:scope: "chrome"`)** and **Marionette** (`--remote-debugging-port=0 --remote-allow-system-access`):
- **Local HTTP Fixture Harness:** Reuses the exact real-world fixture scenarios from `tests/browser-e2e.test.ts` (trackers, CORS open/closed, referrer echo, downloads, Reader articles, form logins, WebAuthn test endpoint).
- **Automated Visual Regression & Agent Inspection:**
  - Launches Breeze in headless mode (and optionally under headless Wayland `weston --backend=headless` or `Xvfb` for GPU compositor verification).
  - Uses `browsingContext.captureScreenshot` (in `moz:scope: "chrome"` / Marionette chrome context) to capture full browser-chrome + content PNGs into `build/verify-gecko/`:
    - `theme-{github,ocean-slate,tokyo-night,nord,rose-pine}-{light,dark}.png`
    - `layout-sidebar-expanded.png`, `layout-sidebar-folded.png`, `layout-top-strip.png`, `layout-split-view.png`
    - `page-newtab.png`, `page-reader.png`, `page-settings-breeze.png`
  - Runs pixel-diff (`pixelmatch`) against approved golden baselines (fails if diff > threshold) AND produces clean PNG artifacts that multimodal agents can directly inspect for layout/contrast/clipping issues.

### Layer 4 — Performance, Memory & WebRender Compositor Gate (`npm run verify:perf:gecko`, 30–60s)
Machine-readable JSON benchmark replacing `scripts/bench-perf.mjs`, enforcing hard budgets:
1. **Startup Latency:** Reads `Services.startup.getStartupInfo()` (`firstPaint`, `sessionRestored`) — fails if > +10% slower than local stock Firefox baseline.
2. **Memory Footprint (`/proc/<pid>/smaps_rollup` PSS/RSS + `nsIMemoryReporterManager`):**
   - 1-tab idle PSS ≤ Stock Firefox + 25 MB.
   - 15-tab active → wait/trigger `BreezeTabSleep` → PSS drops by ≥ 35%.
   - **Ghost-window stress check:** Open/close 5 windows + 20 space switches + forced GC/CC → **`ghostWindows === 0`**.
3. **Idle CPU Burn Test (Catches Zen-style Animation Bugs):**
   - Samples `/proc/<pid>/stat` (main + GPU/compositor + content processes) over 10 seconds while idle on a loaded page and while a paused `<video>` sits in a tab.
   - **Budget:** Combined idle CPU < **1.0%** (fails immediately if any chrome animation or timer wakes the compositor continuously).
4. **WebRender & Linux Hardware Acceleration Audit:**
   - Queries `Troubleshoot.snapshot()` (`about:support` JSON) on non-headless Linux sessions to confirm `compositor: "webrender"`, `VA-API` / `DMABUF` enabled, and zero unexpected fallback to `webrender-software`.

### Layer 5 — Web Standards, Privacy, Security & Packaging Conformance (`npm run verify:compliance`)
- **Targeted Web Platform Tests (`./mach wpt`):** Run WPT subsets for Fetch/CORS, Referrer Policy, Permissions, Storage Access, and WebAuthn whenever touching networking, shield, or privacy prefs.
- **Security Isolation Probe:** From an untrusted content tab, verify `window.BreezeSpaces`, `ChromeUtils`, `Components` are strictly `undefined`, `navigator.globalPrivacyControl === true`, and `JSWindowActor` rejects malformed/oversized payloads from content.
- **Linux Packaging & Sandbox Audit:**
  - Verify `packaging/ubuntu26/breeze-browser.apparmor` (`abi <abi/4.0>`, `userns`) parses cleanly with `apparmor_parser -p` (or syntax check).
  - Verify `breeze-browser.desktop` passes `desktop-file-validate`.
  - Verify `security.sandbox.content.level >= 4` and `fission.autostart === true` at runtime.

---

## 5. Agent Verification Output Contract

Every verification script in `scripts/` MUST:
1. Exit with code `0` on pass, non-zero on failure.
2. Emit a concise **structured JSON summary** (and human-readable summary on stdout) so agents can parse exact failing metrics, file paths, line numbers, or screenshot paths without wading through megabytes of Gecko logs.
3. Run inside an isolated temporary profile (`mkdtemp` under `/tmp/breeze-test-*`) and clean up all child processes on `SIGINT`/`SIGTERM`/exit so agents never leave zombie Firefox processes consuming the host's 14 GiB RAM.
