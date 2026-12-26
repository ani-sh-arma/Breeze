#!/usr/bin/env node
/**
 * Changed-File Impact Router & Content-Hashed Verification Receipt
 *
 * Maps changed files to required verification scopes, computes a deterministic
 * SHA-256 hash over all governed runtime files (matching working-tree and staged
 * index identically), writes/validates `build/verify-gecko/.verified-tree.json`,
 * and runs strict `--pre-commit` enforcement.
 *
 * Usage:
 *   node scripts/eval-impact-router.mjs
 *   node scripts/eval-impact-router.mjs --staged
 *   node scripts/eval-impact-router.mjs --pre-commit
 *   node scripts/eval-impact-router.mjs --write-receipt --scope=<scope> --suites=<comma-list> --score=<n>
 */

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

export const GOVERNED_ROOTS = ['overlay/', 'patches/', 'configs/', 'packaging/', 'surfer.json'];
export const CONTRACT_ROOTS = ['overlay/', 'patches/', 'surfer.json'];
export const RECEIPT_PATH = path.join(PROJECT_ROOT, 'build', 'verify-gecko', '.verified-tree.json');

const SCOPE_ORDER = ['layer0', 'contracts', 'xray', 'motion'];

function normalizeRelPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function lexicalCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseNullDelimited(bufOrStr) {
  const str = Buffer.isBuffer(bufOrStr) ? bufOrStr.toString('utf8') : String(bufOrStr || '');
  if (!str) return [];
  return str
    .split('\0')
    .map(normalizeRelPath)
    .filter(Boolean);
}

