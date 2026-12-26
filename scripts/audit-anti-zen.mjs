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

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_ROOT,
  loadBreezePrefs,
  ANTI_ZEN_PREF_POLICY,
} from './lib/breeze-prefs-parser.mjs';

const ALLOWED_TRANSITION_PROPS = new Set(['none', 'transform', 'opacity']);
const TRANSITION_TIMING_KEYWORDS = new Set([
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'linear',
  'step-start',
  'step-end',
  'normal',
  'allow-discrete',
]);
const GROUP_AT_RULE_RE = /^@(?:media|supports|layer|document|container|starting-style)\b/i;
const KEYFRAME_AT_RULE_RE = /^@(?:-\w+-)?keyframes\b/i;
const VIEWPORT_SELECTOR_RE = /(?:^|[\s>+~,(])(?:#tabbrowser-tabpanels|browser)(?=[\s>+~,:.[#]|$)/;

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

function splitTopLevel(str, sep = ',') {
  const parts = [];
  let cur = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote = null;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < str.length) {
        cur += str[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    else if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;
    else if (ch === sep && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0 || parts.length > 0) parts.push(cur);
  return parts;
}

function stripCssFunctions(val) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (ch === '(') {
      depth++;
      out += ' ';
    } else if (ch === ')') {
      if (depth > 0) depth--;
      out += ' ';
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function parseCssDeclarations(bodyText, baseOffset, fullText) {
  const decls = [];
  let start = 0;
  let parenDepth = 0;
  let quote = null;

  const flush = (end) => {
    const chunk = bodyText.slice(start, end);
    const colonIdx = chunk.indexOf(':');
    if (colonIdx !== -1) {
      const prop = chunk.slice(0, colonIdx).trim();
      const value = chunk.slice(colonIdx + 1).trim();
      if (prop) {
        const leadingWs = chunk.length - chunk.trimStart().length;
        decls.push({
          prop,
          value,
          line: lineNumberAt(fullText, baseOffset + start + leadingWs),
        });
      }
    }
  };

  for (let i = 0; i < bodyText.length; i++) {
    const ch = bodyText[i];
    if (quote) {
      if (ch === '\\' && i + 1 < bodyText.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth--;
    } else if (ch === ';' && parenDepth === 0) {
      flush(i);
      start = i + 1;
    }
  }
  if (start < bodyText.length && bodyText.slice(start).trim()) {
    flush(bodyText.length);
  }
  return decls;
}

function parseCssRuleBlocks(stripped) {
  const rules = [];
  const stack = [];
  let headerStart = 0;
  let parenDepth = 0;
  let quote = null;

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (quote) {
      if (ch === '\\' && i + 1 < stripped.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--;
      continue;
    }
    if (parenDepth > 0) continue;

    if (ch === ';') {
      const top = stack[stack.length - 1];
      if (!top || top.isGroup) {
        headerStart = i + 1;
      }
      continue;
    }

    if (ch === '{') {
      const rawHeader = stripped.slice(headerStart, i);
      const header = rawHeader.trim().replace(/\s+/g, ' ');
      const leadingWs = rawHeader.length - rawHeader.trimStart().length;
      const inKeyframes = stack.some((b) => b.isKeyframes);
      const isGroup = GROUP_AT_RULE_RE.test(header);
      const isKeyframes = inKeyframes || KEYFRAME_AT_RULE_RE.test(header);
      const isAtLeaf = !isGroup && header.startsWith('@');
      stack.push({
        selector: header,
        startLine: lineNumberAt(stripped, headerStart + leadingWs),
        bodyStart: i + 1,
        isGroup,
        isKeyframes,
        isAtLeaf,
      });
      headerStart = i + 1;
    } else if (ch === '}' && stack.length > 0) {
      const block = stack.pop();
      if (!block.isGroup && !block.isKeyframes) {
        const body = stripped.slice(block.bodyStart, i);
        rules.push({
          selector: block.selector,
          startLine: block.startLine,
          isAtLeaf: block.isAtLeaf,
          declarations: parseCssDeclarations(body, block.bodyStart, stripped),
        });
      }
      headerStart = i + 1;
    }
  }
  return rules;
}

export function auditCssText(text, relPath) {
  const issues = [];
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const rules = parseCssRuleBlocks(stripped);

  for (const rule of rules) {
    for (const decl of rule.declarations) {
      const prop = decl.prop.toLowerCase();
      if (prop.startsWith('--')) continue;
      const rawVal = decl.value;
      const cleanVal = rawVal.replace(/\s*!important\s*$/i, '').trim();
      const cleanLower = cleanVal.toLowerCase();

      if (prop === 'backdrop-filter' || prop === '-webkit-backdrop-filter') {
        if (cleanLower !== 'none') {
          issues.push({
            rule: 'anti-zen/no-backdrop-filter',
            file: relPath,
            line: decl.line,
            message: 'backdrop-filter is banned in Breeze chrome (WebRender GPU killer)',
          });
        }
        continue;
      }

      if (!rule.isAtLeaf && (prop === 'animation' || prop === 'animation-iteration-count')) {
        if (cleanLower !== 'none' && cleanLower !== '0' && /\binfinite\b/i.test(cleanLower)) {
          const selectors = splitTopLevel(rule.selector, ',')
            .map((s) => s.trim())
            .filter(Boolean);
          const allowlisted =
            selectors.length > 0 &&
            selectors.every((s) => /\[(?:busy|progress)(?:\b|[=~|^$*\]]|\s)/i.test(s));
          if (!allowlisted) {
            issues.push({
              rule: 'anti-zen/no-infinite-chrome-animation',
              file: relPath,
              line: decl.line,
              message: 'Infinite CSS animations in chrome are banned outside [busy]/[progress] indicators',
            });
          }
        }
        continue;
      }

      if (prop === 'transition') {
        if (cleanLower === 'none' || cleanLower === 'initial' || cleanLower === 'unset' || cleanLower === 'inherit') {
          continue;
        }
        const items = splitTopLevel(cleanVal, ',').map((s) => s.trim()).filter(Boolean);
        let flaggedProp = false;
        let flaggedDur = false;
        for (const item of items) {
          const itemNoFn = stripCssFunctions(item);
          if (!flaggedDur) {
            for (const dm of itemNoFn.matchAll(/(-?\d*\.?\d+)(ms|s)\b/gi)) {
              const num = Number.parseFloat(dm[1]);
              const ms = dm[2].toLowerCase() === 's' ? num * 1000 : num;
              if (ms > 150) {
                issues.push({
                  rule: 'anti-zen/compositor-only-transitions',
                  file: relPath,
                  line: decl.line,
                  message: `Transition duration ${ms}ms exceeds 150ms Anti-Zen limit`,
                });
                flaggedDur = true;
                break;
              }
            }
          }
          if (!flaggedProp) {
            const tokens = itemNoFn
              .toLowerCase()
              .split(/\s+/)
              .filter(
                (tok) =>
                  tok &&
                  !/^-?\d*\.?\d+(?:ms|s)$/.test(tok) &&
                  !TRANSITION_TIMING_KEYWORDS.has(tok)
              );
            const invalidProp =
              tokens.length === 0 ? 'all' : tokens.find((tok) => !ALLOWED_TRANSITION_PROPS.has(tok));
            if (invalidProp) {
              issues.push({
                rule: 'anti-zen/compositor-only-transitions',
                file: relPath,
                line: decl.line,
                message: `Transition property "${invalidProp}" is banned (allowlist: transform, opacity, none <= 150ms)`,
              });
              flaggedProp = true;
            }
          }
        }
        continue;
      }

      if (prop === 'transition-property') {
        const props = splitTopLevel(cleanLower, ',').map((s) => s.trim()).filter(Boolean);
        const invalid = props.find((p) => !ALLOWED_TRANSITION_PROPS.has(p));
        if (invalid) {
          issues.push({
            rule: 'anti-zen/compositor-only-transitions',
            file: relPath,
            line: decl.line,
            message: `transition-property "${invalid}" is banned (allowlist: transform, opacity, none)`,
          });
        }
        continue;
      }

      if (prop === 'transition-duration') {
        for (const dm of cleanLower.matchAll(/(-?\d*\.?\d+)(ms|s)\b/gi)) {
          const num = Number.parseFloat(dm[1]);
          const ms = dm[2].toLowerCase() === 's' ? num * 1000 : num;
          if (ms > 150) {
            issues.push({
              rule: 'anti-zen/compositor-only-transitions',
              file: relPath,
              line: decl.line,
              message: `transition-duration ${ms}ms exceeds 150ms Anti-Zen limit`,
            });
            break;
          }
        }
        continue;
      }

      if (!rule.isAtLeaf && (prop === 'border-radius' || prop === 'clip-path')) {
        if (VIEWPORT_SELECTOR_RE.test(rule.selector)) {
          const isZeroOrNone =
            cleanLower === 'none' || /^(?:0(?:px|em|rem|%|pt|vw|vh)?(?:\s+|\/)?)+$/i.test(cleanLower);
          if (!isZeroOrNone) {
            issues.push({
              rule: 'anti-zen/no-viewport-clip-mask',
              file: relPath,
              line: decl.line,
              message: 'Rounded border-radius/clip-path on #tabbrowser-tabpanels or <browser> is banned (WebRender fallback)',
            });
          }
        }
      }
    }
  }

  return issues;
}

const REGEX_PRE_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'else',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'in',
  'instanceof',
  'of',
  'new',
  'do',
]);
const REGEX_PRE_CHARS = new Set(['(', '[', '{', ',', ';', ':', '=', '?', '!', '&', '|', '^', '~', '+', '-', '*', '/', '%', '<', '>']);

function scanJsCode(text) {
  let commentsStripped = '';
  let codeOnly = '';
  let canRegex = true;
  const tplStack = [];

  const blankPreserveNl = (ch) => (ch === '\n' ? '\n' : ' ');

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    // Resume template literal interior if closing top template expression `}`
    if (tplStack.length > 0 && ch === '}' && tplStack[tplStack.length - 1] === 0) {
      tplStack.pop();
      commentsStripped += '}';
      codeOnly += '}';
      i++;
      while (i < text.length) {
        const tc = text[i];
        if (tc === '\\' && i + 1 < text.length) {
          commentsStripped += tc + text[i + 1];
          codeOnly += blankPreserveNl(tc) + blankPreserveNl(text[i + 1]);
          i += 2;
        } else if (tc === '`') {
          commentsStripped += '`';
          codeOnly += '`';
          i++;
          canRegex = false;
          break;
        } else if (tc === '$' && text[i + 1] === '{') {
          commentsStripped += '${';
          codeOnly += '${';
          tplStack.push(0);
          i += 2;
          canRegex = true;
          break;
        } else {
          commentsStripped += tc;
          codeOnly += blankPreserveNl(tc);
          i++;
        }
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        commentsStripped += ' ';
        codeOnly += ' ';
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      commentsStripped += '  ';
      codeOnly += '  ';
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        const b = blankPreserveNl(text[i]);
        commentsStripped += b;
        codeOnly += b;
        i++;
      }
      if (i < text.length) {
        commentsStripped += '  ';
        codeOnly += '  ';
        i += 2;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const q = ch;
      commentsStripped += q;
      codeOnly += q;
      i++;
      while (i < text.length) {
        const sc = text[i];
        if (sc === '\\' && i + 1 < text.length) {
          commentsStripped += sc + text[i + 1];
          codeOnly += blankPreserveNl(sc) + blankPreserveNl(text[i + 1]);
          i += 2;
        } else if (sc === q) {
          commentsStripped += q;
          codeOnly += q;
          i++;
          break;
        } else {
          commentsStripped += sc;
          codeOnly += blankPreserveNl(sc);
          i++;
        }
      }
      canRegex = false;
      continue;
    }

    if (ch === '`') {
      commentsStripped += '`';
      codeOnly += '`';
      i++;
      while (i < text.length) {
        const tc = text[i];
        if (tc === '\\' && i + 1 < text.length) {
          commentsStripped += tc + text[i + 1];
          codeOnly += blankPreserveNl(tc) + blankPreserveNl(text[i + 1]);
          i += 2;
        } else if (tc === '`') {
          commentsStripped += '`';
          codeOnly += '`';
          i++;
          canRegex = false;
          break;
        } else if (tc === '$' && text[i + 1] === '{') {
          commentsStripped += '${';
          codeOnly += '${';
          tplStack.push(0);
          i += 2;
          canRegex = true;
          break;
        } else {
          commentsStripped += tc;
          codeOnly += blankPreserveNl(tc);
          i++;
        }
      }
      continue;
    }

    if (ch === '/' && canRegex) {
      commentsStripped += '/';
      codeOnly += '/';
      i++;
      let inClass = false;
      while (i < text.length && text[i] !== '\n') {
        const rc = text[i];
        if (rc === '\\' && i + 1 < text.length) {
          commentsStripped += rc + text[i + 1];
          codeOnly += blankPreserveNl(rc) + blankPreserveNl(text[i + 1]);
          i += 2;
        } else if (rc === '[') {
          inClass = true;
          commentsStripped += rc;
          codeOnly += ' ';
          i++;
        } else if (rc === ']' && inClass) {
          inClass = false;
          commentsStripped += rc;
          codeOnly += ' ';
          i++;
        } else if (rc === '/' && !inClass) {
          commentsStripped += '/';
          codeOnly += '/';
          i++;
          break;
        } else {
          commentsStripped += rc;
          codeOnly += ' ';
          i++;
        }
      }
      canRegex = false;
      continue;
    }

    if (ch === '{' && tplStack.length > 0) {
      tplStack[tplStack.length - 1]++;
    } else if (ch === '}' && tplStack.length > 0) {
      tplStack[tplStack.length - 1]--;
    }

    commentsStripped += ch;
    codeOnly += ch;

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) end++;
      const ident = text.slice(i, end);
      commentsStripped += text.slice(i + 1, end);
      codeOnly += text.slice(i + 1, end);
      canRegex = REGEX_PRE_KEYWORDS.has(ident);
      i = end;
      continue;
    }
    if (/[0-9]/.test(ch) || ch === ')' || ch === ']') {
      canRegex = false;
    } else if (REGEX_PRE_CHARS.has(ch)) {
      canRegex = true;
    }
    i++;
  }

  return { commentsStripped, codeOnly };
}

function extractParenCallArgs(codeOnly, openParenIdx) {
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < codeOnly.length && depth > 0) {
    if (codeOnly[i] === '(') depth++;
    else if (codeOnly[i] === ')') depth--;
    i++;
  }
  const inner = depth === 0 ? codeOnly.slice(openParenIdx + 1, i - 1) : codeOnly.slice(openParenIdx + 1);
  return splitTopLevel(inner, ',');
}

