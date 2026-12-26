#!/usr/bin/env node
/**
 * Antigravity PreToolUse hook for Breeze.
 * Enforces hardware safety (14 GiB RAM artifact-build guard), git hygiene,
 * pre-commit verification receipts, and Anti-Zen / Chrome security bans in overlay/.
 *
 * Contract: reads protojson payload from stdin, prints strict protojson to stdout,
 * and exits 0 (even when denying, via {"decision":"deny","reason":"..."}).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  analyzeImpact,
  isForbiddenStagedPath,
  recommendedCommandForScopes,
} from './eval-impact-router.mjs';

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function allow() {
  process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\n');
}

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(text) {
  // Strip block comments and line comments (best-effort without touching URLs inside quotes)
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function stripShellComments(cmd) {
  let out = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote === "'") {
      out += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      out += ch;
      if (ch === '\\' && i + 1 < cmd.length) {
        out += cmd[++i];
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      out += ch + cmd[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '#') {
      const prev = i === 0 ? '' : cmd[i - 1];
      if (i === 0 || /[\s;&|()]/.test(prev)) {
        while (i < cmd.length && cmd[i] !== '\n') i++;
        if (i < cmd.length) out += '\n';
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function splitShellSegments(cmd) {
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      cur += ch;
      if (ch === '\\' && i + 1 < cmd.length) {
        cur += cmd[++i];
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      cur += ch + cmd[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    const next = cmd[i + 1];
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeSegment(seg) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let hasToken = false;

  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        cur += ch;
      }
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < seg.length) {
        cur += seg[++i];
      } else if (ch === '"') {
        quote = null;
      } else {
        cur += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < seg.length) {
      cur += seg[++i];
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}

function parseGitCommand(tokens) {
  // Strip leading env assignments and optional `env` wrapper.
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
  if (tokens[idx] === 'env') {
    idx++;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
  }
  if (idx >= tokens.length) return null;

  const bin = path.basename(tokens[idx]);
  if (bin !== 'git') return null;
  idx++;

  const valueOpts = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);
  while (idx < tokens.length && tokens[idx].startsWith('-')) {
    const opt = tokens[idx];
    if (valueOpts.has(opt)) {
      idx += 2;
      continue;
    }
    if (opt === '--') {
      idx++;
      break;
    }
    idx++;
  }
  if (idx >= tokens.length) return null;
  return { subcommand: tokens[idx], args: tokens.slice(idx + 1) };
}

function normalizeCandidatePath(rawArg) {
  const cleaned = String(rawArg || '').replace(/\\/g, '/');
  if (!cleaned) return '';
  if (path.isAbsolute(cleaned)) {
    const resolved = path.resolve(cleaned);
    const rel = path.relative(PROJECT_ROOT, resolved).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..')) {
      return rel;
    }
    // Also catch absolute paths targeting another checkout's engine/obj-*/build/
    return cleaned;
  }
  return cleaned.replace(/^\.\//, '');
}

function isForbiddenGitAddTarget(rawArg) {
  const norm = normalizeCandidatePath(rawArg);
  if (!norm) return false;
  if (isForbiddenStagedPath(norm)) return true;
  // Absolute path outside PROJECT_ROOT ending in /engine, /obj-*, /build
  if (path.isAbsolute(norm)) {
    return /(?:^|\/)(?:engine(?:\/|$)|obj-[^/]*(?:\/|$)|build(?:\/|$))/i.test(norm);
  }
  return false;
}

function getUnignoredForbiddenStatusPaths() {
  try {
    const out = execFileSync('git', ['status', '--porcelain=v1', '-uall', '-z'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!out) return [];
    const hits = [];
    const entries = out.split('\0').filter(Boolean);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3).replace(/\\/g, '/').replace(/^\.\//, '');
      // Skip rename second entry handling cleanly.
      if (xy.includes('R') || xy.includes('C')) i++;
      // Only care if working tree has something unstaged or untracked to be added.
      if (xy[1] === ' ' && xy !== '??') continue;
      if (isForbiddenStagedPath(filePath)) {
        hits.push(filePath);
      }
    }
    return hits;
  } catch {
    return [];
  }
}

