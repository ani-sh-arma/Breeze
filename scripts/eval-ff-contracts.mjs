#!/usr/bin/env node
/**
 * Pillar 6 — Upstream Firefox 162 API, Pref & CSS Token Contract Guard
 *
 * Verifies Breeze's overlay contracts directly against the fetched upstream
 * Firefox source tree in `engine/`:
 *   1. Upstream Chrome API calls in `overlay/browser/components/breeze/*.sys.mjs`
 *      and `content/breeze-preferences.js`, `content/breeze-welcome.js`
 *      against their defining modules in `engine/`.
 *   2. Upstream (non-`breeze.*`) pref keys in `overlay/browser/app/profile/breeze-prefs.js`
 *      against `firefox.js`, `all.js`, `StaticPrefList.yaml`, `branding/`, and `newtab/`.
 *   3. Assigned Firefox native CSS custom properties in `BreezeThemes.sys.mjs`
 *      (`buildThemeCssProperties`) and all 4 CSS files in `content/`
 *      (`breeze-chrome.css`, `breeze-content.css`, `breeze-preferences.css`,
 *      `breeze-welcome.css`) against `engine/browser/themes/`,
 *      `engine/toolkit/themes/`, and `engine/browser/components/`.
 *
 * Usage:
 *   node scripts/eval-ff-contracts.mjs [--json-out=<path>]
 *
 * Exit code: 0 if all 3 checks pass, 1 otherwise.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, loadBreezePrefs } from './lib/breeze-prefs-parser.mjs';

const ENGINE_DIR = path.join(PROJECT_ROOT, 'engine');
const BREEZE_DIR = path.join(PROJECT_ROOT, 'overlay', 'browser', 'components', 'breeze');
const BREEZE_THEMES_PATH = path.join(BREEZE_DIR, 'BreezeThemes.sys.mjs');
const BREEZE_CONTENT_DIR = path.join(BREEZE_DIR, 'content');
const BREEZE_EXTRA_JS_FILES = [
  path.join(BREEZE_CONTENT_DIR, 'breeze-preferences.js'),
  path.join(BREEZE_CONTENT_DIR, 'breeze-welcome.js'),
];
const BREEZE_CSS_FILES = [
  path.join(BREEZE_CONTENT_DIR, 'breeze-chrome.css'),
  path.join(BREEZE_CONTENT_DIR, 'breeze-content.css'),
  path.join(BREEZE_CONTENT_DIR, 'breeze-preferences.css'),
  path.join(BREEZE_CONTENT_DIR, 'breeze-welcome.css'),
];

/**
 * Upstream Firefox chrome singletons/objects and their defining source files.
 */
