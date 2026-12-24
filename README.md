# Breeze Browser (Lean, Performance-First Gecko Fork)

**Breeze** is a minimal, fast, privacy-first desktop web browser built as a **lean, surgical Firefox/Gecko fork** pinned to **Firefox `162.0+`** ([`surfer.json`](surfer.json)), targeting **Ubuntu 26.04 LTS** (Wayland/X11) with cross-platform macOS and Windows release support.

Instead of re-implementing browser primitives in JavaScript, Breeze layers a razor-thin UI and workflow overlay directly on top of Firefox's native 2026 engine features—native Vertical Tabs, Tab Groups, Split View, Containers (`ContextualIdentityService`), Tab Unloading (`gBrowser.discardBrowser`), Reader View, Picture-in-Picture, WebExtensions (MV2 + MV3), and `LoginManager` / WebAuthn—while stripping Mozilla AI/telemetry bloat and enforcing strict WebRender compositor discipline.

---

## Anti-Zen Engineering Rules

Every rule below prevents idle CPU, GPU/battery, and memory regressions common in heavy Firefox forks:

- **Zero `backdrop-filter` & zero OS transparency:** Solid or clean alpha-flat surfaces only across all chrome CSS (no Mica, Acrylic, or blur filters over live web content).
- **Zero continuous 60 fps chrome animations:** No `animation-iteration-count: infinite` on always-visible chrome (only allowed on active `[busy]` / `[progress]` loading indicators).
- **Compositor-only transitions:** Only `transform` and `opacity` under `150ms`, automatically disabled when `prefers-reduced-motion: reduce` or `breeze.ui.reduceAnimations` is set.
- **Zero viewport clip-masks:** No `border-radius` or `clip-path` masks on `#tabbrowser-tabpanels` or `<browser>` viewports.
- **Disk cache ON + bounded RAM caches:** Keeps `browser.cache.disk.enable = true` while capping `media.memory_cache_max_size <= 65536` and `browser.cache.memory.capacity <= 65536`.
- **Trimmed Fission idle overhead:** `dom.ipc.processPrelaunch.fission.number = 1`, `dom.ipc.processCount.webIsolated = 2`, and `browser.sessionhistory.max_total_viewers = 4`.
- **Zero Mozilla bloat:** Disables local AI/ML runtime and smart tab groups (`browser.ml.enable = false`, `browser.ml.chat.enabled = false`, `browser.tabs.groups.smart.enabled = false`), Telemetry, Normandy/Studies, Pocket, Sponsored New Tab tiles, and Shopping/Review Checker.
- **Lifecycle & leak hygiene:** Mandatory `{ signal: this._abortController.signal }` on chrome listeners, `WeakMap` per-window state, no hot polling loops (`setInterval >= 5000ms`), and **`0` ghost windows** via `nsIMemoryReporterManager`.
- **Linux hardware video decode enabled:** Keeps Wayland DMA-BUF, VA-API (`media.ffmpeg.vaapi.enabled = true`), and Vulkan Video (`media.hardware-video-decoding.enabled = true`) active.

---

## Architecture Overview

