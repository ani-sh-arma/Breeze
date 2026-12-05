# Breeze for Linux (Ubuntu 26.04 LTS)

**Breeze** is a minimal, fast, modern Chromium-based Linux browser built on Electron's `BrowserWindow` + `WebContentsView` multi-pane architecture, designed for **Ubuntu 26.04 LTS** (Wayland + X11).

## Architecture

| Component | Implementation | Notes |
|---|---|---|
| Window & Chrome | `BrowserWindow` + `WebContentsView` (`src/renderer/`) | Frameless card-edge UI, Wayland/X11 Ozone auto-detection |
| Tab Lifecycle & History | `WebContentsView` + `TabNavigationStack` (`src/main/browser-window.ts`, `src/main/nav-stack.ts`) | Lazy restore, 30m idle sleep, multi-step per-tab navigation stack |
| Spaces & Profiles | Chromium `session.fromPartition()` (`src/main/store.ts`) | Separate persistent partitions per Space/Profile, ephemeral for Private tabs |
| Shield | `session.webRequest.onBeforeRequest` + cosmetic CSS (`src/main/shield.ts`) | Blocks third-party trackers before network + YouTube ad scrubber |
| Extensions | Chromium native `session.extensions` + CRX3 verifier (`src/main/extensions.ts`) | Chrome Web Store CRX3 download & SHA-256 ID verification + unpacked loading |
| Curtain | Interactive DOM picker + per-host CSS injection (`src/main/curtain.ts`) | `Ctrl+Shift+H` to pick & hide, `Ctrl+Shift+U` to unveil |
| Reader & Dusk | Prose extractor + per-site darkening (`src/main/reader.ts`, `src/main/dusk.ts`) | `Alt+R` / `Ctrl+Shift+D` |
| Vault & Passkeys | Electron `safeStorage` (`libsecret` / GNOME Keyring) (`src/main/vault.ts`, `src/main/passkeys.ts`) | Encrypted passwords, W3C WebAuthn Passkeys (ES256/EdDSA/RS256) + hardware FIDO2 fallback, `breeze://passwords` |
| Bench | Unix socket `bench.sock` + `./bench` (`src/main/bench.ts`) | Isolated `BREEZE_PROBE` test worlds |
| Packaging | Ubuntu `.deb` + AppArmor profile (`scripts/build-deb.mjs`) | Installs `/etc/apparmor.d/breeze-browser` and hicolor Breeze icons |

## Ubuntu 26.04 LTS Specifics

1. **AppArmor Unprivileged User Namespaces (`kernel.apparmor_restrict_unprivileged_userns = 1`)**:
   - Running from the repo in dev mode uses `--no-sandbox` (`npm run start:dev`).
   - Building & installing the `.deb` (`npm run pack:deb` -> `sudo dpkg -i build/breeze-browser_1.0.0_amd64.deb`) installs `/etc/apparmor.d/breeze-browser` and reloads `apparmor_parser` automatically so full Chromium sandboxing works out of the box.
2. **Wayland & X11**:
   - Configured with `--enable-features=UseOzonePlatform --ozone-platform-hint=auto`.
3. **Storage Locations (XDG)**:
   - User data: `~/.local/share/breeze-browser/` (`prefs.json`, `session.json`, `spaces.json`, `bookmarks.json`, `history.json`, `curtain.json`, `vault.json`, `passkeys.json`, `extensions/`).
   - Isolated test worlds (`BREEZE_PROBE=<name>`): `~/.local/share/breeze-browser-<name>/`.

## Keyboard Shortcuts (Linux)

- `Ctrl+L` / `Ctrl+T`: Address bar / New tab
- `Ctrl+W` / `Ctrl+Shift+T`: Close tab / Reopen closed tab
- `Alt+Left` / `Alt+Right`: Back / Forward
- `Ctrl+1`–`Ctrl+9`: Jump to tab (`Alt+1`–`Alt+9`: Switch Space; customizable in Settings)
- `Alt+A` / `Alt+S` (`Ctrl+Alt+Left` / `Ctrl+Alt+Right`): Cycle Spaces (works with sidebar open or closed)
- `Ctrl+Tab`: Switch tabs
- `Ctrl+Alt+S` / `Ctrl+B` / `Ctrl+Shift+E`: Switch Sidebar vs Top Strip / Fold Sidebar / Floating Sidebar
- `Ctrl+Alt+N`: Split Current Page
- `Alt+R`: Reading Mode · `Ctrl+Shift+H`: Hide Elements · `Ctrl+Shift+U`: Hidden on this site
- `Ctrl+Shift+P`: Float Video (PiP) · `Ctrl+Shift+D`: Darken Page (Dusk)
- `Ctrl+F`: Find on Page · `F12` / `Ctrl+Shift+I`: DevTools
- `Ctrl+,`: Settings · `Ctrl+H`: History · `Ctrl+J`: Downloads · `Ctrl+Shift+O`: Bookmarks · `Ctrl+Alt+L`: Passwords & Passkeys

## Running, Testing & Packaging

```bash
npm install
npm test          # TypeScript compile + unit tests
npm run start:dev # Run unpacked on Ubuntu 26 LTS (--no-sandbox)
npm run pack:deb  # Build build/breeze-browser_1.0.0_amd64.deb
```
