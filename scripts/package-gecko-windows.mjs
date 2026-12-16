#!/usr/bin/env node
/**
 * Breeze Gecko Windows Branding Validator & Packager
 *
 * Usage:
 *   node scripts/package-gecko-windows.mjs --dry-run-stage
 *   node scripts/package-gecko-windows.mjs [--dist=<dir>] [--out-dir=<dir>] [--arch=x86_64] [--version=<ver>]
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRANDING_DIR = path.join(ROOT, 'overlay', 'browser', 'branding', 'breeze');

function parseArgs(argv) {
  const opts = {
    arch: 'x86_64',
    dist: null,
    outDir: path.join(ROOT, 'build', 'release'),
    version: null,
    dryRunStage: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run-stage') opts.dryRunStage = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--arch=')) opts.arch = arg.slice('--arch='.length);
    else if (arg === '--arch' && argv[i + 1]) opts.arch = argv[++i];
    else if (arg.startsWith('--dist=')) opts.dist = arg.slice('--dist='.length);
    else if (arg === '--dist' && argv[i + 1]) opts.dist = argv[++i];
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith('--version=')) opts.version = arg.slice('--version='.length);
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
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

function validateIcoFile(filePath) {
  assert.ok(fs.existsSync(filePath), `Missing Windows ICO: ${path.relative(ROOT, filePath)}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 22, `Truncated ICO: ${path.relative(ROOT, filePath)}`);
  assert.equal(buf.readUInt16LE(0), 0, `Invalid ICO reserved header in ${path.basename(filePath)}`);
  assert.equal(buf.readUInt16LE(2), 1, `Invalid ICO type header in ${path.basename(filePath)}`);
  const count = buf.readUInt16LE(4);
  assert.ok(count >= 1, `Empty ICO image directory in ${path.basename(filePath)}`);
  return { file: path.relative(ROOT, filePath), sizeBytes: buf.length, iconCount: count };
}

function validateBmpFile(filePath, expectedWidth, expectedHeight) {
  assert.ok(fs.existsSync(filePath), `Missing Windows BMP: ${path.relative(ROOT, filePath)}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 26, `Truncated BMP: ${path.relative(ROOT, filePath)}`);
  assert.equal(buf.subarray(0, 2).toString('latin1'), 'BM', `Invalid BMP magic in ${path.basename(filePath)}`);
  const width = buf.readInt32LE(18);
  const height = Math.abs(buf.readInt32LE(22));
  assert.equal(width, expectedWidth, `${path.basename(filePath)} width mismatch (${width} != ${expectedWidth})`);
  assert.equal(height, expectedHeight, `${path.basename(filePath)} height mismatch (${height} != ${expectedHeight})`);
  return { file: path.relative(ROOT, filePath), sizeBytes: buf.length, width, height };
}

function validatePng(filePath, expectedWidth, expectedHeight) {
  assert.ok(fs.existsSync(filePath), `Missing VisualElements PNG: ${path.relative(ROOT, filePath)}`);
  const buf = fs.readFileSync(filePath);
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG), `Invalid PNG signature: ${path.basename(filePath)}`);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  assert.equal(width, expectedWidth, `${path.basename(filePath)} width mismatch`);
  assert.equal(height, expectedHeight, `${path.basename(filePath)} height mismatch`);
  return { file: path.relative(ROOT, filePath), sizeBytes: buf.length, width, height };
}

function dryRunValidate() {
  const mozPath = path.join(ROOT, 'configs', 'mozconfig.windows');
  assert.ok(fs.existsSync(mozPath), 'Missing configs/mozconfig.windows');
  const mozText = fs.readFileSync(mozPath, 'utf8');
  assert.match(mozText, /--enable-default-toolkit=cairo-windows/);
  assert.match(mozText, /--with-branding=browser\/branding\/breeze/);

  const nsiPath = path.join(BRANDING_DIR, 'branding.nsi');
  assert.ok(fs.existsSync(nsiPath), 'Missing overlay/browser/branding/breeze/branding.nsi');
  const nsiText = fs.readFileSync(nsiPath, 'utf8');
  for (const sym of [
    'BrandFullNameInternal',
    'BrandFullName',
    'CompanyName',
    'URLInfoAbout',
    'HelpLink',
    'URLManualDownload',
    'URLSystemRequirements',
    'Channel',
    'COMMON_BACKGROUND_COLOR',
  ]) {
    assert.ok(nsiText.includes(`!define ${sym}`), `branding.nsi missing !define ${sym}`);
  }
  const nsiCodeOnly = nsiText
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  assert.ok(
    !/Mozilla Developer Preview|mozilla\.org/i.test(nsiCodeOnly),
    'branding.nsi must not retain Mozilla branding URLs/names'
  );

  for (const manifest of ['firefox.VisualElementsManifest.xml', 'private_browsing.VisualElementsManifest.xml']) {
    const p = path.join(BRANDING_DIR, manifest);
    assert.ok(fs.existsSync(p), `Missing ${manifest}`);
    const xml = fs.readFileSync(p, 'utf8');
    assert.match(xml, /BackgroundColor='#0d1117'/i);
  }

  const icons = [
    'firefox.ico',
    'firefox64.ico',
    'document.ico',
    'document_pdf.ico',
    'newwindow.ico',
    'newtab.ico',
    'pbmode.ico',
  ].map((f) => validateIcoFile(path.join(BRANDING_DIR, f)));

  const tiles = [
    validatePng(path.join(BRANDING_DIR, 'VisualElements_150.png'), 300, 300),
    validatePng(path.join(BRANDING_DIR, 'VisualElements_70.png'), 142, 142),
    validatePng(path.join(BRANDING_DIR, 'PrivateBrowsing_150.png'), 300, 300),
    validatePng(path.join(BRANDING_DIR, 'PrivateBrowsing_70.png'), 142, 142),
  ];

  const bmps = [
    validateBmpFile(path.join(BRANDING_DIR, 'wizHeader.bmp'), 150, 57),
    validateBmpFile(path.join(BRANDING_DIR, 'wizHeaderRTL.bmp'), 150, 57),
    validateBmpFile(path.join(BRANDING_DIR, 'wizWatermark.bmp'), 164, 314),
  ];

  return {
    ok: true,
    mode: 'dry-run-stage',
    platform: 'windows',
    mozconfig: 'configs/mozconfig.windows',
    icons,
    tiles,
    bmps,
  };
}

function packageWindowsBuild(opts) {
  const surfer = JSON.parse(fs.readFileSync(path.join(ROOT, 'surfer.json'), 'utf8'));
  const ver = String(opts.version || surfer?.brands?.release?.release?.displayVersion || '0.1.0-gecko').replace(
    /[^0-9A-Za-z.+~-]/g,
    '-'
  );
  const distDir = opts.dist
    ? path.resolve(ROOT, opts.dist)
    : path.join(ROOT, 'engine', 'obj-breeze-windows', 'dist');
  assert.ok(fs.existsSync(distDir), `Windows dist directory not found: ${distDir}`);

  fs.mkdirSync(opts.outDir, { recursive: true });
  const staged = [];

  const seaDir = path.join(distDir, 'install', 'sea');
  if (fs.existsSync(seaDir)) {
    const exe = fs.readdirSync(seaDir).find((f) => f.endsWith('.exe'));
    if (exe) {
      const destExe = path.join(opts.outDir, `breeze-browser_${ver}_windows_${opts.arch}_setup.exe`);
      fs.copyFileSync(path.join(seaDir, exe), destExe);
      staged.push({
        type: 'installer',
        artifact: path.relative(ROOT, destExe),
        sizeBytes: fs.statSync(destExe).size,
        sha256: sha256File(destExe),
      });
    }
  }

  const zip = fs.readdirSync(distDir).find((f) => f.endsWith('.zip'));
  if (zip) {
    const destZip = path.join(opts.outDir, `breeze-browser_${ver}_windows_${opts.arch}_portable.zip`);
    fs.copyFileSync(path.join(distDir, zip), destZip);
    staged.push({
      type: 'portable',
      artifact: path.relative(ROOT, destZip),
      sizeBytes: fs.statSync(destZip).size,
      sha256: sha256File(destZip),
    });
  }

  assert.ok(staged.length > 0, `No Windows .exe installer or portable .zip found under ${distDir}`);
  return { ok: true, mode: 'package', arch: opts.arch, artifacts: staged };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/package-gecko-windows.mjs [--dry-run-stage] [--dist=<dir>] [--out-dir=<dir>] [--arch=x86_64]');
    return;
  }
  const report = opts.dryRunStage ? dryRunValidate() : packageWindowsBuild(opts);
  console.log(JSON.stringify(report, null, 2));
}

try {
  main();
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
  process.exit(1);
}
