# AGENTS.md — Breeze Browser (Lean, Performance-First Gecko Fork)

This file defines non-negotiable engineering rules, architecture boundaries, build constraints, and verification workflows for all AI agents working on **Breeze**.

> **Full Roadmap & Testing Blueprint:** See [`docs/GECKO_MIGRATION_PLAN.md`](./docs/GECKO_MIGRATION_PLAN.md).
> **Session Handoff:** See [`docs/handoff.md`](./docs/handoff.md) (update at every phase boundary so new threads start clean).
> **Automated Guards:** Workspace hooks in [`.agents/hooks.json`](./.agents/hooks.json) enforce Section 2 & Section 4 guardrails on `run_command`, `write_file`, and `edit_file` and run `npm run audit:static` automatically after edits.

---

## 1. Mission & Product Identity

**Breeze** is a minimal, fast, privacy-first desktop web browser (Linux / Ubuntu 26.04 LTS primary, cross-platform CI target) migrating from an Electron prototype (`src/`) to a **lean, surgical Firefox/Gecko fork** pinned to Firefox `162.0+` (`surfer.json`).

**Core Principle:** Build a **razor-thin Breeze layer directly on top of Firefox's native 2026 primitives** (native Vertical Tabs, native Tab Groups, native Split View, native Containers, native Tab Unloading, native Reader View, native Picture-in-Picture, native WebExtensions MV2+MV3, native LoginManager/WebAuthn). Never re-implement what Gecko already provides natively.

**Primary Engineering Goal:** Beat stock Firefox and Zen Browser on **idle CPU, GPU/battery draw, RAM footprint, thermal efficiency, and UI snappiness** while preserving Breeze's calm, restrained minimalism.

---

## 2. Hard "Anti-Zen" Engineering Guardrails (Zero-Tolerance Rules)

Every rule below prevents a known resource/stability regression observed in heavy Firefox forks (such as Zen Browser). **Never violate these rules, even for visual polish:**

### 2.1 WebRender & Chrome CSS Rules
1. **ZERO `backdrop-filter` / `-webkit-backdrop-filter`** anywhere in Breeze chrome CSS. Use crisp, solid or clean alpha-flat surfaces from Breeze's theme palettes (`github`, `ocean-slate`, `tokyo-night`, `nord`, `rose-pine`).
2. **ZERO OS window transparency / Mica / Acrylic** over live web content.
3. **ZERO continuous 60 fps decorative animations.** No `animation-iteration-count: infinite` on always-visible chrome elements (only permitted on active loading indicators scoped to `[busy]` / `[progress]` states, and stopped immediately when idle/paused).
4. **Compositor-only transitions:** Only animate `transform` and `opacity`, always under `150ms`, and strictly disable all transitions when `prefers-reduced-motion: reduce` or `breeze.ui.reduceAnimations` is enabled. Never transition `width`, `height`, `box-shadow`, `filter`, or `margin` on hot chrome surfaces.
5. **No WebRender-hostile viewport clip-masks:** Do not apply rounded `border-radius` / `clip-path` masks directly onto `#tabbrowser-tabpanels` or live `<browser>` viewports unless verified with `gfx.webrender.debug.profiler` to incur zero extra compositor render passes on Ubuntu Wayland.
6. **No third-party unvetted "CSS Mods" loader** that injects arbitrary stylesheets into browser chrome.

### 2.2 Memory, Caching & Bloat-Stripping Prefs Rules
1. **NEVER disable disk cache.** Keep `browser.cache.disk.enable = true`.
2. **Cap in-memory media & object caches:** Keep `media.memory_cache_max_size <= 65536` (64 MB) and `browser.cache.memory.capacity <= 65536`.
3. **Trim Fission idle process overhead:**
   - `dom.ipc.processPrelaunch.fission.number = 1`
   - `dom.ipc.processCount.webIsolated = 2`
   - Bound bfcache sensibly (`browser.sessionhistory.max_total_viewers = 4`).
4. **Strip Mozilla bloat by default:**
   - Disable local AI/ML runtime & chat sidebar (`browser.ml.enable = false`, `browser.ml.chat.enabled = false`, `browser.tabs.groups.smart.enabled = false`).
   - Disable Telemetry, Studies/Normandy, Pocket, Sponsored New Tab tiles, and Shopping/Review Checker.
5. **Enable native Tab Unloading & Linux Hardware Video Decode:**
   - `browser.tabs.unloadOnLowMemory = true`, `browser.tabs.unloadTabInContextMenu = true`, `browser.tabs.fadeOutUnloadedTabs = true`.
   - Keep Linux Wayland DMA-BUF, VA-API, and Vulkan Video decoding enabled (never force software rendering in production prefs).

