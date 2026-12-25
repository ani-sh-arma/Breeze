/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeBangs — Curated Top 50 DuckDuckGo-style `!bang` search engine registry,
 * pure query parser/matcher, and lightweight `#urlbar` live badge controller.
 *
 * Anti-Zen & Security Guarantees:
 *  - Zero network calls, zero third-party index downloads, zero polling loops.
 *  - Zero `innerHTML` — badge built purely via DOM APIs (`createElementNS` / `textContent`).
 *  - WeakMap per-window state + AbortController signal on every listener (0 ghost windows).
 *  - All user queries strictly URL-encoded with `encodeURIComponent`; all targets HTTPS-only.
 */

export const BANGS_ENABLED_PREF = "breeze.bangs.enabled";
const BANG_BADGE_ID = "breeze-urlbar-bang-badge";
const MODULE_BASE = new URL("./", import.meta.url).href;

const SCHEME_URL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const PREFIX_BANG_RE = /^!([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/;
const SUFFIX_BANG_RE = /^([\s\S]*?)\s+!([a-zA-Z0-9_-]+)$/;

const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    closeFloatingUrlBar: `${MODULE_BASE}BreezeLayout.sys.mjs`,
  });
}

function defineBang(tag, aliases, name, category, template, homeUrl) {
  return Object.freeze({
    tag,
    aliases: Object.freeze(aliases),
    name,
    category,
    template,
    homeUrl,
  });
}

