#!/usr/bin/env node
/**
 * Breeze Browser — Ubuntu 26.04 APT Repository Publisher
 *
 * Builds a valid Debian/Ubuntu APT repository layout from built `.deb` files:
 *   - pool/main/b/breeze-browser/<file>.deb
 *   - dists/stable/main/binary-<arch>/Packages & Packages.gz
 *   - dists/stable/Release (with MD5Sum and SHA256 indexes)
 *   - Optional GPG signing: Release.gpg, InRelease, breeze-browser-archive-keyring.gpg
 *   - Rendered DEB822 source template: breeze-browser.sources
 *
 * Usage:
 *   node scripts/publish-apt-repo.mjs [--deb-dir=<dir>] [--out-dir=<dir>]
 *     [--repo-url=<url>] [--gpg-key-id=<key>] [--dry-run-stage] [--json]
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DEB_DIR = path.join(ROOT, 'build', 'release');
const DEFAULT_OUT_DIR = path.join(ROOT, 'build', 'apt-repo');
const DEFAULT_REPO_URL = 'https://ani-sh-arma.github.io/Breeze/apt';
const SOURCES_TEMPLATE_PATH = path.join(
  ROOT,
  'packaging',
  'ubuntu26',
  'breeze-browser.sources.in'
);
const POOL_SUBDIR = path.join('pool', 'main', 'b', 'breeze-browser');

function parseArgs(argv) {
  const opts = {
    debDir: DEFAULT_DEB_DIR,
    outDir: DEFAULT_OUT_DIR,
    repoUrl: DEFAULT_REPO_URL,
    gpgKeyId: process.env.BREEZE_APT_GPG_KEY_ID || '',
    dryRunStage: false,
    json: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run-stage') opts.dryRunStage = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--deb-dir=')) opts.debDir = arg.slice('--deb-dir='.length);
    else if (arg === '--deb-dir' && argv[i + 1]) opts.debDir = argv[++i];
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith('--repo-url=')) opts.repoUrl = arg.slice('--repo-url='.length);
    else if (arg === '--repo-url' && argv[i + 1]) opts.repoUrl = argv[++i];
    else if (arg.startsWith('--gpg-key-id=')) opts.gpgKeyId = arg.slice('--gpg-key-id='.length);
    else if (arg === '--gpg-key-id' && argv[i + 1]) opts.gpgKeyId = argv[++i];
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

function findCommandInPath(name) {
  const res = spawnSync('which', [name], { encoding: 'utf8' });
  if (res.status === 0) {
    const hit = res.stdout.trim().split(/\r?\n/)[0];
    return hit || null;
  }
  return null;
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
  if (res.error) {
    throw new Error(`Failed to run ${cmd}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim();
    throw new Error(`${cmd} ${args.join(' ')} exited with code ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return res.stdout;
}

function hashBuffer(buf, alg) {
  return crypto.createHash(alg).update(buf).digest('hex');
}

function createSyntheticDeb(scratchDir) {
  const pkgJsonPath = path.join(ROOT, 'package.json');
  const pkgVersion = fs.existsSync(pkgJsonPath)
    ? JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version || '1.0.0'
    : '1.0.0';

  const stageDir = path.join(scratchDir, 'deb-stage');
  const debianDir = path.join(stageDir, 'DEBIAN');
  const binDir = path.join(stageDir, 'usr', 'bin');
  fs.mkdirSync(debianDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const stubBin = path.join(binDir, 'breeze-browser');
  fs.writeFileSync(stubBin, '#!/bin/sh\necho "Breeze dry-run stub"\n', { mode: 0o755 });

  const control = [
    'Package: breeze-browser',
    `Version: ${pkgVersion}`,
    'Section: web',
    'Priority: optional',
    'Architecture: amd64',
    'Maintainer: Breeze Browser <hello@breezebrowser.app>',
    'Homepage: https://github.com/ani-sh-arma/Breeze',
    'Description: Minimal, fast, privacy-first Gecko web browser (dry-run stub)',
    ' Synthetic package created by scripts/publish-apt-repo.mjs --dry-run-stage.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(debianDir, 'control'), control, { mode: 0o644 });

  const debDir = path.join(scratchDir, 'debs');
  fs.mkdirSync(debDir, { recursive: true });
  const debPath = path.join(debDir, `breeze-browser_${pkgVersion}_amd64.deb`);
  runCmd('dpkg-deb', ['--build', '--root-owner-group', stageDir, debPath]);
  return { debDir, debPath, version: pkgVersion };
}

function generatePackagesPureJs(outDir, poolFiles) {
  const stanzas = [];
  for (const debFile of poolFiles) {
    const absPath = path.join(outDir, POOL_SUBDIR, debFile);
    const controlText = runCmd('dpkg-deb', ['-f', absPath]).trimEnd();
    const buf = fs.readFileSync(absPath);
    const relFilename = path.posix.join('pool', 'main', 'b', 'breeze-browser', debFile);
    const stanza = [
      controlText,
      `Filename: ${relFilename}`,
      `Size: ${buf.length}`,
      `MD5sum: ${hashBuffer(buf, 'md5')}`,
      `SHA256: ${hashBuffer(buf, 'sha256')}`,
      '',
    ].join('\n');
    stanzas.push(stanza);
  }
  return stanzas.length > 0 ? `${stanzas.join('\n')}` : '';
}

function buildPackagesIndex({ outDir, poolFiles, arch }) {
  const binaryDir = path.join(outDir, 'dists', 'stable', 'main', `binary-${arch}`);
  fs.mkdirSync(binaryDir, { recursive: true });

  const scanTool = findCommandInPath('dpkg-scanpackages');
  let packagesText;
  let generator;

  if (scanTool) {
    const relPool = path.posix.join('pool', 'main', 'b', 'breeze-browser');
    packagesText = runCmd(scanTool, ['--multiversion', relPool], { cwd: outDir });
    generator = 'dpkg-scanpackages';
  } else {
    packagesText = generatePackagesPureJs(outDir, poolFiles);
    generator = 'pure-js-dpkg-deb';
  }

  const packagesBuf = Buffer.from(packagesText, 'utf8');
  const packagesGzBuf = zlib.gzipSync(packagesBuf);

  const packagesPath = path.join(binaryDir, 'Packages');
  const packagesGzPath = path.join(binaryDir, 'Packages.gz');
  fs.writeFileSync(packagesPath, packagesBuf);
  fs.writeFileSync(packagesGzPath, packagesGzBuf);

  return {
    generator,
    packagesPath,
    packagesGzPath,
    packagesBuf,
    packagesGzBuf,
  };
}

function buildReleaseFile({ outDir, arch, packagesBuf, packagesGzBuf }) {
  const relPackages = path.posix.join('main', `binary-${arch}`, 'Packages');
  const relPackagesGz = path.posix.join('main', `binary-${arch}`, 'Packages.gz');

  const entries = [
    { relPath: relPackages, buf: packagesBuf },
    { relPath: relPackagesGz, buf: packagesGzBuf },
  ];

  const md5Lines = entries.map(
    (e) => ` ${hashBuffer(e.buf, 'md5')} ${e.buf.length} ${e.relPath}`
  );
  const sha256Lines = entries.map(
    (e) => ` ${hashBuffer(e.buf, 'sha256')} ${e.buf.length} ${e.relPath}`
  );

  const releaseText = [
    'Origin: Breeze Browser',
    'Label: Breeze',
    'Suite: stable',
    'Codename: stable',
    `Date: ${new Date().toUTCString()}`,
    `Architectures: ${arch}`,
    'Components: main',
    'Description: Breeze Browser APT Repository',
    'MD5Sum:',
    ...md5Lines,
    'SHA256:',
    ...sha256Lines,
    '',
  ].join('\n');

  const releasePath = path.join(outDir, 'dists', 'stable', 'Release');
  fs.writeFileSync(releasePath, releaseText, 'utf8');
  return { releasePath, releaseText };
}

function signReleaseIfConfigured({ outDir, releasePath, gpgKeyId }) {
  if (!gpgKeyId) {
    return { signed: false, reason: 'no gpg key id provided' };
  }
  const gpgTool = findCommandInPath('gpg');
  if (!gpgTool) {
    return { signed: false, reason: 'gpg not found in PATH' };
  }

  const distDir = path.dirname(releasePath);
  const releaseGpgPath = path.join(distDir, 'Release.gpg');
  const inReleasePath = path.join(distDir, 'InRelease');
  const keyringPath = path.join(outDir, 'breeze-browser-archive-keyring.gpg');

  runCmd(gpgTool, [
    '--batch',
    '--yes',
    '--armor',
    '--local-user',
    gpgKeyId,
    '--detach-sign',
    '--output',
    releaseGpgPath,
    releasePath,
  ]);
  runCmd(gpgTool, [
    '--batch',
    '--yes',
    '--armor',
    '--local-user',
    gpgKeyId,
    '--clearsign',
    '--output',
    inReleasePath,
    releasePath,
  ]);

  const exportRes = spawnSync(gpgTool, ['--batch', '--yes', '--export', gpgKeyId], {
    maxBuffer: 8 * 1024 * 1024,
  });
  if (exportRes.status !== 0 || !exportRes.stdout || exportRes.stdout.length === 0) {
    throw new Error(`gpg --export ${gpgKeyId} failed or produced empty keyring`);
  }
  fs.writeFileSync(keyringPath, exportRes.stdout);

  return {
    signed: true,
    keyId: gpgKeyId,
    releaseGpgPath,
    inReleasePath,
    keyringPath,
  };
}

function renderSourcesFile({ outDir, repoUrl }) {
  if (!fs.existsSync(SOURCES_TEMPLATE_PATH)) {
    throw new Error(`Missing template: ${SOURCES_TEMPLATE_PATH}`);
  }
  const template = fs.readFileSync(SOURCES_TEMPLATE_PATH, 'utf8');
  const cleanUrl = repoUrl.trim().replace(/\/+$/, '');
  const rendered = template.replace(/@APT_REPO_URL@/g, cleanUrl);
  const sourcesPath = path.join(outDir, 'breeze-browser.sources');
  fs.writeFileSync(sourcesPath, rendered, 'utf8');
  return { sourcesPath, rendered, repoUrl: cleanUrl };
}

function validateAptRepo({ outDir, arch, repoUrl, poolFiles }) {
  const packagesPath = path.join(outDir, 'dists', 'stable', 'main', `binary-${arch}`, 'Packages');
  const packagesGzPath = path.join(outDir, 'dists', 'stable', 'main', `binary-${arch}`, 'Packages.gz');
  const releasePath = path.join(outDir, 'dists', 'stable', 'Release');
  const sourcesPath = path.join(outDir, 'breeze-browser.sources');

  for (const debFile of poolFiles) {
    if (!fs.existsSync(path.join(outDir, POOL_SUBDIR, debFile))) {
      throw new Error(`Missing pooled .deb: ${debFile}`);
    }
  }

  const packagesBuf = fs.readFileSync(packagesPath);
  const packagesText = packagesBuf.toString('utf8');
  for (const token of ['Package: breeze-browser', 'Filename:', 'Size:', 'MD5sum:', 'SHA256:']) {
    if (!packagesText.includes(token)) {
      throw new Error(`Packages index missing required field: ${token}`);
    }
  }

  const gunzipped = zlib.gunzipSync(fs.readFileSync(packagesGzPath));
  if (!gunzipped.equals(packagesBuf)) {
    throw new Error('Packages.gz does not decompress identically to Packages');
  }

  const releaseText = fs.readFileSync(releasePath, 'utf8');
  for (const header of [
    'Origin: Breeze Browser',
    'Label: Breeze',
    'Suite: stable',
    'Codename: stable',
    `Architectures: ${arch}`,
    'Components: main',
    'MD5Sum:',
    'SHA256:',
  ]) {
    if (!releaseText.includes(header)) {
      throw new Error(`Release file missing required header: ${header}`);
    }
  }

  // Verify SHA256 lines in Release match actual files on disk
  const shaSectionMatch = releaseText.match(/SHA256:\n([\s\S]*?)(?:\n\S|$)/);
  if (!shaSectionMatch) {
    throw new Error('Release file SHA256 section missing or malformed');
  }
  const shaEntries = shaSectionMatch[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (shaEntries.length < 2) {
    throw new Error('Release file SHA256 section must list Packages and Packages.gz');
  }
  for (const line of shaEntries) {
    const [expectedHash, expectedSize, relPath] = line.split(/\s+/);
    const fileBuf = fs.readFileSync(path.join(outDir, 'dists', 'stable', relPath));
    const actualHash = hashBuffer(fileBuf, 'sha256');
    if (actualHash !== expectedHash || String(fileBuf.length) !== expectedSize) {
      throw new Error(`Release SHA256 mismatch for ${relPath}`);
    }
  }

  const sourcesText = fs.readFileSync(sourcesPath, 'utf8');
  if (sourcesText.includes('@APT_REPO_URL@') || !sourcesText.includes(repoUrl)) {
    throw new Error('breeze-browser.sources failed template rendering check');
  }

  return {
    poolCount: poolFiles.length,
    packagesBytes: packagesBuf.length,
    packagesGzBytes: fs.statSync(packagesGzPath).size,
    releaseSha256Verified: shaEntries.length,
    sourcesRenderedOk: true,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/publish-apt-repo.mjs [--deb-dir=<dir>] [--out-dir=<dir>] [--repo-url=<url>] [--gpg-key-id=<key>] [--dry-run-stage] [--json]'
    );
    return;
  }

  const arch = 'amd64';
  const scratchDir = opts.dryRunStage
    ? path.join(ROOT, 'build', `.apt-dry-run-${process.pid}-${Date.now()}`)
    : null;

  let debDir = path.resolve(ROOT, opts.debDir);
  let outDir = path.resolve(ROOT, opts.outDir);

  try {
    if (opts.dryRunStage) {
      fs.mkdirSync(scratchDir, { recursive: true });
      const synth = createSyntheticDeb(scratchDir);
      debDir = synth.debDir;
      outDir = path.join(scratchDir, 'apt-repo');
    }

    if (!fs.existsSync(debDir)) {
      throw new Error(`deb directory not found: ${debDir}`);
    }

    const sourceDebs = fs
      .readdirSync(debDir)
      .filter((f) => f.endsWith('.deb'))
      .sort();
    if (sourceDebs.length === 0) {
      throw new Error(`No .deb files found in ${debDir}`);
    }

    fs.rmSync(outDir, { recursive: true, force: true });
    const poolDir = path.join(outDir, POOL_SUBDIR);
    fs.mkdirSync(poolDir, { recursive: true });

    for (const file of sourceDebs) {
      fs.copyFileSync(path.join(debDir, file), path.join(poolDir, file));
    }

    const packagesInfo = buildPackagesIndex({
      outDir,
      poolFiles: sourceDebs,
      arch,
    });
    const releaseInfo = buildReleaseFile({
      outDir,
      arch,
      packagesBuf: packagesInfo.packagesBuf,
      packagesGzBuf: packagesInfo.packagesGzBuf,
    });
    const signingInfo = opts.dryRunStage
      ? { signed: false, reason: 'skipped in dry-run-stage' }
      : signReleaseIfConfigured({
          outDir,
          releasePath: releaseInfo.releasePath,
          gpgKeyId: opts.gpgKeyId,
        });
    const sourcesInfo = renderSourcesFile({
      outDir,
      repoUrl: opts.repoUrl,
    });
    const validation = validateAptRepo({
      outDir,
      arch,
      repoUrl: sourcesInfo.repoUrl,
      poolFiles: sourceDebs,
    });

    const report = {
      ok: true,
      mode: opts.dryRunStage ? 'dry-run-stage' : 'publish',
      arch,
      repoUrl: sourcesInfo.repoUrl,
      outDir: opts.dryRunStage ? '<cleaned-dry-run-dir>' : path.relative(ROOT, outDir) || outDir,
      packagesGenerator: packagesInfo.generator,
      debFiles: sourceDebs,
      signed: signingInfo.signed,
      signingDetail: signingInfo.signed
        ? { keyId: signingInfo.keyId }
        : { reason: signingInfo.reason },
      validation,
      cleanedUp: Boolean(opts.dryRunStage),
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (scratchDir) {
      fs.rmSync(scratchDir, { recursive: true, force: true });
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
