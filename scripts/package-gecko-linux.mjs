#!/usr/bin/env node
/**
 * Breeze Gecko Linux Packager (Ubuntu 26.04 LTS)
 *
 * Packages a built Breeze Gecko `dist/breeze` payload into:
 *   1. Native Ubuntu 26.04 `.deb` (AppArmor ABI 4.0 userns profile, .desktop, hicolor icons)
 *   2. Portable `.tar.xz` archive (`breeze/...`)
 *   3. Relocatable `.AppDir` (and `.AppImage` when `appimagetool` is present in PATH)
 *
 * Usage:
 *   node scripts/package-gecko-linux.mjs [--dist=<dir>] [--out-dir=<dir>] [--version=<ver>] [--dry-run-stage] [--json]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'build', 'release');
const DEB_STAGE_DIR = path.join(ROOT, 'build', 'deb-gecko-stage');
const ICON_SIZES = [48, 64, 128, 256, 512];

function parseArgs(argv) {
  const opts = {
    dist: null,
    outDir: DEFAULT_OUT_DIR,
    version: null,
    arch: null,
    dryRunStage: false,
    keepStage: false,
    json: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run-stage') opts.dryRunStage = true;
    else if (arg === '--keep-stage') opts.keepStage = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--dist=')) opts.dist = arg.slice('--dist='.length);
    else if (arg === '--dist' && argv[i + 1]) opts.dist = argv[++i];
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length);
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg.startsWith('--arch=')) opts.arch = arg.slice('--arch='.length);
    else if (arg === '--arch' && argv[i + 1]) opts.arch = argv[++i];
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

function resolveArchPair(archOverride) {
  const raw = archOverride || (process.arch === 'arm64' ? 'arm64' : 'amd64');
  if (raw === 'amd64' || raw === 'x86_64' || raw === 'x64') {
    return { debArch: 'amd64', linuxArch: 'x86_64' };
  }
  if (raw === 'arm64' || raw === 'aarch64') {
    return { debArch: 'arm64', linuxArch: 'aarch64' };
  }
  throw new Error(`Unsupported target architecture "${raw}". Expected amd64 or arm64.`);
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function parseApplicationIni(distDir) {
  const iniPath = path.join(distDir, 'application.ini');
  if (!fs.existsSync(iniPath)) return {};
  const text = fs.readFileSync(iniPath, 'utf8');
  let section = '';
  const info = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1];
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    info[`${section}.${key}`] = val;
  }
  return info;
}

function resolvePackageVersion(explicitVersion, distDir) {
  const surfer = readJsonIfExists(path.join(ROOT, 'surfer.json'));
  const pkg = readJsonIfExists(path.join(ROOT, 'package.json'));
  const ini = distDir ? parseApplicationIni(distDir) : {};
  const raw =
    explicitVersion ||
    surfer?.brands?.release?.release?.displayVersion ||
    ini['App.Version'] ||
    pkg?.version ||
    '0.1.0-gecko';
  const cleaned = String(raw).trim().replace(/[^0-9A-Za-z.+~-]/g, '-');
  const debVersion = /^[0-9]/.test(cleaned) ? cleaned : `0.0.0+${cleaned}`;
  return {
    version: debVersion,
    geckoVersion: ini['Gecko.MinVersion'] || ini['App.Version'] || surfer?.version?.version || null,
  };
}

function resolveInputDist(explicitDist) {
  const candidates = explicitDist
    ? [path.resolve(ROOT, explicitDist)]
    : [
        path.join(ROOT, 'engine', 'obj-breeze-release', 'dist', 'breeze'),
        path.join(ROOT, 'engine', 'obj-breeze-artifact', 'dist', 'breeze'),
      ];

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      if (!fs.existsSync(path.join(dir, 'breeze'))) {
        throw new Error(
          `Gecko dist directory "${dir}" is missing expected "breeze" binary.`
        );
      }
      return dir;
    }
  }

  throw new Error(
    `No built Breeze Gecko dist directory found. Checked: ${candidates.join(', ')}. ` +
      'Run `npm run gecko:build && npm run gecko:package`, pass --dist=<dir>, or use --dry-run-stage.'
  );
}

function createSyntheticGeckoDist(targetDir, version) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  const launcher = [
    '#!/bin/sh',
    'echo "Breeze Gecko synthetic stub"',
    'exit 0',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(targetDir, 'breeze'), launcher, { mode: 0o755 });
  fs.writeFileSync(path.join(targetDir, 'breeze-bin'), launcher, { mode: 0o755 });
  fs.writeFileSync(path.join(targetDir, 'omni.ja'), Buffer.from('PK\x05\x06' + '\x00'.repeat(18)));
  fs.writeFileSync(
    path.join(targetDir, 'application.ini'),
    [
      '[App]',
      'Vendor=Breeze',
      'Name=Breeze',
      'RemotingName=org.breezebrowser.Breeze',
      `Version=${version}`,
      'BuildID=20261212000000',
      '',
      '[Gecko]',
      'MinVersion=162.0',
      'MaxVersion=162.0',
      '',
    ].join('\n')
  );
  return targetDir;
}

function formatDisplayPath(targetPath) {
  const resolved = path.resolve(targetPath);
  if (resolved === ROOT || resolved.startsWith(ROOT + path.sep)) {
    return path.relative(ROOT, resolved);
  }
  return resolved;
}

function findCommandInPath(cmdName) {
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const candidate = path.join(dir, cmdName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue searching PATH
    }
  }
  return null;
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    ...opts,
  });
  if (res.status !== 0) {
    const detail = [res.stderr, res.stdout, res.error?.message].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed (${cmd} ${args.join(' ')}): ${detail || `exit ${res.status}`}`);
  }
  return res.stdout || '';
}

function installHicolorIcons(iconsRootDir) {
  const installed = [];
  const svgSrc = path.join(ROOT, 'assets', 'breeze-icon.svg');
  if (!fs.existsSync(svgSrc)) {
    throw new Error(`Missing required scalable icon: ${svgSrc}`);
  }
  const scalableDir = path.join(iconsRootDir, 'scalable', 'apps');
  fs.mkdirSync(scalableDir, { recursive: true });
  fs.copyFileSync(svgSrc, path.join(scalableDir, 'breeze-browser.svg'));
  installed.push('scalable/apps/breeze-browser.svg');

  const iconsSrcDir = path.join(ROOT, 'assets', 'icons');
  const iconFiles = fs.existsSync(iconsSrcDir) ? fs.readdirSync(iconsSrcDir) : [];
  for (const size of ICON_SIZES) {
    const match =
      iconFiles.find((f) => f === `${size}x${size}.png`) ||
      iconFiles.find((f) => f.startsWith(`${size}x`) && f.endsWith('.png'));
    if (!match) {
      throw new Error(`Missing required ${size}x${size} PNG icon in ${iconsSrcDir}`);
    }
    const destDir = path.join(iconsRootDir, `${size}x${size}`, 'apps');
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(path.join(iconsSrcDir, match), path.join(destDir, 'breeze-browser.png'));
    installed.push(`${size}x${size}/apps/breeze-browser.png`);
  }
  return installed;
}

function computeInstalledSizeKiB(stageDir) {
  let totalBytes = 0;
  function walk(dir, isRoot) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isRoot && entry.name === 'DEBIAN') continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        totalBytes += 64;
      } else if (entry.isDirectory()) {
        walk(full, false);
      } else if (entry.isFile()) {
        totalBytes += fs.statSync(full).size;
      }
    }
  }
  walk(stageDir, true);
  return Math.max(1, Math.ceil(totalBytes / 1024));
}

function buildDebPackage({ distDir, outDir, stageDir, version, debArch }) {
  fs.rmSync(stageDir, { recursive: true, force: true });

  const optAppDir = path.join(stageDir, 'opt', 'breeze-browser');
  const binDir = path.join(stageDir, 'usr', 'bin');
  const apparmorDir = path.join(stageDir, 'etc', 'apparmor.d');
  const appsDir = path.join(stageDir, 'usr', 'share', 'applications');
  const iconsDir = path.join(stageDir, 'usr', 'share', 'icons', 'hicolor');
  const debianDir = path.join(stageDir, 'DEBIAN');

  for (const d of [optAppDir, binDir, apparmorDir, appsDir, iconsDir, debianDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  fs.cpSync(distDir, optAppDir, { recursive: true, verbatimSymlinks: true });

  fs.symlinkSync('/opt/breeze-browser/breeze', path.join(binDir, 'breeze'));
  fs.symlinkSync('/opt/breeze-browser/breeze', path.join(binDir, 'breeze-browser'));

  const apparmorSrc = path.join(ROOT, 'packaging', 'ubuntu26', 'breeze-browser.apparmor');
  const desktopSrc = path.join(ROOT, 'packaging', 'ubuntu26', 'breeze-browser.desktop');
  fs.copyFileSync(apparmorSrc, path.join(apparmorDir, 'breeze-browser'));
  fs.chmodSync(path.join(apparmorDir, 'breeze-browser'), 0o644);
  fs.copyFileSync(desktopSrc, path.join(appsDir, 'breeze-browser.desktop'));
  fs.chmodSync(path.join(appsDir, 'breeze-browser.desktop'), 0o644);

  const installedIcons = installHicolorIcons(iconsDir);
  const installedSizeKiB = computeInstalledSizeKiB(stageDir);

  const control = [
    'Package: breeze-browser',
    `Version: ${version}`,
    'Section: web',
    'Priority: optional',
    `Architecture: ${debArch}`,
    `Installed-Size: ${installedSizeKiB}`,
    'Maintainer: Breeze Browser <hello@breezebrowser.app>',
    'Homepage: https://github.com/ani-sh-arma/Breeze',
    'Provides: gnome-www-browser, www-browser',
    'Depends: libc6 (>= 2.35), libstdc++6 (>= 12), libgtk-3-0t64 | libgtk-3-0, libglib2.0-0t64 | libglib2.0-0, libgdk-pixbuf-2.0-0, libdbus-1-3, libnss3, libfontconfig1, libfreetype6, libx11-xcb1, libxcomposite1, libxdamage1, libxfixes3, libxrandr2, libdrm2, libgbm1, libegl1, libwayland-client0, libwayland-egl1, libasound2t64 | libasound2',
    'Recommends: libva2, libva-drm2, libvulkan1, libpipewire-0.3-0t64 | libpipewire-0.3-0, libpulse0, libsecret-1-0, libpci3',
    'Description: Minimal, fast, privacy-first Gecko web browser for Ubuntu 26.04 LTS',
    ' Breeze builds a lean, native-first chrome layer over Firefox/Gecko with',
    ' strict compositor minimalism, native Vertical Tabs, Spaces, Tab Sleep,',
    ' Curtain element picker, Dusk per-site darkening, and Ubuntu 26.04 AppArmor',
    ' userns + hardware video decode support.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debianDir, 'control'), control, { mode: 0o644 });
  fs.writeFileSync(path.join(debianDir, 'conffiles'), '/etc/apparmor.d/breeze-browser\n', {
    mode: 0o644,
  });

  const postinst = [
    '#!/bin/sh',
    'set -e',
    'if [ "$1" = "configure" ] || [ "$1" = "abort-upgrade" ] || [ "$1" = "abort-remove" ]; then',
    '  if command -v apparmor_parser >/dev/null 2>&1 && [ -f /etc/apparmor.d/breeze-browser ]; then',
    '    apparmor_parser -r -T -W /etc/apparmor.d/breeze-browser || true',
    '  fi',
    '  if command -v update-desktop-database >/dev/null 2>&1; then',
    '    update-desktop-database -q /usr/share/applications || true',
    '  fi',
    '  if command -v gtk-update-icon-cache >/dev/null 2>&1; then',
    '    gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor || true',
    '  fi',
    'fi',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debianDir, 'postinst'), postinst, { mode: 0o755 });

  const postrm = [
    '#!/bin/sh',
    'set -e',
    'case "$1" in',
    '  remove|purge)',
    '    if command -v update-desktop-database >/dev/null 2>&1; then',
    '      update-desktop-database -q /usr/share/applications || true',
    '    fi',
    '    if command -v gtk-update-icon-cache >/dev/null 2>&1; then',
    '      gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor || true',
    '    fi',
    '    ;;',
    'esac',
    'if [ "$1" = "purge" ] && command -v apparmor_parser >/dev/null 2>&1; then',
    '  apparmor_parser -R /etc/apparmor.d/breeze-browser >/dev/null 2>&1 || true',
    'fi',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debianDir, 'postrm'), postrm, { mode: 0o755 });

  const debPath = path.join(outDir, `breeze-browser_${version}_${debArch}.deb`);
  runCmd('dpkg-deb', ['--build', '--root-owner-group', stageDir, debPath]);

  const debInfo = runCmd('dpkg-deb', ['--info', debPath]);
  const debContents = runCmd('dpkg-deb', ['--contents', debPath]);

  return {
    path: debPath,
    sizeBytes: fs.statSync(debPath).size,
    installedSizeKiB,
    installedIcons,
    infoText: debInfo,
    contentsLines: debContents.trim().split(/\r?\n/).filter(Boolean),
  };
}

function buildTarXzPackage({ distDir, outDir, scratchRoot, version, linuxArch }) {
  const tarStageParent = path.join(scratchRoot, 'tar-stage');
  const tarAppDir = path.join(tarStageParent, 'breeze');
  fs.rmSync(tarStageParent, { recursive: true, force: true });
  fs.mkdirSync(tarAppDir, { recursive: true });
  fs.cpSync(distDir, tarAppDir, { recursive: true, verbatimSymlinks: true });

  const tarPath = path.join(outDir, `breeze-${version}-linux-${linuxArch}.tar.xz`);
  try {
    runCmd('tar', [
      '-cJf',
      tarPath,
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      '-C',
      tarStageParent,
      'breeze',
    ]);
  } finally {
    fs.rmSync(tarStageParent, { recursive: true, force: true });
  }

  const tarListing = runCmd('tar', ['-tJf', tarPath]);
  return {
    path: tarPath,
    sizeBytes: fs.statSync(tarPath).size,
    entriesCount: tarListing.trim().split(/\r?\n/).filter(Boolean).length,
  };
}

function buildAppDirAndImage({ distDir, outDir, version, linuxArch }) {
  const appDirPath = path.join(outDir, `Breeze-${version}-${linuxArch}.AppDir`);
  fs.rmSync(appDirPath, { recursive: true, force: true });

  const libDir = path.join(appDirPath, 'usr', 'lib', 'breeze');
  const binDir = path.join(appDirPath, 'usr', 'bin');
  const appsDir = path.join(appDirPath, 'usr', 'share', 'applications');
  const iconsDir = path.join(appDirPath, 'usr', 'share', 'icons', 'hicolor');

  for (const d of [libDir, binDir, appsDir, iconsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  fs.cpSync(distDir, libDir, { recursive: true, verbatimSymlinks: true });
  fs.symlinkSync('../lib/breeze/breeze', path.join(binDir, 'breeze'));

  const appRun = [
    '#!/bin/sh',
    'set -eu',
    'HERE="${APPDIR:-$(dirname "$(readlink -f "$0")")}"',
    'export MOZ_ENABLE_WAYLAND="${MOZ_ENABLE_WAYLAND:-1}"',
    'exec "$HERE/usr/lib/breeze/breeze" "$@"',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(appDirPath, 'AppRun'), appRun, { mode: 0o755 });

  // Relocatable .desktop for AppDir / appimagetool (uses `Exec=breeze` instead of `/opt/...`)
  const desktopTemplate = fs.readFileSync(
    path.join(ROOT, 'packaging', 'ubuntu26', 'breeze-browser.desktop'),
    'utf8'
  );
  const relocatableDesktop = desktopTemplate.replace(/\/opt\/breeze-browser\/breeze/g, 'breeze');
  fs.writeFileSync(path.join(appDirPath, 'breeze-browser.desktop'), relocatableDesktop, {
    mode: 0o644,
  });
  fs.writeFileSync(path.join(appsDir, 'breeze-browser.desktop'), relocatableDesktop, {
    mode: 0o644,
  });

  installHicolorIcons(iconsDir);

  const rootPng = path.join(ROOT, 'assets', 'icons', '256x256.png');
  const rootSvg = path.join(ROOT, 'assets', 'breeze-icon.svg');
  fs.copyFileSync(rootPng, path.join(appDirPath, 'breeze-browser.png'));
  fs.copyFileSync(rootSvg, path.join(appDirPath, 'breeze-browser.svg'));
  fs.symlinkSync('breeze-browser.png', path.join(appDirPath, '.DirIcon'));

  const appImageTool = findCommandInPath('appimagetool');
  const appImagePath = path.join(outDir, `Breeze-${version}-${linuxArch}.AppImage`);
  const zsyncUpdateInfo = `gh-releases-zsync|ani-sh-arma|Breeze|latest|Breeze-*${linuxArch}.AppImage.zsync`;
  let appImageResult;
  if (appImageTool) {
    runCmd(
      appImageTool,
      ['--no-appstream', '-u', zsyncUpdateInfo, appDirPath, appImagePath],
      {
        env: { ...process.env, ARCH: linuxArch, APPIMAGE_EXTRACT_AND_RUN: '1' },
      }
    );
    appImageResult = {
      status: 'built',
      tool: appImageTool,
      path: appImagePath,
      sizeBytes: fs.statSync(appImagePath).size,
      zsyncUpdateInfo,
    };
  } else {
    appImageResult = {
      status: 'staged-appdir-only',
      reason: 'appimagetool not found in PATH',
      appDir: appDirPath,
      zsyncUpdateInfo,
    };
  }

  return {
    appDirPath,
    appImage: appImageResult,
  };
}

function validatePackagedOutputs(debResult, tarResult, appDirResult, { dryRunStage }) {
  const requiredDebPaths = [
    './opt/breeze-browser/breeze',
    ...(dryRunStage
      ? [
          './opt/breeze-browser/breeze-bin',
          './opt/breeze-browser/omni.ja',
          './opt/breeze-browser/application.ini',
        ]
      : []),
    './usr/bin/breeze',
    './usr/bin/breeze-browser',
    './etc/apparmor.d/breeze-browser',
    './usr/share/applications/breeze-browser.desktop',
    './usr/share/icons/hicolor/scalable/apps/breeze-browser.svg',
    ...ICON_SIZES.map((sz) => `./usr/share/icons/hicolor/${sz}x${sz}/apps/breeze-browser.png`),
  ];

  const contentsJoined = debResult.contentsLines.join('\n');
  const missingDebPaths = requiredDebPaths.filter((p) => !contentsJoined.includes(p));
  if (missingDebPaths.length > 0) {
    throw new Error(`.deb validation failed; missing paths: ${missingDebPaths.join(', ')}`);
  }
  if (!/Package:\s*breeze-browser/.test(debResult.infoText)) {
    throw new Error('.deb validation failed; dpkg-deb --info missing Package: breeze-browser');
  }
  if (tarResult.entriesCount < (dryRunStage ? 4 : 1)) {
    throw new Error(`.tar.xz validation failed; unexpected entry count ${tarResult.entriesCount}`);
  }
  for (const rel of [
    'AppRun',
    'breeze-browser.desktop',
    'breeze-browser.png',
    'breeze-browser.svg',
    '.DirIcon',
    'usr/bin/breeze',
    'usr/lib/breeze/breeze',
  ]) {
    if (!fs.existsSync(path.join(appDirResult.appDirPath, rel))) {
      throw new Error(`AppDir validation failed; missing ${rel}`);
    }
  }
  const desktopValidator = findCommandInPath('desktop-file-validate');
  if (desktopValidator) {
    runCmd(desktopValidator, [path.join(appDirResult.appDirPath, 'breeze-browser.desktop')]);
  }

  return {
    dpkgDebInfoOk: true,
    dpkgDebContentsOk: true,
    checkedDebPaths: requiredDebPaths.length,
    tarEntriesCount: tarResult.entriesCount,
    appDirLayoutOk: true,
    appDirDesktopValidated: Boolean(desktopValidator),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/package-gecko-linux.mjs [--dist=<dir>] [--out-dir=<dir>] [--version=<ver>] [--arch=<amd64|arm64>] [--dry-run-stage] [--keep-stage] [--json]'
    );
    return;
  }

  const { debArch, linuxArch } = resolveArchPair(opts.arch);
  const dryRunScratch = opts.dryRunStage
    ? path.join(ROOT, 'build', `.dry-run-gecko-${process.pid}-${Date.now()}`)
    : path.join(ROOT, 'build', `.pkg-scratch-${process.pid}-${Date.now()}`);

  const outDir = opts.dryRunStage
    ? path.join(dryRunScratch, 'out')
    : path.resolve(ROOT, opts.outDir);

  let cleanedUp = false;
  try {
    let distDir;
    let versionInfo;

    if (opts.dryRunStage) {
      versionInfo = resolvePackageVersion(opts.version, null);
      distDir = createSyntheticGeckoDist(path.join(dryRunScratch, 'dist', 'breeze'), versionInfo.version);
    } else {
      distDir = resolveInputDist(opts.dist);
      versionInfo = resolvePackageVersion(opts.version, distDir);
    }

    fs.mkdirSync(outDir, { recursive: true });
    fs.mkdirSync(dryRunScratch, { recursive: true });

    const debResult = buildDebPackage({
      distDir,
      outDir,
      stageDir: DEB_STAGE_DIR,
      version: versionInfo.version,
      debArch,
    });

    const tarResult = buildTarXzPackage({
      distDir,
      outDir,
      scratchRoot: dryRunScratch,
      version: versionInfo.version,
      linuxArch,
    });

    const appDirResult = buildAppDirAndImage({
      distDir,
      outDir,
      version: versionInfo.version,
      linuxArch,
    });

    const validation = validatePackagedOutputs(debResult, tarResult, appDirResult, {
      dryRunStage: opts.dryRunStage,
    });

    if (!opts.keepStage || opts.dryRunStage) {
      fs.rmSync(DEB_STAGE_DIR, { recursive: true, force: true });
    }
    if (opts.dryRunStage) {
      fs.rmSync(dryRunScratch, { recursive: true, force: true });
      cleanedUp = true;
    }

    const report = {
      ok: true,
      mode: opts.dryRunStage ? 'dry-run-stage' : 'package',
      version: versionInfo.version,
      geckoVersion: versionInfo.geckoVersion,
      arch: { deb: debArch, linux: linuxArch },
      inputDist: opts.dryRunStage ? '<synthetic-dry-run-stub>' : formatDisplayPath(distDir),
      outDir: opts.dryRunStage ? '<cleaned-dry-run-dir>' : formatDisplayPath(outDir),
      artifacts: {
        deb: {
          file: path.basename(debResult.path),
          path: opts.dryRunStage ? null : formatDisplayPath(debResult.path),
          sizeBytes: debResult.sizeBytes,
          installedSizeKiB: debResult.installedSizeKiB,
          contentsCount: debResult.contentsLines.length,
        },
        tarXz: {
          file: path.basename(tarResult.path),
          path: opts.dryRunStage ? null : formatDisplayPath(tarResult.path),
          sizeBytes: tarResult.sizeBytes,
          entriesCount: tarResult.entriesCount,
        },
        appDir: {
          dir: path.basename(appDirResult.appDirPath),
          path: opts.dryRunStage ? null : formatDisplayPath(appDirResult.appDirPath),
        },
        appImage: appDirResult.appImage.status === 'built'
          ? {
              ...appDirResult.appImage,
              path: opts.dryRunStage ? null : formatDisplayPath(appDirResult.appImage.path),
            }
          : {
              ...appDirResult.appImage,
              appDir: opts.dryRunStage ? null : formatDisplayPath(appDirResult.appImage.appDir),
            },
      },
      validation,
      cleanedUp: opts.dryRunStage ? cleanedUp : !opts.keepStage,
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    fs.rmSync(dryRunScratch, { recursive: true, force: true });
    if (opts.dryRunStage || !opts.keepStage) {
      fs.rmSync(DEB_STAGE_DIR, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exit(1);
}
