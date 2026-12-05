# Search for Linux (Ubuntu 26.04 LTS)

A Chromium-based Linux port of [Search](https://github.com/driceroland/Search), designed specifically for **Ubuntu 26.04 LTS** (Wayland + X11) using Electron's `BaseWindow` + `WebContentsView` multi-pane Chromium architecture.

## Why Chromium (via Electron) instead of WebKit

On macOS, Search relies on Apple-proprietary APIs: `AppKit`, `SwiftUI`, `WKWebView`, `WKContentRuleList`, `WKWebExtension` (macOS 15.4+), `Security.framework` Keychain, and `LocalAuthentication`. On Linux, WebKitGTK does not ship `WKWebExtension` (Chrome MV3 extensions) or macOS-parity PiP/WebAuthn/DevTools.

This port replaces the WebKit/AppKit layer with **Chromium** while keeping Search's exact architecture, minimal chrome, file-per-concern organization, and JSON data model:

| macOS Search (`Search/`) | Ubuntu 26 LTS Port (`SearchLinux/`) | Notes |
|---|---|---|
| `AppKit` + `SwiftUI` window & chrome | `BaseWindow` + `WebContentsView` UI shell (`src/renderer/`) | Frameless card-edge UI, Wayland/X11 Ozone auto-detection |
| `WKWebView` per `Tab` (lazy + 30m sleep) | `WebContentsView` per `Tab` (`src/main/browser-window.ts`) | Restored tabs stay unloaded until clicked; inactive tabs sleep |
| `WKWebsiteDataStore` per Space/Profile | Chromium `session.fromPartition()` (`src/main/store.ts`) | Separate persistent partitions per Space/Profile, ephemeral for Private tabs |
| `WKContentRuleList` (`Shield.swift`) | `session.webRequest.onBeforeRequest` + cosmetic CSS (`src/main/shield.ts`) | Blocks third-party trackers before network + YouTube ad scrubber |
| `WKWebExtension` + `ExtensionShims.swift` | Chromium native `session.extensions` + CRX3 verifier (`src/main/extensions.ts`) | Chrome Web Store CRX3 download & SHA-256 ID verification + unpacked loading |
| `Curtain.swift` (Hide Elements) | Interactive DOM picker + per-host CSS injection (`src/main/curtain.ts`) | `Ctrl+Shift+H` to pick & hide, `Ctrl+Shift+U` to unveil |
| `Reader.swift` | Prose/link-density extractor + `#office-reader` CSS (`src/main/reader.ts`) | `Alt+R` |
| `Dusk.swift` | Darken light pages (`src/main/dusk.ts`) | `Ctrl+Shift+D` per site |
| `Vault.swift` (macOS Keychain) | Electron `safeStorage` (`libsecret` / GNOME Keyring) (`src/main/vault.ts`) | Encrypted credential storage + CSV import + `search://passwords` |
| `Bench.swift` + `./bench` | Unix socket `bench.sock` + `./bench` (`src/main/bench.ts`) | Isolated `SEARCH_PROBE` test worlds |
| macOS `.dmg` + notarization | Ubuntu `.deb` + AppArmor profile (`scripts/build-deb.mjs`) | Handles Ubuntu 26's `kernel.apparmor_restrict_unprivileged_userns=1` |

## Ubuntu 26.04 LTS Specifics

1. **AppArmor Unprivileged User Namespaces (`kernel.apparmor_restrict_unprivileged_userns = 1`)**:
   - Ubuntu 26.04 LTS restricts unprivileged user namespaces for Chromium's sandbox unless an AppArmor profile is installed.
   - Running from the repo in dev mode uses `--no-sandbox` (`npm run start:dev`).
   - Building & installing the `.deb` (`npm run pack:deb` -> `sudo dpkg -i build/search-browser_1.0.0_amd64.deb`) installs `/etc/apparmor.d/search-browser` and reloads `apparmor_parser` automatically so full Chromium sandboxing works out of the box.
2. **Wayland & X11**:
   - Configured with `--enable-features=UseOzonePlatform,WaylandWindowDecorations --ozone-platform-hint=auto`.
3. **Storage Locations (XDG)**:
   - User data: `~/.local/share/search-browser/` (`prefs.json`, `session.json`, `spaces.json`, `bookmarks.json`, `history.json`, `curtain.json`, `vault.json`, `extensions/`).
   - Isolated test worlds (`SEARCH_PROBE=<name>`): `~/.local/share/search-browser-<name>/`.

## Keyboard Shortcuts (Linux)

- `Ctrl+L` / `Ctrl+T`: Address bar / New tab
- `Ctrl+W` / `Ctrl+Shift+T`: Close tab / Reopen closed tab
- `Ctrl+1`–`Ctrl+9`: Jump to tab (`Alt+1`–`Alt+9`: Switch Space; customizable in Settings)
- `Ctrl+Tab`: Recent tabs switcher
- `Ctrl+Alt+S` / `Ctrl+B` / `Ctrl+Shift+E`: Switch Sidebar vs Top Strip / Fold Sidebar / Floating Sidebar
- `Ctrl+Alt+N`: Split Current Page
- `Alt+R`: Reading Mode · `Ctrl+Shift+H`: Hide Elements · `Ctrl+Shift+U`: Hidden on this site
- `Ctrl+Shift+P`: Float Video (PiP) · `Ctrl+Shift+D`: Darken Page (Dusk)
- `Ctrl+F`: Find on Page · `F12` / `Ctrl+Shift+I`: DevTools
- `Ctrl+,`: Settings · `Ctrl+H`: History · `Ctrl+J`: Downloads · `Ctrl+Shift+O`: Bookmarks · `Ctrl+Alt+L`: Passwords

## Running, Testing & Packaging

```bash
cd SearchLinux
npm install
npm test          # TypeScript compile + unit tests
npm run start:dev # Run unpacked on Ubuntu 26 LTS (--no-sandbox)
npm run pack:deb  # Build build/search-browser_1.0.0_amd64.deb
```
