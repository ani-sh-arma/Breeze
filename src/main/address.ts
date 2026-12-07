import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InternalPage, InternalPageKind } from '../shared/types';

const OUR_SCHEMES = new Set(['http', 'https', 'file', 'about', 'data', 'breeze', 'search', 'chrome-extension']);
const DANGEROUS_EXTERNAL_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'data',
  'blob',
  'file',
  'about',
  'breeze',
  'search',
  'chrome-extension',
  'devtools',
]);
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
    const proto = u.protocol.toLowerCase();
    if (proto !== 'breeze:' && proto !== 'search:') return null;
    const kind = u.hostname.toLowerCase() as InternalPageKind;
    if (!INTERNAL_KINDS.has(kind)) return null;
    const detail = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    return detail ? { kind, detail } : { kind };
  } catch {
    return null;
  }
}

export function internalPageUrl(page: InternalPage): string {
  const base = `breeze://${page.kind}`;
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
    octets[0] === 127 ||
    (octets[0] === 169 && octets[1] === 254) ||
    (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
  );
}

export function isLocalOrLanHost(rawHost: string): boolean {
  const clean = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  return (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean === '::1' ||
    clean === '0.0.0.0' ||
    lanName(clean) ||
    isPrivateIPv4(clean)
  );
}

export function looksLikeHost(host: string): boolean {
  if (!host) return false;
  const clean = host.toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.localhost')) return true;
  if (clean.startsWith('[') && clean.endsWith(']')) {
    try {
      new URL(`http://${clean}`);
      return true;
    } catch {
      return false;
    }
  }
  const parts = clean.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255)) {
    return true;
  }
  if (parts.length < 2) return false;
  for (const label of parts) {
    if (!label || label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[\p{L}\p{N}-]+$/u.test(label)) return false;
  }
  const tld = parts[parts.length - 1];
  if (/^xn--[a-z0-9]{2,}$/i.test(tld)) return true;
  return tld.length >= 2 && /^\p{L}+$/u.test(tld);
}