export const BREEZE_BANGS = Object.freeze([
  defineBang("g", [], "Google", "search", "https://www.google.com/search?q={query}", "https://www.google.com/"),
  defineBang("ddg", [], "DuckDuckGo", "search", "https://duckduckgo.com/?q={query}", "https://duckduckgo.com/"),
  defineBang("yt", [], "YouTube", "media", "https://www.youtube.com/results?search_query={query}", "https://www.youtube.com/"),
  defineBang("w", [], "Wikipedia", "reference", "https://en.wikipedia.org/w/index.php?search={query}", "https://en.wikipedia.org/"),
  defineBang("r", [], "Reddit", "social", "https://www.reddit.com/search/?q={query}", "https://www.reddit.com/"),
  defineBang("gh", [], "GitHub", "dev", "https://github.com/search?q={query}", "https://github.com/"),
  defineBang("so", [], "Stack Overflow", "dev", "https://stackoverflow.com/search?q={query}", "https://stackoverflow.com/"),
  defineBang("mdn", [], "MDN Web Docs", "dev", "https://developer.mozilla.org/en-US/search?q={query}", "https://developer.mozilla.org/"),
  defineBang("a", [], "Amazon", "shopping", "https://www.amazon.com/s?k={query}", "https://www.amazon.com/"),
  defineBang("x", ["tw"], "X", "social", "https://x.com/search?q={query}", "https://x.com/"),
  defineBang("maps", ["gm"], "Google Maps", "maps", "https://www.google.com/maps/search/{query}", "https://www.google.com/maps"),
  defineBang("img", ["gi"], "Google Images", "media", "https://www.google.com/search?tbm=isch&q={query}", "https://images.google.com/"),
  defineBang("tr", ["gt"], "Google Translate", "reference", "https://translate.google.com/?sl=auto&tl=en&text={query}", "https://translate.google.com/"),
  defineBang("npm", [], "npm", "dev", "https://www.npmjs.com/search?q={query}", "https://www.npmjs.com/"),
  defineBang("pypi", [], "PyPI", "dev", "https://pypi.org/search/?q={query}", "https://pypi.org/"),
  defineBang("crates", [], "crates.io", "dev", "https://crates.io/search?q={query}", "https://crates.io/"),
  defineBang("arch", ["aw"], "Arch Wiki", "dev", "https://wiki.archlinux.org/index.php?search={query}", "https://wiki.archlinux.org/"),
  defineBang("hn", [], "Hacker News", "tech", "https://hn.algolia.com/?q={query}", "https://news.ycombinator.com/"),
  defineBang("imdb", [], "IMDb", "media", "https://www.imdb.com/find/?q={query}", "https://www.imdb.com/"),
  defineBang("sp", [], "Spotify", "media", "https://open.spotify.com/search/{query}", "https://open.spotify.com/"),
  defineBang("nf", [], "Netflix", "media", "https://www.netflix.com/search?q={query}", "https://www.netflix.com/"),
  defineBang("li", [], "LinkedIn", "social", "https://www.linkedin.com/search/results/all/?keywords={query}", "https://www.linkedin.com/"),
  defineBang("ig", [], "Instagram", "social", "https://www.instagram.com/explore/tags/{query}/", "https://www.instagram.com/"),
  defineBang("tt", [], "TikTok", "social", "https://www.tiktok.com/search?q={query}", "https://www.tiktok.com/"),
  defineBang("pin", [], "Pinterest", "social", "https://www.pinterest.com/search/pins/?q={query}", "https://www.pinterest.com/"),
  defineBang("ebay", [], "eBay", "shopping", "https://www.ebay.com/sch/i.html?_nkw={query}", "https://www.ebay.com/"),
  defineBang("walmart", [], "Walmart", "shopping", "https://www.walmart.com/search?q={query}", "https://www.walmart.com/"),
  defineBang("wa", ["wolfram"], "WolframAlpha", "reference", "https://www.wolframalpha.com/input?i={query}", "https://www.wolframalpha.com/"),
  defineBang("scholar", ["gs"], "Google Scholar", "reference", "https://scholar.google.com/scholar?q={query}", "https://scholar.google.com/"),
  defineBang("arxiv", [], "arXiv", "reference", "https://arxiv.org/search/?query={query}&searchtype=all", "https://arxiv.org/"),
  defineBang("dict", [], "Merriam-Webster", "reference", "https://www.merriam-webster.com/dictionary/{query}", "https://www.merriam-webster.com/"),
  defineBang("thes", [], "Thesaurus.com", "reference", "https://www.thesaurus.com/browse/{query}", "https://www.thesaurus.com/"),
  defineBang("ud", [], "Urban Dictionary", "reference", "https://www.urbandictionary.com/define.php?term={query}", "https://www.urbandictionary.com/"),
  defineBang("wayback", ["ia"], "Wayback Machine", "reference", "https://web.archive.org/web/*/{query}", "https://web.archive.org/"),
  defineBang("cve", [], "NVD CVE", "security", "https://nvd.nist.gov/vuln/search/results?query={query}", "https://nvd.nist.gov/"),
  defineBang("docker", ["dh"], "Docker Hub", "dev", "https://hub.docker.com/search?q={query}", "https://hub.docker.com/"),
  defineBang("rust", [], "Rust Docs", "dev", "https://doc.rust-lang.org/std/?search={query}", "https://doc.rust-lang.org/std/"),
  defineBang("py", [], "Python Docs", "dev", "https://docs.python.org/3/search.html?q={query}", "https://docs.python.org/3/"),
  defineBang("cpp", [], "cppreference", "dev", "https://en.cppreference.com/mwiki/index.php?search={query}", "https://en.cppreference.com/"),
  defineBang("man", [], "Linux Man Pages", "dev", "https://man7.org/linux/man-pages/search.html?q={query}", "https://man7.org/linux/man-pages/"),
  defineBang("aur", [], "Arch AUR", "dev", "https://aur.archlinux.org/packages?K={query}", "https://aur.archlinux.org/"),
  defineBang("ubuntu", [], "Ubuntu Packages", "dev", "https://packages.ubuntu.com/search?keywords={query}", "https://packages.ubuntu.com/"),
  defineBang("bing", ["b"], "Bing", "search", "https://www.bing.com/search?q={query}", "https://www.bing.com/"),
  defineBang("brave", ["br"], "Brave Search", "search", "https://search.brave.com/search?q={query}", "https://search.brave.com/"),
  defineBang("kagi", [], "Kagi", "search", "https://kagi.com/search?q={query}", "https://kagi.com/"),
  defineBang("pplx", ["perplexity"], "Perplexity", "ai", "https://www.perplexity.ai/search?q={query}", "https://www.perplexity.ai/"),
  defineBang("gpt", ["chatgpt"], "ChatGPT", "ai", "https://chatgpt.com/?q={query}", "https://chatgpt.com/"),
  defineBang("claude", [], "Claude", "ai", "https://claude.ai/new?q={query}", "https://claude.ai/"),
  defineBang("steam", [], "Steam", "gaming", "https://store.steampowered.com/search/?term={query}", "https://store.steampowered.com/"),
  defineBang("twitch", [], "Twitch", "media", "https://www.twitch.tv/search?term={query}", "https://www.twitch.tv/"),
]);

