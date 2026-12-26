#!/usr/bin/env node
/**
 * Safely installs Breeze's `.git/hooks/pre-commit` hook pointing to
 * `scripts/eval-impact-router.mjs --pre-commit`.
 *
 * Usage:
 *   node scripts/install-git-hooks.mjs [--force]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const MARKER = '# breeze-pre-commit-hook';

const HOOK_CONTENT = `#!/usr/bin/env sh
${MARKER}
set -eu
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
exec node scripts/eval-impact-router.mjs --pre-commit
`;

function resolveHookPath() {
  const raw = execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
  }).trim();
  return path.isAbsolute(raw) ? raw : path.resolve(PROJECT_ROOT, raw);
}

function main() {
  const force = process.argv.slice(2).includes('--force');
  const hookPath = resolveHookPath();
  const hooksDir = path.dirname(hookPath);

  fs.mkdirSync(hooksDir, { recursive: true });

  if (fs.existsSync(hookPath)) {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(MARKER)) {
      if (!force) {
        console.error(
          `Refusing to overwrite existing non-Breeze hook at ${hookPath}. Re-run with --force to back it up and replace it.`
        );
        process.exit(1);
      }
      const backupPath = `${hookPath}.bak`;
      fs.copyFileSync(hookPath, backupPath);
    }
  }

  fs.writeFileSync(hookPath, HOOK_CONTENT, 'utf8');
  fs.chmodSync(hookPath, 0o755);

  console.log(
    JSON.stringify(
      {
        ok: true,
        hookPath: path.relative(PROJECT_ROOT, hookPath) || hookPath,
        mode: '0755',
        target: 'scripts/eval-impact-router.mjs --pre-commit',
      },
      null,
      2
    )
  );
}

main();