| Path | Role |
|---|---|
| [`surfer.json`](surfer.json) | Upstream `mozilla-firefox/firefox` `162.0` pin, SHA-256 verification, and mozconfig mapping |
| [`patches/`](patches/README.md) | Minimal 3-patch queue (`0001-wire-breeze-component.patch`, `0002-load-breeze-prefs.patch`, `0003-init-breeze-chrome.patch`) |
| [`overlay/browser/components/breeze/`](overlay/browser/components/breeze/) | 26 `.sys.mjs` ES modules (`BreezeAbout`, `BreezeBangs`, `BreezeCommandBar`, `BreezeCurtainParent`/`Child`, `BreezeDuskParent`/`Child`, `BreezeFocusTrap`, `BreezeHostUtils`, `BreezeInit`, `BreezeL10n`, `BreezeLayout`, `BreezeLinkPeekChild`/`Parent`, `BreezeOnboarding`, `BreezePrefs`, `BreezeShield`, `BreezeShortcuts`, `BreezeSidebarUrlBar`, `BreezeSiteCard`, `BreezeSpaces`, `BreezeTabArchive`, `BreezeTabSleep`, `BreezeThemes`, `BreezeToast`, `BreezeUpdater`), chrome/content CSS, `breeze-preferences.xhtml`, `breeze-welcome.xhtml`, `jar.mn`, `moz.build`, and tests |
| [`overlay/browser/app/profile/breeze-prefs.js`](overlay/browser/app/profile/breeze-prefs.js) | 126 curated efficiency, privacy, DRM/HW video, bloat-stripping, and UX default prefs |
| [`overlay/browser/branding/breeze/`](overlay/browser/branding/breeze/) | Breeze branding assets (generated from `assets/breeze-icon.svg`), Fluent/DTD strings, and Windows/macOS installer branding |
| [`packaging/ubuntu26/`](packaging/ubuntu26/README.md) | Native Ubuntu 26.04 AppArmor (`abi/4.0`, `userns`) profile and Freedesktop `.desktop` entry |
| [`configs/`](configs/) | `mozconfig.artifact` (local dev), `mozconfig.release` (CI Linux LTO+PGO), `mozconfig.macos`, `mozconfig.windows` |
| [`scripts/`](scripts/) | Gecko orchestrator (`breeze-gecko.mjs`), 6-layer verification harnesses, benchmarks, and Linux/macOS/Windows packagers |

---

## Implemented Features (Phases 0–8)

- **Solid-Surface Themes:** 5 palettes (`github`, `ocean-slate`, `tokyo-night`, `nord`, `rose-pine`) in `dark`, `light`, and `system` modes (`BreezeThemes.sys.mjs`), extending cleanly to `about:newtab`, `about:home`, and `about:reader`.
- **Native Layout, Tabs & Split View:** Native Vertical Tabs (`Ctrl+B` fold), Top Tab Strip switch (`Ctrl+Alt+S`), Floating Auto-Hide Sidebar (`Ctrl+Shift+E`), Left/Right Sidebar toggle (`Alt+Shift+B`), Native Split View (`Ctrl+Alt+N`), and Native Reader Mode (`Alt+R`).
- **Container-Backed Spaces:** True cookie/storage isolation via Firefox `ContextualIdentityService` (`BreezeSpaces.sys.mjs`), sidebar Space Dock with right-click quick edit (rename, color/icon, delete), Space reordering, Dock Settings launcher, and cycling (`Alt+A` / `Alt+S` and `Ctrl+Alt+Left` / `Ctrl+Alt+Right`).
- **Low-RAM Tab Sleep Engine:** `BreezeTabSleep.sys.mjs` maps `sleepPace` (`never`/`sooner`/`normal`/`later`) and `keepAwakeHosts` (`Alt+K`) onto native `gBrowser.discardBrowser(tab)` via a single 60s `nsITimer`, exempting active, split-view, audible, PiP, WebRTC, and internal tabs. Observed **`-38.1%` PSS** across 15 tabs (`580.7 MB` sleeping vs. `937.5 MB` active / `938.5 MB` stock Firefox in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).
- **Native Privacy Shield:** `BreezeShield.sys.mjs` wraps Gecko's C++/Rust ETP Strict (`browser.contentblocking.category = "strict"`), W3C Global Privacy Control, HTTPS-Only mode, query parameter stripping, Clean Link copy (`Ctrl+Alt+C`), and per-site pause/allowlist (`Alt+Shift+S` via `ContentBlockingAllowList`).
- **Element Curtain:** Interactive element picker (`Ctrl+Shift+H`), Unveil panel (`Ctrl+Shift+U`), strict parent-side CSS selector sanitization (`BreezeCurtainParent`/`Child.sys.mjs`), and a Settings rule manager.
- **Dusk Smart Darkener:** Per-site darkening (`Ctrl+Shift+D`, `BreezeDuskParent`/`Child.sys.mjs`) that prefers native dark mode before lightweight CSS fallback, with a Settings host override manager.
- **Command Bar & MRU `Ctrl+Tab`:** Solid-surface `Ctrl+K` Command Bar (`BreezeCommandBar.sys.mjs`) to jump across open/sleeping tabs, Spaces, and Breeze actions, paired with MRU tab cycling (`browser.ctrlTab.sortByRecentlyUsed = true`) and suppressed upstream onboarding/promo clutter.
- **Native Breeze Settings (`about:breeze`) & Onboarding (`about:breeze-welcome`):** `Ctrl+,` / `Cmd+,` (or the Space Dock gear icon / App Menu `"Breeze Settings"`) opens `about:breeze` for Themes, Layout, Compact Mode, Sidebar Width (`S`/`M`/`L`), Essentials Grid, Link Peek, Tab Archive, Spaces & ordering, Tab Sleep, Privacy Shield, Curtain rules, Dusk overrides, Updates, and cross-platform `Accel` Shortcuts. First-run desktop profiles see a minimal single-screen welcome page with native `MigrationUtils` browser import and an optional uBlock Origin link.
- **Commercial Readiness & Power-User Polish (Phase 8):**
  - **True Zero-Strip Compact Zen, Sidebar URL Bar & Top 50 `!Bangs`:** Single-toolbar vertical sidebar with embedded Back/Forward/Reload/Shield/Pin controls + clickable URL pill (`BreezeSidebarUrlBar.sys.mjs`) that opens a centered Zen floating URL modal with native suggestions right below (`Alt+E` / `Ctrl+L`); Compact Zen hides the sidebar completely (`0px` idle strip) and reveals cleanly on a `10px` window-edge hover zone (`x = 0`); top 50 DuckDuckGo-style `!bangs` (`BreezeBangs.sys.mjs`) work in both the URL bar and `Ctrl+K` Command Bar.
  - **Link Peek & Split View:** `Shift+Click` opens a solid-surface Link Peek modal (`BreezeLinkPeekParent`/`Child`) hosting a remote content `<browser>` with Null Principal; `Alt+Click` opens links directly in native Split View.
  - **Unified Site Card, Action Toasts & ARIA Focus Traps:** Single-click `#breeze-shield-indicator` popover (`BreezeSiteCard.sys.mjs`) unifying Shield, Dusk, Curtain, Keep Awake, and Permissions, backed by non-animated `BreezeToast` confirmations, Fluent `branding/breeze.ftl` (`BreezeL10n.sys.mjs`), and `BreezeFocusTrap` modal focus cycling across all floating cards.
  - **Recoverable Tab Archive:** `BreezeTabArchive.sys.mjs` preserves tabs auto-closed by `tabLifeHours` (bounded 50-entry HTTP(S) archive, Private Browsing excluded) with one-click restore in Settings.
  - **Linux Widevine DRM & Update Distribution:** Explicit `media.eme.enabled = true` + `npm run verify:drm:gecko` verification (`com.widevine.alpha` + ClearKey), privacy-first 24h GitHub Releases checker (`BreezeUpdater.sys.mjs`), AppImage `zsync` metadata, and GPG-signed Ubuntu `apt` repository publisher (`scripts/publish-apt-repo.mjs`).

