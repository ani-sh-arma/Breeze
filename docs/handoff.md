# Breeze — Session Handoff

> **Purpose:** Concise state snapshot so new threads start clean. Update at every phase boundary.

## Current State
- **Branch:** `feat/breeze-core-and-branding` (synced with `origin`, clean tree).
- **Binary:** Built artifact binary at `engine/obj-breeze-artifact/dist/bin/breeze` (`npm run gecko:run` or `npm run gecko:run:fresh` with Wayland auto-enabled).
- **Legacy Electron:** Fully removed (`src/`, `tests/`, `tsconfig*.json`, Electron scripts/devDeps deleted — pure Gecko repo).

## Recent Completed Work
- **Live Daily-Driver Fixes:** Fixed continuous-motion floating sidebar hide timer (`BreezeLayout.sys.mjs`), synchronous zero-shift `USER_SHEET` hiding `about:newtab` search box behind floating `#urlbar`, duplicate first-run Welcome tab + `ContentSearchParent` startup `InvalidStateError` race (`BreezeOnboarding.sys.mjs`), Zen top-edge hover window bar (`#breeze-top-window-bar`), single-row sidebar header, centered bottom tools footer, and unified `#urlbar` `BreezeUnifiedCommands` provider (`ProvidersManager.getInstanceForSap("urlbar")` + native `>` Actions search-mode integration).
- **Next-Gen Agent Evaluation Suite (`npm run eval:agent` — 26s, 100/100 PASS):**
  - `npm run eval:contracts` (`scripts/eval-ff-contracts.mjs`): AST/static guard verifying every upstream FF 162 API call, pref key, and CSS custom property against `engine/`.
  - `npm run eval:xray` (`scripts/eval-dom-xray.mjs`): Fresh-eyes untouched profile cold-boot (0 console errors, 0 duplicate Welcome tabs, 0 leaked bloat) + 5-state Chrome DOM X-Ray (0 bounding-box collisions, 0 rendered WCAG contrast violations, 0 occluded/scrollbar-blocking hit-tests, 0 ghost windows).
  - `npm run eval:motion` (`scripts/eval-human-motion-and-roundtrip.mjs`): 60 Hz continuous-motion sidebar exit + hover-intent jitter, fullscreen guard, web-editor keyboard isolation, real OAuth popup isolation, unified modal (`> `) + `about:newtab` hide + latency p50/p95 (`6.95ms`/`8.62ms`), and real cold-boot process-restart SessionStore roundtrip.

## Verified Status
- `npm run eval:agent` — **100/100 PASS** (`build/verify-gecko/agent-scorecard.json`, `eval-history.jsonl`, 26s, 0 hard fails).
- `npm run verify:gecko -- --strict` — **ALL 7 layers PASS** (0 static issues, 19/19 `xpcshell`, 7/7 `mochitest`, 11/11 UI checks, 0 ghost windows; beats stock Firefox on startup, idle PSS, idle CPU & Tab Sleep).

## Next 3 Tasks
1. **Manual Ubuntu Wayland daily-driver test:** Run `npm run gecko:run:fresh` and test `Ctrl+K` / `>` unified modal, continuous-motion floating sidebar, Zen top-edge hover window bar, and real browsing (YouTube fullscreen, OAuth popups, extensions).
2. **Optional Eval Wave 3:** Add golden-baseline pixel-diff + VLM Visual Critic & 20-tab scroll frame-pacing benchmark if desired.
3. **Merge & CI Release Build:** Open PR from `feat/breeze-core-and-branding` → `main` once daily-driver feel is signed off.

## Key Gotchas
- **14 GiB RAM host:** Always use `npm run gecko:build:faster` (2–12s). Never run unconfigured `./mach build` locally, and never run >1 Gecko instance concurrently.
- **Anti-Zen hard bans (`.agents/hooks.json`):** Zero `backdrop-filter`, zero OS transparency, zero infinite decorative animations, zero `innerHTML`/`eval(` in `overlay/`.
- **Firefox 162 UrlbarProvider:** Must import `ProvidersManager` (`getInstanceForSap("urlbar")`) and activate on `queryContext.searchMode?.source === UrlbarShared.RESULT_SOURCE.ACTIONS` for `>` mode.