const API_TARGETS = [
  {
    name: 'SessionStore',
    files: ['engine/browser/components/sessionstore/SessionStore.sys.mjs'],
    aliasMatchers: [
      { alias: 'ss', bindRe: /\b(?:const|let|var)\s+ss\s*=\s*[^;\n]*\bSessionStore\b/ },
    ],
  },
  {
    name: 'gBrowser',
    files: [
      'engine/browser/components/tabbrowser/Tabbrowser.sys.mjs',
      'engine/browser/components/tabbrowser/content/tabs.mjs',
      'engine/browser/components/tabbrowser/content/tabbrowser.js',
      'engine/browser/components/tabbrowser/content/tabs.js',
    ],
    aliasMatchers: [],
  },
  {
    name: 'SidebarController',
    files: ['engine/browser/components/sidebar/browser-sidebar.js'],
    aliasMatchers: [
      { alias: 'sidebarCtrl', bindRe: /\b(?:const|let|var)\s+sidebarCtrl\s*=\s*[^;\n]*\bSidebarController\b/ },
    ],
  },
  {
    name: 'BrowserCommands',
    files: ['engine/browser/base/content/browser-commands.js'],
    aliasMatchers: [],
  },
  {
    name: 'ContextualIdentityService',
    files: ['engine/toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs'],
    aliasMatchers: [
      {
        alias: 'cis',
        bindRe: /\b(?:const|let|var)\s+cis\s*=\s*[^;\n]*\b(?:getContextualIdentityService|ContextualIdentityService)\b/,
      },
    ],
  },
  {
    name: 'gUnifiedExtensions',
    files: ['engine/browser/base/content/browser-addons.js'],
    aliasMatchers: [
      { alias: 'ue', bindRe: /\b(?:const|let|var)\s+ue\s*=\s*[^;\n]*\bgUnifiedExtensions\b/ },
    ],
  },
  {
    name: 'BookmarkingUI',
    files: ['engine/browser/base/content/browser-places.js'],
    aliasMatchers: [],
  },
  {
    name: 'gURLBar',
    files: [
      'engine/browser/components/urlbar/content/UrlbarInput.mjs',
      'engine/browser/components/urlbar/content/UrlbarInputBase.mjs',
    ],
    aliasMatchers: [],
  },
  {
    name: 'PanelMultiView',
    files: ['engine/browser/components/customizableui/PanelMultiView.sys.mjs'],
    aliasMatchers: [
      { alias: 'pmv', bindRe: /\b(?:const|let|var)\s+pmv\s*=\s*[^;\n]*\bPanelMultiView\b/ },
    ],
  },
  {
    name: 'PanelUI',
    files: ['engine/browser/components/customizableui/content/panelUI.js'],
    aliasMatchers: [
      { alias: 'panelUI', bindRe: /\b(?:const|let|var)\s+panelUI\s*=\s*[^;\n]*\bPanelUI\b/ },
    ],
  },
  {
    name: 'BrowserAddonUI',
    files: ['engine/browser/base/content/browser-addons.js'],
    aliasMatchers: [],
  },
  {
    name: 'PlacesUtils',
    files: ['engine/toolkit/components/places/PlacesUtils.sys.mjs'],
    aliasMatchers: [],
  },
  {
    name: 'ContentBlockingAllowList',
    files: ['engine/toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs'],
    aliasMatchers: [
      {
        alias: 'cbal',
        bindRe: /\b(?:const|let|var)\s+cbal\s*=\s*[^;\n]*\b(?:getAllowListService|ContentBlockingAllowList)\b/,
      },
    ],
  },
  {
    name: 'SearchService',
    files: ['engine/toolkit/components/search/SearchService.sys.mjs'],
    aliasMatchers: [],
  },
  {
    name: 'MigrationUtils',
    files: ['engine/browser/components/migration/MigrationUtils.sys.mjs'],
    aliasMatchers: [],
  },
  {
    name: 'Downloads',
    files: ['engine/toolkit/components/downloads/Downloads.sys.mjs'],
    aliasMatchers: [],
  },
  {
    name: 'gBrowserInit',
    files: ['engine/browser/base/content/browser-init.js'],
    aliasMatchers: [],
  },
];

/**
 * Known legacy -> modern API pairs. A legacy symbol is only allowed if guarded
 * via `typeof <obj>.<legacy> === "function"` right after checking the modern
 * replacement (which itself must exist in upstream `engine/`).
 */
const GUARDED_LEGACY_PAIRS = {
  SessionStore: {
    getTabValue: 'getCustomTabValue',
    setTabValue: 'setCustomTabValue',
    deleteTabValue: 'deleteCustomTabValue',
    getWindowValue: 'getCustomWindowValue',
    setWindowValue: 'setCustomWindowValue',
    deleteWindowValue: 'deleteCustomWindowValue',
  },
};

/**
 * Explicit defensive-policy pref allowlist: retained in `breeze-prefs.js`
 * because `BreezePrefs.sys.mjs` / `ANTI_ZEN_PREF_POLICY` assert them hard-off.
 */
const DEFENSIVE_POLICY_PREF_ALLOWLIST = new Map([
  [
    'toolkit.telemetry.enabled',
    'Defensive policy invariant enforced by BreezePrefs.sys.mjs / ANTI_ZEN_PREF_POLICY (telemetry hard-off).',
  ],
  [
    'extensions.pocket.enabled',
    'Defensive policy invariant enforced by BreezePrefs.sys.mjs / ANTI_ZEN_PREF_POLICY (Pocket hard-off).',
  ],
]);

