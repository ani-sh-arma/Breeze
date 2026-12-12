# Breeze Browser — Ubuntu 26.04 LTS Packaging Guide

Breeze ships as **native Linux packages** (`.deb`, `.tar.xz`, and AppDir / AppImage) rather than Snap or Flatpak so Wayland DMA-BUF compositing, VA-API / Vulkan Video hardware decoding, and cold-start latency run without container overhead.

---

## 1. Installing & Uninstalling the `.deb` Package (Recommended)

### Install

```bash
sudo apt install ./build/release/breeze-browser_<version>_amd64.deb
```

Installing the `.deb` configures:
- `/opt/breeze-browser/` — Breeze Gecko application files
- `/usr/bin/breeze` and `/usr/bin/breeze-browser` — CLI symlinks to `/opt/breeze-browser/breeze`
- `/etc/apparmor.d/breeze-browser` — AppArmor `abi/4.0` unprivileged `userns` profile (reloaded automatically by `postinst`)
- `/usr/share/applications/breeze-browser.desktop` — Freedesktop launcher & MIME handlers (`http`, `https`, `text/html`, `application/pdf`)
- `/usr/share/icons/hicolor/` — scalable SVG and `48x48`–`512x512` PNG icons

Set Breeze as your default browser if desired:

```bash
xdg-settings set default-web-browser breeze-browser.desktop
```

### Uninstall

```bash
# Remove binaries, desktop entry, and icons (keeps conffiles)
sudo apt remove breeze-browser

# Full removal including /etc/apparmor.d/breeze-browser (unloads AppArmor profile)
sudo apt purge breeze-browser
```

User profiles are stored separately under `~/.mozilla/breeze/` (or XDG profile dir) and are not deleted by `apt remove`/`purge`.

---

## 2. Ubuntu 26.04 AppArmor (`abi/4.0` + `userns`)

Ubuntu 24.04/26.04 enforces `kernel.apparmor_restrict_unprivileged_userns = 1`, which blocks Gecko's multi-process content/utility sandboxes unless the binary has an AppArmor profile permitting `userns,`.

`packaging/ubuntu26/breeze-browser.apparmor` declares `abi <abi/4.0>,` and `userns,` for `/opt/breeze-browser/{breeze,breeze-bin,breeze-browser}` with `flags=(unconfined)`.

Validate syntax locally without modifying system state:

```bash
apparmor_parser -p packaging/ubuntu26/breeze-browser.apparmor >/dev/null
desktop-file-validate packaging/ubuntu26/breeze-browser.desktop
```

Manually reload the installed profile if needed:

```bash
sudo apparmor_parser -r -T -W /etc/apparmor.d/breeze-browser
sudo aa-status | grep breeze-browser
```

---

## 3. Portable `.tar.xz` Archive

### Install & Run

```bash
tar -xf build/release/breeze-<version>-linux-x86_64.tar.xz
./breeze/breeze
```

To use full Gecko sandboxing under Ubuntu 26.04's userns restriction, either move the extracted folder to `/opt/breeze-browser` and install `breeze-browser.apparmor` to `/etc/apparmor.d/breeze-browser`, or add your custom path to `/etc/apparmor.d/local/breeze-browser`.

### Uninstall

Delete the extracted directory (for example `rm -rf ./breeze` or `sudo rm -rf /opt/breeze-browser`).

---

## 4. AppDir / AppImage

When `appimagetool` is in `PATH`, `scripts/package-gecko-linux.mjs` produces both `Breeze-<version>-<arch>.AppDir` and `Breeze-<version>-<arch>.AppImage`. Otherwise it stages the relocatable `.AppDir`.

Run the AppImage:

```bash
chmod +x build/release/Breeze-<version>-x86_64.AppImage
./build/release/Breeze-<version>-x86_64.AppImage
```

Or launch directly from the staged AppDir:

```bash
./build/release/Breeze-<version>-x86_64.AppDir/AppRun
```

`AppRun` defaults `MOZ_ENABLE_WAYLAND=1`. If FUSE (`libfuse2`) is unavailable on a minimal host, run with `--appimage-extract-and-run`. To remove an AppImage/AppDir, delete the file or directory.

> **Ubuntu 26.04 Note:** AppImages mount at arbitrary paths under `/tmp/.mount_*`, so Ubuntu's path-bound AppArmor `userns` profile does not match them automatically unless you configure a local AppArmor rule or install the `.deb`.

---

## 5. Building Packages Locally

From the repository root:

```bash
# Package an existing Gecko dist (auto-detects engine/obj-breeze-release/dist/breeze or obj-breeze-artifact/dist/breeze)
node scripts/package-gecko-linux.mjs

# Or specify an explicit dist directory:
node scripts/package-gecko-linux.mjs --dist=engine/obj-breeze-release/dist/breeze

# Dry-run packaging & validation using a synthetic Gecko stub (cleans up automatically):
node scripts/package-gecko-linux.mjs --dry-run-stage
```

---

## 6. Wayland, VA-API & Vulkan Video Verification

Breeze enables hardware video decoding by default in `overlay/browser/app/profile/breeze-prefs.js` (`media.ffmpeg.vaapi.enabled = true`, `media.hardware-video-decoding.enabled = true`).

1. **Check host VA-API / Vulkan capabilities:**
   ```bash
   vainfo
   vulkaninfo --summary | grep -i -E "deviceName|VK_KHR_video"
   ```
   Ensure the appropriate Ubuntu driver package is installed (`intel-media-va-driver` / `i965-va-driver` for Intel, `mesa-va-drivers` / `mesa-vulkan-drivers` for AMD).
2. **Verify live inside Breeze:**
   Open `about:support` and inspect **Graphics**:
   - **Window Protocol:** `wayland` (or `x11` on Xorg sessions)
   - **Compositing:** `WebRender`
   - **HARDWARE_VIDEO_DECODING / VA-API:** `available by default` / active
3. **Run Breeze's compliance gate:**
   ```bash
   npm run verify:compliance
   ```
