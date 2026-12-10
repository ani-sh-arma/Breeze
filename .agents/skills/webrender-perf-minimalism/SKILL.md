---
name: webrender-perf-minimalism
description: Anti-Zen performance, WebRender GPU/compositor discipline, memory/cache tuning, ghost-window leak prevention, and idle CPU budgets for Breeze Gecko chrome and prefs. Use whenever writing Breeze CSS, animations, prefs, or investigating RAM/CPU/GPU usage.
---

# WebRender Performance & Anti-Zen Minimalism (Breeze)

Zen Browser's heaviness stems largely from WebRender-hostile chrome CSS, looping SVG animations, RAM-hoarding cache prefs, and chrome JS memory leaks. Breeze enforces strict, automated guardrails against all of them.

## 1. WebRender Chrome CSS Rules (Enforced by `scripts/audit-anti-zen.mjs`)

1. **ZERO `backdrop-filter` / `-webkit-backdrop-filter`:** WebRender computes full-precision blurs over live scrolling/video surfaces every frame, spiking integrated GPUs. Use Breeze's clean solid/subtle surfaces (`src/shared/themes.ts`).
2. **ZERO OS window translucency / Mica / Acrylic** over live web content.
3. **ZERO continuous 60 fps chrome animations:**
   - Never ship `animation-iteration-count: infinite` on visible chrome elements (URL bar icons, media controls, sidebar badges).
   - Only active loading throbbers explicitly gated by `[busy]` / `[progress]` may animate, and MUST stop (`animation: none`) immediately when idle/paused.
4. **Compositor-only transitions (`< 150ms`):**
   - Animate ONLY `transform` and `opacity`.
   - NEVER transition `width`, `height`, `margin`, `padding`, `top`, `left`, `box-shadow`, or `filter` on chrome surfaces.
   - Always honor `@media (prefers-reduced-motion: reduce)` and `:root[breeze-reduce-animations="true"]` by setting `transition: none !important; animation: none !important;`.
5. **No rounded viewport clip-masks:** Never apply `border-radius` or `clip-path` directly to `#tabbrowser-tabpanels` or `<browser>` unless verified on Ubuntu Wayland with `gfx.webrender.debug.profiler` to add zero extra render passes.
6. **Reuse Firefox CSS tokens:** Map Breeze themes onto `--toolbar-bgcolor`, `--lwt-accent-color`, `--sidebar-background-color`, `--toolbar-field-background-color`, `--tabpanel-background-color`.

## 2. Efficiency-First Prefs (Opposite of Betterfox/Zen RAM Hoarding)

Always maintain these invariants in `overlay/browser/app/profile/breeze-prefs.js`:
- `browser.cache.disk.enable = true` (NEVER disable disk cache!).
- `media.memory_cache_max_size = 65536` (cap ≤ 64 MB).
- `browser.cache.memory.capacity = 65536` (bounded memory cache).
- `dom.ipc.processPrelaunch.fission.number = 1` (not 3).
- `dom.ipc.processCount.webIsolated = 2` (not 4).
- `browser.sessionhistory.max_total_viewers = 4` (bounded bfcache).
- Strip bloat: `browser.ml.enable = false`, `browser.ml.chat.enabled = false`, `browser.tabs.groups.smart.enabled = false`, `toolkit.telemetry.enabled = false`, `extensions.pocket.enabled = false`.
- Linux HW decode ON: `media.ffmpeg.vaapi.enabled = true`, `widget.dmabuf.force-enabled = true` (where supported), Vulkan Video enabled by default in FF ≥ 153.

## 3. Chrome JS Leak & CPU Hygiene

- Every `addEventListener` MUST use `{ signal: this._abortController.signal }` aborted on window `unload`.
- Never store `ChromeWindow`, `<tab>`, or `<browser>` in module-global Maps/Arrays; use `WeakMap`.
- Never use `setInterval` faster than `5000ms` in chrome JS. Use one shared 60s `nsITimer` for `BreezeTabSleep`.

## 4. Quantitative Performance Budgets (Layer 4 Gate)

Verify with `npm run verify:perf:gecko`:
- **Ghost Windows:** Strictly **`0`** after opening/closing windows + `Cu.forceGC(); Cu.forceCC()`.
- **Idle CPU:** Strictly **`< 1.0%`** combined across main + GPU + content processes over a 5–10s idle sample (immediately catches hidden repaint/animation loops).
- **1-Tab Idle PSS:** `≤ Stock Firefox + 25 MB`.
- **Tab Sleep Savings:** Discarding inactive background tabs via `gBrowser.discardBrowser(tab)` MUST reduce total process-tree PSS by **`≥ 35%`**.
- **Startup (`firstPaint2`):** Within `+10%` of stock Firefox baseline.
