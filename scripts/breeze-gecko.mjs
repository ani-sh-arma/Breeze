#!/usr/bin/env node
/**
 * Breeze Gecko Fork Orchestrator (Zero-dependency companion to surfer.json)
 *
 * Commands:
 *   status        Inspect surfer.json pin, engine/ checkout, objdir binary, and patches
 *   fetch         Download & extract pinned upstream Firefox source tarball into engine/
 *   apply         Sync overlay/ into engine/, apply patches/*.patch, link artifact mozconfig
 *   build         Run `./mach build` (artifact build: downloads prebuilt C++/Rust binaries)
 *   build-faster  Sync overlay/ and run `./mach build faster` (2-10s JS/CSS/XHTML rebuild)
 *   run           Launch built Breeze binary with isolated profile under build/dev-profile
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SURFER_PATH = path.join(ROOT, 'surfer.json');
const ENGINE_DIR = path.join(ROOT, 'engine');
const OVERLAY_DIR = path.join(ROOT, 'overlay');
const PATCHES_DIR = path.join(ROOT, 'patches');

function loadSurfer() {
  return JSON.parse(fs.readFileSync(SURFER_PATH, 'utf8'));
}

function copyOverlayRecursive(srcDir, dstDir) {
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      count += copyOverlayRecursive(src, dst);
    } else {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      count++;
    }
  }
  return count;
}

function listPatches() {
  if (!fs.existsSync(PATCHES_DIR)) return [];
  return fs
    .readdirSync(PATCHES_DIR)
    .filter((f) => f.endsWith('.patch'))
    .sort()
    .map((f) => path.join(PATCHES_DIR, f));
}

function cmdStatus() {
  const surfer = loadSurfer();
  const engineExists = fs.existsSync(path.join(ENGINE_DIR, 'mach'));
  const artifactBin = path.join(ENGINE_DIR, 'obj-breeze-artifact', 'dist', 'bin', surfer.binaryName || 'breeze');
  const patches = listPatches();

  const status = {
    product: surfer.name,
    pinnedFirefoxVersion: surfer.version.version,
    sourceTarballUrl: surfer.version.sourceTarballUrl,
    engineBootstrapped: engineExists,
    artifactBinaryPresent: fs.existsSync(artifactBin),
    artifactBinaryPath: artifactBin,
    patchCount: patches.length,
    patches: patches.map((p) => path.basename(p)),
    mozconfigArtifact: fs.existsSync(path.join(ROOT, surfer.buildOptions.artifactMozconfig)),
    mozconfigRelease: fs.existsSync(path.join(ROOT, surfer.buildOptions.releaseMozconfig)),
  };

  console.log(JSON.stringify(status, null, 2));
}

function cmdFetch() {
  const surfer = loadSurfer();
  const ver = surfer.version.version;
  const url = surfer.version.sourceTarballUrl;
  const tarball = path.join(ROOT, 'build', `firefox-${ver}.source.tar.xz`);
  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });

  if (!fs.existsSync(tarball)) {
    console.log(`[breeze-gecko] Downloading ${url} -> ${tarball}`);
    execFileSync('curl', ['-fL', '--progress-bar', '-o', tarball, url], { stdio: 'inherit' });
  } else {
    console.log(`[breeze-gecko] Using cached tarball: ${tarball}`);
  }

  if (fs.existsSync(ENGINE_DIR)) {
    console.log('[breeze-gecko] engine/ already exists. Remove engine/ first to re-extract cleanly.');
    return;
  }

  fs.mkdirSync(ENGINE_DIR, { recursive: true });
  console.log(`[breeze-gecko] Extracting into ${ENGINE_DIR} (strip-components=1)...`);
  execFileSync('tar', ['-xf', tarball, '--strip-components=1', '-C', ENGINE_DIR], { stdio: 'inherit' });

  // Initialize local git repo for clean patch generation & zero-fuzz `git apply`
  execFileSync('git', ['init', '-q'], { cwd: ENGINE_DIR });
  execFileSync('git', ['add', '-A'], { cwd: ENGINE_DIR });
  execFileSync('git', ['-c', 'user.name=Breeze', '-c', 'user.email=dev@breeze.local', 'commit', '-q', '-m', `upstream: firefox ${ver}`], {
    cwd: ENGINE_DIR,
  });
  console.log(`[breeze-gecko] Upstream Firefox ${ver} ready in engine/`);
}

function cmdApply({ release = false } = {}) {
  if (!fs.existsSync(path.join(ENGINE_DIR, 'mach'))) {
    throw new Error('engine/ is not fetched yet. Run `node scripts/breeze-gecko.mjs fetch` first.');
  }
  const surfer = loadSurfer();
  const copied = copyOverlayRecursive(OVERLAY_DIR, ENGINE_DIR);
  console.log(`[breeze-gecko] Synced ${copied} overlay files into engine/`);

  const patches = listPatches();
  for (const patch of patches) {
    console.log(`[breeze-gecko] Applying ${path.basename(patch)}...`);
    execFileSync('git', ['apply', '--check', patch], { cwd: ENGINE_DIR, stdio: 'inherit' });
    execFileSync('git', ['apply', patch], { cwd: ENGINE_DIR, stdio: 'inherit' });
  }

  const mozSrc = path.join(
    ROOT,
    release ? surfer.buildOptions.releaseMozconfig : surfer.buildOptions.artifactMozconfig
  );
  fs.copyFileSync(mozSrc, path.join(ENGINE_DIR, 'mozconfig'));
  console.log(`[breeze-gecko] Installed ${path.relative(ROOT, mozSrc)} -> engine/mozconfig`);
}

function runMach(args) {
  if (!fs.existsSync(path.join(ENGINE_DIR, 'mach'))) {
    throw new Error('engine/ is not fetched yet. Run `node scripts/breeze-gecko.mjs fetch` first.');
  }
  const res = spawnSync('./mach', args, { cwd: ENGINE_DIR, stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

const cmd = process.argv[2] || 'status';
switch (cmd) {
  case 'status':
    cmdStatus();
    break;
  case 'fetch':
    cmdFetch();
    break;
  case 'apply':
    cmdApply({ release: process.argv.includes('--release') });
    break;
  case 'build':
    cmdApply();
    runMach(['build']);
    break;
  case 'build-faster':
    copyOverlayRecursive(OVERLAY_DIR, ENGINE_DIR);
    runMach(['build', 'faster']);
    break;
  case 'run': {
    const devProf = path.join(ROOT, 'build', 'dev-profile');
    fs.mkdirSync(devProf, { recursive: true });
    runMach(['run', '--', '--no-remote', '-profile', devProf]);
    break;
  }
  default:
    console.error(`Unknown command: ${cmd}. Use: status | fetch | apply | build | build-faster | run`);
    process.exit(1);
}
