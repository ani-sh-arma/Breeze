---
name: linux-packaging-ubuntu
description: Ubuntu 26.04 LTS native packaging for Breeze Gecko: AppArmor ABI 4.0 unprivileged userns profile, Freedesktop .desktop & MIME registration, native .deb / AppImage / .tar.xz packaging, Linux Wayland VA-API/Vulkan Video verification, and GitHub Actions LTO+PGO release builds. Use when editing packaging/, configs/mozconfig.release, or CI workflows.
---

# Ubuntu 26.04 LTS Packaging & Release CI (Breeze)

Breeze ships as a **native Linux package** (`.deb`, `.tar.xz`, AppImage) rather than Snap or Flatpak so hardware video decoding (VA-API + Vulkan Video + Wayland DMA-BUF) and cold-start latency stay optimal.

## 1. Ubuntu 26.04 AppArmor Unprivileged Userns Requirement

Ubuntu 24.04/26.04 sets `kernel.apparmor_restrict_unprivileged_userns = 1`, which blocks unprivileged user namespaces unless the binary has an AppArmor profile:
- Profile location: `packaging/ubuntu26/breeze-browser.apparmor` (installed to `/etc/apparmor.d/breeze-browser`).
- Must declare `abi <abi/4.0>,` and grant `userns,` for `/opt/breeze-browser/breeze-browser` (and/or `/opt/breeze-browser/breeze`).
- Post-install script (`DEBIAN/postinst`) reloads AppArmor automatically:
  ```sh
  if command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -r -T -W /etc/apparmor.d/breeze-browser || true
  fi
  ```
- Validate locally with `npm run verify:compliance` (checks ABI 4.0, `userns`, and runs `desktop-file-validate`).

## 2. Freedesktop Desktop Entry & Icons

- `packaging/ubuntu26/breeze-browser.desktop` MUST:
  - Pass `desktop-file-validate packaging/ubuntu26/breeze-browser.desktop` with zero errors.
  - Register `Categories=Network;WebBrowser;` and `MimeType=text/html;text/xml;application/xhtml+xml;application/pdf;x-scheme-handler/http;x-scheme-handler/https;`.
  - Use Gecko CLI flags in Desktop Actions (`--new-window`, `--private-window` — note Gecko uses `--private-window`, NOT Electron's `--private`!).
- Install hicolor PNG icons (`48`, `64`, `128`, `256`, `512`) and scalable SVG from `assets/` into `/usr/share/icons/hicolor/`.

## 3. Release Builds (GitHub Actions LTO + PGO)

Local dev uses **Artifact Builds** (`configs/mozconfig.artifact`). Official releases compile in CI with `configs/mozconfig.release`:
- Enable `--enable-release`, `--disable-debug`, `--disable-tests`, `--enable-optimize`.
- Enable LTO (`--enable-lto=cross`) and Profile-Guided Optimization (PGO) in CI so SpiderMonkey & WebRender match Mozilla's official release speed and thermal efficiency.
- Disable Mozilla telemetry/crash-reporter submission (`MOZ_TELEMETRY_REPORTING=`, `MOZ_DATA_REPORTING=`, `--disable-crashreporter`).
- Cross-platform expansion: Keep branding (`overlay/browser/branding/breeze/`) and `surfer.json` platform-neutral so macOS/Windows runners can be added to GitHub Actions once Linux is stable.
