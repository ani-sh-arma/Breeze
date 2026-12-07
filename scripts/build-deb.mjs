import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const outRoot = path.join(root, 'build', 'deb-stage');
const appDir = path.join(outRoot, 'opt', 'breeze-browser');
const desktopDir = path.join(outRoot, 'usr', 'share', 'applications');
const iconsBaseDir = path.join(outRoot, 'usr', 'share', 'icons', 'hicolor');
const apparmorDir = path.join(outRoot, 'etc', 'apparmor.d');
const binDir = path.join(outRoot, 'usr', 'bin');
const debianDir = path.join(outRoot, 'DEBIAN');

fs.rmSync(outRoot, { recursive: true, force: true });
for (const d of [appDir, desktopDir, apparmorDir, binDir, debianDir]) {
  fs.mkdirSync(d, { recursive: true });
}

const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
if (!fs.existsSync(electronDist)) {
  console.error('Electron dist not found; run npm install first.');
  process.exit(1);
}

fs.cpSync(electronDist, appDir, { recursive: true });
fs.renameSync(path.join(appDir, 'electron'), path.join(appDir, 'breeze-browser'));

const resourcesApp = path.join(appDir, 'resources', 'app');
fs.mkdirSync(resourcesApp, { recursive: true });
fs.cpSync(path.join(root, 'dist'), path.join(resourcesApp, 'dist'), { recursive: true });
fs.writeFileSync(
  path.join(resourcesApp, 'package.json'),
  JSON.stringify({ name: 'breeze-browser', productName: 'Breeze', version: pkg.version, main: 'dist/main/index.js' }, null, 2)
);

fs.symlinkSync('/opt/breeze-browser/breeze-browser', path.join(binDir, 'breeze-browser'));
fs.copyFileSync(
  path.join(root, 'packaging', 'ubuntu26', 'breeze-browser.desktop'),
  path.join(desktopDir, 'breeze-browser.desktop')
);
fs.copyFileSync(
  path.join(root, 'packaging', 'ubuntu26', 'breeze-browser.apparmor'),
  path.join(apparmorDir, 'breeze-browser')
);

// Install scalable SVG and multi-resolution PNG icons into hicolor theme
const svgSrc = path.join(root, 'assets', 'breeze-icon.svg');
if (fs.existsSync(svgSrc)) {
  const scalableDir = path.join(iconsBaseDir, 'scalable', 'apps');
  fs.mkdirSync(scalableDir, { recursive: true });
  fs.copyFileSync(svgSrc, path.join(scalableDir, 'breeze-browser.svg'));
}
for (const sz of [512, 256, 128, 64, 48]) {
  const pngSrc = path.join(root, 'assets', 'icons', `${sz}x${sz}.png`);
  if (fs.existsSync(pngSrc)) {
    const destDir = path.join(iconsBaseDir, `${sz}x${sz}`, 'apps');
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(pngSrc, path.join(destDir, 'breeze-browser.png'));
  }
}

const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
fs.writeFileSync(
  path.join(debianDir, 'control'),
  [
    'Package: breeze-browser',
    `Version: ${pkg.version}`,
    'Section: web',
    'Priority: optional',
    `Architecture: ${arch}`,
    'Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libsecret-1-0',
    'Maintainer: Breeze Browser <hello@breezebrowser.app>',
    'Description: Breeze web browser for Ubuntu 26 LTS (Chromium)',
    '',
  ].join('\n')
);

fs.writeFileSync(
  path.join(debianDir, 'postinst'),
  `#!/bin/sh
set -e
if command -v apparmor_parser >/dev/null 2>&1 && [ -f /etc/apparmor.d/breeze-browser ]; then
  apparmor_parser -r -T -W /etc/apparmor.d/breeze-browser || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t /usr/share/icons/hicolor || true
fi
`,
  { mode: 0o755 }
);

const debOut = path.join(root, 'build', `breeze-browser_${pkg.version}_${arch}.deb`);
execFileSync('dpkg-deb', ['--build', '--root-owner-group', outRoot, debOut], { stdio: 'inherit' });
console.log('Built:', debOut);
