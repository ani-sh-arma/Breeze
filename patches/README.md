# Breeze Minimal Upstream Patch Queue

All Breeze features belong in `overlay/browser/components/breeze/` whenever possible.
This directory holds **only minimal wiring diffs** against upstream `mozilla-firefox/firefox` (pinned in `surfer.json`).

## Active Patches
- `0001-wire-breeze-component.patch`: Adds `"breeze"` to `DIRS` in `browser/components/moz.build`.
- `0002-load-breeze-prefs.patch`: Includes `breeze-prefs.js` at the end of `browser/app/profile/firefox.js` so Breeze defaults override upstream prefs.
- `0003-init-breeze-chrome.patch`: Loads `chrome://breeze/content/breeze-chrome.css` in `browser.xhtml` and invokes `BreezeInit.initBreezeWindow(window)` in `browser-init.js`.

## Conventions
- Name patches sequentially: `0001-wire-breeze-component.patch`, `0002-load-breeze-prefs.patch`, etc.
- Keep each patch small, focused on a single hook, and free of unrelated formatting noise.
- Never include C++ or Rust edits here unless explicitly approved (they break local `--enable-artifact-builds`).
- Validate every patch with `git -C engine apply --check ../patches/<file>.patch` and `npm run audit:static`.
