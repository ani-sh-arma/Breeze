---
name: breeze-patch-workflow
description: Managing Breeze's Firefox fork overlay, minimal Git patch queue against mozilla-firefox/firefox, Surfer configuration, and fast local Artifact Builds (./mach build faster) on 14-16 GiB RAM Linux machines. Use when fetching upstream Firefox, editing patches, updating surfer.json, or running builds.
---

# Breeze Patch Queue & Artifact Build Workflow

Mozilla moved Firefox's canonical source to GitHub (`mozilla-firefox/firefox`) and shifted to a **2-week major release cycle** (from FF 155+). Breeze survives rapid upstream updates by keeping its patch surface tiny and relying on **Artifact Builds** locally.

## 1. Golden Rule: Overlay First, Patch Last

- **90%+ of Breeze code MUST live in `overlay/`** (`overlay/browser/components/breeze/`, `overlay/browser/branding/breeze/`, `overlay/browser/app/profile/breeze-prefs.js`).
- **`patches/` MUST ONLY contain minimal wiring hooks** (e.g., adding `"breeze"` to `browser/components/moz.build`, importing `breeze-chrome.css`, calling `BreezeInit` on startup).
- Keep each patch atomic and numbered: `patches/0001-wire-breeze-component.patch`, `patches/0002-load-breeze-prefs.patch`.
- **Never commit `engine/` or `obj-*` directories** to Breeze's Git repo.

## 2. Local Hardware Discipline (14 GiB RAM / 8 Cores)

1. **ALWAYS use Artifact Builds locally** (`configs/mozconfig.artifact`):
   ```sh
   ac_add_options --enable-artifact-builds
   ac_add_options --with-branding=browser/branding/breeze
   ac_add_options --with-app-name=breeze
   ```
   - Initial sync: `./mach build` (~2–5 min; downloads precompiled C++/Rust binaries from Mozilla Taskcluster).
   - Incremental JS/CSS/XHTML/test edits: **`./mach build faster` (2–10 seconds!)**.
2. **NEVER run an unconfigured full C++/Rust Gecko compile locally** unless explicitly approved by the user AND capped with `ac_add_options --disable-debug` and `mk_add_options MOZ_MAKE_FLAGS="-j4"`.
3. **Full LTO + PGO release builds belong in GitHub Actions CI** using `configs/mozconfig.release`.
4. **Avoid C++/Rust patches:** Artifact builds reject C++/Rust edits. If a requirement seems to need C++, check prefs, XPCOM, or `JSWindowActor` first.

## 3. Breeze CLI Commands (`scripts/breeze-gecko.mjs`)

- `node scripts/breeze-gecko.mjs status` — Inspect pinned Firefox version, `engine/` state, objdir binary path, and patch dry-run status.
- `node scripts/breeze-gecko.mjs fetch` — Download & extract the pinned Firefox release tarball (or shallow clone) into `engine/`.
- `node scripts/breeze-gecko.mjs apply` — Sync `overlay/` into `engine/`, apply `patches/*.patch` cleanly (`git apply --check`), and link `configs/mozconfig.artifact` to `engine/mozconfig`.
- `node scripts/breeze-gecko.mjs build` — Run full artifact sync (`./mach build`).
- `node scripts/breeze-gecko.mjs build-faster` — Re-sync `overlay/` and run `./mach build faster` (2–10s).
- `node scripts/breeze-gecko.mjs run` — Launch the built Breeze binary with an isolated dev profile under `build/dev-profile`.

## 4. Exporting & Rebasing Patches

When editing an upstream file inside `engine/`:
1. Keep `engine/` initialized as a local git repo at the clean upstream base commit.
2. Generate clean unified diffs: `git -C engine diff -- <file> > patches/000X-description.patch`.
3. Validate zero-fuzz application: `git -C engine apply --check ../patches/000X-description.patch`.
4. Run `npm run audit:static` to verify patch cleanliness and Anti-Zen invariants.
5. On Firefox version bumps (updating `surfer.json` `version.version`), run `fetch` + `apply` and fix only the minimal hook hunks that moved.
