#!/usr/bin/env node
/**
 * Antigravity PostToolUse hook for Breeze.
 * Runs BOTH Layer 0 (`scripts/audit-anti-zen.mjs`) AND the FF 162 Contract Guard
 * (`scripts/eval-ff-contracts.mjs`) (< 1s combined) after writes/edits to governed
 * Gecko files (overlay/, patches/, configs/, packaging/, surfer.json).
 *
 * Contract: outputs strict protojson (`{}` on pass/skip; `{"overwriteResult":"..."}` on audit failure).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function shouldAudit(rawPath) {
  if (!rawPath) return false;
  const norm = rawPath.replace(/\\/g, '/');
  return /(?:^|\/)(?:overlay|patches|configs|packaging)\/|\/surfer\.json$|^surfer\.json$/.test(norm);
}

function runCheck(label, relScript, timeoutMs = 6500) {
  const res = spawnSync(process.execPath, [path.join(PROJECT_ROOT, relScript)], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  if (res.status === 0 && !res.error) return null;
  const detail = [res.error?.message, res.stdout, res.stderr]
    .filter(Boolean)
    .join('\n')
    .trim()
    .slice(0, 1600);
  return { label, relScript, detail: detail || `Exited with status ${res.status}` };
}

function main() {
  const raw = readStdin().trim();
  if (!raw) {
    process.stdout.write('{}\n');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write('{}\n');
    return;
  }

  // If the tool itself errored, don't overwrite the error
  if (payload.error) {
    process.stdout.write('{}\n');
    return;
  }

  const args = (payload.toolCall && payload.toolCall.args) || {};
  const editedPath = String(args.Path || args.path || '');
  if (!shouldAudit(editedPath)) {
    process.stdout.write('{}\n');
    return;
  }

  const failures = [
    runCheck('Layer 0 Anti-Zen & Security audit (`npm run audit:static`)', 'scripts/audit-anti-zen.mjs'),
    runCheck('FF 162 API/Pref/CSS contract guard (`npm run eval:contracts`)', 'scripts/eval-ff-contracts.mjs'),
  ].filter(Boolean);

  if (failures.length === 0) {
    process.stdout.write('{}\n');
    return;
  }

  const sections = failures
    .map((f) => `### ${f.label} FAILED\n${f.detail}`)
    .join('\n\n');

  process.stdout.write(
    JSON.stringify({
      overwriteResult:
        `Edit applied to ${editedPath}, BUT Breeze PostToolUse check(s) FAILED:\n\n${sections}\n\nFix these violations before proceeding.`,
    }) + '\n'
  );
}

main();
