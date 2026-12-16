#!/usr/bin/env node
/**
 * Breeze Gecko macOS Asset Preparer & Packager
 *
 * Commands / Modes:
 *   --prepare-assets   On macOS, generates Assets.car via `xcrun actool` into engine branding dir.
 *   --unify            On macOS, merges arm64 & x86_64 `.app` bundles via Firefox's `unify.py`.
 *   --dry-run-stage    Runs on any OS (incl. Linux CI) to validate macOS mozconfig & branding assets.
 *   (default)          Packages built `.dmg` / `.tar.*` from `engine/obj-breeze-macos-<arch>/dist/` into `build/release/`.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRANDING_DIR = path.join(ROOT, 'overlay', 'browser', 'branding', 'breeze');

function parseArgs(argv) {
  const opts = {
    arch: process.env.BREEZE_MACOS_ARCH || (process.arch === 'arm64' ? 'arm64' : 'x86_64'),
    dist: null,
    outDir: path.join(ROOT, 'build', 'release'),
    version: null,
    prepareAssets: false,
    unify: false,
    arm64App: null,
    x86_64App: null,
    dryRunStage: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--prepare-assets') opts.prepareAssets = true;
    else if (arg === '--unify') opts.unify = true;
    else if (arg === '--dry-run-stage') opts.dryRunStage = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--arch=')) opts.arch = arg.slice('--arch='.length);
    else if (arg === '--arch' && argv[i + 1]) opts.arch = argv[++i];
    else if (arg.startsWith('--dist=')) opts.dist = arg.slice('--dist='.length);
    else if (arg === '--dist' && argv[i + 1]) opts.dist = argv[++i];
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length);
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg.startsWith('--arm64=')) opts.arm64App = arg.slice('--arm64='.length);
    else if (arg.startsWith('--x86_64=')) opts.x86_64App = arg.slice('--x86_64='.length);
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

function sha256File(filePath) {
  const hash = createSha();
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function createSha() {
  return crypto.createHash('sha256');
}

function validateIcnsFile(filePath) {
  assert.ok(fs.existsSync(filePath), `Missing macOS icon: ${path.relative(ROOT, filePath)}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 16, `Empty .icns file: ${path.relative(ROOT, filePath)}`);
  assert.equal(buf.subarray(0, 4).toString('latin1'), 'icns', `Invalid .icns magic header in ${path.relative(ROOT, filePath)}`);
  const totalLen = buf.readUInt32BE(4);
  assert.equal(totalLen, buf.length, `.icns declared length mismatch in ${path.relative(ROOT, filePath)}`);

  const tags = [];
  let pos = 8;
  while (pos < buf.length) {
    assert.ok(pos + 8 <= buf.length, `Truncated .icns chunk header in ${path.relative(ROOT, filePath)}`);
    const tag = buf.subarray(pos, pos + 4).toString('latin1');
    const chunkLen = buf.readUInt32BE(pos + 4);
    assert.ok(chunkLen >= 8 && pos + chunkLen <= buf.length, `Invalid .icns chunk size ${chunkLen} for ${tag}`);
    tags.push(tag);
    pos += chunkLen;
  }
  for (const required of ['icp4', 'icp5', 'icp6', 'ic07', 'ic08', 'ic09']) {
    assert.ok(tags.includes(required), `${path.basename(filePath)} missing required chunk "${required}" (found: ${tags.join(', ')})`);
  }
  return { file: path.relative(ROOT, filePath), sizeBytes: buf.length, chunks: tags };
}

function validatePngHeaderAndDims(filePath, expectedWidth, expectedHeight) {
  assert.ok(fs.existsSync(filePath), `Missing PNG asset: ${path.relative(ROOT, filePath)}`);
  const buf = fs.readFileSync(filePath);
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG), `Invalid PNG signature: ${path.relative(ROOT, filePath)}`);
  assert.equal(buf.subarray(12, 16).toString('latin1'), 'IHDR', `Missing PNG IHDR: ${path.relative(ROOT, filePath)}`);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (expectedWidth !== undefined) assert.equal(width, expectedWidth, `${path.basename(filePath)} width mismatch`);
  if (expectedHeight !== undefined) assert.equal(height, expectedHeight, `${path.basename(filePath)} height mismatch`);
  return { file: path.relative(ROOT, filePath), sizeBytes: buf.length, width, height };
}

function dryRunValidate() {
  const mozPath = path.join(ROOT, 'configs', 'mozconfig.macos');
  assert.ok(fs.existsSync(mozPath), 'Missing configs/mozconfig.macos');
  const mozText = fs.readFileSync(mozPath, 'utf8');
  assert.match(mozText, /--enable-default-toolkit=cairo-cocoa/);
  assert.match(mozText, /--with-branding=browser\/branding\/breeze/);

  const confPath = path.join(BRANDING_DIR, 'configure.sh');
  assert.ok(fs.existsSync(confPath), 'Missing overlay/browser/branding/breeze/configure.sh');
  const confText = fs.readFileSync(confPath, 'utf8');
  assert.match(confText, /MOZ_MACBUNDLE_ID=/);

  const icns = ['firefox.icns', 'disk.icns', 'document.icns'].map((f) =>
    validateIcnsFile(path.join(BRANDING_DIR, f))
  );
  const background = validatePngHeaderAndDims(path.join(BRANDING_DIR, 'background.png'), 1440, 880);
  const dsstorePath = path.join(BRANDING_DIR, 'dsstore');
  assert.ok(fs.existsSync(dsstorePath) && fs.statSync(dsstorePath).size > 0, 'Missing or empty macOS dsstore');

  return {
    ok: true,
    mode: 'dry-run-stage',
    platform: 'macos',
    mozconfig: 'configs/mozconfig.macos',
    icons: icns,
    background,
    dsstoreBytes: fs.statSync(dsstorePath).size,
    actoolAssetsCarNote: 'Compiled on macOS runners via `node scripts/package-gecko-macos.mjs --prepare-assets`',
  };
}

function prepareAssetsCar() {
  if (process.platform !== 'darwin') {
    throw new Error('--prepare-assets requires macOS with Xcode `xcrun actool` installed.');
  }
  const targetBranding = fs.existsSync(path.join(ROOT, 'engine', 'browser', 'branding', 'breeze'))
    ? path.join(ROOT, 'engine', 'browser', 'branding', 'breeze')
    : BRANDING_DIR;
  const scratch = path.join(ROOT, 'build', 'macos-actool-scratch');
  const iconsetDir = path.join(scratch, 'Breeze.xcassets', 'AppIcon.appiconset');
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(iconsetDir, { recursive: true });

  const iconMappings = [
    ['16', '1x', 16, path.join(BRANDING_DIR, 'default16.png')],
    ['16', '2x', 32, path.join(BRANDING_DIR, 'default32.png')],
    ['32', '1x', 32, path.join(BRANDING_DIR, 'default32.png')],
    ['32', '2x', 64, path.join(BRANDING_DIR, 'default64.png')],
    ['128', '1x', 128, path.join(ROOT, 'assets', 'icons', '128x128.png')],
    ['128', '2x', 256, path.join(ROOT, 'assets', 'icons', '256x256.png')],
    ['256', '1x', 256, path.join(ROOT, 'assets', 'icons', '256x256.png')],
    ['256', '2x', 512, path.join(ROOT, 'assets', 'icons', '512x512.png')],
    ['512', '1x', 512, path.join(ROOT, 'assets', 'icons', '512x512.png')],
    ['512', '2x', 512, path.join(ROOT, 'assets', 'icons', '512x512.png')],
  ];
  const images = [];
  for (const [sz, scale, px, srcPath] of iconMappings) {
    const filename = `icon_${sz}x${sz}@${scale}.png`;
    if (px === 512 && scale === '2x') {
      spawnSync('sips', ['-z', '1024', '1024', srcPath, '--out', path.join(iconsetDir, filename)], { stdio: 'inherit' });
    } else {
      fs.copyFileSync(srcPath, path.join(iconsetDir, filename));
    }
    images.push({ idiom: 'mac', size: `${sz}x${sz}`, scale, filename });
  }
  fs.writeFileSync(
    path.join(iconsetDir, 'Contents.json'),
    JSON.stringify({ images, info: { author: 'xcode', version: 1 } }, null, 2),
    'utf8'
  );

  const partialPlist = path.join(scratch, 'partial-Info.plist');
  execFileSync(
    'xcrun',
    [
      'actool',
      path.join(scratch, 'Breeze.xcassets'),
      '--compile',
      targetBranding,
      '--platform',
      'macosx',
      '--minimum-deployment-target',
      '11.0',
      '--app-icon',
      'AppIcon',
      '--output-partial-info-plist',
      partialPlist,
    ],
    { stdio: 'inherit' }
  );
  const assetsCar = path.join(targetBranding, 'Assets.car');
  assert.ok(fs.existsSync(assetsCar), 'xcrun actool did not emit Assets.car');
  return { ok: true, mode: 'prepare-assets', assetsCar: path.relative(ROOT, assetsCar) };
}

function packageMacosBuild(opts) {
  const surfer = JSON.parse(fs.readFileSync(path.join(ROOT, 'surfer.json'), 'utf8'));
  const ver = String(opts.version || surfer?.brands?.release?.release?.displayVersion || '0.1.0-gecko').replace(
    /[^0-9A-Za-z.+~-]/g,
    '-'
  );

  if (opts.unify) {
    if (process.platform !== 'darwin') {
      throw new Error('--unify requires macOS (`unify.py` + `hdiutil`).');
    }
    assert.ok(opts.arm64App && opts.x86_64App, '--unify requires both --arm64=<app> and --x86_64=<app>');
    fs.mkdirSync(opts.outDir, { recursive: true });
    const stageDir = path.join(ROOT, 'build', 'macos-universal-stage');
    const outApp = path.join(stageDir, 'Breeze.app');
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    execFileSync('python3', [
      path.join(ROOT, 'engine', 'toolkit', 'mozapps', 'installer', 'unify.py'),
      opts.x86_64App,
      opts.arm64App,
      outApp,
    ], { stdio: 'inherit' });
    const dmgOut = path.join(opts.outDir, `breeze-browser_${ver}_macos_universal.dmg`);
    execFileSync('hdiutil', ['create', '-volname', 'Breeze', '-srcfolder', stageDir, '-ov', '-format', 'UDZO', dmgOut], {
      stdio: 'inherit',
    });
    return {
      ok: true,
      mode: 'unify',
      artifact: path.relative(ROOT, dmgOut),
      sha256: sha256File(dmgOut),
    };
  }

  const distDir = opts.dist
    ? path.resolve(ROOT, opts.dist)
    : path.join(ROOT, 'engine', `obj-breeze-macos-${opts.arch}`, 'dist');
  assert.ok(fs.existsSync(distDir), `macOS dist directory not found: ${distDir}`);

  fs.mkdirSync(opts.outDir, { recursive: true });
  const entries = fs.readdirSync(distDir);
  const dmg = entries.find((f) => f.endsWith('.dmg'));
  const tar = entries.find((f) => /\.tar\.(?:bz2|xz|gz)$/.test(f));
  const picked = dmg || tar;
  assert.ok(picked, `No .dmg or .tar.* package found in ${distDir}`);

  const ext = dmg ? '.dmg' : picked.slice(picked.indexOf('.tar.'));
  const destName = `breeze-browser_${ver}_macos_${opts.arch}${ext}`;
  const destPath = path.join(opts.outDir, destName);
  fs.copyFileSync(path.join(distDir, picked), destPath);

  return {
    ok: true,
    mode: 'package',
    arch: opts.arch,
    source: path.relative(ROOT, path.join(distDir, picked)),
    artifact: path.relative(ROOT, destPath),
    sizeBytes: fs.statSync(destPath).size,
    sha256: sha256File(destPath),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/package-gecko-macos.mjs [--dry-run-stage] [--prepare-assets] [--arch=arm64|x86_64] [--unify --arm64=... --x86_64=...]');
    return;
  }

  let report;
  if (opts.dryRunStage) {
    report = dryRunValidate();
  } else if (opts.prepareAssets) {
    report = prepareAssetsCar();
  } else {
    report = packageMacosBuild(opts);
  }
  console.log(JSON.stringify(report, null, 2));
}

try {
  main();
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
  process.exit(1);
}
