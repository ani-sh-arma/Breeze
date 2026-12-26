# AGENTS.md — Breeze Browser (Lean, Performance-First Gecko Fork)

This file defines non-negotiable engineering rules, architecture boundaries, build constraints, and verification workflows for all AI agents working on **Breeze**.

> **Full Roadmap & Testing Blueprint:** See [`docs/GECKO_MIGRATION_PLAN.md`](./docs/GECKO_MIGRATION_PLAN.md).
> **Session Handoff:** See [`docs/handoff.md`](./docs/handoff.md) (update at every phase boundary so new threads start clean).
> **Automated Guards:** Workspace hooks in [`.agents/hooks.json`](./.agents/hooks.json) enforce Section 2 & Section 4 guardrails on `run_command`, `write_file`, and `edit_file` and run `npm run audit:static` automatically after edits.

---

## 1. Mission & Product Identity

**Breeze** is a minimal, fast, privacy-first desktop web browser (Linux / Ubuntu 26.04 LTS primary, cross-platform CI target) built as a **lean, surgical Firefox/Gecko fork** pinned to Firefox `162.0+` (`surfer.json`).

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

## 3. Repository Layout

Breeze is a pure Gecko fork overlay (the legacy Electron prototype has been removed). Key directories:

| Path | Role | Agent Guidance |
|---|---|---|
| `overlay/browser/components/breeze/` | Breeze `.sys.mjs` modules (`BreezeThemes`, `BreezeShortcuts`, `BreezeLayout`, `BreezeSpaces`, `BreezeSidebarUrlBar`, `BreezeCommandBar`, `BreezeTabSleep`, `BreezeBangs`, etc.), `JSWindowActor`s, chrome CSS, `about:breeze`, and tests | 90%+ of Breeze code MUST live here |
| `overlay/browser/app/profile/breeze-prefs.js` | Anti-Zen efficiency, bloat-stripping, native UX & security defaults | Enforced by Layer 0, `eval:contracts` & Layer 2 |
| `overlay/browser/branding/breeze/` | Branding `.ftl`/`.dtd`/`.properties`, `configure.sh`, icons | Built from `assets/breeze-icon.svg` |
| `patches/` | Minimal unified diffs against upstream `mozilla-firefox/firefox` | Atomic, numbered; zero unapproved C++/Rust diffs |
| `surfer.json` & `configs/` | Upstream Firefox `162.0` pin + `mozconfig.artifact` / `mozconfig.release` | Always use `mozconfig.artifact` locally |
| `packaging/ubuntu26/` | Ubuntu 26.04 AppArmor (`abi/4.0`, `userns`) & `.desktop` files | Keep valid under `desktop-file-validate` and ABI 4.0 |
| `scripts/` | Gecko CLI (`breeze-gecko.mjs`), 6-layer verification scripts (`verify-*.mjs`), Next-Gen Agent Eval Suite (`eval-*.mjs`), and Antigravity hooks (`hook-*.mjs`) | Fast, deterministic, JSON-output capable |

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

**No task is complete until verified.** Run the fastest applicable layers on every edit, run the Next-Gen Agent Eval Suite (`npm run eval:agent`) before committing any UI, chrome, pref, or logic change, and run the full 6-layer + UI gate before finalizing a feature or PR (commit atomically per global `AGENTS.md` once verified):

### Inner Loop (Every Edit — 2–15 seconds)
1. **Layer 0 — Static & Anti-Zen Audit (< 2s):** `npm run audit:static` (also auto-triggered by PostToolUse hook)
2. **Upstream FF 162 Contract Guard (< 1s):** `npm run eval:contracts` — cross-checks every upstream Firefox API call (`SessionStore.*`, `gBrowser.*`, `SidebarController.*`, `BrowserCommands.*`, `gURLBar.*`, `ProvidersManager.*`, `ConfirmationHint.*`, `ContextualIdentityService.*`, `gUnifiedExtensions.*`), every non-`breeze.*` pref key in `breeze-prefs.js`, and every CSS custom property token against `engine/`. Catches dead/renamed upstream APIs and prefs immediately.
3. **Fast Rebuild (when `engine/` is built — 2–10s):** `npm run gecko:build:faster`
4. **Layer 1 — Unit & XPCOM Tests (2–8s):** `npm run verify:unit:gecko`

### Agent Autonomous Evaluation Loop (Every UI, Chrome, Interaction, or Pref Change — 10–30 seconds)
5. **Fresh-Eyes Cold-Boot & Chrome DOM X-Ray (`npm run eval:xray`, ~9s):**
   - Boots Breeze on a **100% untouched fresh profile** (zero mock overrides) and asserts `0` startup/runtime console errors, exact first-run tab count (no duplicate Welcome tabs), and zero Mozilla bloat in `#urlbar` or `<sidebar-main>`.
   - Runs a multi-state **Chrome DOM X-Ray** (`dark`/`light`, `docked`/`compact-zen`/`top-strip`, `left`/`right`, overflow) checking pairwise bounding-box collisions (`IoM > 1px`), true alpha-composited WCAG contrast on painted chrome text/icons, `elementFromPoint` hit-testing (button clickability + unobstructed web scrollbars), and `0` ghost windows.
6. **60 Hz Human Motion, Isolation & Cold-Boot Restart Roundtrip (`npm run eval:motion`, ~16s):**
   - Drives real WebDriver BiDi 60 Hz continuous pointer trajectories (floating sidebar must collapse while mouse keeps moving outside; edge brush `< 35ms` must not false-trigger; top-hover window bar reveals/retracts cleanly).
   - Verifies HTML5 fullscreen edge-suppression, OAuth popup isolation, content-editor keyboard shortcut isolation, and unified floating URL/Command modal (`Ctrl+L`, `>`, `!bang`) latency budgets.
   - Executes a real **two-process cold-boot SessionStore restart roundtrip** (Spaces, container tabs, pinned home URLs, and prefs survive graceful quit + relaunch).