const SITE_SHORTCUTS: Record<string, { name: string; template: string; home?: string }> = {
  '@gh': { name: 'GitHub', template: 'https://github.com/search?q=%s', home: 'https://github.com/' },
  '@yt': { name: 'YouTube', template: 'https://www.youtube.com/results?search_query=%s', home: 'https://www.youtube.com/' },
  '@w': { name: 'Wikipedia', template: 'https://en.wikipedia.org/w/index.php?search=%s', home: 'https://en.wikipedia.org/' },
  '@r': { name: 'Reddit', template: 'https://www.reddit.com/search/?q=%s', home: 'https://www.reddit.com/' },
  '@npm': { name: 'npm', template: 'https://www.npmjs.com/search?q=%s', home: 'https://www.npmjs.com/' },
  '@mdn': { name: 'MDN', template: 'https://developer.mozilla.org/en-US/search?q=%s', home: 'https://developer.mozilla.org/' },
  '@g': { name: 'Google', template: 'https://www.google.com/search?q=%s', home: 'https://www.google.com/' },
  '@ddg': { name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s', home: 'https://duckduckgo.com/' },
};

/**
 * Top 55+ most popular DuckDuckGo !bang shortcuts.
 * Supports `!bang query`, `query !bang`, and standalone `!bang`.
 */
export const DDG_BANGS: Record<string, { name: string; template: string; home: string }> = {
  g: { name: 'Google', template: 'https://www.google.com/search?q=%s', home: 'https://www.google.com/' },
  google: { name: 'Google', template: 'https://www.google.com/search?q=%s', home: 'https://www.google.com/' },
  gi: { name: 'Google Images', template: 'https://www.google.com/search?tbm=isch&q=%s', home: 'https://images.google.com/' },
  img: { name: 'Google Images', template: 'https://www.google.com/search?tbm=isch&q=%s', home: 'https://images.google.com/' },
  gn: { name: 'Google News', template: 'https://news.google.com/search?q=%s', home: 'https://news.google.com/' },
  gm: { name: 'Google Maps', template: 'https://www.google.com/maps/search/%s', home: 'https://maps.google.com/' },
  maps: { name: 'Google Maps', template: 'https://www.google.com/maps/search/%s', home: 'https://maps.google.com/' },
  gs: { name: 'Google Scholar', template: 'https://scholar.google.com/scholar?q=%s', home: 'https://scholar.google.com/' },
  scholar: { name: 'Google Scholar', template: 'https://scholar.google.com/scholar?q=%s', home: 'https://scholar.google.com/' },
  gt: { name: 'Google Translate', template: 'https://translate.google.com/?sl=auto&tl=en&text=%s', home: 'https://translate.google.com/' },
  translate: { name: 'Google Translate', template: 'https://translate.google.com/?sl=auto&tl=en&text=%s', home: 'https://translate.google.com/' },
  yt: { name: 'YouTube', template: 'https://www.youtube.com/results?search_query=%s', home: 'https://www.youtube.com/' },
  youtube: { name: 'YouTube', template: 'https://www.youtube.com/results?search_query=%s', home: 'https://www.youtube.com/' },
  w: { name: 'Wikipedia', template: 'https://en.wikipedia.org/w/index.php?search=%s', home: 'https://en.wikipedia.org/' },
  wiki: { name: 'Wikipedia', template: 'https://en.wikipedia.org/w/index.php?search=%s', home: 'https://en.wikipedia.org/' },
  r: { name: 'Reddit', template: 'https://www.reddit.com/search/?q=%s', home: 'https://www.reddit.com/' },
  reddit: { name: 'Reddit', template: 'https://www.reddit.com/search/?q=%s', home: 'https://www.reddit.com/' },
  a: { name: 'Amazon', template: 'https://www.amazon.com/s?k=%s', home: 'https://www.amazon.com/' },
  amz: { name: 'Amazon', template: 'https://www.amazon.com/s?k=%s', home: 'https://www.amazon.com/' },
  amazon: { name: 'Amazon', template: 'https://www.amazon.com/s?k=%s', home: 'https://www.amazon.com/' },
  gh: { name: 'GitHub', template: 'https://github.com/search?q=%s', home: 'https://github.com/' },
  github: { name: 'GitHub', template: 'https://github.com/search?q=%s', home: 'https://github.com/' },
  so: { name: 'Stack Overflow', template: 'https://stackoverflow.com/search?q=%s', home: 'https://stackoverflow.com/' },
  npm: { name: 'npm', template: 'https://www.npmjs.com/search?q=%s', home: 'https://www.npmjs.com/' },
  mdn: { name: 'MDN Web Docs', template: 'https://developer.mozilla.org/en-US/search?q=%s', home: 'https://developer.mozilla.org/' },
  pypi: { name: 'PyPI', template: 'https://pypi.org/search/?q=%s', home: 'https://pypi.org/' },
  crates: { name: 'crates.io', template: 'https://crates.io/search?q=%s', home: 'https://crates.io/' },
  pkg: { name: 'Go Packages', template: 'https://pkg.go.dev/search?q=%s', home: 'https://pkg.go.dev/' },
  docker: { name: 'Docker Hub', template: 'https://hub.docker.com/search?q=%s', home: 'https://hub.docker.com/' },
  hf: { name: 'Hugging Face', template: 'https://huggingface.co/models?search=%s', home: 'https://huggingface.co/' },
  arxiv: { name: 'arXiv', template: 'https://arxiv.org/search/?query=%s&searchtype=all', home: 'https://arxiv.org/' },
  aw: { name: 'Arch Wiki', template: 'https://wiki.archlinux.org/index.php?search=%s', home: 'https://wiki.archlinux.org/' },
  arch: { name: 'Arch Wiki', template: 'https://wiki.archlinux.org/index.php?search=%s', home: 'https://wiki.archlinux.org/' },
  ubuntu: { name: 'Ubuntu Packages', template: 'https://packages.ubuntu.com/search?keywords=%s', home: 'https://packages.ubuntu.com/' },
  man: { name: 'Linux man pages', template: 'https://man7.org/cgi-bin/search.cgi?q=%s', home: 'https://man7.org/linux/man-pages/' },
  caniuse: { name: 'Can I Use', template: 'https://caniuse.com/?search=%s', home: 'https://caniuse.com/' },
  hn: { name: 'Hacker News (Algolia)', template: 'https://hn.algolia.com/?q=%s', home: 'https://news.ycombinator.com/' },
  ddg: { name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s', home: 'https://duckduckgo.com/' },
  b: { name: 'Bing', template: 'https://www.bing.com/search?q=%s', home: 'https://www.bing.com/' },
  bing: { name: 'Bing', template: 'https://www.bing.com/search?q=%s', home: 'https://www.bing.com/' },
  bi: { name: 'Bing Images', template: 'https://www.bing.com/images/search?q=%s', home: 'https://www.bing.com/images' },
  br: { name: 'Brave Search', template: 'https://search.brave.com/search?q=%s', home: 'https://search.brave.com/' },
  brave: { name: 'Brave Search', template: 'https://search.brave.com/search?q=%s', home: 'https://search.brave.com/' },
  kagi: { name: 'Kagi', template: 'https://kagi.com/search?q=%s', home: 'https://kagi.com/' },
  sp: { name: 'Startpage', template: 'https://www.startpage.com/sp/search?query=%s', home: 'https://www.startpage.com/' },
  q: { name: 'Qwant', template: 'https://www.qwant.com/?q=%s', home: 'https://www.qwant.com/' },
  wa: { name: 'WolframAlpha', template: 'https://www.wolframalpha.com/input?i=%s', home: 'https://www.wolframalpha.com/' },
  imdb: { name: 'IMDb', template: 'https://www.imdb.com/find/?q=%s', home: 'https://www.imdb.com/' },
  rt: { name: 'Rotten Tomatoes', template: 'https://www.rottentomatoes.com/search?search=%s', home: 'https://www.rottentomatoes.com/' },
  gr: { name: 'Goodreads', template: 'https://www.goodreads.com/search?q=%s', home: 'https://www.goodreads.com/' },
  dict: { name: 'Merriam-Webster', template: 'https://www.merriam-webster.com/dictionary/%s', home: 'https://www.merriam-webster.com/' },
  thes: { name: 'Thesaurus.com', template: 'https://www.thesaurus.com/browse/%s', home: 'https://www.thesaurus.com/' },
  ud: { name: 'Urban Dictionary', template: 'https://www.urbandictionary.com/define.php?term=%s', home: 'https://www.urbandictionary.com/' },
  x: { name: 'X / Twitter', template: 'https://x.com/search?q=%s', home: 'https://x.com/' },
  tw: { name: 'X / Twitter', template: 'https://x.com/search?q=%s', home: 'https://x.com/' },
  li: { name: 'LinkedIn', template: 'https://www.linkedin.com/search/results/all/?keywords=%s', home: 'https://www.linkedin.com/' },
  ig: { name: 'Instagram', template: 'https://www.instagram.com/explore/tags/%s/', home: 'https://www.instagram.com/' },
  twitch: { name: 'Twitch', template: 'https://www.twitch.tv/search?term=%s', home: 'https://www.twitch.tv/' },
  spotify: { name: 'Spotify', template: 'https://open.spotify.com/search/%s', home: 'https://open.spotify.com/' },
  ebay: { name: 'eBay', template: 'https://www.ebay.com/sch/i.html?_nkw=%s', home: 'https://www.ebay.com/' },
  etsy: { name: 'Etsy', template: 'https://www.etsy.com/search?q=%s', home: 'https://www.etsy.com/' },
  steam: { name: 'Steam', template: 'https://store.steampowered.com/search/?term=%s', home: 'https://store.steampowered.com/' },
  protondb: { name: 'ProtonDB', template: 'https://www.protondb.com/search?q=%s', home: 'https://www.protondb.com/' },
  pdb: { name: 'ProtonDB', template: 'https://www.protondb.com/search?q=%s', home: 'https://www.protondb.com/' },
  wayback: { name: 'Wayback Machine', template: 'https://web.archive.org/web/*/%s', home: 'https://web.archive.org/' },
  wb: { name: 'Wayback Machine', template: 'https://web.archive.org/web/*/%s', home: 'https://web.archive.org/' },
  chatgpt: { name: 'ChatGPT', template: 'https://chatgpt.com/?q=%s', home: 'https://chatgpt.com/' },
  gpt: { name: 'ChatGPT', template: 'https://chatgpt.com/?q=%s', home: 'https://chatgpt.com/' },
  pplx: { name: 'Perplexity', template: 'https://www.perplexity.ai/search?q=%s', home: 'https://www.perplexity.ai/' },
  claude: { name: 'Claude', template: 'https://claude.ai/new?q=%s', home: 'https://claude.ai/' },
  osm: { name: 'OpenStreetMap', template: 'https://www.openstreetmap.org/search?query=%s', home: 'https://www.openstreetmap.org/' },
  genius: { name: 'Genius', template: 'https://genius.com/search?q=%s', home: 'https://genius.com/' },
  netflix: { name: 'Netflix', template: 'https://www.netflix.com/search?q=%s', home: 'https://www.netflix.com/' },
  letterboxd: { name: 'Letterboxd', template: 'https://letterboxd.com/search/%s/', home: 'https://letterboxd.com/' },
};

export function resolveSiteShortcut(typed: string): { title: string; url: string; bang?: string } | null {
  const parts = typed.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;

  // Support @shortcut query (Search native syntax)
  if (parts.length >= 2 && parts[0].startsWith('@')) {
    const spec = SITE_SHORTCUTS[parts[0].toLowerCase()];
    if (spec) {
      const query = parts.slice(1).join(' ');
      return {
        title: `Search ${spec.name} for “${query}”`,
        url: spec.template.replace('%s', encodeURIComponent(query)),
        bang: parts[0].toLowerCase(),
      };
    }
  }

  // Support DuckDuckGo !bang syntax at start (!g query), end (query !g), or alone (!g)
  const first = parts[0];
  const last = parts[parts.length - 1];
  let bangToken: string | null = null;
  let queryParts: string[] = [];

  if (first.startsWith('!') && first.length > 1) {
    bangToken = first.slice(1).toLowerCase();
    queryParts = parts.slice(1);
  } else if (parts.length >= 2 && last.startsWith('!') && last.length > 1) {
    bangToken = last.slice(1).toLowerCase();
    queryParts = parts.slice(0, -1);
  }

  if (!bangToken) return null;
  const spec = DDG_BANGS[bangToken];
  if (!spec) return null;

  const query = queryParts.join(' ');
  if (!query) {
    return {
      title: `Open ${spec.name}`,
      url: spec.home,
      bang: `!${bangToken}`,
    };
  }
  return {
    title: `Search ${spec.name} for “${query}”`,
    url: spec.template.replace('%s', encodeURIComponent(query)),
    bang: `!${bangToken}`,
  };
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
  if (head.startsWith('[')) {
    const bracketEnd = head.indexOf(']');
    if (bracketEnd > 1) {
      const ipv6Host = head.slice(0, bracketEnd + 1);
      if (looksLikeHost(ipv6Host)) {
        try {
          return new URL(`http://${text}`).toString();
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  const host = head.split(':')[0].toLowerCase();
  if (!looksLikeHost(host)) return null;

  const isLocal = isLocalOrLanHost(host);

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
  const match = text.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const rest = match[2];
  if (OUR_SCHEMES.has(scheme) || DANGEROUS_EXTERNAL_SCHEMES.has(scheme)) return null;
  // Require either "scheme://..." or an opaque non-host:port URI (so "localhost:3000" isn't treated as scheme "localhost").
  if (rest.startsWith('//')) return text;
  if (/^\d+(?:[/?#]|$)/.test(rest)) return null; // host:port like localhost:3000
  if (scheme === 'mailto' && /^[^@\s]+@[^@\s]+\.[^@\s]+/.test(rest)) return text;
  if ((scheme === 'tel' || scheme === 'sms') && /^[+0-9][0-9().-]{2,}/.test(rest)) return text;
  if (scheme === 'magnet' && rest.startsWith('?')) return text;
  return null;
}

export function isAllowedWebNavigationUrl(rawUrl: string, allowData = false): boolean {
  if (!rawUrl || rawUrl === 'about:blank') return true;
  try {
    const u = new URL(rawUrl);
    const proto = u.protocol.toLowerCase();
    return (
      proto === 'http:' ||
      proto === 'https:' ||
      proto === 'about:' ||
      proto === 'blob:' ||
      (allowData && proto === 'data:')
    );
  } catch {
    return false;
  }
}

export function editableAddress(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'breeze:' || u.protocol === 'search:') return rawUrl;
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

const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk', 'nhs.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'ed.jp', 'gr.jp', 'lg.jp', 'ad.jp',
  'com.br', 'org.br', 'net.br', 'gov.br', 'edu.br', 'mil.br', 'art.br',
  'co.in', 'org.in', 'net.in', 'gen.in', 'ind.in', 'ac.in', 'edu.in', 'gov.in', 'res.in', 'nic.in',
  'co.nz', 'org.nz', 'net.nz', 'govt.nz', 'ac.nz', 'govt.uk',
  'co.za', 'org.za', 'gov.za', 'ac.za', 'net.za',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.tw', 'org.tw', 'edu.tw', 'gov.tw',
  'com.hk', 'org.hk', 'edu.hk', 'gov.hk',
  'com.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'co.kr', 'or.kr', 'ne.kr', 'go.kr', 'ac.kr',
  'com.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'org.ar', 'gob.ar', 'gov.ar', 'edu.ar',
  'com.tr', 'org.tr', 'gov.tr', 'edu.tr', 'gen.tr', 'web.tr',
  'co.il', 'org.il', 'ac.il', 'gov.il', 'muni.il',
  'com.pl', 'org.pl', 'net.pl', 'gov.pl', 'edu.pl',
  'com.ua', 'org.ua', 'net.ua', 'gov.ua', 'edu.ua', 'kiev.ua',
  'co.id', 'or.id', 'web.id', 'go.id', 'ac.id',
  'com.my', 'org.my', 'gov.my', 'edu.my',
  'com.ph', 'org.ph', 'gov.ph', 'edu.ph',
  'com.vn', 'org.vn', 'gov.vn', 'edu.vn',
  'co.th', 'or.th', 'go.th', 'ac.th', 'in.th',
  'com.eg', 'edu.eg', 'gov.eg',
  'com.sa', 'org.sa', 'gov.sa', 'edu.sa',
  'com.ng', 'org.ng', 'gov.ng', 'edu.ng',
  'com.pk', 'org.pk', 'gov.pk', 'edu.pk',
  'com.bd', 'org.bd', 'gov.bd', 'edu.bd',
  'com.co', 'org.co', 'gov.co', 'edu.co',
  'com.pe', 'org.pe', 'gob.pe', 'edu.pe',
  'com.ve', 'org.ve', 'gob.ve', 'edu.ve',
  'com.ec', 'org.ec', 'gob.ec', 'edu.ec',
  'co.ke', 'or.ke', 'go.ke', 'ac.ke',
  'com.ru', 'org.ru', 'net.ru', 'pp.ru',
  'eu.org', 'uk.com', 'us.com', 'de.com', 'jp.net', 'za.com', 'br.com', 'cn.com',
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'appspot.com', 'cloudfront.net', 's3.amazonaws.com', 'amazonaws.com',
  'onrender.com', 'fly.dev', 'azurewebsites.net', 'azurestaticapps.net',
  'firebaseapp.com', 'web.app', 'run.app', 'hf.space', 'supabase.co',
  'blogspot.com', 'wordpress.com', 'tumblr.com', 'glitch.me', 'repl.co',
  'pythonanywhere.com', 'ngrok-free.app', 'trycloudflare.com', 'duckdns.org', 'ddns.net',
]);

const GENERIC_CC_SECOND_LEVEL = new Set([
  'co', 'com', 'org', 'net', 'edu', 'gov', 'govt', 'gob', 'gouv', 'ac', 'mil', 'nom',
]);

/**
 * Extracts the registrable domain (eTLD+1) for a hostname, handling IPv4/IPv6
 * literals, localhost, and public suffixes.
 */
export function registrableDomain(host: string): string {
  const clean = host.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!clean) return '';
  if (clean.includes(':')) return clean; // IPv6
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 1) return clean;
  if (parts.every((p) => /^\d+$/.test(p))) return clean; // IPv4
  if (parts.length === 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (
    MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) ||
    (tld.length === 2 && GENERIC_CC_SECOND_LEVEL.has(sld))
  ) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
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
  if (!rawUrl || rawUrl === 'about:blank' || rawUrl.startsWith('breeze://') || rawUrl.startsWith('search://')) return 'internal';
  try {
    const u = new URL(rawUrl);
    const proto = u.protocol.toLowerCase();
    if (proto === 'file:' || isLocalOrLanHost(u.hostname)) {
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
  { id: 'file.editAddressFloating', aliases: ['edit url', 'floating url', 'address bar'], title: 'Edit Current URL (Floating Bar)', shortcut: 'Alt+E' },
  { id: 'app.settings', aliases: ['settings', 'preferences'], title: 'Settings', shortcut: 'Ctrl+,' },
  { id: 'file.newTab', aliases: ['new tab'], title: 'New Tab', shortcut: 'Ctrl+T' },
  { id: 'file.newPrivateWindow', aliases: ['new private window', 'private window', 'incognito window'], title: 'New Private Window', shortcut: 'Ctrl+Shift+N' },
  { id: 'file.newPrivateTab', aliases: ['new private tab', 'private tab', 'incognito tab'], title: 'New Private Tab', shortcut: 'Ctrl+Alt+Shift+N' },
  { id: 'spaces.new', aliases: ['new space'], title: 'New Space' },
  { id: 'bookmarks.show', aliases: ['bookmarks'], title: 'Bookmarks', shortcut: 'Ctrl+Shift+O' },
  { id: 'history.show', aliases: ['history'], title: 'History', shortcut: 'Ctrl+H' },
  { id: 'history.downloads', aliases: ['downloads'], title: 'Downloads', shortcut: 'Ctrl+J' },
  { id: 'app.passwords', aliases: ['passwords'], title: 'Passwords', shortcut: 'Ctrl+Alt+L' },
  { id: 'view.fold', aliases: ['toggle sidebar', 'hide sidebar', 'fold sidebar'], title: 'Toggle Sidebar', shortcut: 'Ctrl+B' },
  { id: 'view.sidebar', aliases: ['switch tab layout', 'sidebar top strip'], title: 'Switch Sidebar / Top Strip', shortcut: 'Ctrl+Alt+S' },
  { id: 'view.floatingSidebar', aliases: ['floating sidebar', 'auto hide sidebar'], title: 'Toggle Floating Sidebar', shortcut: 'Ctrl+Shift+E' },
  { id: 'tabs.copyAddress', aliases: ['copy link', 'copy url', 'copy address'], title: 'Copy Current Tab Link', shortcut: 'Ctrl+Shift+C' },
  { id: 'edit.copyCleanLink', aliases: ['copy clean link'], title: 'Copy Clean Link', shortcut: 'Ctrl+Alt+C' },
  { id: 'view.reader', aliases: ['reader mode', 'reading mode'], title: 'Reading Mode', shortcut: 'Alt+R' },
  { id: 'view.hide', aliases: ['hide element', 'zapper', 'hide something'], title: 'Hide Elements', shortcut: 'Ctrl+Shift+H' },
  { id: 'view.unveil', aliases: ['what is hidden here', 'unveil'], title: 'Hidden on This Site', shortcut: 'Ctrl+Shift+U' },
  { id: 'view.float', aliases: ['picture in picture', 'pip', 'float video'], title: 'Float Video', shortcut: 'Ctrl+Shift+P' },
  { id: 'view.dusk', aliases: ['darken pages', 'dark mode page', 'dusk'], title: 'Toggle Darken Page', shortcut: 'Ctrl+Shift+D' },
  { id: 'view.devtools', aliases: ['devtools', 'developer tools', 'inspector'], title: 'Developer Tools', shortcut: 'F12' },
  { id: 'tabs.split', aliases: ['split view', 'split current page'], title: 'Split Current Page', shortcut: 'Ctrl+Alt+N' },
  { id: 'view.fullscreen', aliases: ['full screen', 'fullscreen'], title: 'Toggle Full Screen', shortcut: 'F11' },
  { id: 'spaces.nextAlt', aliases: ['next space'], title: 'Next Space', shortcut: 'Alt+S' },
  { id: 'spaces.previousAlt', aliases: ['previous space', 'prev space'], title: 'Previous Space', shortcut: 'Alt+A' },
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

/**
 * Resolves a safe target URL from process/second-instance CLI arguments while
 * skipping the Electron default-app entrypoint (e.g. dist/main/index.js or .).
 */
export function resolveCliTargetUrl(
  argv: string[],
  opts?: { defaultApp?: boolean; appPath?: string; mainScriptPath?: string }
): string | undefined {
  const startIdx = opts?.defaultApp ? 2 : 1;
  const ignorePaths = new Set<string>();
  if (opts?.appPath) ignorePaths.add(path.resolve(opts.appPath));
  if (opts?.mainScriptPath) ignorePaths.add(path.resolve(opts.mainScriptPath));
  for (const arg of argv.slice(startIdx)) {
    if (!arg || arg.startsWith('-')) continue;
    if (/^https?:\/\//i.test(arg) || arg.startsWith('file://')) return arg;
    try {
      const resolved = path.resolve(arg);
      if (ignorePaths.has(resolved)) continue;
    } catch {
      // ignore invalid path
    }
    const localFile = resolveFileInput(arg);
    if (localFile) return localFile;
  }
  return undefined;
}
