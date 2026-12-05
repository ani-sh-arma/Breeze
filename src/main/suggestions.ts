import { Prefs, Suggestion, TabSnapshot } from '../shared/types';
import {
  KNOWN_SITES,
  matchExactCommand,
  matchNearCommands,
  prettyHost,
  resolveSiteShortcut,
  resolveUrlInput,
} from './address';
import { BookmarksStore } from './bookmarks';
import { buildSearchUrl, fetchEngineSuggestions } from './engine';
import { HistoryStore } from './history';

export async function buildSuggestions(opts: {
  typed: string;
  tabs: TabSnapshot[];
  history: HistoryStore;
  bookmarks: BookmarksStore;
  prefs: Prefs;
}): Promise<Suggestion[]> {
  const { typed, tabs, history, bookmarks, prefs } = opts;
  const trimmed = typed.trim();
  const out: Suggestion[] = [];
  const seenUrls = new Set<string>();

  if (!trimmed) {
    // Empty field: show recent history + open non-blank tabs
    for (const tab of tabs) {
      if (!tab.url || tab.url === 'about:blank' || tab.bench) continue;
      if (seenUrls.has(tab.url)) continue;
      seenUrls.add(tab.url);
      out.push({
        id: `open:${tab.id}`,
        key: prettyHost(tab.url),
        title: tab.title || prettyHost(tab.url),
        url: tab.url,
        kind: 'open',
        tabId: tab.id,
        pinned: Boolean(tab.pin),
      });
      if (out.length >= 4) break;
    }
    for (const v of history.all().slice(0, 6)) {
      if (seenUrls.has(v.url)) continue;
      seenUrls.add(v.url);
      out.push({
        id: `visited:${v.url}`,
        key: v.key,
        title: v.title,
        url: v.url,
        kind: 'visited',
      });
    }
    return out.slice(0, 8);
  }

  const lower = trimmed.toLowerCase();

  // 0. Site @shortcuts & DuckDuckGo !bangs (!g, !yt, !w, @gh, ...)
  if (prefs.siteShortcuts) {
    const bang = resolveSiteShortcut(trimmed);
    if (bang) {
      seenUrls.add(bang.url);
      out.push({
        id: `shortcut:${bang.url}`,
        key: trimmed,
        title: bang.title,
        url: bang.url,
        kind: 'search',
        shortcut: bang.bang,
      });
    }
  }

  // 1. Address bar commands (exact first, then fuzzy)
  if (prefs.addressCommands) {
    const exactCmd = matchExactCommand(trimmed);
    if (exactCmd) {
      out.push({
        id: `cmd:${exactCmd.id}`,
        key: exactCmd.title,
        title: exactCmd.title,
        url: 'about:blank',
        kind: 'command',
        commandId: exactCmd.id,
        shortcut: exactCmd.shortcut,
      });
    }
  }

  // 2. Matching open tabs
  for (const tab of tabs) {
    if (!tab.url || tab.url === 'about:blank' || tab.bench) continue;
    const hay = `${tab.title} ${tab.url}`.toLowerCase();
    if (!hay.includes(lower)) continue;
    if (seenUrls.has(tab.url)) continue;
    seenUrls.add(tab.url);
    out.push({
      id: `open:${tab.id}`,
      key: prettyHost(tab.url),
      title: tab.title || prettyHost(tab.url),
      url: tab.url,
      kind: 'open',
      tabId: tab.id,
      pinned: Boolean(tab.pin),
    });
    if (out.length >= 4) break;
  }

  // 3. History matches
  for (const v of history.search(trimmed, 5)) {
    if (seenUrls.has(v.url)) continue;
    seenUrls.add(v.url);
    out.push({
      id: `visited:${v.url}`,
      key: v.key,
      title: v.title,
      url: v.url,
      kind: 'visited',
    });
  }

  // 4. Bookmark matches
  for (const b of bookmarks.search(trimmed, 4)) {
    if (!b.url || seenUrls.has(b.url)) continue;
    seenUrls.add(b.url);
    out.push({
      id: `bookmark:${b.id}`,
      key: prettyHost(b.url),
      title: b.title,
      url: b.url,
      kind: 'bookmark',
    });
  }

  // 5. Well-known sites
  for (const site of KNOWN_SITES) {
    if (site.key.includes(lower) || site.title.toLowerCase().includes(lower)) {
      if (!seenUrls.has(site.url)) {
        seenUrls.add(site.url);
        out.push({
          id: `known:${site.key}`,
          key: site.key,
          title: site.title,
          url: site.url,
          kind: 'known',
        });
      }
    }
  }

  // 6. Near address commands
  if (prefs.addressCommands) {
    for (const cmd of matchNearCommands(trimmed)) {
      if (out.some((s) => s.commandId === cmd.id)) continue;
      out.push({
        id: `cmd:${cmd.id}`,
        key: cmd.title,
        title: cmd.title,
        url: 'about:blank',
        kind: 'command',
        commandId: cmd.id,
        shortcut: cmd.shortcut,
      });
    }
  }

  // 7. Search fallback + optional live search engine suggestions
  const directUrl = resolveUrlInput(trimmed);
  if (!directUrl && prefs.searchOnType) {
    const searchUrl = buildSearchUrl(trimmed, prefs.engine, prefs.customEngine);
    if (searchUrl) {
      out.push({
        id: `search:${trimmed}`,
        key: trimmed,
        title: `Search ${prefs.engine === 'custom' ? 'Custom' : prefs.engine[0].toUpperCase() + prefs.engine.slice(1)} for “${trimmed}”`,
        url: searchUrl,
        kind: 'search',
      });
    }
    if (prefs.engineSuggest) {
      const live = await fetchEngineSuggestions(trimmed, prefs.engine, prefs.customSuggest);
      for (const phrase of live) {
        if (phrase.toLowerCase() === lower) continue;
        const url = buildSearchUrl(phrase, prefs.engine, prefs.customEngine);
        if (!url) continue;
        out.push({
          id: `suggested:${phrase}`,
          key: phrase,
          title: phrase,
          url,
          kind: 'suggested',
        });
      }
    }
  }

  return out.slice(0, 9);
}