### 2.3 Privileged Chrome JS Leak & Lifecycle Hygiene
1. **Mandatory `AbortController` cleanup:** Every `addEventListener` call in a Breeze chrome module (`overlay/browser/components/breeze/*.sys.mjs`) MUST attach `{ signal: this._abortController.signal }` tied to the owning window's `unload` lifecycle (or `{ once: true }`).
2. **Zero strong references across window close:** Store per-window state in `WeakMap<Window, State>` or clean it on `unload`. Never retain references to `<browser>`, `<tab>`, or `ChromeWindow` in module-level Maps/Arrays after close.
3. **Zero hot polling loops:** Never use `setInterval` faster than `5000ms` in chrome JS. Use event observers (`Services.obs`), DOM events, or a single coarse `nsITimer` (e.g., 60s tick for `BreezeTabSleep`).
4. **Ghost-window budget = `0`:** After opening/closing windows and forcing GC/CC, `nsIMemoryReporterManager` MUST report zero ghost windows.

### 2.4 Chrome Security & Web Standards Rules
1. **Zero unsafe HTML injection in privileged chrome:** Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval()`, or `new Function()` in any `.sys.mjs`, `.js`, or `about:` chrome page. Use DOM APIs (`createElement`, `textContent`), static `MozXULElement.parseXULToFragment` literals, and Fluent (`.ftl`).
2. **Strict `JSWindowActor` boundaries:** Content-side actors (`*Child.sys.mjs`) are untrusted input sources. Validate every message payload (URLs, CSS selectors, hostnames, types) in the parent actor (`*Parent.sys.mjs`) before persisting or acting.
3. **Never weaken Gecko security defaults:** Keep Fission (`fission.autostart`), Linux Content Sandbox (level ≥ 4), HTTPS-Only (`dom.security.https_only_mode`), ETP Strict, Total Cookie Protection (`network.cookie.cookieBehavior = 5`), and GPC (`privacy.globalprivacycontrol.enabled`) intact.
4. **Minimal patch surface:** Prefer adding new files in `overlay/browser/components/breeze/` over patching upstream Firefox files. Any upstream diff in `patches/` MUST be atomic, documented, and minimal so rebasing onto Firefox's 2-week release cycle remains trivial.

---

## 3. Repository Layout & Migration Context

During migration, the repository contains both the **legacy Electron reference implementation** (read-only spec for UX, themes, shortcuts, and feature parity) and the **new Gecko fork tree**:

| Path | Role | Agent Guidance |
|---|---|---|
| `src/shared/themes.ts` | Reference: 5 Breeze palettes (`github`, `ocean-slate`, `tokyo-night`, `nord`, `rose-pine`) | Source of truth for Breeze CSS custom properties |
| `src/shared/shortcuts.ts` | Reference: Breeze Linux keyboard shortcuts | Source of truth for `<keyset>` bindings |
| `src/shared/types.ts` | Reference: Prefs & feature surface (`sleepPace`, `keepAwakeHosts`, `Curtain`, `Dusk`, `Spaces`) | Port semantics; drop Electron-only boilerplate |
| `packaging/ubuntu26/` | Ubuntu 26.04 AppArmor (`abi/4.0`, `userns`) & `.desktop` files | Keep valid under `desktop-file-validate` and ABI 4.0 |
| `surfer.json` & `configs/` | Upstream Firefox `162.0` pin + `mozconfig.artifact` / `mozconfig.release` | Always use `mozconfig.artifact` locally |
| `patches/` | Minimal unified diffs against upstream `mozilla-firefox/firefox` | Atomic, numbered; zero unapproved C++/Rust diffs |
| `overlay/browser/app/profile/breeze-prefs.js` | Anti-Zen efficiency, bloat-stripping, native UX & security defaults | Enforced by Layer 0 & Layer 2 |
| `overlay/browser/branding/breeze/` | Branding `.ftl`/`.dtd`/`.properties`, `configure.sh`, icons | Built from `assets/breeze-icon.svg` |
| `overlay/browser/components/breeze/` | Breeze `.sys.mjs` modules, `JSWindowActor`s, chrome CSS, tests | 90%+ of Breeze code MUST live here |
| `scripts/` | Gecko CLI (`breeze-gecko.mjs`) + 6-layer verification scripts | Fast, deterministic, JSON-output capable |

---

## 4. Local Build, Hardware & Worktree Constraints (Critical!)

1. **ALWAYS use Firefox Artifact Builds locally:**
   - `configs/mozconfig.artifact` enables `ac_add_options --enable-artifact-builds`.
   - Fetch & initial sync: `npm run gecko:fetch && npm run gecko:build` (~2–5 min).
   - Incremental JS/CSS/XHTML/test rebuilds: **`npm run gecko:build:faster` (2–10 seconds!)**.
2. **NEVER trigger an unconfigured full C++/Rust Gecko compile locally** on this 14 GiB RAM host without explicit user approval and bounded concurrency (`mk_add_options MOZ_MAKE_FLAGS="-j4"`, **no local LTO/PGO** — full LTO+PGO release builds belong in **GitHub Actions CI**).
3. **Never isolate Gecko build/test work (`Layer >= 1`) in a git worktree:** `engine/` is multi-GB and gitignored, so worktrees cannot run Gecko builds or Layer 1–5 tests. Run Layer ≥1 sequentially in the main checkout; only Layer-0 static/docs work fits in a worktree.
4. **Never commit `engine/` or `obj-*` build trees** into Breeze's Git repository.

---

## 5. Mandatory Agent Self-Verification

**No task is complete until verified.** Run the fastest applicable layers on every edit, and run the full 6-layer gate before finalizing a feature or PR (commit atomically per global `AGENTS.md` once verified):

### Inner Loop (Every Edit — 2–15 seconds)
1. **Layer 0 — Static & Anti-Zen Audit (< 2s):** `npm run audit:static`
2. **Fast Rebuild (when `engine/` is built — 2–10s):** `npm run gecko:build:faster`
3. **Layer 1 — Unit & XPCOM Tests (2–8s):** `npm run verify:unit:gecko`

### Outer Loop (Feature Complete / Pre-PR — ~60–110 seconds)
4. **Layer 2 — Privileged Chrome UI & Ghost-Window Tests:** `npm run verify:chrome:gecko`
5. **Layer 3 — Black-Box E2E & Visual UI Screenshots:** `npm run test:e2e:gecko` (inspect `build/verify-gecko/*.png`)
6. **Layer 4 — Perf, Memory, Tab-Sleep Savings & Idle CPU Gate:** `npm run verify:perf:gecko`
7. **Layer 5 — Security Isolation & Ubuntu 26.04 Packaging Conformance:** `npm run verify:compliance`
8. **All 6 Layers Together:** `npm run verify:gecko` (writes `build/verify-gecko/summary.json`)

> **WebDriver BiDi Chrome Note (Firefox 162+):** Always launch with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` + `--remote-debugging-port=0 --remote-allow-system-access` and place temp profiles under `build/test-profiles/` so runs work identically against both Snap Firefox and built Breeze binaries.

---

## 6. Coding Conventions for Breeze Gecko Modules

- **Module format:** Use modern Firefox ES modules (`*.sys.mjs`) with lazy imports via `ChromeUtils.defineESModuleGetters(...)`.
- **Startup cost:** Defer non-critical init with `ChromeUtils.idleDispatch(...)`.
- **Pref naming:** Namespace all custom Breeze prefs under `breeze.*`.
- **Styling:** Reuse Firefox's native CSS variables (`--toolbar-bgcolor`, `--lwt-accent-color`, `--sidebar-background-color`) and respect `prefers-reduced-motion`.
- **Logging:** Use `console.createInstance({ prefix: "Breeze", maxLogLevelPref: "breeze.log.level" })`.

---

## 7. Project Agent Skills (`.agents/skills/`)

Read the relevant skill before working in its domain:
- `gecko-firefox-architecture` — `.sys.mjs`, `JSWindowActor`, `gBrowser`, `ContextualIdentityService`, `moz.build`, `jar.mn`, Fluent `.ftl`.
- `breeze-patch-workflow` — `surfer.json`, `scripts/breeze-gecko.mjs`, Git patch queue, artifact builds.
- `webrender-perf-minimalism` — Anti-Zen CSS/compositor rules, `about:memory`, ghost-window debugging, idle CPU budgets.
- `firefox-test-harness` — 6-layer verification scripts, `xpcshell`, `mochitest-browser`, WebDriver BiDi `moz:scope: "chrome"`, screenshots.
- `firefox-chrome-security` — System-principal XSS prevention, `JSWindowActor` validation, runtime sandbox/Fission invariants.
- `linux-packaging-ubuntu` — `.deb`/AppImage packaging, Ubuntu 26.04 AppArmor ABI 4.0, GitHub Actions LTO+PGO builds.
- `frontend-design` — Minimalist typography, spacing, and visual hierarchy (always subordinate to Section 2 Anti-Zen rules).
