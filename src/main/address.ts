import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InternalPage, InternalPageKind } from '../shared/types';

const OUR_SCHEMES = new Set(['http', 'https', 'file', 'about', 'data', 'search', 'chrome-extension']);
const LAN_SUFFIXES = ['local', 'lan', 'home', 'home.arpa', 'localdomain', 'internal'];
const INTERNAL_KINDS = new Set<InternalPageKind>([
  'settings',
  'history',
  'downloads',
  'bookmarks',
  'passwords',
  'archive',
  'import',
  'release-notes',
]);

export function parseInternalPage(rawUrl: string): InternalPage | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol.toLowerCase() !== 'search:') return null;
    const kind = u.hostname.toLowerCase() as InternalPageKind;
    if (!INTERNAL_KINDS.has(kind)) return null;
    const detail = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    return detail ? { kind, detail } : { kind };
  } catch {
    return null;
  }
}

export function internalPageUrl(page: InternalPage): string {
  const base = `search://${page.kind}`;
  return page.detail ? `${base}/${encodeURIComponent(page.detail)}` : base;
}

export function internalPageTitle(kind: InternalPageKind): string {
  switch (kind) {
    case 'settings': return 'Settings';
    case 'history': return 'History';
    case 'downloads': return 'Downloads';
    case 'bookmarks': return 'Bookmarks';
    case 'passwords': return 'Passwords';
    case 'archive': return 'Archived Tabs';
    case 'import': return 'Bring Things Over';
    case 'release-notes': return "What's New";
  }
}

export function lanName(host: string): boolean {
  const lower = host.toLowerCase();
  return LAN_SUFFIXES.some((s) => lower === s || lower.endsWith(`.${s}`));
}

export function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (octets.some((n) => n < 0 || n > 255)) return false;
  return (
    octets[0] === 10 ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
  );
}

export function looksLikeHost(host: string): boolean {
  if (!host) return false;
  if (host === 'localhost') return true;
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255)) {
    return true;
  }
  if (parts.length < 2) return false;
  for (const label of parts) {
    if (!label || label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[a-zA-Z0-9-]+$/.test(label)) return false;
  }
  const tld = parts[parts.length - 1];
  return tld.length >= 2 && /^[a-zA-Z]+$/.test(tld);
}

/**
 * Resolves a local path typed into the omnibox (/etc/hosts, ~/file.html).
 */