function evalNumericExpr(exprStr) {
  const s = (exprStr || '').trim();
  if (!s) return null;
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) {
      i++;
      continue;
    }
    const rest = s.slice(i);
    const numMatch = rest.match(/^(?:\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+)?/);
    if (numMatch) {
      tokens.push({ type: 'num', value: Number(numMatch[0].replace(/_/g, '')) });
      i += numMatch[0].length;
      continue;
    }
    if ('+-*/()'.includes(s[i])) {
      tokens.push({ type: s[i] });
      i++;
      continue;
    }
    return null;
  }
  if (tokens.length === 0) return null;

  let pos = 0;
  const parseExpr = () => {
    let left = parseTerm();
    if (left === null) return null;
    while (pos < tokens.length && (tokens[pos].type === '+' || tokens[pos].type === '-')) {
      const op = tokens[pos++].type;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = () => {
    let left = parseFactor();
    if (left === null) return null;
    while (pos < tokens.length && (tokens[pos].type === '*' || tokens[pos].type === '/')) {
      const op = tokens[pos++].type;
      const right = parseFactor();
      if (right === null || (op === '/' && right === 0)) return null;
      left = op === '*' ? left * right : left / right;
    }
    return left;
  };
  const parseFactor = () => {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos];
    if (tok.type === '+' || tok.type === '-') {
      pos++;
      const v = parseFactor();
      return v === null ? null : tok.type === '-' ? -v : v;
    }
    if (tok.type === '(') {
      pos++;
      const v = parseExpr();
      if (v === null || pos >= tokens.length || tokens[pos].type !== ')') return null;
      pos++;
      return v;
    }
    if (tok.type === 'num') {
      pos++;
      return tok.value;
    }
    return null;
  };

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

function extractBraceBlock(code, openBraceIdx) {
  let depth = 1;
  let i = openBraceIdx + 1;
  while (i < code.length && depth > 0) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') depth--;
    i++;
  }
  return depth === 0 ? code.slice(openBraceIdx + 1, i - 1) : '';
}