const BANG_INDEX = new Map();
for (const bang of BREEZE_BANGS) {
  BANG_INDEX.set(bang.tag.toLowerCase(), bang);
  for (const alias of bang.aliases) {
    BANG_INDEX.set(alias.toLowerCase(), bang);
  }
}

const bangUrlBarControllers = new WeakMap();

/**
 * Returns whether Breeze `!bang` expansion is enabled in preferences.
 */
export function isBangsEnabled(
  prefsBranch = typeof Services !== "undefined" ? Services.prefs : null
) {
  try {
    if (prefsBranch && typeof prefsBranch.getBoolPref === "function") {
      return Boolean(prefsBranch.getBoolPref(BANGS_ENABLED_PREF, true));
    }
  } catch {
    // Default to enabled when pref branch is unavailable.
  }
  return true;
}

/**
 * Looks up a bang entry by canonical tag or alias (case-insensitive, optional leading `!`).
 */
export function lookupBang(rawTag) {
  if (typeof rawTag !== "string") return null;
  const cleaned = rawTag.trim().replace(/^!/, "").toLowerCase();
  if (!cleaned) return null;
  return BANG_INDEX.get(cleaned) || null;
}

function buildBangUrl(bang, query) {
  if (!query) return bang.homeUrl;
  return bang.template.replace("{query}", () => encodeURIComponent(query));
}

/**
 * Parses a URL bar or Command Bar string for a prefix (`!yt lofi`), suffix (`lofi !yt`),
 * or bare (`!gh`) bang token. Ignores URLs with schemes like `https://example.com/#!/path`.
 */
export function parseBangQuery(rawInput) {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed || SCHEME_URL_RE.test(trimmed)) return null;

  const prefixMatch = PREFIX_BANG_RE.exec(trimmed);
  if (prefixMatch) {
    const token = prefixMatch[1];
    const bang = lookupBang(token);
    if (bang) {
      const query = (prefixMatch[2] || "").trim();
      return {
        bang,
        tag: bang.tag,
        matchedToken: `!${token}`,
        query,
        url: buildBangUrl(bang, query),
      };
    }
  }

  const suffixMatch = SUFFIX_BANG_RE.exec(trimmed);
  if (suffixMatch) {
    const token = suffixMatch[2];
    const bang = lookupBang(token);
    if (bang) {
      const query = (suffixMatch[1] || "").trim();
      return {
        bang,
        tag: bang.tag,
        matchedToken: `!${token}`,
        query,
        url: buildBangUrl(bang, query),
      };
    }
  }

  return null;
}

/**
 * Searches bangs by prefix/substring match against `tag`, `aliases`, and `name`.
 */