function getCurrentGitBranch() {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
  } catch {
    return '';
  }
}

function checkMachBuildSegment(tokens, hasExportedArtifactMozconfig) {
  let idx = 0;
  let inlineArtifactMozconfig = false;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
    const assign = tokens[idx];
    if (/^MOZCONFIG=.*mozconfig\.artifact/i.test(assign)) {
      inlineArtifactMozconfig = true;
    } else if (/^MOZCONFIG=/i.test(assign)) {
      inlineArtifactMozconfig = false;
    }
    idx++;
  }
  if (tokens[idx] === 'env') {
    idx++;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
      const assign = tokens[idx];
      if (/^MOZCONFIG=.*mozconfig\.artifact/i.test(assign)) {
        inlineArtifactMozconfig = true;
      } else if (/^MOZCONFIG=/i.test(assign)) {
        inlineArtifactMozconfig = false;
      }
      idx++;
    }
  }
  if (idx + 1 >= tokens.length) return null;

  const bin = path.basename(tokens[idx]);
  if (bin.toLowerCase() !== 'mach') return null;
  if (tokens[idx + 1].toLowerCase() !== 'build') return null;

  const rest = tokens.slice(idx + 2);
  const isFaster = rest.some((t) => t.toLowerCase() === 'faster') &&
    rest[0] && rest[0].toLowerCase() === 'faster';
  const usesArtifact = inlineArtifactMozconfig || hasExportedArtifactMozconfig;

  if (!isFaster && !usesArtifact) {
    return (
      'Blocked by Breeze PreToolUse hook: unconfigured full `./mach build` risks OOM on this 14 GiB RAM host. ' +
      'Use `npm run gecko:build:faster` (2-10s) or `npm run gecko:build` (configs/mozconfig.artifact) instead.'
    );
  }
  return null;
}

function checkGitAddArgs(args) {
  let isDryRun = false;
  let stagesAll = false;
  let afterDoubleDash = false;
  const pathArgs = [];

  for (const arg of args) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg !== '-') {
      if (arg === '--dry-run' || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg)) {
        isDryRun = true;
      }
      if (arg === '--all' || /^-[a-zA-Z]*A[a-zA-Z]*$/.test(arg)) {
        stagesAll = true;
      }
      continue;
    }
    pathArgs.push(arg);
    if (arg === '.' || arg === './' || arg === ':/' || arg === ':') {
      stagesAll = true;
    }
  }

  for (const target of pathArgs) {
    if (isForbiddenGitAddTarget(target)) {
      return (
        `Blocked by Breeze PreToolUse hook: never stage \`${target}\` (\`engine/\`, \`obj-*\`, or \`build/\`) into Git (AGENTS.md Section 4).`
      );
    }
  }

  if (stagesAll && !isDryRun) {
    const forbiddenHits = getUnignoredForbiddenStatusPaths();
    if (forbiddenHits.length > 0) {
      return (
        `Blocked by Breeze PreToolUse hook: \`git add\` would stage forbidden path(s): ${forbiddenHits.slice(0, 5).join(', ')}` +
        `${forbiddenHits.length > 5 ? ', ...' : ''}. Stage explicit safe paths instead (AGENTS.md Section 4).`
      );
    }
  }

  return null;
}

