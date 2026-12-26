import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const BREEZE_PREFS_PATH = path.join(
  PROJECT_ROOT,
  'overlay',
  'browser',
  'app',
  'profile',
  'breeze-prefs.js'
);

/**
 * Parses Mozilla pref("key", value); declarations from a JS prefs file.
 * Strips // line comments and /* block comments *\/ before matching.
 */
export function parsePrefsText(text) {
  const prefs = new Map();
  const lines = text.split(/\r?\n/);
  let inBlockComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    let line = lines[idx];
    if (inBlockComment) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlockComment = false;
    }

    // Strip inline block comments and line comments outside string literals
    let cleaned = '';
    let inStr = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];
      if (inStr) {
        cleaned += ch;
        if (ch === '\\' && i + 1 < line.length) {
          cleaned += line[++i];
        } else if (ch === inStr) {
          inStr = null;
        }
      } else if (ch === '"' || ch === "'") {
        inStr = ch;
        cleaned += ch;
      } else if (ch === '/' && next === '/') {
        break;
      } else if (ch === '/' && next === '*') {
        const end = line.indexOf('*/', i + 2);
        if (end === -1) {
          inBlockComment = true;
          break;
        }
        i = end + 1;
      } else {
        cleaned += ch;
      }
    }

    const trimmed = cleaned.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^(?:pref|user_pref|sticky_pref)\(\s*"([^"]+)"\s*,\s*(.+?)\s*\)\s*;?$/);
    if (!match) {
      throw new Error(`Malformed pref statement on line ${idx + 1}: ${trimmed}`);
    }

    const [, key, rawValue] = match;
    let value;
    if (rawValue === 'true') value = true;
    else if (rawValue === 'false') value = false;
    else if (/^-?\d+$/.test(rawValue)) value = Number.parseInt(rawValue, 10);
    else if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
      value = JSON.parse(rawValue);
    } else {
      throw new Error(`Unsupported pref value for "${key}" on line ${idx + 1}: ${rawValue}`);
    }

    prefs.set(key, { key, value, line: idx + 1 });
  }

  return prefs;
}

export function loadBreezePrefs(prefsPath = BREEZE_PREFS_PATH) {
  const text = fs.readFileSync(prefsPath, 'utf8');
  return parsePrefsText(text);
}

/**
 * Converts pref(...) entries from breeze-prefs.js into user_pref(...) for runtime testing.
 */
export function buildUserJsFromBreezePrefs(extraPrefs = {}, prefsPath = BREEZE_PREFS_PATH) {
  const parsed = loadBreezePrefs(prefsPath);
  const out = ['// Auto-generated Breeze test user.js'];
  for (const { key, value } of parsed.values()) {
    out.push(`user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`);
  }
  for (const [key, value] of Object.entries(extraPrefs)) {
    out.push(`user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`);
  }
  return `${out.join('\n')}\n`;
}

export const ANTI_ZEN_PREF_POLICY = Object.freeze({
  exact: {
    'browser.cache.disk.enable': true,
    'browser.ml.enable': false,
    'browser.ml.chat.enabled': false,
    'browser.tabs.groups.smart.enabled': false,
    'toolkit.telemetry.enabled': false,
    'datareporting.healthreport.uploadEnabled': false,
    'extensions.pocket.enabled': false,
    'browser.tabs.unloadOnLowMemory': true,
    'browser.tabs.unloadTabInContextMenu': true,
    'browser.tabs.fadeOutUnloadedTabs': true,
    'sidebar.revamp': true,
    'sidebar.verticalTabs': true,
    'browser.tabs.splitView.enabled': true,
    'browser.tabs.groups.enabled': true,
    'privacy.userContext.enabled': true,
    'fission.autostart': true,
    'dom.security.https_only_mode': true,
    'privacy.globalprivacycontrol.enabled': true,
    'browser.contentblocking.category': 'strict',
    'network.cookie.cookieBehavior': 5,
    'privacy.query_stripping.enabled': true,
    'sidebar.animation.enabled': false,
    'sidebar.verticalTabs.dragToPinPromo.dismissed': true,
    'browser.aboutwelcome.enabled': false,
    'widget.gtk.rounded-bottom-corners.enabled': false,
  },
  maxInt: {
    'media.memory_cache_max_size': 65536,
    'browser.cache.memory.capacity': 65536,
    'dom.ipc.processPrelaunch.fission.number': 1,
    'dom.ipc.processCount.webIsolated': 2,
    'browser.sessionhistory.max_total_viewers': 4,
  },
  minInt: {
    'security.tls.version.min': 3,
    'security.sandbox.content.level': 4,
  },
  // Checked at runtime in Layer 2/5, and statically if explicitly declared in breeze-prefs.js.
  optionalIfUnset: Object.freeze(['security.sandbox.content.level']),
});
