#!/usr/bin/env node
/**
 * Generate Cross-Platform Breeze Branding Assets (Windows NSIS/ICO/BMP + macOS ICNS/DMG)
 *
 * Uses assets/icons/{512x512,256x256}.png and overlay/browser/branding/breeze/content/about-logo-private.png
 * to produce all required platform branding assets under overlay/browser/branding/breeze/.
 *
 * Note: macOS `Assets.car` is compiled natively on macOS via `scripts/package-gecko-macos.mjs --prepare-assets`
 * using `xcrun actool` so Mozilla's binary Assets.car is never committed to this repo.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRANDING_DIR = path.join(ROOT, 'overlay', 'browser', 'branding', 'breeze');
const ENGINE_UNOFFICIAL = path.join(ROOT, 'engine', 'browser', 'branding', 'unofficial');

const BRANDING_NSI = `# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# NSIS branding defines for Breeze Browser Windows builds.

!define BrandFullNameInternal "Breeze"
!define BrandFullName         "Breeze Browser"
!define CompanyName           "Breeze"
!define URLInfoAbout          "https://github.com/breeze-browser/breeze"
!define HelpLink              "https://github.com/breeze-browser/breeze/issues"

!define URLStubDownloadX86 "https://github.com/breeze-browser/breeze/releases/latest"
!define URLStubDownloadAMD64 "https://github.com/breeze-browser/breeze/releases/latest"
!define URLStubDownloadAArch64 "https://github.com/breeze-browser/breeze/releases/latest"
!define URLManualDownload "https://github.com/breeze-browser/breeze/releases/latest"
!define URLSystemRequirements "https://github.com/breeze-browser/breeze#readme"
!define Channel "release"

!define CertNameDownload   "Breeze"
!define CertIssuerDownload "Breeze"

# Dialog units are used so the UI displays correctly with the system's DPI settings.
!define PROFILE_CLEANUP_LABEL_TOP "35u"
!define PROFILE_CLEANUP_LABEL_LEFT "0"
!define PROFILE_CLEANUP_LABEL_WIDTH "100%"
!define PROFILE_CLEANUP_LABEL_HEIGHT "80u"
!define PROFILE_CLEANUP_LABEL_ALIGN "center"
!define PROFILE_CLEANUP_CHECKBOX_LEFT "center"
!define PROFILE_CLEANUP_CHECKBOX_WIDTH "100%"
!define PROFILE_CLEANUP_BUTTON_LEFT "center"
!define INSTALL_BLURB_TOP "137u"
!define INSTALL_BLURB_WIDTH "60u"
!define INSTALL_FOOTER_TOP "-48u"
!define INSTALL_FOOTER_WIDTH "250u"
!define INSTALL_INSTALLING_TOP "70u"
!define INSTALL_INSTALLING_LEFT "0"
!define INSTALL_INSTALLING_WIDTH "100%"
!define INSTALL_PROGRESS_BAR_TOP "112u"
!define INSTALL_PROGRESS_BAR_LEFT "20%"
!define INSTALL_PROGRESS_BAR_WIDTH "60%"
!define INSTALL_PROGRESS_BAR_HEIGHT "12u"

!define PROFILE_CLEANUP_CHECKBOX_TOP_MARGIN "20u"
!define PROFILE_CLEANUP_BUTTON_TOP_MARGIN "20u"
!define PROFILE_CLEANUP_BUTTON_X_PADDING "40u"
!define PROFILE_CLEANUP_BUTTON_Y_PADDING "4u"

!define INSTALL_HEADER_FONT_SIZE 28
!define INSTALL_HEADER_FONT_WEIGHT 400
!define INSTALL_INSTALLING_FONT_SIZE 28
!define INSTALL_INSTALLING_FONT_WEIGHT 400

# Solid Anti-Zen Breeze dark slate palette (#0d1117 background, #e6edf3 text)
!define COMMON_TEXT_COLOR 0xE6EDF3
!define COMMON_BACKGROUND_COLOR 0x0D1117
!define INSTALL_INSTALLING_TEXT_COLOR 0xE6EDF3
`;

const VISUAL_ELEMENTS_XML = `<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this file,
   - You can obtain one at http://mozilla.org/MPL/2.0/. -->

<Application xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance'>
  <VisualElements
      ShowNameOnSquare150x150Logo='on'
      Square150x150Logo='browser\\VisualElements\\VisualElements_150.png'
      Square70x70Logo='browser\\VisualElements\\VisualElements_70.png'
      ForegroundText='light'
      BackgroundColor='#0d1117'/>
</Application>
`;

const PRIVATE_VISUAL_ELEMENTS_XML = `<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this file,
   - You can obtain one at http://mozilla.org/MPL/2.0/. -->

<Application xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance'>
  <VisualElements
      ShowNameOnSquare150x150Logo='on'
      Square150x150Logo='browser\\VisualElements\\PrivateBrowsing_150.png'
      Square70x70Logo='browser\\VisualElements\\PrivateBrowsing_70.png'
      ForegroundText='light'
      BackgroundColor='#0d1117'/>
</Application>
`;

const PY_SCRIPT = String.raw`
import io
import json
import os
import struct
import sys
from PIL import Image, ImageDraw

root, branding_dir = sys.argv[1], sys.argv[2]
src_main = Image.open(os.path.join(root, "assets", "icons", "512x512.png")).convert("RGBA")
src_priv = Image.open(os.path.join(branding_dir, "content", "about-logo-private.png")).convert("RGBA")

generated = []

def save_ico(img, out_path):
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    img.save(out_path, format="ICO", sizes=sizes)
    generated.append(out_path)

def save_icns(img, out_path):
    # Modern macOS PNG-backed ICNS chunks (16..512 px)
    specs = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
    ]
    chunks = []
    for tag, px in specs:
        resized = img.resize((px, px), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        resized.save(buf, format="PNG", optimize=True)
        payload = buf.getvalue()
        chunks.append(struct.pack(">4sI", tag, 8 + len(payload)) + payload)
    body = b"".join(chunks)
    header = struct.pack(">4sI", b"icns", 8 + len(body))
    with open(out_path, "wb") as f:
        f.write(header + body)
    generated.append(out_path)

def make_document_icon(base_icon, pdf_accent=False):
    canvas = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    # Clean crisp page sheet with folded corner
    draw.rounded_rectangle([72, 32, 440, 480], radius=32, fill=(246, 248, 250, 255), outline=(48, 54, 61, 255), width=10)
    draw.polygon([(352, 32), (440, 120), (352, 120)], fill=(208, 215, 222, 255))
    if pdf_accent:
        draw.rounded_rectangle([120, 344, 392, 424], radius=18, fill=(218, 54, 51, 255))
        draw.rounded_rectangle([168, 374, 344, 394], radius=8, fill=(255, 255, 255, 255))
        badge_size = 180
        emblem = base_icon.resize((badge_size, badge_size), Image.Resampling.LANCZOS)
        canvas.paste(emblem, (166, 134), emblem)
    else:
        badge_size = 216
        emblem = base_icon.resize((badge_size, badge_size), Image.Resampling.LANCZOS)
        canvas.paste(emblem, (148, 160), emblem)
    return canvas

def make_disk_icon(base_icon):
    canvas = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle([36, 56, 476, 456], radius=64, fill=(22, 27, 34, 255), outline=(48, 54, 61, 255), width=12)
    draw.rounded_rectangle([144, 372, 368, 412], radius=14, fill=(47, 129, 247, 255))
    emblem = base_icon.resize((256, 256), Image.Resampling.LANCZOS)
    canvas.paste(emblem, (128, 92), emblem)
    return canvas

def save_visual_tile(img, size, out_path):
    tile = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pad = int(size * 0.72)
    emblem = img.resize((pad, pad), Image.Resampling.LANCZOS)
    off = (size - pad) // 2
    tile.paste(emblem, (off, off), emblem)
    tile.save(out_path, format="PNG", optimize=True)
    generated.append(out_path)

doc_icon = make_document_icon(src_main, pdf_accent=False)
pdf_icon = make_document_icon(src_main, pdf_accent=True)
disk_icon = make_disk_icon(src_main)

# Windows .ico suite
for name in ("firefox.ico", "firefox64.ico", "newwindow.ico", "newtab.ico"):
    save_ico(src_main, os.path.join(branding_dir, name))
save_ico(src_priv, os.path.join(branding_dir, "pbmode.ico"))
save_ico(doc_icon, os.path.join(branding_dir, "document.ico"))
save_ico(pdf_icon, os.path.join(branding_dir, "document_pdf.ico"))

# Windows Start-menu VisualElements PNG tiles
save_visual_tile(src_main, 300, os.path.join(branding_dir, "VisualElements_150.png"))
save_visual_tile(src_main, 142, os.path.join(branding_dir, "VisualElements_70.png"))
save_visual_tile(src_priv, 300, os.path.join(branding_dir, "PrivateBrowsing_150.png"))
save_visual_tile(src_priv, 142, os.path.join(branding_dir, "PrivateBrowsing_70.png"))

# Windows NSIS 24-bit RGB BMP wizard banners
for rtl, fname in [(False, "wizHeader.bmp"), (True, "wizHeaderRTL.bmp")]:
    hdr = Image.new("RGB", (150, 57), (13, 17, 23))
    draw = ImageDraw.Draw(hdr)
    draw.rectangle([0, 54, 150, 57], fill=(47, 129, 247))
    badge = src_main.resize((40, 40), Image.Resampling.LANCZOS)
    x = 12 if rtl else (150 - 40 - 12)
    hdr.paste(badge, (x, 8), badge)
    out = os.path.join(branding_dir, fname)
    hdr.save(out, format="BMP")
    generated.append(out)

wm = Image.new("RGB", (164, 314), (13, 17, 23))
wm_draw = ImageDraw.Draw(wm)
wm_draw.rectangle([0, 0, 163, 313], outline=(33, 38, 45), width=2)
wm_badge = src_main.resize((96, 96), Image.Resampling.LANCZOS)
wm.paste(wm_badge, (34, 64), wm_badge)
wm_draw.rounded_rectangle([42, 184, 122, 190], radius=3, fill=(47, 129, 247))
wm_out = os.path.join(branding_dir, "wizWatermark.bmp")
wm.save(wm_out, format="BMP")
generated.append(wm_out)

# macOS .icns suite
save_icns(src_main, os.path.join(branding_dir, "firefox.icns"))
save_icns(disk_icon, os.path.join(branding_dir, "disk.icns"))
save_icns(doc_icon, os.path.join(branding_dir, "document.icns"))

# macOS DMG drag-to-Applications backdrop (1440x880 RGBA solid canvas + minimal chevron)
bg = Image.new("RGBA", (1440, 880), (13, 17, 23, 255))
bg_draw = ImageDraw.Draw(bg)
bg_draw.rounded_rectangle([40, 40, 1400, 840], radius=28, fill=(22, 27, 34, 255), outline=(48, 54, 61, 255), width=2)
# Subtle guide chevron between App bundle (left) and Applications symlink (right)
bg_draw.line([(650, 430), (775, 430)], fill=(139, 148, 158, 255), width=8)
bg_draw.polygon([(790, 430), (754, 406), (754, 454)], fill=(47, 129, 247, 255))
bg_out = os.path.join(branding_dir, "background.png")
bg.save(bg_out, format="PNG", optimize=True)
generated.append(bg_out)

print(json.dumps({"generated": [os.path.relpath(p, root) for p in generated]}))
`;

function main() {
  fs.mkdirSync(BRANDING_DIR, { recursive: true });

  fs.writeFileSync(path.join(BRANDING_DIR, 'branding.nsi'), BRANDING_NSI, 'utf8');
  fs.writeFileSync(path.join(BRANDING_DIR, 'firefox.VisualElementsManifest.xml'), VISUAL_ELEMENTS_XML, 'utf8');
  fs.writeFileSync(
    path.join(BRANDING_DIR, 'private_browsing.VisualElementsManifest.xml'),
    PRIVATE_VISUAL_ELEMENTS_XML,
    'utf8'
  );

  // Preserve dsstore binary from upstream unofficial branding if present
  const upstreamDsStore = path.join(ENGINE_UNOFFICIAL, 'dsstore');
  const destDsStore = path.join(BRANDING_DIR, 'dsstore');
  if (fs.existsSync(upstreamDsStore)) {
    fs.copyFileSync(upstreamDsStore, destDsStore);
  }

  const pyRes = spawnSync('python3', ['-', ROOT, BRANDING_DIR], {
    input: PY_SCRIPT,
    encoding: 'utf8',
  });
  if (pyRes.status !== 0) {
    throw new Error(`Branding asset generation failed:\n${pyRes.stderr || pyRes.stdout}`);
  }
  const pyJson = JSON.parse(pyRes.stdout.trim());

  const report = {
    ok: true,
    brandingDir: path.relative(ROOT, BRANDING_DIR),
    textFiles: [
      'overlay/browser/branding/breeze/branding.nsi',
      'overlay/browser/branding/breeze/firefox.VisualElementsManifest.xml',
      'overlay/browser/branding/breeze/private_browsing.VisualElementsManifest.xml',
    ],
    dsstorePresent: fs.existsSync(destDsStore),
    generatedCount: pyJson.generated.length,
    generated: pyJson.generated,
  };
  console.log(JSON.stringify(report, null, 2));
}

main();