7. **Unified Agent Readiness Scorecard & Hard Commit Gate (`npm run eval:agent`, ~24s):**
   - Orchestrates Layer 0 + `eval:contracts` + `eval:xray` + `eval:motion` sequentially. Supports `--scope=fast` (~10s), `--scope=motion` (~14s), `--scope=full` (~24s), `--scope=fuzz`, `--scope=daily`, `--scope=visual`, and **`--scope=deep` (`npm run eval:agent:deep`, all 11 suites, ~85s)**.
   - Writes `build/verify-gecko/agent-scorecard.json`, appends trend history to `build/verify-gecko/eval-history.jsonl`, and writes a **content-hashed verification receipt** (`build/verify-gecko/.verified-tree.json`) enforced by `scripts/hook-pretool-breeze.mjs` and `.git/hooks/pre-commit` (`npm run hooks:install`, `npm run eval:impact`).
   - **Commit Gate:** Require **`100/100 PASS` (`0` hard fails)** before committing any chrome UI, interaction, pref, or Gecko module change.
8. **Extended Deep-Verification Suites (Waves B & C — run individually or via `npm run eval:agent:deep`):**
   - **Combinatorial Pairwise & Shrinking State-Machine Fuzzer (`npm run eval:state-fuzz`, ~8s):** Sweeps 100% 2-wise coverage across 5 themes × 2 looks × 3 layouts × 2 sides × 3 widths × roomyTabs × 1.0/1.25x DPI + narrow `900×640`, then runs a 20-step seeded modal/layout action fuzzer with automatic delta-debugging shrinking.
   - **Daily-Driver Real-Feature & `.xpi` Suite (`npm run eval:daily-driver`, ~16s):** Live unsigned MV3 WebExtension mirror/unified panel, `BreezeCurtainChild` live element picker + reload persistence, interactive 8-category `about:breeze` crawler, sidebar bookmark/zoom/copy/SiteCard/SplitView, `BreezeDusk` (`oklch` light + dark skip), `BreezeLinkPeek` (`Shift+Click`), multi-window Spaces isolation, Private Browsing window, and `about:breeze-welcome` wizard.
   - **A11y, Focus Trap, Keyset & Reduced-Motion (`npm run eval:a11y`, ~6s):** Live ARIA name/state audit, `Tab`/`Shift+Tab` modal focus traps + `Escape` focus restoration, `#mainKeyset` vs `BreezeShortcuts` collision matrix, and `0s` reduced-motion transition proof.
   - **Live CSSOM & `InspectorUtils` Cascade Health (`npm run eval:css-health`, ~5s):** Computed Anti-Zen audit across 3 modes, orphan `#breeze-*` CSS ID check, `InspectorUtils.getMatchingCSSRules` cascade-winner proof, and `about:*` stylesheet health.
   - **Compositor Zero-Idle-Repaint, Scroll Pacing & Soak (`npm run eval:compositor`, ~16s):** Proves `0` idle chrome `MozAfterPaint` events & `0` idle refresh-driver ticks, measures 1,500-row SPA scroll + mid-scroll Compact Zen reveal frame pacing, verifies layout/theme metamorphic invariance, and runs a 5-window open/close `0` ghost-window soak.
   - **Visual Baseline SSIM, Layout Diff & Set-of-Marks Capture (`npm run eval:visual`, ~7s; `npm run eval:visual:update`):** Pure-Node 8×8 block-SSIM pixel diffing + structural rect drift against `docs/visual-baselines/` plus numbered Set-of-Marks PNGs + `vlm-critic-manifest.json`.
   - **Chrome Mutation Testing (`npm run eval:mutate`, ~3.6s):** Safely injects & restores 10 targeted Anti-Zen/XSS/leak/FF162-contract/hook mutants asserting a `100%` kill score.
9. **Mandatory Visual Screenshot Inspection (UI/CSS/Theme/Page Edits):**
   - Whenever changing chrome CSS, layout, themes, floating URL bar, or `about:*` pages, run `npm run eval:visual` (or `npm run verify:ui:gecko`) and **visually inspect the freshly rendered PNGs in `build/verify-gecko/visual-som/` or `build/verify-gecko/` using `read_file`** to verify spacing, alignment, contrast, and absence of competing/duplicate controls before committing.

### Outer Loop (Feature Complete / Pre-PR — ~60–110 seconds)
9. **Layer 2 — Privileged Chrome UI & Ghost-Window Tests:** `npm run verify:chrome:gecko`
10. **Layer 3 — Black-Box E2E & Visual UI Screenshots:** `npm run test:e2e:gecko` (inspect `build/verify-gecko/*.png`)
11. **UI/UX Gate:** `npm run verify:ui:gecko`
12. **Layer 4 — Perf, Memory, Tab-Sleep Savings & Idle CPU Gate:** `npm run verify:perf:gecko`
13. **Layer 5 — Security Isolation & Ubuntu 26.04 Packaging Conformance:** `npm run verify:compliance`
14. **All Legacy Layers Together:** `npm run verify:gecko -- --strict` (writes `build/verify-gecko/summary.json`)

> **WebDriver BiDi Chrome Note (Firefox 162+):** Always launch with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` + `--remote-debugging-port=0 --remote-allow-system-access` and place temp profiles under `build/test-profiles/` so runs work identically against both Snap Firefox and built Breeze binaries. Never run two Gecko eval/verification scripts concurrently on this 14 GiB RAM host.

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
