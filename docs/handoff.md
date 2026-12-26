# Breeze — Session Handoff

> **Purpose:** Concise state snapshot so new threads start clean. Update at every phase boundary.

## Current State
- **Branch:** `feat/breeze-core-and-branding` (ahead of `origin`, clean working tree once Wave C is committed).
- **Binary:** Built artifact binary at `engine/obj-breeze-artifact/dist/bin/breeze` (`npm run gecko:run` or `npm run gecko:run:fresh` with Wayland auto-enabled).
- **Pre-Commit Verification Gate:** `.git/hooks/pre-commit` installed (`npm run hooks:install`) + hardened `.agents/hooks.json` enforce Layer 0, `eval:contracts`, and exact SHA-256 governed-tree receipt (`build/verify-gecko/.verified-tree.json`) on every governed commit.

## Recent Completed Work (Waves A, B, C Verification + Live Fixes)
- **Live Bugs Caught & Fixed by New Evals:**
  1. Un-signaled `ue._listView?.addEventListener?.("ViewShowing" / "ViewHiding")` leak in `BreezeSidebarUrlBar.sys.mjs:420-421` (caught by hardened Layer 0 regex).
  2. Light-mode WCAG AA contrast violation on `#breeze-space-header .breeze-space-tab-count` (`4.39:1` → `--breeze-text`, caught by hardened `eval:xray`).
  3. Chrome modal stacking bug (`minimalRepro: ["openSpaceMenu", "openSiteCard"]`, caught & shrunk by `eval:state-fuzz`) — fixed with AbortController-scoped `breeze:overlay-opening` mutual exclusion across `BreezeLayout`, `BreezeSiteCard`, and `BreezeSpaces`.
  4. Compact Zen revealed sidebar losing tab titles & collapsing bottom tools wrapper to `height: 0` due to Firefox 162's async `SidebarController.toggleExpandOnHover(true)` race (caught visually in `dark-compact-revealed-som.png`) — fixed in `BreezeLayout.sys.mjs` via `toggleExpandOnHover(false)` + explicit `[expanded]` sync.
- **11-Suite Autonomous Verification Stack (`npm run eval:agent:deep` — ~85s, 100/100 PASS):**
  - Core commit gate (`npm run eval:agent`, ~24s): `audit:static` (Layer 0), `eval:contracts` (323 API accesses / 158 prefs / 5 CSS files), `eval:xray` (7 states + element floors + SVG contrast), `eval:motion` (60 Hz trajectories, real DOM fullscreen, positive shortcut control, `Ctrl+K` p95 ~8ms, natural SessionStore restart roundtrip).
  - Wave B & C suites: `eval:a11y`, `eval:state-fuzz` (15 pairwise configs = 100% 2-wise coverage + 20-step shrinking fuzzer), `eval:daily-driver` (real MV3 `.xpi`, Curtain picker, 8-cat `about:breeze`, Split View, Dusk `oklch`, LinkPeek, multi-window, Private window, Welcome), `eval:css-health` (`InspectorUtils.getMatchingCSSRules` + CSSOM), `eval:compositor` (0 idle repaints, 84-frame 17.3ms p95 SPA scroll, 5-window soak), `eval:visual` (5 golden baselines in `docs/visual-baselines/` + Set-of-Marks), `eval:mutate` (10/10 mutants killed = 100%).

## Verified Status
- `npm run eval:agent:deep` — **100/100 PASS** across all **11/11** suites (`0` hard fails, `0` ghost windows, `0` idle repaints, `100%` mutation kill score, `5/5` visual baselines matched).
- `npm run verify:gecko -- --strict` — **ALL 7 legacy layers PASS**.

## Next 3 Tasks
1. **Manual Ubuntu Wayland daily-driver test:** Run `npm run gecko:run:fresh` and verify real-world feel (Compact Zen hover reveal with full tab titles, top-hover window bar, `Ctrl+K` / `>` unified modal, OAuth popups, YouTube fullscreen).
2. **Push & Open PR:** Push `feat/breeze-core-and-branding` when ready and open PR to `main` for GitHub Actions LTO+PGO release CI.
3. **Optional CI Integration:** Wire `npm run eval:agent:deep` (excluding headed Wayland check) into `.github/workflows/` on PRs.

## Key Gotchas
- **14 GiB RAM host:** Always use `npm run gecko:build:faster` (2–12s). Never run unconfigured `./mach build` or >1 Gecko instance concurrently.
- **Firefox 162 `InspectorUtils`:** Uses `InspectorUtils.getMatchingCSSRules(el)` (renamed from `getCSSStyleRules`).
- **Compact Zen & Firefox `toggleExpandOnHover`:** Always call `SidebarController.toggleExpandOnHover(false)` before expanding Breeze's floating drawer so Firefox's async `setLauncherCollapsedWidth()` does not collapse tabs or squash bottom tools to `height: 0`.
