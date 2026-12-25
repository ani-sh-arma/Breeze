#!/usr/bin/env node
/**
 * Antigravity PostToolUse hook for Breeze.
 * Runs Layer 0 (`npm run audit:static`, <2s) after writes/edits to governed Gecko files
 * (overlay/, patches/, configs/, packaging/, surfer.json).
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

  const res = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'scripts/audit-anti-zen.mjs')], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    timeout: 12000,
  });

  if (res.status === 0) {
    process.stdout.write('{}\n');
    return;
  }

  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim().slice(0, 3000);
  process.stdout.write(
    JSON.stringify({
      overwriteResult:
        `Edit applied to ${editedPath}, BUT Breeze PostToolUse Layer 0 audit (\`npm run audit:static\`) FAILED:\n\n${output}\n\nFix these Anti-Zen / security violations before proceeding.`,
    }) + '\n'
  );
}

main();
