#!/usr/bin/env node
/**
 * Breeze Gecko Fork Orchestrator (Zero-dependency companion to surfer.json)
 *
 * Commands:
 *   status        Inspect surfer.json pin, engine/ checkout, objdir binary, and patches
 *   fetch         Download, verify SHA-256 & extract pinned upstream Firefox tarball into engine/
 *   apply         Reset tracked files, sync overlay/ (pruning removed files), apply patches/*.patch, link mozconfig
 *   build         Run `./mach build` (artifact build: downloads prebuilt C++/Rust binaries)
 *   build-faster  Sync overlay/ and run `./mach build faster` (2-10s JS/CSS/XHTML rebuild)
 *   package       Run `./mach package` inside engine/ to produce dist tarball
 *   run           Launch built Breeze binary with isolated profile under build/dev-profile
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SURFER_PATH = path.join(ROOT, 'surfer.json');
const ENGINE_DIR = path.join(ROOT, 'engine');
const OVERLAY_DIR = path.join(ROOT, 'overlay');
const PATCHES_DIR = path.join(ROOT, 'patches');
const OVERLAY_MANIFEST_PATH = path.join(ROOT, 'build', 'engine-overlay-manifest.json');

function loadSurfer() {
  return JSON.parse(fs.readFileSync(SURFER_PATH, 'utf8'));
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function listOverlayFiles(srcDir, prefix = '') {
  const relPaths = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      relPaths.push(...listOverlayFiles(full, rel));
    } else {
      relPaths.push(rel);
    }
  }
  return relPaths;
}

function syncOverlayIntoEngine() {
  if (!fs.existsSync(path.join(ENGINE_DIR, 'mach'))) {
    throw new Error('engine/ is not fetched yet. Run `node scripts/breeze-gecko.mjs fetch` first.');
  }
  const desiredRelPaths = listOverlayFiles(OVERLAY_DIR);
  const desiredSet = new Set(desiredRelPaths);

  // Prune previously synced overlay files that were removed from overlay/
  let pruned = 0;
  if (fs.existsSync(OVERLAY_MANIFEST_PATH)) {
    try {
      const prevList = JSON.parse(fs.readFileSync(OVERLAY_MANIFEST_PATH, 'utf8'));
      if (Array.isArray(prevList)) {
        for (const rel of prevList) {
          if (typeof rel !== 'string' || desiredSet.has(rel)) continue;
          const stalePath = path.resolve(ENGINE_DIR, rel);
          if (!stalePath.startsWith(ENGINE_DIR + path.sep)) continue;
          if (fs.existsSync(stalePath)) {
            fs.rmSync(stalePath, { force: true });
            pruned++;
          }
        }
      }
    } catch {
      // Ignore corrupt manifest and rebuild it cleanly below
    }
  }

  for (const rel of desiredRelPaths) {
    const src = path.join(OVERLAY_DIR, rel);
    const dst = path.join(ENGINE_DIR, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  fs.mkdirSync(path.dirname(OVERLAY_MANIFEST_PATH), { recursive: true });
  fs.writeFileSync(OVERLAY_MANIFEST_PATH, `${JSON.stringify(desiredRelPaths, null, 2)}\n`);
  return { copied: desiredRelPaths.length, pruned };
}

function listPatches() {
  if (!fs.existsSync(PATCHES_DIR)) return [];
  return fs
    .readdirSync(PATCHES_DIR)
    .filter((f) => f.endsWith('.patch'))
    .sort()
    .map((f) => path.join(PATCHES_DIR, f));
}

function ensureEngineGitRepo() {
  if (!fs.existsSync(path.join(ENGINE_DIR, 'mach'))) {
    throw new Error('engine/ is not fetched yet. Run `node scripts/breeze-gecko.mjs fetch` first.');
  }
  if (!fs.existsSync(path.join(ENGINE_DIR, '.git'))) {
    throw new Error('engine/.git is missing; cannot reset or apply patches safely.');
  }
}

function readUpstreamArtifactRevision() {
  const stampPath = path.join(ENGINE_DIR, 'sourcestamp.txt');
  if (!fs.existsSync(stampPath)) {
    return null;
  }
  const content = fs.readFileSync(stampPath, 'utf8');
  const match = content.match(/\/rev\/([0-9a-f]{40})\b/i);
  return match ? match[1] : null;
}

function cmdStatus() {
  const surfer = loadSurfer();
  const engineExists = fs.existsSync(path.join(ENGINE_DIR, 'mach'));
  const artifactObj = path.join(ENGINE_DIR, 'obj-breeze-artifact');
  const artifactBin = path.join(artifactObj, 'dist', 'bin', surfer.binaryName || 'breeze');
  const artifactTestsManifest = path.join(artifactObj, '_build_manifests', 'install', '_test_files');
  const patches = listPatches();

  const status = {
    product: surfer.name,
    pinnedFirefoxVersion: surfer.version.version,
    sourceTarballUrl: surfer.version.sourceTarballUrl,
    sourceTarballSha256: surfer.version.sourceTarballSha256 || null,
    engineBootstrapped: engineExists,
    upstreamArtifactRevision: readUpstreamArtifactRevision(),
    artifactBinaryPresent: fs.existsSync(artifactBin),
    artifactTestsReady: fs.existsSync(artifactTestsManifest),
    artifactBinaryPath: artifactBin,
    patchCount: patches.length,
    patches: patches.map((p) => path.basename(p)),
    mozconfigArtifact: fs.existsSync(path.join(ROOT, surfer.buildOptions.artifactMozconfig)),
    mozconfigRelease: fs.existsSync(path.join(ROOT, surfer.buildOptions.releaseMozconfig)),
    mozconfigMacos: Boolean(
      surfer.buildOptions.macosMozconfig &&
        fs.existsSync(path.join(ROOT, surfer.buildOptions.macosMozconfig))
    ),
    mozconfigWindows: Boolean(
      surfer.buildOptions.windowsMozconfig &&
        fs.existsSync(path.join(ROOT, surfer.buildOptions.windowsMozconfig))
    ),
  };

  console.log(JSON.stringify(status, null, 2));
}

function cmdFetch() {
  const surfer = loadSurfer();
  const ver = surfer.version.version;
  const url = surfer.version.sourceTarballUrl;
  const expectedSha = surfer.version.sourceTarballSha256;
  const tarball = path.join(ROOT, 'build', `firefox-${ver}.source.tar.xz`);
  fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });

  if (!fs.existsSync(tarball)) {
    console.log(`[breeze-gecko] Downloading ${url} -> ${tarball}`);
    execFileSync('curl', ['-fL', '--progress-bar', '-o', tarball, url], { stdio: 'inherit' });
  } else {
    console.log(`[breeze-gecko] Using cached tarball: ${tarball}`);
  }

  if (expectedSha) {
    console.log(`[breeze-gecko] Verifying SHA-256 of ${path.basename(tarball)}...`);
    const actualSha = sha256File(tarball);
    if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
      throw new Error(
        `Tarball SHA-256 mismatch for ${tarball}: expected ${expectedSha}, got ${actualSha}`
      );
    }
    console.log(`[breeze-gecko] SHA-256 OK: ${actualSha}`);
  } else {
    console.warn('[breeze-gecko] WARNING: sourceTarballSha256 not configured in surfer.json');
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
  execFileSync(
    'git',
    ['-c', 'user.name=Breeze', '-c', 'user.email=dev@breeze.local', 'commit', '-q', '-m', `upstream: firefox ${ver}`],
    { cwd: ENGINE_DIR }
  );
  console.log(`[breeze-gecko] Upstream Firefox ${ver} ready in engine/`);
}

function parseTargetArg() {
  const arg = process.argv.find((a) => a.startsWith('--target='));
  if (arg) return arg.slice('--target='.length).trim().toLowerCase();
  const idx = process.argv.indexOf('--target');
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1].trim().toLowerCase();
  return 'linux';
}

function resolveMozconfigPath(surfer, { release = false, target = 'linux' } = {}) {
  if (target === 'macos') {
    return path.join(ROOT, surfer.buildOptions.macosMozconfig || 'configs/mozconfig.macos');
  }
  if (target === 'windows') {
    return path.join(ROOT, surfer.buildOptions.windowsMozconfig || 'configs/mozconfig.windows');
  }
  if (target !== 'linux') {
    throw new Error(`Unknown build target "${target}". Expected: linux | macos | windows`);
  }
  return path.join(
    ROOT,
    release ? surfer.buildOptions.releaseMozconfig : surfer.buildOptions.artifactMozconfig
  );
}

function cmdApply({ release = false, target = 'linux' } = {}) {
  ensureEngineGitRepo();
  const surfer = loadSurfer();

  // Reset tracked upstream files first so repeated `gecko:apply` / `gecko:build` runs are 100% idempotent
  execFileSync('git', ['checkout', '--', '.'], { cwd: ENGINE_DIR, stdio: 'inherit' });

  const { copied, pruned } = syncOverlayIntoEngine();
  console.log(`[breeze-gecko] Synced ${copied} overlay files into engine/ (pruned ${pruned} stale)`);

  const patches = listPatches();
  for (const patch of patches) {
    console.log(`[breeze-gecko] Applying ${path.basename(patch)}...`);
    execFileSync('git', ['apply', '--check', patch], { cwd: ENGINE_DIR, stdio: 'inherit' });
    execFileSync('git', ['apply', patch], { cwd: ENGINE_DIR, stdio: 'inherit' });
  }

  const mozSrc = resolveMozconfigPath(surfer, { release, target });
  fs.copyFileSync(mozSrc, path.join(ENGINE_DIR, 'mozconfig'));
  console.log(`[breeze-gecko] Installed ${path.relative(ROOT, mozSrc)} -> engine/mozconfig`);
}

function ensureArtifactBinaryAliases(surfer) {
  const binDir = path.join(ENGINE_DIR, 'obj-breeze-artifact', 'dist', 'bin');
  const appName = surfer?.binaryName || 'breeze';
  if (appName === 'firefox' || !fs.existsSync(path.join(binDir, 'firefox'))) {
    return;
  }
  for (const [srcName, aliasName] of [
    ['firefox', appName],
    ['firefox-bin', `${appName}-bin`],
  ]) {
    const srcPath = path.join(binDir, srcName);
    const aliasPath = path.join(binDir, aliasName);
    if (fs.existsSync(srcPath)) {
      fs.rmSync(aliasPath, { force: true });
      fs.symlinkSync(srcName, aliasPath);
    }
  }
  console.log(`[breeze-gecko] Ensured artifact binary aliases in dist/bin (${appName} -> firefox)`);
}

function runMach(args, extraEnv = {}, { exitOnComplete = true } = {}) {
  if (!fs.existsSync(path.join(ENGINE_DIR, 'mach'))) {
    throw new Error('engine/ is not fetched yet. Run `node scripts/breeze-gecko.mjs fetch` first.');
  }
  const res = spawnSync('./mach', args, {
    cwd: ENGINE_DIR,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  const status = res.status ?? 1;
  if (exitOnComplete) {
    process.exit(status);
  }
  return status;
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
    cmdApply({ release: process.argv.includes('--release'), target: parseTargetArg() });
    break;
  case 'build': {
    const release = process.argv.includes('--release');
    const target = parseTargetArg();
    cmdApply({ release, target });
    const extraEnv = {};
    if (!release && target === 'linux' && !process.env.MOZ_ARTIFACT_REVISION) {
      const rev = readUpstreamArtifactRevision();
      if (rev) {
        extraEnv.MOZ_ARTIFACT_REVISION = rev;
        console.log(`[breeze-gecko] Auto-wired MOZ_ARTIFACT_REVISION=${rev} from engine/sourcestamp.txt`);
      }
    }
    const status = runMach(['build'], extraEnv, { exitOnComplete: false });
    if (status === 0 && !release && target === 'linux') {
      ensureArtifactBinaryAliases(loadSurfer());
    }
    process.exit(status);
    break;
  }
  case 'build-faster': {
    ensureEngineGitRepo();
    syncOverlayIntoEngine();
    const status = runMach(['build', 'faster'], {}, { exitOnComplete: false });
    if (status === 0) {
      ensureArtifactBinaryAliases(loadSurfer());
    }
    process.exit(status);
    break;
  }
  case 'package':
    ensureEngineGitRepo();
    runMach(['package']);
    break;
  case 'run': {
    const fresh = process.argv.includes('--fresh') || process.argv.includes('--fresh-profile');
    const devProf = path.join(ROOT, 'build', 'dev-profile');
    if (fresh) {
      fs.rmSync(devProf, { recursive: true, force: true });
      console.log('[breeze-gecko] Cleared build/dev-profile for fresh run');
    }
    fs.mkdirSync(devProf, { recursive: true });
    const extraEnv = {};
    if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY && !process.env.MOZ_ENABLE_WAYLAND) {
      extraEnv.MOZ_ENABLE_WAYLAND = '1';
    }
    const binPath = path.join(ENGINE_DIR, 'obj-breeze-artifact', 'dist', 'bin', 'breeze');
    if (fs.existsSync(binPath)) {
      const res = spawnSync(binPath, ['--no-remote', '-profile', devProf], {
        cwd: ROOT,
        stdio: 'inherit',
        env: { ...process.env, ...extraEnv },
      });
      process.exit(res.status ?? 0);
    } else {
      runMach(['run', '--', '--no-remote', '-profile', devProf], extraEnv);
    }
    break;
  }
  default:
    console.error(`Unknown command: ${cmd}. Use: status | fetch | apply | build | build-faster | package | run`);
    process.exit(1);
}