function checkGitPushArgs(args) {
  let hasForceFlag = false;
  let hasForceMainRefspec = false;
  let targetsMain = false;
  const positionals = [];
  let afterDoubleDash = false;

  for (const arg of args) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (
        arg === '--force' ||
        arg === '--force-with-lease' ||
        arg.startsWith('--force-with-lease=') ||
        arg === '--force-if-includes' ||
        /^-[a-zA-Z]*f[a-zA-Z]*$/.test(arg)
      ) {
        hasForceFlag = true;
      }
      continue;
    }
    positionals.push(arg);
  }

  // First positional is usually the remote name; refspecs are subsequent args.
  const refspecs = positionals.slice(1);
  for (const ref of refspecs) {
    const isForceRef = ref.startsWith('+');
    const stripped = isForceRef ? ref.slice(1) : ref;
    const isMainTarget = /^(?:[^:]*:)?(?:refs\/heads\/)?main$/i.test(stripped);
    if (isMainTarget) {
      targetsMain = true;
      if (isForceRef) hasForceMainRefspec = true;
    }
  }

  if (hasForceFlag && refspecs.length === 0) {
    const branch = getCurrentGitBranch();
    if (branch === 'main') {
      targetsMain = true;
    }
  }

  if (hasForceMainRefspec || (hasForceFlag && targetsMain)) {
    return (
      'Blocked by Breeze PreToolUse hook: force-pushing `main` (via force flags or `+refspec:main`) is prohibited without explicit user override.'
    );
  }

  return null;
}

function checkGitCommitArgs(args) {
  if (args.includes('--help') || args.includes('-h') || args.includes('--dry-run')) {
    return null;
  }

  let impact;
  try {
    impact = analyzeImpact({ staged: true });
  } catch {
    return null;
  }

  // Docs/scripts-only commits remain instant and allowed.
  if (!impact.governedFilesChanged || impact.governedFilesChanged.length === 0) {
    return null;
  }

  if (impact.receiptValid) {
    return null;
  }

  const cmd =
    impact.recommendedCommand ||
    recommendedCommandForScopes(impact.requiredScopes, { requiresReceipt: true });
  return (
    `Blocked by Breeze PreToolUse hook: ${impact.receiptReason} ` +
    `Staged governed file(s): ${impact.governedFilesChanged.slice(0, 6).join(', ')}` +
    `${impact.governedFilesChanged.length > 6 ? ', ...' : ''}. ` +
    `Required scopes: ${impact.requiredScopes.join(', ')}. ` +
    `Run \`${cmd}\` before committing.`
  );
}