---

## Local Artifact Builds

Local development uses **Firefox Artifact Builds** (`configs/mozconfig.artifact` with `--enable-artifact-builds`), which download Mozilla's precompiled C++/Rust binaries so JS/CSS/XHTML/test edits rebuild in seconds.

> **Hardware Safety Warning (14–16 GiB RAM Laptops):** **NEVER** run an unconfigured local full C++/Rust Gecko compile. Full LTO+PGO native compiles belong in GitHub Actions CI.

### Prerequisites (Ubuntu 26.04 LTS)

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends make
# Optional (only needed for local `./mach wpt` virtualenv builds on Python 3.14):
# sudo apt-get install -y --no-install-recommends g++ python3-dev
npm install
```

### Build & Run Workflow

```bash
# 1. Inspect pin, engine state, and patches
npm run gecko:status

# 2. Download, SHA-256 verify, and extract pinned Firefox 162.0 into engine/
npm run gecko:fetch

# 3. Sync overlay/, apply patches/*.patch, auto-wire MOZ_ARTIFACT_REVISION, and build
npm run gecko:build

# 4. Fast incremental JS/CSS/XHTML/test rebuild (2–10 seconds)
npm run gecko:build:faster

# 5. Launch the built Breeze binary with an isolated profile (build/dev-profile)
npm run gecko:run
```

---

## Verification & Benchmarking Commands

Breeze enforces a 6-layer verification pyramid plus hardware-video, WPT, and head-to-head benchmark harnesses:

```bash
# Layer 0: Static Anti-Zen CSS/JS/prefs & patch cleanliness audit (< 2s)
npm run audit:static