const PREF_SOURCE_FILES = [
  'engine/browser/app/profile/firefox.js',
  'engine/modules/libpref/init/all.js',
  'engine/modules/libpref/init/StaticPrefList.yaml',
];

const PREF_SOURCE_DIRS = [
  'engine/browser/branding',
  'engine/browser/extensions/newtab',
];

const CSS_TOKEN_SEARCH_DIRS = [
  'engine/browser/themes',
  'engine/toolkit/themes',
  'engine/browser/components',
];

const NEWTAB_PREF_PREFIX = 'browser.newtabpage.activity-stream.';

function parseArgs(argv) {
  let jsonOut = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length);
    } else if (arg === '--json-out' && i + 1 < argv.length) {
      jsonOut = argv[++i];
    }
  }
  return { jsonOut };
}

function relPath(absPath) {
  return path.relative(PROJECT_ROOT, absPath).split(path.sep).join('/');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Strips JS // line comments and /* block comments *\/ while preserving string
 * literals, template literals, and newline positions so line numbers stay exact.
 */
function stripJsComments(source, { blankStrings = false } = {}) {
  const len = source.length;
  let out = '';
  let i = 0;
  let prevSig = '';

  const isRegexStart = () =>
    !prevSig || '(=:[!&|?{};,+-%*~^<>'.includes(prevSig);

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += blankStrings ? ' ' : ch;
      i++;
      while (i < len) {
        const sc = source[i];
        if (sc === '\\' && i + 1 < len) {
          out += blankStrings
            ? source[i + 1] === '\n'
              ? ' \n'
              : '  '
            : sc + source[i + 1];
          i += 2;
          continue;
        }
        if (sc === quote) {
          out += blankStrings ? ' ' : sc;
          i++;
          break;
        }
        out += blankStrings && sc !== '\n' ? ' ' : sc;
        i++;
      }
      prevSig = quote;
      continue;
    }

    // Template literal
    if (ch === '`') {
      out += blankStrings ? ' ' : ch;
      i++;
      let exprDepth = 0;
      while (i < len) {
        const tc = source[i];
        if (tc === '\\' && i + 1 < len) {
          out += blankStrings && exprDepth === 0
            ? source[i + 1] === '\n'
              ? ' \n'
              : '  '
            : tc + source[i + 1];
          i += 2;
          continue;
        }
        if (exprDepth === 0 && tc === '$' && source[i + 1] === '{') {
          exprDepth = 1;
          out += blankStrings ? '  ' : '${';
          i += 2;
          continue;
        }
        if (exprDepth > 0) {
          if (tc === '{') exprDepth++;
          else if (tc === '}') exprDepth--;
          out += tc;
          i++;
          continue;
        }
        if (tc === '`') {
          out += blankStrings ? ' ' : tc;
          i++;
          break;
        }
        out += blankStrings && tc !== '\n' ? ' ' : tc;
        i++;
      }
      prevSig = '`';
      continue;
    }

    // Regex literal (heuristic)
    if (ch === '/' && isRegexStart() && next !== '\n' && next !== undefined) {
      let j = i + 1;
      let inClass = false;
      let valid = true;
      while (j < len) {
        const rc = source[j];
        if (rc === '\n') {
          valid = false;
          break;
        }
        if (rc === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (rc === '[') inClass = true;
        else if (rc === ']') inClass = false;
        else if (rc === '/' && !inClass) {
          j++;
          while (j < len && /[a-z]/i.test(source[j])) j++;
          break;
        }
        j++;
      }
      if (valid && j <= len && source[j - 1] !== '\n') {
        const seg = source.slice(i, j);
        out += blankStrings ? seg.replace(/[^\n]/g, ' ') : seg;
        i = j;
        prevSig = '/';
        continue;
      }
    }

    out += ch;
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      prevSig = ch;
    }
    i++;
  }

  return out;
}

/**
 * Strips CSS /* block comments *\/ while preserving newlines.
 */
function stripCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * Collects declared symbol names (methods, getters, setters, fields, `this.prop =`,
 * and `Object.defineProperty` / lazy getter definitions) from upstream JS/MJS source.
 */