function checkRunCommand(cmd) {
  if (!cmd) return null;

  const stripped = stripShellComments(cmd);
  const segments = splitShellSegments(stripped);
  let hasExportedArtifactMozconfig = false;

  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/^[(\s]+/, '').trim();
    if (!seg) continue;

    // Track explicit `export MOZCONFIG=...` or standalone `MOZCONFIG=...` assignments.
    const exportMatch = seg.match(/^(?:export\s+)?MOZCONFIG=(.+)$/i);
    if (exportMatch && !/\s/.test(exportMatch[1].replace(/(["']).*?\1/g, ''))) {
      hasExportedArtifactMozconfig = /mozconfig\.artifact/i.test(exportMatch[1]);
      continue;
    }

    const tokens = tokenizeSegment(seg);
    if (tokens.length === 0) continue;

    // 1. Block unconfigured full ./mach build on 14 GiB RAM host (all occurrences).
    const machViolation = checkMachBuildSegment(tokens, hasExportedArtifactMozconfig);
    if (machViolation) return machViolation;

    // Inspect git subcommands (add, push, commit).
    const git = parseGitCommand(tokens);
    if (!git) continue;

    if (git.subcommand === 'add') {
      const addViolation = checkGitAddArgs(git.args);
      if (addViolation) return addViolation;
    } else if (git.subcommand === 'push') {
      const pushViolation = checkGitPushArgs(git.args);
      if (pushViolation) return pushViolation;
    } else if (git.subcommand === 'commit') {
      const commitViolation = checkGitCommitArgs(git.args);
      if (commitViolation) return commitViolation;
    }
  }

  return null;
}

function extractWrittenText(toolName, args) {
  const chunks = [];
  if (typeof args.Content === 'string') chunks.push(args.Content);
  if (typeof args.content === 'string') chunks.push(args.content);
  if (typeof args.Replacement === 'string') chunks.push(args.Replacement);
  if (typeof args.replacement === 'string') chunks.push(args.replacement);
  if (Array.isArray(args.Edits)) {
    for (const edit of args.Edits) {
      if (edit && typeof edit.Replacement === 'string') chunks.push(edit.Replacement);
    }
  }
  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (edit && typeof edit.replacement === 'string') chunks.push(edit.replacement);
    }
  }
  return chunks.join('\n');
}

function checkFileEdit(toolName, args) {
  const rawPath = String(args.Path || args.path || '');
  if (!rawPath) return null;

  const normPath = rawPath.replace(/\\/g, '/');
  // Only enforce Anti-Zen & Chrome Security bans inside overlay/
  if (!/(?:^|\/)overlay\//.test(normPath)) return null;

  // Skip test fixtures under overlay/**/test*/
  const isTestFile = /(?:^|\/)tests?\//i.test(normPath) || /\.(?:test|spec)\.[cm]?js$/i.test(normPath);
  const ext = path.extname(normPath).toLowerCase();
  const text = extractWrittenText(toolName, args);
  if (!text) return null;

  if (ext === '.css') {
    const code = stripCssComments(text);
    if (/(?:-webkit-)?backdrop-filter\s*:(?!\s*none\b)/i.test(code)) {
      return (
        `Blocked by Breeze PreToolUse hook (${path.basename(normPath)}): ` +
        '`backdrop-filter` / `-webkit-backdrop-filter` is strictly banned in Breeze chrome CSS (AGENTS.md Section 2.1).'
      );
    }
  }

  if (!isTestFile && ['.js', '.mjs', '.cjs', '.xhtml', '.html'].includes(ext)) {
    const code = stripJsComments(text);
    const bannedPatterns = [
      {
        re: /(?:\.|\?\.)\s*innerHTML\s*(?:\+|\|\||&&|\?\?)?=(?!=)|\[\s*['"`]innerHTML['"`]\s*\]\s*(?:\+|\|\||&&|\?\?)?=(?!=)/,
        label: 'innerHTML assignment',
      },
      {
        re: /(?:\.|\?\.)\s*outerHTML\s*(?:\+|\|\||&&|\?\?)?=(?!=)|\[\s*['"`]outerHTML['"`]\s*\]\s*(?:\+|\|\||&&|\?\?)?=(?!=)/,
        label: 'outerHTML assignment',
      },
      {
        re: /(?:\.|\?\.)\s*insertAdjacentHTML\s*\(|\[\s*['"`]insertAdjacentHTML['"`]\s*\]\s*\(/,
        label: 'insertAdjacentHTML()',
      },
      { re: /\bdocument\s*(?:\.|\?\.)\s*write\s*\(/, label: 'document.write()' },
      { re: /\bcreateContextualFragment\s*\(/, label: 'createContextualFragment()' },
      { re: /\bparseFromString\s*\(/, label: 'parseFromString()' },
      { re: /\bCu\s*(?:\.|\?\.)\s*evalInSandbox\s*\(/, label: 'Cu.evalInSandbox()' },
      { re: /(?:^|[^.\w$])eval\s*\(/, label: 'eval()' },
      { re: /\bnew\s+Function\s*\(/, label: 'new Function()' },
    ];
    for (const { re, label } of bannedPatterns) {
      if (re.test(code)) {
        return (
          `Blocked by Breeze PreToolUse hook (${path.basename(normPath)}): ` +
          `privileged chrome security violation — \`${label}\` is banned in overlay/ (AGENTS.md Section 2.4). ` +
          'Use DOM APIs (`createElement`, `textContent`), static `MozXULElement.parseXULToFragment`, or Fluent `.ftl`.'
        );
      }
    }
  }

  return null;
}

function main() {
  const raw = readStdin().trim();
  if (!raw) {
    allow();
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    allow();
    return;
  }

  const toolCall = payload.toolCall || {};
  const toolName = String(toolCall.name || '').toLowerCase();
  const args = toolCall.args || {};

  let violation = null;
  if (toolName === 'run_command') {
    violation = checkRunCommand(String(args.CommandLine || args.command || ''));
  } else if (toolName === 'write_file' || toolName === 'edit_file') {
    violation = checkFileEdit(toolName, args);
  }

  if (violation) {
    deny(violation);
  } else {
    allow();
  }
}

main();
