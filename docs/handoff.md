# Breeze — Session Handoff

> **Purpose:** Concise state snapshot so new threads start clean. Update at every phase boundary.

## Current State
- **Branch:** `feat/breeze-core-and-branding` (synced with `origin`, clean tree).
- **Binary:** Built artifact binary at `engine/obj-breeze-artifact/dist/bin/breeze` (`npm run gecko:run` or `npm run gecko:run:fresh` with Wayland auto-enabled).
- **Legacy Electron:** Fully removed (`src/`, `tests/`, `tsconfig*.json`, Electron scripts/devDeps deleted — pure Gecko repo now).

## Major Overhaul Completed (Audit Phases A–F)
- **FF 162 APIs & Guards:** Fixed `BreezeSpaces` SessionStore persistence (`*Custom*Value`), FF 162 popup state checks (`panelopen` / WebIDL `.state`), `popup-window` & `inFullscreen`/`inDOMFullscreen` guards, 4px hover-intent edge sensor (60ms), `ConfirmationHint` toast fallback, and `BreezeUpdater` version check (`breeze.app.version`).
- **Zen Sidebar & Controls:** Added Zen-style Extensions button + live pinned WebExtensions strip, Bookmark Star, Reader Mode, Zoom pill, Stop/Reload/Hard-Reload (`Shift+Click`), Back/Forward history menu, download attention dot, draggable URL pill with `host:port` + path hint + HTTP warning, GTK CSD placement, and visible `#notification-popup-box` permission anchor.
- **Unified Floating Modal:** Registered native FF 162 `UrlbarProvider` (`BreezeUnifiedCommands`) in `BreezeCommandBar.sys.mjs` so URLs, search, `!bangs`, Spaces, open tabs, Archived Tabs, and Breeze actions share ONE floating `#urlbar` modal (`Ctrl+L` or `Ctrl+K` → `> ` mode).
- **UI/UX, Contrast & Shortcuts:** Fixed invisible Light-mode inactive tabs, WCAG contrast across all 5 palettes (`--breeze-accent-ink`), tab typography & leading-edge container stripes, `about:preferences` link in `about:breeze`, non-destructive pref updates, Dusk uniform height, Curtain zap HUD, conflict-free shortcuts (`Accel+Alt+1..9`, `Alt+Shift+C/D/H/U/M`), and TabSleep/Archive PB & container fixes.
- **True Bloat Stripping:** Disabled URL bar default shortcuts/Contile/Firefox Suggest labels, ML chat menus/shortcuts, residual telemetry pings, FxA Sync, Nimbus rollouts, and `sidebar.main.tools` `aichat`/`syncedtabs`.

## Verified Status
- `npm run verify:gecko -- --strict` — **ALL 7 layers PASS** (`build/verify-gecko/summary.json`, 0 issues, 0 ghost windows):
  - Layer 0 (`audit:static`): PASS | Layer 1 (`verify:unit:gecko`): PASS (19/19 `xpcshell`)
  - Layer 2 (`verify:chrome:gecko`): PASS | Layer 3 (`test:e2e:gecko`): PASS
  - UI Gate (`verify:ui:gecko`): PASS (11/11 checks, 10/10 verified PNGs)
  - Layer 4 (`verify:perf:gecko`): PASS — **beats stock Firefox** on startup (951ms vs 3482ms), idle PSS (424.9 MB vs 554.8 MB), idle CPU (3.25% vs 3.75% single-core), and Tab Sleep (-47.2%, 0 ghost windows)
  - Layer 5 (`verify:compliance`): PASS

## Next 3 Tasks
1. **Manual Ubuntu Wayland daily-driver test:** Run `npm run gecko:run:fresh` and test real browsing (YouTube fullscreen, OAuth popup login, uBlock Origin + password manager extension, `Ctrl+K` `> ` unified modal, multi-Space restart).
2. **Merge & CI Release Build:** Open PR from `feat/breeze-core-and-branding` → `main` once live browsing feels great.
3. **Real-world polish:** Track any remaining edge cases spotted during daily driving in focused single-issue threads.

## Key Gotchas
- **14 GiB RAM host:** Always use `npm run gecko:build:faster` (2–10s). Never run unconfigured `./mach build` locally.
- **Anti-Zen hard bans (enforced by `.agents/hooks.json`):** Zero `backdrop-filter`, zero OS transparency, zero infinite decorative animations, zero `innerHTML`/`eval(` in `overlay/`.
- **Never call `SidebarController.updateUIState({ launcherExpanded: true })` during `expand-on-hover` reveal** — it resets `<sidebar-main>` back to icon-only strip.