export function searchBangs(rawPrefix, limit = 8) {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 8;
  const q = String(rawPrefix || "").trim().replace(/^!/, "").trim().toLowerCase();
  if (!q) return BREEZE_BANGS.slice(0, cap);

  const scored = [];
  for (let idx = 0; idx < BREEZE_BANGS.length; idx++) {
    const bang = BREEZE_BANGS[idx];
    const tag = bang.tag.toLowerCase();
    const name = bang.name.toLowerCase();
    let score = 0;

    if (tag === q) score = 1000;
    else if (bang.aliases.some((a) => a.toLowerCase() === q)) score = 900;
    else if (tag.startsWith(q)) score = 700;
    else if (bang.aliases.some((a) => a.toLowerCase().startsWith(q))) score = 600;
    else if (name.startsWith(q)) score = 400;
    else if (tag.includes(q)) score = 250;
    else if (bang.aliases.some((a) => a.toLowerCase().includes(q))) score = 200;
    else if (name.includes(q)) score = 100;

    if (score > 0) {
      scored.push({ bang, score, idx });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, cap).map((s) => s.bang);
}

function navigateToBangUrl(win, url) {
  if (typeof win?.openWebLinkIn === "function") {
    win.openWebLinkIn(url, "current");
    return true;
  }
  if (typeof win?.gBrowser?.loadURI === "function" && typeof Services !== "undefined") {
    win.gBrowser.loadURI(Services.io.newURI(url), {
      triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
    });
    return true;
  }
  if (typeof win?.openTrustedLinkIn === "function") {
    win.openTrustedLinkIn(url, "current");
    return true;
  }
  return false;
}

/**
 * Attaches the live inline `!bang` badge and Enter interceptor to a window's `#urlbar`.
 */
export function attachBangsUrlBarController(win) {
  if (!win) return false;
  if (bangUrlBarControllers.has(win)) return true;

  const doc = win.document;
  const inputField = win.gURLBar?.inputField;
  const urlbarContainer =
    doc?.getElementById?.("urlbar-input-container") ||
    doc?.querySelector?.("#urlbar .urlbar-input-container") ||
    inputField?.closest?.(".urlbar-input-container") ||
    inputField?.parentNode ||
    null;
  if (!doc || !inputField || !urlbarContainer) return false;

  try {
    doc.getElementById?.(BANG_BADGE_ID)?.remove?.();
  } catch {
    // ignore
  }

  const ac = new AbortController();
  const badge =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS("http://www.w3.org/1999/xhtml", "span")
      : doc.createElement("span");
  badge.id = BANG_BADGE_ID;
  badge.className = BANG_BADGE_ID;
  badge.hidden = true;
  badge.setAttribute("hidden", "true");

  const inputBox = urlbarContainer.querySelector?.(".urlbar-input-box") || null;
  if (inputBox && typeof urlbarContainer.insertBefore === "function") {
    urlbarContainer.insertBefore(badge, inputBox);
  } else {
    urlbarContainer.appendChild?.(badge);
  }

  const hideBadge = () => {
    badge.hidden = true;
    badge.setAttribute("hidden", "true");
    badge.textContent = "";
  };

  const syncBadge = () => {
    if (!isBangsEnabled()) {
      hideBadge();
      return;
    }
    const res = parseBangQuery(inputField.value);
    if (!res) {
      hideBadge();
      return;
    }
    badge.textContent = `!${res.tag} · ${res.bang.name}`;
    badge.hidden = false;
    badge.removeAttribute?.("hidden");
  };

  inputField.addEventListener("input", syncBadge, { signal: ac.signal });

  inputField.addEventListener(
    "keydown",
    (ev) => {
      if (
        ev?.key !== "Enter" ||
        ev.shiftKey ||
        ev.ctrlKey ||
        ev.altKey ||
        ev.metaKey ||
        ev.isComposing ||
        !isBangsEnabled()
      ) {
        return;
      }
      // Respect explicit arrow-key selection of a non-heuristic autocomplete suggestion
      const selectedRowIdx = win.gURLBar?.view?.selectedRowIndex;
      if (typeof selectedRowIdx === "number" && selectedRowIdx > 0) {
        return;
      }
      const res = parseBangQuery(inputField.value);
      if (!res) return;

      ev.preventDefault?.();
      ev.stopPropagation?.();
      navigateToBangUrl(win, res.url);
      hideBadge();
      try {
        win.gURLBar?.view?.close?.();
      } catch {
        // ignore
      }
      try {
        lazy.closeFloatingUrlBar?.(win);
      } catch {
        // ignore
      }
    },
    { capture: true, signal: ac.signal }
  );

  inputField.addEventListener("blur", hideBadge, { signal: ac.signal });

  const tabTarget = win.gBrowser?.tabContainer || win;
  tabTarget.addEventListener?.("TabSelect", hideBadge, { signal: ac.signal });

  const cleanup = () => {
    if (!bangUrlBarControllers.has(win)) return;
    bangUrlBarControllers.delete(win);
    try {
      ac.abort();
    } catch {
      // ignore
    }
    try {
      badge.remove?.();
    } catch {
      // ignore
    }
    try {
      doc.getElementById?.(BANG_BADGE_ID)?.remove?.();
    } catch {
      // ignore
    }
  };

  win.addEventListener?.("unload", cleanup, { once: true, signal: ac.signal });
  bangUrlBarControllers.set(win, { ac, badge, cleanup });
  return true;
}

/**
 * Detaches the `#urlbar` bang controller and removes the inline badge from the window.
 */
export function detachBangsUrlBarController(win) {
  const state = win ? bangUrlBarControllers.get(win) : null;
  if (!state) return false;
  state.cleanup();
  return true;
}
