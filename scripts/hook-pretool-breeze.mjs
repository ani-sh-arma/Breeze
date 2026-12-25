#!/usr/bin/env node
/**
 * Antigravity PreToolUse hook for Breeze.
 * Enforces hardware safety (14 GiB RAM artifact-build guard), git hygiene,
 * and Anti-Zen / Chrome security bans in overlay/.
 *
 * Contract: reads protojson payload from stdin, prints strict protojson to stdout,
 * and exits 0 (even when denying, via {"decision":"deny","reason":"..."}).
 */

import fs from 'node:fs';
import path from 'node:path';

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

function checkRunCommand(cmd) {
  if (!cmd) return null;

  // 1. Block unconfigured full ./mach build on 14 GiB RAM host
  const machBuildRe = /(?:^|[;&|]\s*)(?:\.\/)?mach\s+build\b(?:\s+([^\n;&|]*))?/i;
  const machMatch = cmd.match(machBuildRe);
  if (machMatch) {
    const rest = (machMatch[1] || '').trim();
    const isFaster = /^faster\b/i.test(rest);
    const usesArtifactConfig = /mozconfig\.artifact/i.test(cmd);
    if (!isFaster && !usesArtifactConfig) {
      return (
        'Blocked by Breeze PreToolUse hook: unconfigured full `./mach build` risks OOM on this 14 GiB RAM host. ' +
        'Use `npm run gecko:build:faster` (2-10s) or `npm run gecko:build` (configs/mozconfig.artifact) instead.'
      );
    }
  }

  // 2. Block staging engine/ or obj-* build trees
  if (/\bgit\s+add\b/i.test(cmd)) {
    if (/(?:^|\s)(?:\.\/)?(?:engine(?:\/|\s|$)|obj-[^\s]*)/i.test(cmd)) {
      return (
        'Blocked by Breeze PreToolUse hook: never stage `engine/` or `obj-*` build trees into Git (AGENTS.md Section 4).'
      );
    }
  }

  // 3. Block force-pushing main
  if (/\bgit\s+push\b/i.test(cmd)) {
    const isForce = /(?:^|\s)(?:-f|--force|--force-with-lease)(?:\s|=|$)/i.test(cmd);
    const targetsMain = /(?:^|\s|:)main(?:\s|$)/i.test(cmd);
    if (isForce && targetsMain) {
      return (
        'Blocked by Breeze PreToolUse hook: force-pushing `main` is prohibited without explicit user override.'
      );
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

  if (!isTestFile && ['.js', '.mjs', '.xhtml', '.html'].includes(ext)) {
    const code = stripJsComments(text);
    const bannedPatterns = [
      { re: /\.\s*innerHTML\s*=/, label: 'innerHTML assignment' },
      { re: /\.\s*outerHTML\s*=/, label: 'outerHTML assignment' },
      { re: /\.\s*insertAdjacentHTML\s*\(/, label: 'insertAdjacentHTML()' },
      { re: /\bdocument\.write\s*\(/, label: 'document.write()' },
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