function runGit(args, options = {}) {
  return execFileSync('git', args, {
    cwd: PROJECT_ROOT,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

export function isGovernedFile(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  return (
    norm === 'surfer.json' ||
    norm.startsWith('overlay/') ||
    norm.startsWith('patches/') ||
    norm.startsWith('configs/') ||
    norm.startsWith('packaging/')
  );
}

export function isContractRelevantFile(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  return norm === 'surfer.json' || norm.startsWith('overlay/') || norm.startsWith('patches/');
}

export function isAuditRelevantFile(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  return isGovernedFile(norm) || norm.startsWith('scripts/') || norm === 'AGENTS.md';
}

export function isForbiddenStagedPath(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return false;
  return (
    norm === 'engine' ||
    norm.startsWith('engine/') ||
    norm.startsWith('obj-') ||
    norm === 'build' ||
    norm.startsWith('build/')
  );
}

export function listChangedFiles({ staged = false } = {}) {
  const seen = new Set();

  // Always include staged changes.
  const stagedOut = runGit(['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=ACMRD']);
  for (const p of parseNullDelimited(stagedOut)) seen.add(p);

  if (!staged) {
    const unstagedOut = runGit(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ACMRD']);
    for (const p of parseNullDelimited(unstagedOut)) seen.add(p);

    const untrackedOut = runGit(['ls-files', '--others', '--exclude-standard', '-z']);
    for (const p of parseNullDelimited(untrackedOut)) seen.add(p);
  }

  return Array.from(seen).sort(lexicalCompare);
}

export function getRequiredScopesForFiles(governedFiles) {
  const scopes = new Set(['layer0']);

  for (const raw of governedFiles) {
    const norm = normalizeRelPath(raw);
    if (!isGovernedFile(norm)) continue;

    if (
      norm === 'surfer.json' ||
      norm.startsWith('configs/') ||
      norm.startsWith('packaging/')
    ) {
      scopes.add('contracts');
      continue;
    }

    if (norm.startsWith('patches/')) {
      scopes.add('contracts');
      scopes.add('xray');
      scopes.add('motion');
      continue;
    }

    if (norm.startsWith('overlay/')) {
      scopes.add('contracts');
      const lower = norm.toLowerCase();
      if (lower.endsWith('.css')) {
        scopes.add('xray');
      } else if (
        lower === 'overlay/browser/app/profile/breeze-prefs.js' ||
        lower.endsWith('.sys.mjs') ||
        lower.endsWith('.mjs') ||
        lower.endsWith('.js') ||
        lower.endsWith('.jsm') ||
        lower.endsWith('.xhtml') ||
        lower.endsWith('.html')
      ) {
        scopes.add('xray');
        scopes.add('motion');
      }
    }
  }

  return SCOPE_ORDER.filter((s) => scopes.has(s));
}

export function recommendedCommandForScopes(scopes, { requiresReceipt = false } = {}) {
  const list = Array.isArray(scopes) ? scopes : [];
  if (list.length === 0) return null;
  if (list.includes('motion')) return 'npm run eval:agent';
  if (list.includes('xray')) return 'npm run eval:agent -- --scope=fast';
  if (list.includes('contracts')) {
    return requiresReceipt ? 'npm run eval:agent -- --scope=fast' : 'npm run eval:contracts';
  }
  return 'npm run audit:static';
}

function readStagedEntries(pathSpecs) {
  const out = runGit(['ls-files', '--stage', '-z', '--', ...pathSpecs]);
  const entries = new Map();
  if (!out || out.length === 0) return entries;

  let offset = 0;
  while (offset < out.length) {
    const nul = out.indexOf(0, offset);
    const end = nul === -1 ? out.length : nul;
    const record = out.subarray(offset, end).toString('utf8');
    offset = end + 1;
    if (!record) continue;

    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const meta = record.slice(0, tab).split(' ');
    const relPath = normalizeRelPath(record.slice(tab + 1));
    const oid = meta[1];
    const stage = meta[2];
    if (!relPath || !oid) continue;
    // Prefer stage 0 (clean index entry); only fall back if no stage 0 recorded.
    if (stage === '0' || !entries.has(relPath)) {
      entries.set(relPath, { oid, mode: meta[0], stage });
    }
  }
  return entries;
}

function batchReadGitBlobs(oids) {
  const uniqueOids = Array.from(new Set(oids));
  const blobs = new Map();
  if (uniqueOids.length === 0) return blobs;

  const input = Buffer.from(uniqueOids.join('\n') + '\n', 'utf8');
  const raw = runGit(['cat-file', '--batch'], { input });

  let offset = 0;
  while (offset < raw.length) {
    const nl = raw.indexOf(10, offset);
    if (nl === -1) break;
    const header = raw.subarray(offset, nl).toString('utf8');
    offset = nl + 1;

    const parts = header.split(' ');
    const oid = parts[0];
    const type = parts[1];
    if (type === 'missing' || parts.length < 3) {
      throw new Error(`Missing git blob for oid ${oid}`);
    }
    const size = Number.parseInt(parts[2], 10);
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`Invalid blob size in git cat-file header: "${header}"`);
    }
    blobs.set(oid, raw.subarray(offset, offset + size));
    offset += size + 1; // Skip trailing newline.
  }

  return blobs;
}

/**
 * Compute a deterministic SHA-256 hash over all governed files sorted by path.
 * Uses git index blobs when `staged: true` and working-tree bytes when `staged: false`,
 * guaranteeing identical hashes before and after `git add`.
 */
export function computeGovernedTreeHash({ staged = false } = {}) {
  const hasher = crypto.createHash('sha256');

  if (staged) {
    const entries = readStagedEntries(GOVERNED_ROOTS);
    const sortedPaths = Array.from(entries.keys()).sort(lexicalCompare);
    const blobs = batchReadGitBlobs(sortedPaths.map((p) => entries.get(p).oid));

    for (const relPath of sortedPaths) {
      const { oid } = entries.get(relPath);
      const content = blobs.get(oid);
      if (!content) {
        throw new Error(`Failed to read staged blob ${oid} for ${relPath}`);
      }
      hasher.update(`${relPath}\0${content.length}\0`);
      hasher.update(content);
    }
    return hasher.digest('hex');
  }

  const out = runGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...GOVERNED_ROOTS]);
  const sortedPaths = Array.from(new Set(parseNullDelimited(out))).sort(lexicalCompare);

  for (const relPath of sortedPaths) {
    const absPath = path.join(PROJECT_ROOT, relPath);
    let stat;
    try {
      stat = fs.lstatSync(absPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue; // Unstaged deletion matches staged removal.
      throw err;
    }

    let content;
    if (stat.isSymbolicLink()) {
      content = Buffer.from(fs.readlinkSync(absPath), 'utf8');
    } else if (stat.isFile()) {
      content = fs.readFileSync(absPath);
    } else {
      continue;
    }

    hasher.update(`${relPath}\0${content.length}\0`);
    hasher.update(content);
  }

  return hasher.digest('hex');
}

export function readVerificationReceipt(receiptPath = RECEIPT_PATH) {
  if (!fs.existsSync(receiptPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeVerificationReceipt({
  treeHash,
  scope = 'full',
  passedSuites = [],
  readinessScore = 100,
  timestamp = new Date().toISOString(),
  ok = true,
  staged = false,
  mergeExisting = false,
  receiptPath = RECEIPT_PATH,
} = {}) {
  const computedHash = treeHash || computeGovernedTreeHash({ staged });
  const incomingSuites = Array.from(
    new Set(
      (Array.isArray(passedSuites) ? passedSuites : String(passedSuites || '').split(','))
        .map((s) => String(s).trim())
        .filter(Boolean)
    )
  );

  let mergedSuites = incomingSuites;
  if (mergeExisting && ok) {
    const existing = readVerificationReceipt(receiptPath);
    if (
      existing &&
      existing.ok === true &&
      existing.treeHash === computedHash &&
      Array.isArray(existing.passedSuites)
    ) {
      const union = new Set([...existing.passedSuites, ...incomingSuites]);
      mergedSuites = [
        ...SCOPE_ORDER.filter((s) => union.has(s)),
        ...Array.from(union).filter((s) => !SCOPE_ORDER.includes(s)).sort(lexicalCompare),
      ];
    }
  }

  const scoreNum = Number(readinessScore);
  if (!Number.isFinite(scoreNum)) {
    throw new Error(`Invalid readinessScore: ${readinessScore}`);
  }

  const receipt = {
    treeHash: computedHash,
    scope: String(scope || 'full'),
    passedSuites: mergedSuites,
    readinessScore: Math.max(0, Math.min(100, Math.round(scoreNum))),
    timestamp,
    ok: Boolean(ok),
  };

  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return receipt;
}

export function validateReceipt({ receipt, treeHash, requiredScopes, receiptRequired = true }) {
  if (!receiptRequired) {
    return {
      receiptValid: true,
      missingScopes: [],
      reason: null,
    };
  }

  if (!receipt) {
    return {
      receiptValid: false,
      missingScopes: [...requiredScopes],
      reason: 'Missing verification receipt (build/verify-gecko/.verified-tree.json).',
    };
  }

  if (receipt.ok !== true) {
    return {
      receiptValid: false,
      missingScopes: [...requiredScopes],
      reason: 'Verification receipt indicates ok !== true.',
    };
  }

  if (receipt.treeHash !== treeHash) {
    return {
      receiptValid: false,
      missingScopes: [...requiredScopes],
      reason: `Verification receipt is stale (receipt ${String(receipt.treeHash || '').slice(0, 12)} !== current ${treeHash.slice(0, 12)}).`,
    };
  }

  const passed = new Set(Array.isArray(receipt.passedSuites) ? receipt.passedSuites : []);
  const missingScopes = requiredScopes.filter((scope) => !passed.has(scope));

  if (missingScopes.length > 0) {
    return {
      receiptValid: false,
      missingScopes,
      reason: `Verification receipt is missing required scope(s): ${missingScopes.join(', ')}.`,
    };
  }

  return {
    receiptValid: true,
    missingScopes: [],
    reason: null,
  };
}

export function analyzeImpact({ staged = false, receiptPath = RECEIPT_PATH } = {}) {
  const changedFiles = listChangedFiles({ staged });
  const governedFilesChanged = changedFiles.filter(isGovernedFile);
  const treeHash = computeGovernedTreeHash({ staged });
  const requiredScopes = getRequiredScopesForFiles(governedFilesChanged);
  const receiptRequired = governedFilesChanged.length > 0;
  const receipt = receiptRequired ? readVerificationReceipt(receiptPath) : null;
  const validation = validateReceipt({
    receipt,
    treeHash,
    requiredScopes,
    receiptRequired,
  });

  const recommendedCommand = validation.receiptValid
    ? receiptRequired
      ? null
      : 'npm run audit:static'
    : recommendedCommandForScopes(validation.missingScopes, { requiresReceipt: receiptRequired });

  return {
    governedFilesChanged,
    treeHash,
    requiredScopes,
    receiptValid: validation.receiptValid,
    missingScopes: validation.missingScopes,
    recommendedCommand,
    receiptReason: validation.reason,
    changedFiles,
  };
}

function runNodeScript(relScript) {
  const res = spawnSync(process.execPath, [path.join(PROJECT_ROOT, relScript)], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return res;
}

function runPreCommit() {
  const stagedFiles = listChangedFiles({ staged: true });

  // 1. Block forbidden build/engine paths.
  const forbidden = stagedFiles.filter(isForbiddenStagedPath);
  if (forbidden.length > 0) {
    console.error(
      `[breeze pre-commit] BLOCKED: forbidden path(s) staged:\n  - ${forbidden.join('\n  - ')}\n` +
        'Unstage with `git reset HEAD -- <path>` (AGENTS.md Section 4).'
    );
    return 1;
  }

  // 2. Run Layer 0 audit if governed files, scripts/, or AGENTS.md changed.
  if (stagedFiles.some(isAuditRelevantFile)) {
    const auditRes = runNodeScript('scripts/audit-anti-zen.mjs');
    if (auditRes.status !== 0) {
      console.error('[breeze pre-commit] BLOCKED: Layer 0 audit (`scripts/audit-anti-zen.mjs`) failed.');
      const detail = `${auditRes.stdout || ''}\n${auditRes.stderr || ''}`.trim();
      if (detail) console.error(detail.slice(0, 3000));
      return 1;
    }
  }

  // 3. Run FF 162 Contract Guard if overlay/, patches/, or surfer.json changed.
  if (stagedFiles.some(isContractRelevantFile)) {
    const contractsRes = runNodeScript('scripts/eval-ff-contracts.mjs');
    if (contractsRes.status !== 0) {
      console.error('[breeze pre-commit] BLOCKED: FF 162 contract guard (`scripts/eval-ff-contracts.mjs`) failed.');
      const detail = `${contractsRes.stdout || ''}\n${contractsRes.stderr || ''}`.trim();
      if (detail) console.error(detail.slice(0, 3000));
      return 1;
    }
  }

  // 4. Verify content-hashed receipt when governed runtime files are staged.
  const impact = analyzeImpact({ staged: true });
  if (impact.governedFilesChanged.length > 0 && !impact.receiptValid) {
    const cmd =
      impact.recommendedCommand ||
      recommendedCommandForScopes(impact.requiredScopes, { requiresReceipt: true });
    console.error(
      `[breeze pre-commit] BLOCKED: ${impact.receiptReason}\n` +
        `Staged governed files (${impact.governedFilesChanged.length}): ${impact.governedFilesChanged.slice(0, 8).join(', ')}` +
        `${impact.governedFilesChanged.length > 8 ? ', ...' : ''}\n` +
        `Required scopes: ${impact.requiredScopes.join(', ')}\n` +
        `Missing scopes: ${impact.missingScopes.join(', ')}\n` +
        `Run: ${cmd}`
    );
    return 1;
  }

  return 0;
}

function parseFlagValue(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1);
    }
    if (arg === name && i + 1 < argv.length) {
      return argv[i + 1];
    }
  }
  return null;
}

function main() {
  const argv = process.argv.slice(2);
  const isStaged = argv.includes('--staged');
  const isPreCommit = argv.includes('--pre-commit');
  const isWriteReceipt = argv.includes('--write-receipt');

  if (isWriteReceipt) {
    const scope = parseFlagValue(argv, '--scope') || 'full';
    const suitesRaw = parseFlagValue(argv, '--suites') || '';
    const scoreRaw = parseFlagValue(argv, '--score');
    const okRaw = parseFlagValue(argv, '--ok');
    const mergeExisting = argv.includes('--merge');

    const passedSuites = suitesRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const readinessScore = scoreRaw === null ? 100 : Number(scoreRaw);
    const ok = okRaw === null ? true : okRaw.toLowerCase() !== 'false';

    const receipt = writeVerificationReceipt({
      scope,
      passedSuites,
      readinessScore,
      ok,
      staged: isStaged,
      mergeExisting,
    });
    console.log(JSON.stringify(receipt, null, 2));
    process.exit(0);
  }

  if (isPreCommit) {
    process.exit(runPreCommit());
  }

  const impact = analyzeImpact({ staged: isStaged });
  console.log(
    JSON.stringify(
      {
        governedFilesChanged: impact.governedFilesChanged,
        treeHash: impact.treeHash,
        requiredScopes: impact.requiredScopes,
        receiptValid: impact.receiptValid,
        missingScopes: impact.missingScopes,
        recommendedCommand: impact.recommendedCommand,
      },
      null,
      2
    )
  );
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
