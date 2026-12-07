import { SearchEngineId } from '../shared/types';

export interface EngineSpec {
  id: SearchEngineId;
  title: string;
  template: string;
  suggestTemplate: string | null;
}

export const SEARCH_ENGINES: Record<SearchEngineId, EngineSpec> = {
  google: {
    id: 'google',
    title: 'Google',
    template: 'https://www.google.com/search?q=%s',
    suggestTemplate: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s',
  },
  duckduckgo: {
    id: 'duckduckgo',
    title: 'DuckDuckGo',
    template: 'https://duckduckgo.com/?q=%s',
    suggestTemplate: 'https://duckduckgo.com/ac/?q=%s&type=list',
  },
  bing: {
    id: 'bing',
    title: 'Bing',
    template: 'https://www.bing.com/search?q=%s',
    suggestTemplate: 'https://api.bing.com/osjson.aspx?query=%s',
  },
  ecosia: {
    id: 'ecosia',
    title: 'Ecosia',
    template: 'https://www.ecosia.org/search?q=%s',
    suggestTemplate: 'https://ac.ecosia.org/autocomplete?q=%s&type=list',
  },
  startpage: {
    id: 'startpage',
    title: 'Startpage',
    template: 'https://www.startpage.com/sp/search?query=%s',
    suggestTemplate: null,
  },
  kagi: {
    id: 'kagi',
    title: 'Kagi',
    template: 'https://kagi.com/search?q=%s',
    suggestTemplate: 'https://kagi.com/api/autosuggest?q=%s',
  },
  brave: {
    id: 'brave',
    title: 'Brave Search',
    template: 'https://search.brave.com/search?q=%s',
    suggestTemplate: 'https://search.brave.com/api/suggest?q=%s',
  },
  qwant: {
    id: 'qwant',
    title: 'Qwant',
    template: 'https://www.qwant.com/?q=%s',
    suggestTemplate: null,
  },
  custom: {
    id: 'custom',
    title: 'Custom',
    template: 'https://www.google.com/search?q=%s',
    suggestTemplate: null,
  },
};

export function normalizeTemplate(raw: string): string {
  let text = raw.trim().replaceAll('{searchTerms}', '%s').replaceAll('{search}', '%s');
  if (text && !text.includes('://')) {
    text = `https://${text}`;
  }
  return text;
}

export function isValidEngineTemplate(template: string): boolean {
  const trimmed = template.trim();
  if (!trimmed.includes('%s')) return false;
  try {
    const a = new URL(trimmed.replaceAll('%s', 'a'));
    const b = new URL(trimmed.replaceAll('%s', 'b'));
    const scheme = a.protocol.toLowerCase();
    if (scheme !== 'http:' && scheme !== 'https:') return false;
    if (a.username || a.password || b.username || b.password) return false;
    return Boolean(a.hostname) && a.origin === b.origin && a.hostname === b.hostname;
  } catch {
    return false;
  }
}

export function engineTemplate(engine: SearchEngineId, custom: string): string {
  if (engine !== 'custom') return SEARCH_ENGINES[engine].template;
  const written = normalizeTemplate(custom);
  return isValidEngineTemplate(written) ? written : SEARCH_ENGINES.google.template;
}

export function buildSearchUrl(query: string, engine: SearchEngineId, custom: string): string | null {
  const words = query.trim();
  if (!words) return null;
  const tmpl = engineTemplate(engine, custom);
  const escaped = encodeURIComponent(words);
  return tmpl.replaceAll('%s', escaped);
}

export async function fetchEngineSuggestions(
  query: string,
  engine: SearchEngineId,
  customSuggest: string
): Promise<string[]> {
  const words = query.trim();
  if (!words || words.length < 2) return [];
  const tmpl = engine === 'custom'
    ? (isValidEngineTemplate(normalizeTemplate(customSuggest)) ? normalizeTemplate(customSuggest) : null)
    : SEARCH_ENGINES[engine].suggestTemplate;
  if (!tmpl) return [];

  const target = tmpl.replaceAll('%s', encodeURIComponent(words));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(target, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    if (Array.isArray(data) && Array.isArray(data[1])) {
      return data[1].filter((x): x is string => typeof x === 'string').slice(0, 5);
    }
    return [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
