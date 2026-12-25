# Breeze — Session Handoff

> **Purpose:** Concise state snapshot so new threads start clean without re-reading the 3,100+ item migration thread. Update this file at the end of every phase or major fix.

## Current State
- **Branch:** `feat/breeze-core-and-branding` at `d5b710c` (synced with `origin`, clean tree).
- **Binary:** Built artifact binary at `engine/obj-breeze-artifact/dist/bin/breeze` (`npm run gecko:run`).
- **Scope Completed:** Phases 1–10 Gecko migration (Firefox `162.0+` pin via `surfer.json`): native vertical tabs, Compact Zen zero-strip hover, sidebar URL bar + integrated nav/menu/downloads/pin controls, unified `about:breeze` settings hub, `about:newtab` search handoff, top-50 `!bangs`, Tab Sleep, Spaces, Curtain, Dusk, and Ubuntu 26.04 packaging.

## Verified Status
- `npm run verify:gecko -- --strict` — **ALL 7 layers passing** (`build/verify-gecko/summary.json`):
  - Layer 0 (`audit:static`): PASS (0 issues)
  - Layer 1 (`verify:unit:gecko`): PASS (19/19 `xpcshell`)
  - Layer 2 (`verify:chrome:gecko`): PASS (7/7 `mochitest` + Shadow DOM Anti-Zen)
  - Layer 3 (`test:e2e:gecko`): PASS
  - UI Gate (`verify:ui:gecko`): PASS (11/11 checks, 10/10 verified PNGs)
  - Layer 4 (`verify:perf:gecko`): PASS (0 ghost windows)
  - Layer 5 (`verify:compliance`): PASS

## Open Items & Next 3 Tasks
1. **Manual daily-driver smoke test** (`npm run gecko:run`): validate `about:breeze`, `about:newtab` search typing, single-shell floating URL bar, and sidebar Menu/Downloads/Pin controls on Ubuntu Wayland.
2. **Merge readiness / PR prep:** decide when to open/merge `feat/breeze-core-and-branding` into `main` and trigger full LTO+PGO release CI build.
3. **Follow-up polish:** capture any visual/UX edge cases spotted during live browsing in small scoped threads (1 issue/feature per thread).

## Key Gotchas & Guardrails
- **14 GiB RAM host:** ALWAYS use artifact builds (`npm run gecko:build:faster` for 2–10s JS/CSS/XHTML rebuilds). NEVER run an unconfigured full `./mach build` locally.
- **Anti-Zen hard bans (enforced by `.agents/hooks.json` & `audit:static`):** zero `backdrop-filter`, zero OS transparency, zero infinite decorative animations, zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`eval(` in `overlay/`.
- **Never stage `engine/` or `obj-*`.**
- Full blueprint: [`docs/GECKO_MIGRATION_PLAN.md`](./GECKO_MIGRATION_PLAN.md) | Rules: [`AGENTS.md`](../AGENTS.md).
