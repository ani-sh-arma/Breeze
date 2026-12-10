#!/usr/bin/env node
/**
 * Layer 0 — Static Hygiene, Anti-Zen & Security Auditor (< 2s)
 *
 * Scans:
 *  1. overlay/**\/*.css   — Bans backdrop-filter, infinite chrome animations (outside [busy]/[progress]),
 *                           non-composited transitions, and rounded viewport clip-masks.
 *  2. overlay/**\/*.{js,mjs,sys.mjs} — Bans innerHTML/outerHTML/insertAdjacentHTML/document.write/eval/new Function,
 *                           hot setInterval (< 5000ms), and addEventListener without AbortController signal or unload cleanup.
 *  3. overlay/**\/*.{xhtml,html} — Enforces strict CSP meta tag, zero inline scripts, zero inline on*= handlers.
 *  4. breeze-prefs.js     — Enforces all ANTI_ZEN_PREF_POLICY invariants (disk cache ON, cache caps, AI/ML/telemetry OFF, security ON).
 *  5. surfer.json & mozconfigs — Verifies artifact build defaults and telemetry stripping.
 *  6. patches/*.patch     — Verifies clean unified diff structure and no accidental C++/Rust changes without override.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_ROOT,
  loadBreezePrefs,
  ANTI_ZEN_PREF_POLICY,
} from './lib/breeze-prefs-parser.mjs';

const FORBIDDEN_TRANSITION_PROPS = [
  'width',
  'height',
  'top',
  'left',
  'right',
  'bottom',
  'margin',
  'padding',
  'box-shadow',
  'filter',
  'backdrop-filter',
];

export function auditCssText(text, relPath) {
  const issues = [];
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lines = stripped.split(/\r?\n/);

  lines.forEach((line, i) => {
    const lineNo = i + 1;
    if (/(?:-webkit-)?backdrop-filter\s*:/i.test(line) && !/backdrop-filter\s*:\s*none/i.test(line)) {
      issues.push({
        rule: 'anti-zen/no-backdrop-filter',
        file: relPath,
        line: lineNo,
        message: 'backdrop-filter is banned in Breeze chrome (WebRender GPU killer)',
      });
    }

    if (/\banimation(?:-iteration-count)?\s*:[^;]*\binfinite\b/i.test(line)) {
      const ctxWindow = lines.slice(Math.max(0, i - 6), i + 1).join('\n');
      const allowlisted = /\[(?:busy|progress)\]/i.test(ctxWindow);
      if (!allowlisted) {
        issues.push({
          rule: 'anti-zen/no-infinite-chrome-animation',
          file: relPath,
          line: lineNo,
          message: 'Infinite CSS animations in chrome are banned outside [busy]/[progress] indicators',
        });
      }
    }

    const transMatch = line.match(/\btransition(?:-property)?\s*:\s*([^;]+)/i);
    if (transMatch && !/\bnone\b/i.test(transMatch[1])) {
      const value = transMatch[1].toLowerCase();
      if (/\ball\b/.test(value)) {
        issues.push({
          rule: 'anti-zen/compositor-only-transitions',
          file: relPath,
          line: lineNo,
          message: 'transition: all is banned; animate only transform and opacity (<= 150ms)',
        });
      }
      for (const prop of FORBIDDEN_TRANSITION_PROPS) {
        if (new RegExp(`\\b${prop}\\b`).test(value)) {
          issues.push({
            rule: 'anti-zen/compositor-only-transitions',
            file: relPath,
            line: lineNo,
            message: `Non-composited transition property "${prop}" is banned in chrome CSS`,
          });
        }
      }
    }
  });

  // Check for rounded border-radius / clip-path directly on live viewport containers
  const ruleBlocks = stripped.matchAll(/([^{}]+)\{([^{}]+)\}/g);
  for (const m of ruleBlocks) {
    const selector = m[1];
    const body = m[2];
    if (/(?:#tabbrowser-tabpanels|\bbrowser\b)/.test(selector)) {
      if (/(?:border-radius|clip-path)\s*:\s*(?!none|0\b)/i.test(body)) {
        issues.push({
          rule: 'anti-zen/no-viewport-clip-mask',
          file: relPath,
          line: 1,
          message: 'Rounded border-radius/clip-path on #tabbrowser-tabpanels or <browser> is banned (WebRender fallback)',
        });
      }
    }
  }

  return issues;
}

export function auditChromeJsText(text, relPath) {
  const issues = [];
  const lines = text.split(/\r?\n/);
  const isTestFile = /(?:^|\/)test\//.test(relPath);
  const hasUnloadCleanup = /\bunload\b|\bdestroy\s*\(|\bremoveEventListener\b/.test(text);

  const unsafePatterns = [
    { rule: 'security/no-innerhtml', re: /\.\s*(?:innerHTML|outerHTML)\s*=/, msg: 'innerHTML/outerHTML assignment is banned in privileged chrome' },
    { rule: 'security/no-insert-adjacent-html', re: /\binsertAdjacentHTML\s*\(/, msg: 'insertAdjacentHTML is banned in privileged chrome' },
    { rule: 'security/no-document-write', re: /\bdocument\.write(?:ln)?\s*\(/, msg: 'document.write is banned in privileged chrome' },
    { rule: 'security/no-eval', re: /\beval\s*\(/, msg: 'eval() is banned in privileged chrome' },
    { rule: 'security/no-new-function', re: /\bnew\s+Function\s*\(/, msg: 'new Function() is banned in privileged chrome' },
  ];

  lines.forEach((rawLine, i) => {
    const lineNo = i + 1;
    const line = rawLine.replace(/\/\/.*$/, '');

    for (const { rule, re, msg } of unsafePatterns) {
      if (re.test(line)) {
        issues.push({ rule, file: relPath, line: lineNo, message: msg });
      }
    }

    // Check hot setInterval (< 5000ms)
    const intervalMatch = line.match(/\bsetInterval\s*\([^,]+,\s*(\d+)\s*\)/);
    if (intervalMatch && Number.parseInt(intervalMatch[1], 10) < 5000) {
      issues.push({
        rule: 'anti-zen/no-hot-polling',
        file: relPath,
        line: lineNo,
        message: `setInterval(${intervalMatch[1]}ms) violates >= 5000ms chrome polling floor`,
      });
    }

    // Check addEventListener signal / cleanup hygiene in production chrome modules
    if (!isTestFile && /\.addEventListener\s*\(/.test(line)) {
      const snippet = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
      const hasSignal = /\bsignal\s*:/.test(snippet) || /once\s*:\s*true/.test(snippet);
      if (!hasSignal && !hasUnloadCleanup) {
        issues.push({
          rule: 'anti-zen/listener-lifecycle-signal',
          file: relPath,
          line: lineNo,
          message: 'addEventListener in chrome JS must pass { signal: abortController.signal } or { once: true }',
        });
      }
    }
  });

  return issues;
}

export function auditChromeHtmlText(text, relPath) {
  const issues = [];
  const hasCsp = /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(text);
  const hasObjectNone = /object-src\s+'none'/i.test(text);
  if (!hasCsp || !hasObjectNone) {
    issues.push({
      rule: 'security/chrome-strict-csp',
      file: relPath,
      line: 1,
      message: "Privileged chrome XHTML/HTML documents MUST declare a strict Content-Security-Policy with object-src 'none'",
    });
  }

  // Ban inline <script> blocks with non-empty bodies
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const body = (m[2] || '').trim();
    if (body.length > 0) {
      issues.push({
        rule: 'security/no-inline-script',
        file: relPath,
        line: 1,
        message: 'Inline <script> body is banned in privileged chrome documents',
      });
    }
  }

  // Ban inline on*= event handler attributes
  if (/\son[a-z]+\s*=/i.test(text)) {
    issues.push({
      rule: 'security/no-inline-event-handler',
      file: relPath,
      line: 1,
      message: 'Inline on*= event handler attributes are banned in privileged chrome documents',
    });
  }

  // Ban javascript: URIs
  if (/javascript\s*:/i.test(text)) {
    issues.push({
      rule: 'security/no-javascript-uri',
      file: relPath,
      line: 1,
      message: 'javascript: URIs are banned in privileged chrome documents',
    });
  }

  return issues;
}

export function auditPrefsMap(prefsMap, relPath = 'overlay/browser/app/profile/breeze-prefs.js') {
  const issues = [];
  for (const [key, expected] of Object.entries(ANTI_ZEN_PREF_POLICY.exact)) {
    const entry = prefsMap.get(key);
    if (!entry) {
      issues.push({
        rule: 'anti-zen/pref-required',
        file: relPath,
        line: 1,
        message: `Missing mandatory pref "${key}" (expected ${JSON.stringify(expected)})`,
      });
    } else if (entry.value !== expected) {
      issues.push({
        rule: 'anti-zen/pref-value',
        file: relPath,
        line: entry.line,
        message: `Pref "${key}" is ${JSON.stringify(entry.value)}, expected ${JSON.stringify(expected)}`,
      });
    }
  }

  for (const [key, maxVal] of Object.entries(ANTI_ZEN_PREF_POLICY.maxInt)) {
    const entry = prefsMap.get(key);
    if (!entry) {
      issues.push({
        rule: 'anti-zen/pref-required',
        file: relPath,
        line: 1,
        message: `Missing mandatory capped pref "${key}" (expected <= ${maxVal})`,
      });
    } else if (typeof entry.value !== 'number' || entry.value > maxVal) {
      issues.push({
        rule: 'anti-zen/pref-ceiling',
        file: relPath,
        line: entry.line,
        message: `Pref "${key}" is ${JSON.stringify(entry.value)}, must be <= ${maxVal}`,
      });
    }
  }

  for (const [key, minVal] of Object.entries(ANTI_ZEN_PREF_POLICY.minInt)) {
    const entry = prefsMap.get(key);
    if (!entry || typeof entry.value !== 'number' || entry.value < minVal) {
      issues.push({
        rule: 'security/pref-floor',
        file: relPath,
        line: entry?.line ?? 1,
        message: `Pref "${key}" must be >= ${minVal} (found ${JSON.stringify(entry?.value)})`,
      });
    }
  }

  return issues;
}

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

export function runStaticAudit(rootDir = PROJECT_ROOT) {
  const t0 = performance.now();
  const issues = [];
  const stats = { cssFiles: 0, jsFiles: 0, htmlFiles: 0, prefsChecked: 0, patchFiles: 0 };

  const overlayDir = path.join(rootDir, 'overlay');
  for (const file of walkFiles(overlayDir)) {
    const rel = path.relative(rootDir, file);
    if (file.endsWith('.css')) {
      stats.cssFiles++;
      issues.push(...auditCssText(fs.readFileSync(file, 'utf8'), rel));
    } else if (file.endsWith('.xhtml') || file.endsWith('.html')) {
      stats.htmlFiles++;
      issues.push(...auditChromeHtmlText(fs.readFileSync(file, 'utf8'), rel));
    } else if (
      (file.endsWith('.mjs') || file.endsWith('.js')) &&
      !rel.endsWith('breeze-prefs.js') &&
      !rel.endsWith('firefox-branding.js')
    ) {
      stats.jsFiles++;
      issues.push(...auditChromeJsText(fs.readFileSync(file, 'utf8'), rel));
    }
  }

  // Audit breeze-prefs.js
  const prefsFile = path.join(rootDir, 'overlay', 'browser', 'app', 'profile', 'breeze-prefs.js');
  if (!fs.existsSync(prefsFile)) {
    issues.push({
      rule: 'anti-zen/prefs-missing',
      file: 'overlay/browser/app/profile/breeze-prefs.js',
      line: 1,
      message: 'breeze-prefs.js is missing',
    });
  } else {
    const prefsMap = loadBreezePrefs(prefsFile);
    stats.prefsChecked = prefsMap.size;
    issues.push(...auditPrefsMap(prefsMap));
  }

  // Audit surfer.json & mozconfigs
  const surferPath = path.join(rootDir, 'surfer.json');
  if (!fs.existsSync(surferPath)) {
    issues.push({ rule: 'phase0/surfer-missing', file: 'surfer.json', line: 1, message: 'surfer.json is missing' });
  } else {
    const surfer = JSON.parse(fs.readFileSync(surferPath, 'utf8'));
    const major = Number.parseInt(String(surfer?.version?.version || '0').split('.')[0], 10);
    if (!Number.isFinite(major) || major < 153) {
      issues.push({
        rule: 'phase0/firefox-version-floor',
        file: 'surfer.json',
        line: 1,
        message: `Pinned Firefox version (${surfer?.version?.version}) must be >= 153`,
      });
    }
  }

  const artifactMoz = path.join(rootDir, 'configs', 'mozconfig.artifact');
  if (!fs.existsSync(artifactMoz)) {
    issues.push({
      rule: 'phase0/mozconfig-artifact-missing',
      file: 'configs/mozconfig.artifact',
      line: 1,
      message: 'configs/mozconfig.artifact is missing',
    });
  } else {
    const text = fs.readFileSync(artifactMoz, 'utf8');
    if (!/--enable-artifact-builds/.test(text)) {
      issues.push({
        rule: 'phase0/artifact-builds-required',
        file: 'configs/mozconfig.artifact',
        line: 1,
        message: 'Local mozconfig.artifact MUST enable --enable-artifact-builds',
      });
    }
  }

  // Audit patches/*.patch
  const patchesDir = path.join(rootDir, 'patches');
  if (fs.existsSync(patchesDir)) {
    for (const name of fs.readdirSync(patchesDir).filter((f) => f.endsWith('.patch'))) {
      stats.patchFiles++;
      const rel = path.join('patches', name);
      const diff = fs.readFileSync(path.join(patchesDir, name), 'utf8');
      if (!/^---\s/m.test(diff) || !/^\+\+\+\s/m.test(diff)) {
        issues.push({
          rule: 'patch/invalid-unified-diff',
          file: rel,
          line: 1,
          message: 'Patch file is not a valid unified diff',
        });
      }
      if (/^\+\+\+\s+[ab]\/.*\.(?:cpp|cc|c|h|rs)\s*$/m.test(diff) && !diff.includes('BREEZE-ALLOW-NATIVE-PATCH')) {
        issues.push({
          rule: 'patch/no-unapproved-native-code',
          file: rel,
          line: 1,
          message: 'C++/Rust patch breaks local artifact builds (add BREEZE-ALLOW-NATIVE-PATCH with justification if strictly required)',
        });
      }
    }
  }

  return {
    layer: 0,
    name: 'Static Hygiene, Anti-Zen & Security Audit',
    ok: issues.length === 0,
    durationMs: Math.round(performance.now() - t0),
    stats,
    issues,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const report = runStaticAudit();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