function extractDefinedSymbols(rawSource) {
  const code = stripJsComments(rawSource);
  const symbols = new Set();

  // 1. Class/object method, getter, setter, or field declaration
  //    e.g. `foo(a) {`, `async foo() {`, `get foo() {`, `foo: ...`, `foo = ...`, `static foo = ...`
  const declRe =
    /(?:^|[;,{}\n])[ \t]*(?:export[ \t]+)?(?:static[ \t]+)?(?:async[ \t]+)?(?:get[ \t]+|set[ \t]+)?([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*(?=\(|:(?!:)|=(?!=))/gm;
  let m;
  const keywords = new Set([
    'if',
    'else',
    'for',
    'while',
    'do',
    'switch',
    'case',
    'catch',
    'finally',
    'try',
    'return',
    'throw',
    'new',
    'typeof',
    'void',
    'delete',
    'await',
    'yield',
    'function',
    'class',
    'const',
    'let',
    'var',
    'import',
    'export',
    'from',
    'default',
    'super',
    'in',
    'of',
    'instanceof',
  ]);
  while ((m = declRe.exec(code)) !== null) {
    const name = m[1];
    if (!keywords.has(name)) {
      symbols.add(name);
    }
  }

  // 2. Assignments on `this.<prop> =` or `this.<prop>?.` or `Object.defineProperty(..., "<prop>")`
  const thisAssignRe = /\bthis\.([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*(?:=(?!=))/g;
  while ((m = thisAssignRe.exec(code)) !== null) {
    symbols.add(m[1]);
  }

  const definePropRe =
    /\b(?:defineProperty|defineLazyGetter|addLazyGetter|defineLazyServiceGetter|defineLazyPreferenceGetter)\s*\([^,]+,\s*["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g;
  while ((m = definePropRe.exec(code)) !== null) {
    symbols.add(m[1]);
  }

  // 3. Direct object property assignments on well-known global objects (`BookmarkingUI.star =`, etc.)
  const targetNamesPattern = API_TARGETS.map((t) => escapeRegExp(t.name)).join('|');
  const directAssignRe = new RegExp(
    `\\b(?:${targetNamesPattern})\\.([A-Za-z_$][A-Za-z0-9_$]*)[ \\t]*=(?!=)`,
    'g'
  );
  while ((m = directAssignRe.exec(code)) !== null) {
    symbols.add(m[1]);
  }

  return symbols;
}

function isGuardedLegacyCall(lines, lineIdx, objName, prop, targetName, definedSymbols) {
  const modern = GUARDED_LEGACY_PAIRS[targetName]?.[prop];
  if (!modern || !definedSymbols.has(modern)) return false;

  const escProp = escapeRegExp(prop);
  const escModern = escapeRegExp(modern);
  const escObj = escapeRegExp(objName);

  // Check that the current line or immediately preceding line has `typeof <obj>.<prop> === "function"`
  const guardWindowStart = Math.max(0, lineIdx - 2);
  const guardWindow = lines.slice(guardWindowStart, lineIdx + 1).join('\n');
  const legacyGuardRe = new RegExp(`typeof\\s+${escObj}\\.${escProp}\\s*===?\\s*["']function["']`);
  if (!legacyGuardRe.test(guardWindow)) return false;

  // Check that the modern replacement was checked/called in the immediately preceding ~8 lines
  const modernWindowStart = Math.max(0, lineIdx - 8);
  const modernWindow = lines.slice(modernWindowStart, lineIdx + 1).join('\n');
  const modernCheckRe = new RegExp(`\\b${escObj}\\??\\.${escModern}\\b`);
  return modernCheckRe.test(modernWindow);
}

function runCheck1ApiContracts() {
  const start = performance.now();
  const targetData = new Map();
  const missingSourceFiles = [];

  for (const target of API_TARGETS) {
    const existingFiles = target.files
      .map((f) => path.join(PROJECT_ROOT, f))
      .filter((abs) => fs.existsSync(abs));

    if (existingFiles.length === 0) {
      missingSourceFiles.push({ target: target.name, searched: target.files });
      targetData.set(target.name, { target, symbols: new Set(), sourceFiles: [] });
      continue;
    }

    const symbols = new Set();
    for (const abs of existingFiles) {
      const content = fs.readFileSync(abs, 'utf8');
      for (const sym of extractDefinedSymbols(content)) {
        symbols.add(sym);
      }
    }
    targetData.set(target.name, {
      target,
      symbols,
      sourceFiles: existingFiles.map(relPath),
    });
  }

  const moduleFiles = [
    ...fs
      .readdirSync(BREEZE_DIR, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.sys.mjs'))
      .map((d) => path.join(BREEZE_DIR, d.name)),
    ...BREEZE_EXTRA_JS_FILES.filter((abs) => fs.existsSync(abs)),
  ].sort();

  const failures = [];
  const guardedFallbacks = [];
  let totalAccessesChecked = 0;

  for (const absFile of moduleFiles) {
    const raw = fs.readFileSync(absFile, 'utf8');
    // Strip comments AND blank string literals so URL/doc/error strings don't trigger false matches.
    const code = stripJsComments(raw, { blankStrings: false });
    const scanCode = stripJsComments(raw, { blankStrings: true });
    const rawLines = code.split(/\r?\n/);
    const rel = relPath(absFile);

    for (const { target, symbols } of targetData.values()) {
      const namesToScan = [target.name];
      for (const { alias, bindRe } of target.aliasMatchers) {
        if (bindRe.test(scanCode)) {
          namesToScan.push(alias);
        }
      }

      for (const objName of namesToScan) {
        const accessRe = new RegExp(
          `(?<![A-Za-z0-9_$])${escapeRegExp(objName)}\\s*(?:\\?\\.|\\.)\\s*([A-Za-z_$][A-Za-z0-9_$]*)`,
          'g'
        );
        let m;
        while ((m = accessRe.exec(scanCode)) !== null) {
          const prop = m[1];
          const line = lineNumberAt(scanCode, m.index);
          const lineIdx = line - 1;
          totalAccessesChecked++;

          if (symbols.has(prop)) {
            continue;
          }

          if (isGuardedLegacyCall(rawLines, lineIdx, objName, prop, target.name, symbols)) {
            guardedFallbacks.push({
              file: rel,
              line,
              target: target.name,
              accessor: `${objName}.${prop}`,
              modernAlternative: GUARDED_LEGACY_PAIRS[target.name][prop],
            });
            continue;
          }

          failures.push({
            file: rel,
            line,
            target: target.name,
            accessor: `${objName}.${prop}`,
            property: prop,
            snippet: (rawLines[lineIdx] || '').trim(),
            expectedIn: target.files.filter((f) => fs.existsSync(path.join(PROJECT_ROOT, f))),
          });
        }
      }
    }
  }

  return {
    ok: failures.length === 0 && missingSourceFiles.length === 0,
    durationMs: Math.round(performance.now() - start),
    filesScanned: moduleFiles.length,
    totalAccessesChecked,
    guardedFallbacksCount: guardedFallbacks.length,
    guardedFallbacks,
    missingSourceFiles,
    failures,
  };
}

function collectFilesRecursive(dirAbs, predicate, out = []) {
  if (!fs.existsSync(dirAbs)) return out;
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'test' || entry.name === 'tests' || entry.name === 'mochitest' || entry.name === 'xpcshell') {
        continue;
      }
      collectFilesRecursive(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractDeclaredPrefsFromJs(raw, outSet, { newtabRelative = false } = {}) {
  const code = stripJsComments(raw);
  const prefCallRe = /\b(?:pref|sticky_pref|locked_pref|user_pref)\(\s*["']([^"']+)["']/g;
  let m;
  while ((m = prefCallRe.exec(code)) !== null) {
    outSet.add(m[1]);
  }

  if (newtabRelative) {
    // ActivityStream.sys.mjs declares prefs inside `PREFS_CONFIG = new Map([ ... ])`
    // as relative suffixes prefixed by `browser.newtabpage.activity-stream.`.
    // Also capture explicit full pref strings in newtab modules (e.g. `id: "browser.newtabpage.activity-stream.foo"`).
    const fullRe = /["'](browser\.newtabpage\.activity-stream\.[A-Za-z0-9._-]+)["']/g;
    while ((m = fullRe.exec(code)) !== null) {
      outSet.add(m[1]);
    }

    const mapStart = code.indexOf('PREFS_CONFIG');
    if (mapStart !== -1) {
      const rest = code.slice(mapStart);
      const endMatch = /\n[ \t]*\]\);?/.exec(rest);
      const mapSlice = endMatch ? rest.slice(0, endMatch.index) : rest;
      const entryRe = /\[\s*["']([A-Za-z0-9._-]+)["']\s*,/g;
      while ((m = entryRe.exec(mapSlice)) !== null) {
        const key = m[1];
        if (!key.startsWith('browser.')) {
          outSet.add(`${NEWTAB_PREF_PREFIX}${key}`);
        } else {
          outSet.add(key);
        }
      }
    }

    // Some newtab prefs are referenced as short constants/strings inside ActivityStream.sys.mjs
    // (e.g. `["feeds.topsites", ...]`, `"showWeather"`, etc.). Capture explicit `["...", {` entries.
    const tupleRe = /\[\s*["']([A-Za-z0-9._-]+)["']\s*,\s*\{/g;
    while ((m = tupleRe.exec(code)) !== null) {
      const key = m[1];
      if (!key.startsWith('browser.')) {
        outSet.add(`${NEWTAB_PREF_PREFIX}${key}`);
      } else {
        outSet.add(key);
      }
    }
  }
}

function extractDeclaredPrefsFromStaticYaml(raw, outSet) {
  const nameRe = /^\s*-\s*name:\s*["']?([A-Za-z0-9._-]+)["']?/gm;
  let m;
  while ((m = nameRe.exec(raw)) !== null) {
    outSet.add(m[1]);
  }
}

function findRuntimePrefReference(prefKey) {
  const searchRoot = path.join(PROJECT_ROOT, 'engine', 'browser', 'components');
  if (!fs.existsSync(searchRoot)) return null;
  const escaped = escapeRegExp(prefKey);
  const pattern = `["']${escaped}["']`;
  try {
    const out = execFileSync(
      'grep',
      [
        '-r',
        '-l',
        '-m',
        '1',
        '-P',
        '--exclude-dir=test',
        '--exclude-dir=tests',
        '--exclude-dir=mochitest',
        '--exclude-dir=xpcshell',
        '--exclude-dir=breeze',
        '--include=*.mjs',
        '--include=*.js',
        pattern,
        searchRoot,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    ).trim();
    if (!out) return null;
    const first = out.split('\n')[0].trim();
    return first ? relPath(first) : null;
  } catch (err) {
    if (err && err.status === 1) return null;
    return null;
  }
}

function runCheck2PrefContracts() {
  const start = performance.now();
  const parsedPrefs = loadBreezePrefs();
  const declaredPrefs = new Set();
  const scannedSources = [];

  for (const rel of PREF_SOURCE_FILES) {
    const abs = path.join(PROJECT_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    scannedSources.push(rel);
    const content = fs.readFileSync(abs, 'utf8');
    if (rel.endsWith('.yaml')) {
      extractDeclaredPrefsFromStaticYaml(content, declaredPrefs);
    } else {
      extractDeclaredPrefsFromJs(content, declaredPrefs);
    }
  }

  for (const relDir of PREF_SOURCE_DIRS) {
    const absDir = path.join(PROJECT_ROOT, relDir);
    const isNewtab = relDir.endsWith('/newtab');
    const files = collectFilesRecursive(absDir, (_full, name) => {
      if (isNewtab) return name === 'ActivityStream.sys.mjs' || name.endsWith('.js') || name.endsWith('.sys.mjs');
      return name.endsWith('.js');
    });
    for (const abs of files) {
      const content = fs.readFileSync(abs, 'utf8');
      extractDeclaredPrefsFromJs(content, declaredPrefs, { newtabRelative: isNewtab });
    }
    scannedSources.push(`${relDir} (${files.length} files)`);
  }

  const allowlisted = [];
  const runtimeReferenced = [];
  const failures = [];
  let breezePrefCount = 0;
  let upstreamPrefCount = 0;

  for (const entry of parsedPrefs.values()) {
    if (entry.key.startsWith('breeze.')) {
      breezePrefCount++;
      continue;
    }
    upstreamPrefCount++;

    if (declaredPrefs.has(entry.key)) {
      continue;
    }

    if (DEFENSIVE_POLICY_PREF_ALLOWLIST.has(entry.key)) {
      allowlisted.push({
        key: entry.key,
        line: entry.line,
        reason: DEFENSIVE_POLICY_PREF_ALLOWLIST.get(entry.key),
      });
      continue;
    }

    const runtimeFile = findRuntimePrefReference(entry.key);
    if (runtimeFile) {
      runtimeReferenced.push({
        key: entry.key,
        line: entry.line,
        referencedIn: runtimeFile,
      });
      continue;
    }

    failures.push({
      key: entry.key,
      line: entry.line,
      value: entry.value,
      reason: 'Pref key not declared in firefox.js, all.js, StaticPrefList.yaml, branding/, or newtab/, and not referenced in browser/components/.',
    });
  }

  return {
    ok: failures.length === 0,
    durationMs: Math.round(performance.now() - start),
    breezePrefCount,
    upstreamPrefCount,
    declaredUpstreamPrefsIndexed: declaredPrefs.size,
    scannedSources,
    allowlisted,
    runtimeReferenced,
    failures,
  };
}

function extractThemeCssVars(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const code = stripJsComments(raw);
  const fnStart = code.indexOf('export function buildThemeCssProperties');
  if (fnStart === -1) {
    throw new Error(`Could not locate buildThemeCssProperties in ${relPath(filePath)}`);
  }

  // Slice balanced function body
  const openBrace = code.indexOf('{', fnStart);
  let depth = 0;
  let end = openBrace;
  for (let i = openBrace; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  const fnBody = code.slice(openBrace, end);
  const results = [];
  const keyRe = /["'](--[a-z0-9-]+)["']\s*:/g;
  let m;
  while ((m = keyRe.exec(fnBody)) !== null) {
    const token = m[1];
    if (token.startsWith('--breeze-') || token.startsWith('--newtab-')) continue;
    results.push({
      token,
      file: relPath(filePath),
      line: lineNumberAt(code, openBrace + m.index),
    });
  }
  return results;
}

function extractChromeCssVars(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const css = stripCssComments(raw);
  const results = [];
  const declRe = /(?:^|[\s;{])(--[a-z0-9-]+)\s*:/gm;
  let m;
  while ((m = declRe.exec(css)) !== null) {
    const token = m[1];
    if (token.startsWith('--breeze-') || token.startsWith('--newtab-')) continue;
    results.push({
      token,
      file: relPath(filePath),
      line: lineNumberAt(css, m.index + m[0].indexOf('--')),
    });
  }
  return results;
}

function findMatchingTokensWithGrep(tokens, absDirs) {
  const existingDirs = absDirs.filter((d) => fs.existsSync(d));
  if (existingDirs.length === 0 || tokens.length === 0) return new Set();

  // Single fast grep -oHE across all search dirs with exact CSS custom property boundary
  // Pattern: --(name1|name2|...) followed by non-[A-Za-z0-9_-] or EOL
  const suffixes = tokens.map((t) => escapeRegExp(t.slice(2)));
  const pattern = `--(?:${suffixes.join('|')})(?![A-Za-z0-9_-])`;

  try {
    const output = execFileSync(
      'grep',
      [
        '-r',
        '-o',
        '-h',
        '-P',
        '--exclude-dir=test',
        '--exclude-dir=tests',
        '--exclude-dir=mochitest',
        '--exclude-dir=xpcshell',
        '--include=*.css',
        '--include=*.scss',
        '--include=*.inc.css',
        '--include=*.mjs',
        '--include=*.js',
        '--include=*.xhtml',
        pattern,
        ...existingDirs,
      ],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const found = new Set();
    for (const line of output.split('\n')) {
      const tok = line.trim();
      if (tok) found.add(tok);
    }
    return found;
  } catch (err) {
    // grep exits 1 when no matches are found
    if (err && err.status === 1) {
      return new Set();
    }
    // Fallback to pure Node walk if grep -P is unavailable
    return findMatchingTokensWithNode(tokens, existingDirs);
  }
}

function findMatchingTokensWithNode(tokens, absDirs) {
  const suffixes = tokens.map((t) => escapeRegExp(t.slice(2)));
  const re = new RegExp(`--(?:${suffixes.join('|')})(?![A-Za-z0-9_-])`, 'g');
  const found = new Set();
  const allowedExts = new Set(['.css', '.scss', '.mjs', '.js', '.xhtml']);

  for (const dir of absDirs) {
    const files = collectFilesRecursive(dir, (_full, name) =>
      allowedExts.has(path.extname(name))
    );
    for (const abs of files) {
      if (found.size === tokens.length) return found;
      const text = fs.readFileSync(abs, 'utf8');
      let m;
      while ((m = re.exec(text)) !== null) {
        found.add(m[0]);
      }
      re.lastIndex = 0;
    }
  }
  return found;
}

function runCheck3CssTokenContracts() {
  const start = performance.now();
  const cssFiles = BREEZE_CSS_FILES.filter((abs) => fs.existsSync(abs));
  const occurrences = [
    ...extractThemeCssVars(BREEZE_THEMES_PATH),
    ...cssFiles.flatMap((abs) => extractChromeCssVars(abs)),
  ];

  const byToken = new Map();
  for (const occ of occurrences) {
    if (!byToken.has(occ.token)) {
      byToken.set(occ.token, []);
    }
    byToken.get(occ.token).push({ file: occ.file, line: occ.line });
  }

  const uniqueTokens = [...byToken.keys()].sort();
  const absSearchDirs = CSS_TOKEN_SEARCH_DIRS.map((d) => path.join(PROJECT_ROOT, d));
  const matched = findMatchingTokensWithGrep(uniqueTokens, absSearchDirs);

  const failures = [];
  for (const token of uniqueTokens) {
    if (!matched.has(token)) {
      failures.push({
        token,
        locations: byToken.get(token),
        reason: `CSS custom property not found in ${CSS_TOKEN_SEARCH_DIRS.join(', ')}.`,
      });
    }
  }

  return {
    ok: failures.length === 0,
    durationMs: Math.round(performance.now() - start),
    filesScanned: cssFiles.length + 1,
    uniqueTokensChecked: uniqueTokens.length,
    totalAssignmentsChecked: occurrences.length,
    searchDirs: CSS_TOKEN_SEARCH_DIRS,
    failures,
  };
}

function main() {
  const totalStart = performance.now();
  const { jsonOut } = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(ENGINE_DIR)) {
    const errReport = {
      ok: false,
      error: `Missing upstream Firefox source tree at ${ENGINE_DIR}`,
      durationMs: Math.round(performance.now() - totalStart),
    };
    const text = JSON.stringify(errReport, null, 2);
    if (jsonOut) {
      const outAbs = path.resolve(jsonOut);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.writeFileSync(outAbs, `${text}\n`, 'utf8');
    }
    console.log(text);
    process.exit(1);
  }

  const apiContracts = runCheck1ApiContracts();
  const prefContracts = runCheck2PrefContracts();
  const cssTokenContracts = runCheck3CssTokenContracts();

  const ok = apiContracts.ok && prefContracts.ok && cssTokenContracts.ok;
  const report = {
    ok,
    pillar: 'ff-contracts',
    durationMs: Math.round(performance.now() - totalStart),
    summary: {
      apiFailures: apiContracts.failures.length + apiContracts.missingSourceFiles.length,
      guardedApiFallbacks: apiContracts.guardedFallbacksCount,
      prefFailures: prefContracts.failures.length,
      allowlistedPrefs: prefContracts.allowlisted.length,
      runtimeReferencedPrefs: prefContracts.runtimeReferenced.length,
      cssTokenFailures: cssTokenContracts.failures.length,
    },
    checks: {
      apiContracts,
      prefContracts,
      cssTokenContracts,
    },
  };

  const json = JSON.stringify(report, null, 2);
  if (jsonOut) {
    const outAbs = path.resolve(jsonOut);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, `${json}\n`, 'utf8');
  }

  console.log(json);
  process.exit(ok ? 0 : 1);
}

main();