export function resolveFileInput(typed: string): string | null {
  const text = typed.trim();
  if (!((text.startsWith('/') && !text.startsWith('//')) || text.startsWith('~/'))) {
    return null;
  }
  const expanded = text.startsWith('~/') ? path.join(os.homedir(), text.slice(2)) : text;
  try {
    const stat = fs.statSync(expanded);
    if (stat.isFile()) {
      return `file://${encodeURI(expanded)}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Exact port of Search's Address.url(from:): returns a navigable URL or null if the text
 * should be treated as search words (or refused).
 */
export function resolveUrlInput(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;

  const schemeMatch = text.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!OUR_SCHEMES.has(scheme)) return null;
    try {
      const parsed = new URL(text);
      return parsed.toString();
    } catch {
      return null;
    }
  }

  const lower = text.toLowerCase();
  if (lower.startsWith('about:') || lower.startsWith('data:')) {
    return text;
  }

  const head = text.split(/[/?#]/, 1)[0];
  if (head.includes('@')) return null; // email address
  if (head.startsWith('[::1]')) {
    return `http://${text}`;
  }

  const host = head.split(':')[0].toLowerCase();
  if (!looksLikeHost(host)) return null;

  const isLocal =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    lanName(host) ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    isPrivateIPv4(host);

  const normalized = host === '0.0.0.0' ? text.replace(/^0\.0\.0\.0/, 'localhost') : text;
  try {
    return new URL(`${isLocal ? 'http' : 'https'}://${normalized}`).toString();
  } catch {
    return null;
  }
}

export function isExternalAppScheme(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const match = text.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  if (OUR_SCHEMES.has(scheme) || ['javascript', 'blob'].includes(scheme)) return null;
  return text;
}

export function editableAddress(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'search:') return rawUrl;
    const scheme = u.protocol.slice(0, -1).toLowerCase();
    const prefix = `${scheme}://`;
    if (!rawUrl.toLowerCase().startsWith(prefix)) return rawUrl;
    const short = rawUrl.slice(prefix.length);
    const candidates = [short];
    if (u.pathname === '/' && !u.search && !u.hash && short.endsWith('/')) {
      candidates.unshift(short.slice(0, -1));
    }
    for (const candidate of candidates) {
      const roundTrip = resolveUrlInput(candidate);
      if (roundTrip === rawUrl || roundTrip === `${rawUrl}/`) {
        return candidate;
      }
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function withoutWww(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('www.') ? lower.slice(4) : lower;
}

export function prettyHost(rawUrl: string): string {
  const internal = parseInternalPage(rawUrl);
  if (internal) return internalPageTitle(internal.kind);
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'file:') return path.basename(decodeURIComponent(u.pathname)) || rawUrl;
    if (u.hostname) return withoutWww(u.hostname);
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function securityKind(rawUrl: string): 'https' | 'http' | 'local' | 'internal' | 'insecure' {
  if (!rawUrl || rawUrl === 'about:blank' || rawUrl.startsWith('search://')) return 'internal';
  try {
    const u = new URL(rawUrl);
    const proto = u.protocol.toLowerCase();
    const host = u.hostname.toLowerCase();
    if (proto === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '::1' || lanName(host)) {
      return 'local';
    }
    if (proto === 'https:') return 'https';
    if (proto === 'http:') return 'http';
    return 'insecure';
  } catch {
    return 'insecure';
  }
}

export const KNOWN_SITES: Array<{ key: string; title: string; url: string }> = [
  { key: 'github.com', title: 'GitHub', url: 'https://github.com/' },
  { key: 'youtube.com', title: 'YouTube', url: 'https://www.youtube.com/' },
  { key: 'mail.google.com', title: 'Gmail', url: 'https://mail.google.com/' },
  { key: 'calendar.google.com', title: 'Google Calendar', url: 'https://calendar.google.com/' },
  { key: 'docs.google.com', title: 'Google Docs', url: 'https://docs.google.com/' },
  { key: 'wikipedia.org', title: 'Wikipedia', url: 'https://www.wikipedia.org/' },
  { key: 'reddit.com', title: 'Reddit', url: 'https://www.reddit.com/' },
  { key: 'news.ycombinator.com', title: 'Hacker News', url: 'https://news.ycombinator.com/' },
  { key: 'ubuntu.com', title: 'Ubuntu', url: 'https://ubuntu.com/' },
  { key: 'claude.ai', title: 'Claude', url: 'https://claude.ai/' },
  { key: 'chatgpt.com', title: 'ChatGPT', url: 'https://chatgpt.com/' },
];

export interface AddressCommandSpec {
  id: string;
  aliases: string[];
  title: string;
  shortcut?: string;
}

export const ADDRESS_COMMANDS: AddressCommandSpec[] = [
  { id: 'app.settings', aliases: ['settings', 'preferences'], title: 'Settings', shortcut: 'Ctrl+,' },
  { id: 'file.newTab', aliases: ['new tab'], title: 'New Tab', shortcut: 'Ctrl+T' },
  { id: 'file.newPrivateTab', aliases: ['new private tab', 'private tab', 'incognito'], title: 'New Private Tab', shortcut: 'Ctrl+Shift+N' },
  { id: 'spaces.new', aliases: ['new space'], title: 'New Space' },
  { id: 'bookmarks.show', aliases: ['bookmarks'], title: 'Bookmarks', shortcut: 'Ctrl+Shift+O' },
  { id: 'history.show', aliases: ['history'], title: 'History', shortcut: 'Ctrl+H' },
  { id: 'history.downloads', aliases: ['downloads'], title: 'Downloads', shortcut: 'Ctrl+Shift+J' },
  { id: 'app.passwords', aliases: ['passwords'], title: 'Passwords', shortcut: 'Ctrl+Alt+L' },
  { id: 'view.sidebar', aliases: ['toggle sidebar', 'sidebar'], title: 'Toggle Sidebar', shortcut: 'Ctrl+Shift+S' },
  { id: 'view.fold', aliases: ['fold sidebar', 'hide sidebar'], title: 'Fold Sidebar', shortcut: 'Ctrl+S' },
  { id: 'view.reader', aliases: ['reader mode', 'reading mode'], title: 'Reading Mode', shortcut: 'Ctrl+Shift+R' },
  { id: 'view.hide', aliases: ['hide element', 'zapper', 'hide something'], title: 'Hide Elements', shortcut: 'Ctrl+Shift+H' },
  { id: 'view.unveil', aliases: ['what is hidden here', 'unveil'], title: 'Hidden on This Site', shortcut: 'Ctrl+Shift+U' },
  { id: 'view.float', aliases: ['picture in picture', 'pip', 'float video'], title: 'Float Video', shortcut: 'Ctrl+Shift+P' },
  { id: 'view.dusk', aliases: ['darken pages', 'dark mode page', 'dusk'], title: 'Toggle Darken Page', shortcut: 'Ctrl+Shift+D' },
  { id: 'view.devtools', aliases: ['devtools', 'developer tools', 'inspector'], title: 'Developer Tools', shortcut: 'F12' },
  { id: 'tabs.split', aliases: ['split view', 'split current page'], title: 'Split Current Page', shortcut: 'Ctrl+Alt+N' },
  { id: 'file.import', aliases: ['import', 'bring things over'], title: 'Bring Things Over' },
  { id: 'app.notes', aliases: ["what's new", 'release notes'], title: "What's New" },
];

export function matchExactCommand(typed: string): AddressCommandSpec | null {
  const needle = typed.trim().toLowerCase();
  if (!needle) return null;
  return ADDRESS_COMMANDS.find((c) => c.aliases.includes(needle)) ?? null;
}

export function matchNearCommands(typed: string): AddressCommandSpec[] {
  const needle = typed.trim().toLowerCase();
  if (needle.length < 3) return [];
  return ADDRESS_COMMANDS.filter(
    (c) =>
      !c.aliases.includes(needle) &&
      (c.title.toLowerCase().includes(needle) || c.aliases.some((a) => a.includes(needle)))
  ).slice(0, 3);
}