# Layer 1: Pure logic, manifest & XPCOM (xpcshell) unit tests
npm run verify:unit:gecko

# Layer 2: Privileged chrome UI (mochitest-browser) & ghost-window tests
npm run verify:chrome:gecko

# Layer 3: Black-box WebDriver BiDi (moz:scope: "chrome") E2E & visual screenshots
npm run test:e2e:gecko

# Layer 4: Startup latency, PSS/RSS footprint, Tab Sleep savings, idle CPU (< 1.0%) & ghost-window gate
npm run verify:perf:gecko

# Layer 5: Security isolation, AppArmor ABI 4.0, .desktop & sandbox conformance
npm run verify:compliance

# Run all 6 layers (0–5) -> writes build/verify-gecko/summary.json
npm run verify:gecko
npm run verify:gecko -- --strict

# Deep UI geometry, Compact Zen, floating URL modal, !bangs & visual screenshot gate
npm run verify:ui:gecko

# Non-headless Wayland WebRender & VA-API/Vulkan Video verification
npm run verify:hwvideo:gecko

# Linux EME / Widevine DRM readiness check
npm run verify:drm:gecko

# Ubuntu APT repository staging & validation dry-run
npm run pack:apt:repo -- --dry-run-stage

# Curated Web Platform Tests (./mach wpt: GPC, Fetch/CORS, Referrer Policy, Storage Access, WebAuthn)
npm run verify:wpt:gecko

# Head-to-head benchmark (Breeze Gecko vs. Stock Firefox) -> see docs/BENCHMARKS.md
npm run bench:gecko
```

---

## Packaging & Release CI

### Linux (Ubuntu 26.04 LTS)
- **Packager:** `npm run pack:gecko:linux` (`scripts/package-gecko-linux.mjs`) stages and builds:
  - Native `.deb` installing to `/opt/breeze-browser`, CLI symlinks `/usr/bin/breeze` & `/usr/bin/breeze-browser`, `/etc/apparmor.d/breeze-browser` (`abi/4.0`, `userns`), and Freedesktop `.desktop` + hicolor icons (see [`packaging/ubuntu26/README.md`](packaging/ubuntu26/README.md)).
  - Portable `.tar.xz` archive and relocatable `.AppDir` / `.AppImage` (`MOZ_ENABLE_WAYLAND=1`).
- **Dry-run validation:** `node scripts/package-gecko-linux.mjs --dry-run-stage`

### Cross-Platform (macOS & Windows)
- **macOS:** `npm run pack:gecko:macos` (`scripts/package-gecko-macos.mjs`, `configs/mozconfig.macos`) handles `Assets.car` preparation (`--prepare-assets`), universal `.app` merging (`--unify`), and `.dmg` / tarball packaging.
- **Windows:** `npm run pack:gecko:windows` (`scripts/package-gecko-windows.mjs`, `configs/mozconfig.windows`, `overlay/browser/branding/breeze/branding.nsi`) validates branding assets and stages `.exe` / `.zip` release artifacts.

### GitHub Actions Workflows ([`.github/workflows/`](.github/workflows/))
- [`pr-verify.yml`](.github/workflows/pr-verify.yml): Runs Layer 0/1 static & packaging audits (`--dry-run-stage` across Linux/macOS/Windows, `apparmor_parser`, `desktop-file-validate`, WPT manifest check) followed by a full Gecko Artifact Build and 6-layer verification.
- [`release-linux.yml`](.github/workflows/release-linux.yml): Full Cross-LTO + PGO Linux `x86_64` release build producing `.deb`, `.tar.xz`, `.AppImage`, and `SHA256SUMS.txt` (with optional macOS `arm64`/`x86_64` and Windows `x86_64` release matrices).
- [`upstream-rebase-check.yml`](.github/workflows/upstream-rebase-check.yml): Weekly automated check applying `patches/*.patch` against the latest upstream Firefox Release and Nightly trees.

---

## Legacy Electron v1 Reference

The earlier Electron/Chromium prototype is archived on Git tag **`legacy/electron-v1`**, and the [`src/`](src/) directory remains in-tree as a read-only reference specification for Breeze's palettes, keyboard shortcuts, and feature parity during migration.
