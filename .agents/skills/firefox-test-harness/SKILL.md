---
name: firefox-test-harness
description: Autonomous testing and verification harnesses for Breeze Gecko: Layer 0 static audit, xpcshell unit tests, mochitest-browser privileged UI tests, WebDriver BiDi chrome scope (moz:scope="chrome" with MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1), visual screenshot verification, and performance/ghost-window gates. Use whenever writing tests or verifying Breeze changes.
---

# Firefox & Breeze 6-Layer Testing Harness

Breeze agents verify every change across a **6-layer autonomous pyramid**. Always run the fastest layer first (`npm run audit:static`), and run `npm run verify:gecko` before closing a milestone.

## 1. Quick Command Reference

| Layer | Command | Speed | Purpose |
|---|---|---|---|
| **0 (Static/Anti-Zen)** | `npm run audit:static` | < 2s | CSS GPU rules, JS leak/XSS checks, `breeze-prefs.js` invariants, patch cleanliness |
| **1 (Unit/XPCOM)** | `npm run verify:unit:gecko` | 2–8s | Pure-logic tests + `./mach xpcshell-test` (when `engine/` built) |
| **2 (Chrome UI)** | `npm run verify:chrome:gecko` | 10–30s | Live Gecko chrome assertions via BiDi `moz:scope: "chrome"` + `./mach mochitest --headless` |
| **3 (E2E & Visual)** | `npm run test:e2e:gecko` | 15–45s | Local HTTP fixtures (GPC, CORS, Containers, discard/reload) + chrome screenshots (`build/verify-gecko/*.png`) |
| **4 (Perf & Memory)** | `npm run verify:perf:gecko` | 25–50s | Stock vs. Breeze PSS/RSS, sleep savings (≥ 35%), idle CPU (< 1.0%), ghost windows (== 0) |
| **5 (Compliance/Sec)** | `npm run verify:compliance` | 10–25s | Content-to-chrome isolation, sandbox/Fission/HTTPS-Only, AppArmor ABI 4.0 & `.desktop` |
| **All Layers (0–5)** | `npm run verify:gecko` | ~60–110s | Runs Layers 0–5 and writes `build/verify-gecko/summary.json` |

## 2. WebDriver BiDi Chrome Scope (Firefox ≥ 148 / 162+)

Breeze uses Node 24's built-in `WebSocket` (`scripts/lib/gecko-bidi.mjs`) to drive Gecko with zero external dependencies:

1. **Mandatory environment variable:** On Firefox 162+, system/chrome access requires BOTH:
   - Env var: **`MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`**
   - CLI flags: `--headless --no-remote -profile <dir> --remote-debugging-port=0 --remote-allow-system-access`
2. **Snap-safe profile path:** On Ubuntu 26.04, system `/usr/bin/firefox` is Snap-confined and cannot access `/tmp`. Always place test profiles under `build/test-profiles/<run-id>/` (inside `$HOME` and gitignored) so tests work seamlessly against BOTH system Firefox (baseline) and built Breeze binaries!
3. **Getting Chrome Context & Screenshots:**
   ```js
   // 1. session.new
   // 2. browsingContext.getTree({ "moz:scope": "chrome" }) -> contexts[0].context
   // 3. script.evaluate({ target: { context: chromeCtx }, expression: "...", awaitPromise: true })
   // 4. browsingContext.captureScreenshot({ context: chromeCtx }) -> base64 PNG
   ```
4. **Always clean up processes:** Kill the Firefox child process and delete the temp profile on `finally` / `SIGINT` / `SIGTERM`. Never leak zombie browser processes on a 14 GiB host.

## 3. Writing Native Gecko Tests (`overlay/browser/components/breeze/test/`)

- **XPCShell (`test/unit/test_*.js` + `xpcshell.toml`):**
  - Use `add_task(async function test_...() { ... })` and `Assert.equal` / `Assert.strictEqual`.
  - Run with `./mach xpcshell-test --sequential browser/components/breeze/test/unit/`.
- **Browser-Chrome Mochitest (`test/browser/browser_*.js` + `browser.toml`):**
  - Use `BrowserTestUtils.withNewTab(...)`, `EventUtils.synthesizeKey(...)`, and `registerCleanupFunction(...)`.
  - Run with `./mach mochitest --headless browser/components/breeze/test/browser/`.
  - Run new tests once with `--verify` to detect timing flakiness before finishing.

## 4. Visual Inspection Discipline

After Layer 3 captures `build/verify-gecko/*.png`, inspect the rendered chrome screenshots (check sidebar alignment, URL bar spacing, text contrast, zero overlapping badges or clipped controls) before declaring UI changes complete.