function findClosingParen(code, openParenIdx) {
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < code.length && depth > 0) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')') depth--;
    i++;
  }
  return depth === 0 ? i - 1 : -1;
}

function findNamedFunctionBodies(code, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bodies = [];
  const sigRe = new RegExp(
    `(?:\\bfunction\\s+${escaped}\\s*\\(|\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s+)?(?:function(?:\\s+${escaped})?\\s*\\(|\\()|(?:^|[;{},\\n])\\s*(?:async\\s+)?${escaped}\\s*\\()`,
    'gm'
  );
  for (const m of code.matchAll(sigRe)) {
    const parenIdx = code.indexOf('(', m.index);
    if (parenIdx === -1) continue;
    const closeParenIdx = findClosingParen(code, parenIdx);
    if (closeParenIdx === -1) continue;
    const after = code.slice(closeParenIdx + 1).match(/^\s*(?:=>\s*)?\{/);
    if (!after) continue;
    const openBraceIdx = closeParenIdx + 1 + after[0].length - 1;
    bodies.push(extractBraceBlock(code, openBraceIdx));
  }
  return bodies;
}

const RAF_CALL_RE = /\brequestAnimationFrame\s*(?:\?\.)?\s*\(/;

export function auditChromeJsText(text, relPath) {
  const issues = [];
  const isTestFile = /(?:^|\/)test\//.test(relPath);
  const { commentsStripped, codeOnly } = scanJsCode(text);

  for (const m of commentsStripped.matchAll(/\bset(?:Timeout|Interval)\s*\(\s*["'`]/g)) {
    issues.push({
      rule: 'security/no-string-timer-eval',
      file: relPath,
      line: lineNumberAt(commentsStripped, m.index),
      message: 'String evaluation in setTimeout/setInterval is banned in privileged chrome',
    });
  }

  const unsafePatterns = [
    {
      rule: 'security/no-innerhtml',
      re: /(?:\?\.|\.)\s*(?:innerHTML|outerHTML)\s*\+?=(?!=)/g,
      msg: 'innerHTML/outerHTML assignment is banned in privileged chrome',
    },
    {
      rule: 'security/no-innerhtml',
      source: commentsStripped,
      re: /(?:\?\.)?\[\s*(?:"(?:innerHTML|outerHTML)"|'(?:innerHTML|outerHTML)'|`(?:innerHTML|outerHTML)`)\s*\]\s*\+?=(?!=)/g,
      msg: 'innerHTML/outerHTML bracket assignment is banned in privileged chrome',
    },
    {
      rule: 'security/no-insert-adjacent-html',
      re: /\binsertAdjacentHTML\s*(?:\?\.)?\s*\(/g,
      msg: 'insertAdjacentHTML is banned in privileged chrome',
    },
    {
      rule: 'security/no-document-write',
      re: /\bdocument\s*(?:\?\.|\.)\s*write(?:ln)?\s*(?:\?\.)?\s*\(/g,
      msg: 'document.write is banned in privileged chrome',
    },
    {
      rule: 'security/no-contextual-fragment',
      re: /\bcreateContextualFragment\s*(?:\?\.)?\s*\(/g,
      msg: 'createContextualFragment is banned in privileged chrome',
    },
    {
      rule: 'security/no-domparser-html',
      re: /\bparseFromString\s*(?:\?\.)?\s*\(/g,
      msg: 'DOMParser.parseFromString is banned in privileged chrome',
    },
    {
      rule: 'security/no-eval',
      re: /\beval\s*(?:\?\.)?\s*\(/g,
      msg: 'eval() is banned in privileged chrome',
    },
    {
      rule: 'security/no-eval-in-sandbox',
      re: /\b(?:Cu|Components\.utils)\s*(?:\?\.|\.)\s*evalInSandbox\s*(?:\?\.)?\s*\(/g,
      msg: 'evalInSandbox is banned in privileged chrome',
    },
    {
      rule: 'security/no-new-function',
      re: /\bnew\s+Function\s*\(/g,
      msg: 'new Function() is banned in privileged chrome',
    },
  ];

  for (const { rule, re, msg, source = codeOnly } of unsafePatterns) {
    for (const m of source.matchAll(re)) {
      issues.push({
        rule,
        file: relPath,
        line: lineNumberAt(source, m.index),
        message: msg,
      });
    }
  }

  // Hot polling: setInterval(< 5000ms) and nsITimer.initWithCallback(..., < 5000ms, TYPE_REPEATING*)
  for (const m of codeOnly.matchAll(/\bsetInterval\s*\(/g)) {
    const args = extractParenCallArgs(codeOnly, m.index + m[0].length - 1);
    const delayStr = (args[1] || '').trim();
    const delayMs = evalNumericExpr(delayStr);
    if (delayMs !== null && delayMs < 5000) {
      const shown = delayStr === String(delayMs) ? `${delayMs}ms` : `${delayStr} = ${delayMs}ms`;
      issues.push({
        rule: 'anti-zen/no-hot-polling',
        file: relPath,
        line: lineNumberAt(codeOnly, m.index),
        message: `setInterval(${shown}) violates >= 5000ms chrome polling floor`,
      });
    }
  }

  for (const m of codeOnly.matchAll(/\.initWithCallback\s*\(/g)) {
    const args = extractParenCallArgs(codeOnly, m.index + m[0].length - 1);
    const delayStr = (args[1] || '').trim();
    const typeStr = (args[2] || '').trim();
    const delayMs = evalNumericExpr(delayStr);
    if (/TYPE_REPEATING/.test(typeStr) && delayMs !== null && delayMs < 5000) {
      const shown = delayStr === String(delayMs) ? `${delayMs}ms` : `${delayStr} = ${delayMs}ms`;
      issues.push({
        rule: 'anti-zen/no-hot-polling',
        file: relPath,
        line: lineNumberAt(codeOnly, m.index),
        message: `nsITimer.initWithCallback(${shown}, TYPE_REPEATING) violates >= 5000ms chrome polling floor`,
      });
    }
  }

  // Continuous requestAnimationFrame loops in chrome *.sys.mjs (one-shot callbacks are permitted)
  if (!isTestFile && /\.sys\.mjs$/.test(relPath)) {
    for (const m of codeOnly.matchAll(/\brequestAnimationFrame\s*(?:\?\.)?\s*\(/g)) {
      const args = extractParenCallArgs(codeOnly, m.index + m[0].length - 1);
      const cbExpr = (args[0] || '').trim();
      let isLoop = false;

      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cbExpr)) {
        isLoop = findNamedFunctionBodies(codeOnly, cbExpr).some((body) => RAF_CALL_RE.test(body));
      } else {
        const thisMethodMatch = cbExpr.match(/^this\.([A-Za-z_$][A-Za-z0-9_$]*)$/) ||
          cbExpr.match(/^(?:\(\s*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*this\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/);
        if (thisMethodMatch) {
          isLoop = findNamedFunctionBodies(codeOnly, thisMethodMatch[1]).some((body) => RAF_CALL_RE.test(body));
        } else {
          const namedFnMatch = cbExpr.match(/^function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/);
          if (namedFnMatch) {
            const braceIdx = cbExpr.indexOf('{');
            if (braceIdx !== -1 && RAF_CALL_RE.test(extractBraceBlock(cbExpr, braceIdx))) {
              isLoop = true;
            }
          }
        }
      }

      if (isLoop) {
        issues.push({
          rule: 'anti-zen/no-raf-loop',
          file: relPath,
          line: lineNumberAt(codeOnly, m.index),
          message: 'Continuous requestAnimationFrame loop is banned in chrome *.sys.mjs (use event-driven updates or one-shot rAF)',
        });
      }
    }
  }

  // Mandatory AbortController signal or { once: true } for every addEventListener in chrome JS
  if (!isTestFile) {
    for (const m of codeOnly.matchAll(/(?:\?\.|\.)\s*addEventListener\s*(?:\?\.)?\s*\(/g)) {
      const args = extractParenCallArgs(codeOnly, m.index + m[0].length - 1);
      const opts = args[2] || '';
      const hasSignal = /\bsignal\s*:/.test(opts) || /\bonce\s*:\s*true\b/.test(opts);
      if (!hasSignal) {
        issues.push({
          rule: 'anti-zen/listener-lifecycle-signal',
          file: relPath,
          line: lineNumberAt(codeOnly, m.index),
          message: 'addEventListener in chrome JS must pass { signal: abortController.signal } or { once: true }',
        });
      }
    }
  }

  return issues;
}

export function auditChromeHtmlText(text, relPath) {
  const issues = [];
  const strippedHtml = text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  let cspContent = '';
  let cspLine = 1;

  for (const m of strippedHtml.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    if (/http-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(attrs)) {
      const cm = attrs.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      cspContent = (cm && (cm[1] ?? cm[2])) || '';
      cspLine = lineNumberAt(strippedHtml, m.index);
      break;
    }
  }

  const hasObjectNone = /\bobject-src\s+'none'/i.test(cspContent);
  const hasBaseNone = /\bbase-uri\s+'none'/i.test(cspContent);
  const hasFormNone = /\bform-action\s+'none'/i.test(cspContent);
  const hasUnsafeToken = /'unsafe-inline'|'unsafe-eval'|(?:^|[\s;])\*(?=[\s;]|$)|\bhttps?:/i.test(cspContent);

  if (!cspContent || !hasObjectNone || !hasBaseNone || !hasFormNone || hasUnsafeToken) {
    issues.push({
      rule: 'security/chrome-strict-csp',
      file: relPath,
      line: cspLine,
      message:
        "Privileged chrome XHTML/HTML documents MUST declare a strict Content-Security-Policy with object-src 'none', base-uri 'none', form-action 'none', and no 'unsafe-inline'/'unsafe-eval'/*/http:/https:",
    });
  }

  // Ban inline <script> blocks with non-empty bodies
  for (const m of strippedHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const body = (m[2] || '').trim();
    if (body.length > 0) {
      issues.push({
        rule: 'security/no-inline-script',
        file: relPath,
        line: lineNumberAt(strippedHtml, m.index),
        message: 'Inline <script> body is banned in privileged chrome documents',
      });
    }
  }

  // Ban inline on*= event handler attributes
  for (const m of strippedHtml.matchAll(/<[a-z][^>]*\son[a-z]+\s*=/gi)) {
    issues.push({
      rule: 'security/no-inline-event-handler',
      file: relPath,
      line: lineNumberAt(strippedHtml, m.index),
      message: 'Inline on*= event handler attributes are banned in privileged chrome documents',
    });
  }

  // Ban javascript: URIs
  for (const m of strippedHtml.matchAll(/javascript\s*:/gi)) {
    issues.push({
      rule: 'security/no-javascript-uri',
      file: relPath,
      line: lineNumberAt(strippedHtml, m.index),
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

  const optionalIfUnset = new Set(ANTI_ZEN_PREF_POLICY.optionalIfUnset || []);
  for (const [key, minVal] of Object.entries(ANTI_ZEN_PREF_POLICY.minInt)) {
    const entry = prefsMap.get(key);
    if (!entry) {
      if (optionalIfUnset.has(key)) continue;
      issues.push({
        rule: 'security/pref-floor',
        file: relPath,
        line: 1,
        message: `Pref "${key}" must be >= ${minVal} (found undefined)`,
      });
      continue;
    }
    if (typeof entry.value !== 'number' || entry.value < minVal) {
      issues.push({
        rule: 'security/pref-floor',
        file: relPath,
        line: entry.line,
        message: `Pref "${key}" must be >= ${minVal} (found ${JSON.stringify(entry.value)})`,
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

export function auditOverlayManifests(rootDir = PROJECT_ROOT) {
  const issues = [];

  // 1. Validate overlay/browser/components/breeze/moz.build references
  const compDir = path.join(rootDir, 'overlay', 'browser', 'components', 'breeze');
  const mozBuildPath = path.join(compDir, 'moz.build');
  if (fs.existsSync(mozBuildPath)) {
    const text = fs.readFileSync(mozBuildPath, 'utf8');
    const relMoz = path.relative(rootDir, mozBuildPath);
    for (const m of text.matchAll(
      /(?:EXTRA_JS_MODULES(?:\.\w+)?|JAR_MANIFESTS|XPCSHELL_TESTS_MANIFESTS|BROWSER_CHROME_MANIFESTS)\s*\+?=\s*\[([\s\S]*?)\]/g
    )) {
      const listBody = m[1];
      for (const qm of listBody.matchAll(/"([^"]+)"/g)) {
        const entry = qm[1];
        const target = path.resolve(compDir, entry);
        if (!target.startsWith(compDir + path.sep) || !fs.existsSync(target)) {
          issues.push({
            rule: 'manifest/missing-mozbuild-target',
            file: relMoz,
            line: lineNumberAt(text, m.index),
            message: `moz.build entry "${entry}" does not exist on disk`,
          });
        }
      }
    }
  } else {
    issues.push({
      rule: 'manifest/missing-mozbuild',
      file: 'overlay/browser/components/breeze/moz.build',
      line: 1,
      message: 'Component moz.build is missing',
    });
  }

  // 2. Validate jar.mn manifests
  const jarManifests = [
    path.join(rootDir, 'overlay', 'browser', 'components', 'breeze', 'jar.mn'),
    path.join(rootDir, 'overlay', 'browser', 'branding', 'breeze', 'content', 'jar.mn'),
  ];
  for (const jarPath of jarManifests) {
    const relJar = path.relative(rootDir, jarPath);
    if (!fs.existsSync(jarPath)) {
      issues.push({
        rule: 'manifest/missing-jarmn',
        file: relJar,
        line: 1,
        message: 'jar.mn manifest is missing',
      });
      continue;
    }
    const jarDir = path.dirname(jarPath);
    const lines = fs.readFileSync(jarPath, 'utf8').split(/\r?\n/);
    lines.forEach((raw, idx) => {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('%') || trimmed.endsWith(':')) {
        return;
      }
      const noPreproc = trimmed.replace(/^\*\s+/, '');
      const parenMatch = noPreproc.match(/\(([^)]+)\)\s*$/);
      let srcRel;
      if (parenMatch) {
        srcRel = parenMatch[1].trim();
      } else {
        const dest = noPreproc.split(/\s+/)[0];
        srcRel = path.posix.basename(dest);
      }
      const target = path.resolve(jarDir, srcRel);
      if (!fs.existsSync(target)) {
        issues.push({
          rule: 'manifest/missing-jarmn-source',
          file: relJar,
          line: idx + 1,
          message: `jar.mn source "${srcRel}" does not exist at ${path.relative(rootDir, target)}`,
        });
      }
    });
  }

  // 3. Validate xpcshell.toml and browser.toml test manifests
  const tomlManifests = [
    path.join(compDir, 'test', 'unit', 'xpcshell.toml'),
    path.join(compDir, 'test', 'browser', 'browser.toml'),
  ];
  for (const tomlPath of tomlManifests) {
    const relToml = path.relative(rootDir, tomlPath);
    if (!fs.existsSync(tomlPath)) {
      issues.push({
        rule: 'manifest/missing-test-toml',
        file: relToml,
        line: 1,
        message: 'Gecko test manifest (.toml) is missing',
      });
      continue;
    }
    const tomlDir = path.dirname(tomlPath);
    const tomlText = fs.readFileSync(tomlPath, 'utf8');
    for (const m of tomlText.matchAll(/^\s*\["([^"]+)"\]\s*$/gm)) {
      const testFile = m[1];
      if (!fs.existsSync(path.resolve(tomlDir, testFile))) {
        issues.push({
          rule: 'manifest/missing-toml-test-file',
          file: relToml,
          line: lineNumberAt(tomlText, m.index),
          message: `Test manifest references missing test file "${testFile}"`,
        });
      }
    }
    for (const m of tomlText.matchAll(/support-files\s*=\s*\[([\s\S]*?)\]/g)) {
      for (const sm of m[1].matchAll(/"([^"]+)"/g)) {
        const sup = sm[1];
        if (!fs.existsSync(path.resolve(tomlDir, sup))) {
          issues.push({
            rule: 'manifest/missing-toml-support-file',
            file: relToml,
            line: lineNumberAt(tomlText, m.index),
            message: `Test manifest references missing support-file "${sup}"`,
          });
        }
      }
    }
  }

  return issues;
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

  // Audit overlay manifests
  issues.push(...auditOverlayManifests(rootDir));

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
  const patchNames = fs.existsSync(patchesDir)
    ? fs.readdirSync(patchesDir).filter((f) => f.endsWith('.patch')).sort()
    : [];
  const engineDir = path.join(rootDir, 'engine');
  const engineHasGit = fs.existsSync(path.join(engineDir, '.git'));

  if (patchNames.length === 0) {
    issues.push({
      rule: 'patch/missing-patches',
      file: 'patches/',
      line: 1,
      message: 'At least one upstream patch under patches/*.patch is required',
    });
  }

  for (const name of patchNames) {
    stats.patchFiles++;
    const rel = path.join('patches', name);
    const fullPatchPath = path.join(patchesDir, name);
    const diff = fs.readFileSync(fullPatchPath, 'utf8');
    if (!/^---\s/m.test(diff) || !/^\+\+\+\s/m.test(diff)) {
      issues.push({
        rule: 'patch/invalid-unified-diff',
        file: rel,
        line: 1,
        message: 'Patch file is not a valid unified diff',
      });
    }
    const touchesNative =
      /^(?:\+\+\+|---)\s+[ab]\/.*\.(?:cpp|cc|cxx|c|h|hpp|hh|mm|m|idl|webidl|rs)\s*$/m.test(diff) ||
      /^[+-].*\bUNIFIED_SOURCES\b/m.test(diff);
    if (touchesNative && !diff.includes('BREEZE-ALLOW-NATIVE-PATCH')) {
      issues.push({
        rule: 'patch/no-unapproved-native-code',
        file: rel,
        line: 1,
        message: 'Native C++/Rust/IDL/UNIFIED_SOURCES patch breaks local artifact builds (add BREEZE-ALLOW-NATIVE-PATCH with justification if strictly required)',
      });
    }
    if (engineHasGit) {
      const fwd = spawnSync('git', ['-C', engineDir, 'apply', '--check', fullPatchPath], { encoding: 'utf8' });
      if (fwd.status !== 0) {
        const rev = spawnSync('git', ['-C', engineDir, 'apply', '--reverse', '--check', fullPatchPath], { encoding: 'utf8' });
        if (rev.status !== 0) {
          issues.push({
            rule: 'patch/apply-check-failed',
            file: rel,
            line: 1,
            message: `git apply --check failed against engine/: ${(fwd.stderr || rev.stderr || '').trim()}`,
          });
        }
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
