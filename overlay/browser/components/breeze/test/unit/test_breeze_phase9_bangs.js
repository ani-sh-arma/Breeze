/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  BANGS_ENABLED_PREF,
  BREEZE_BANGS,
  attachBangsUrlBarController,
  detachBangsUrlBarController,
  isBangsEnabled,
  lookupBang,
  parseBangQuery,
  searchBangs,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeBangs.sys.mjs");

function createMockElement(tagName) {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();

  const el = {
    tagName: String(tagName || "div").toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    value: "",
    hidden: false,
    parentNode: null,
    get children() {
      return children;
    },
    setAttribute(name, val) {
      attrs.set(String(name), String(val));
      if (name === "id") el.id = String(val);
      if (name === "class") el.className = String(val);
      if (name === "hidden") el.hidden = true;
    },
    getAttribute(name) {
      return attrs.has(String(name)) ? attrs.get(String(name)) : null;
    },
    removeAttribute(name) {
      attrs.delete(String(name));
      if (name === "hidden") el.hidden = false;
    },
    appendChild(child) {
      if (child.parentNode) {
        child.remove();
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (child.parentNode) {
        child.remove();
      }
      child.parentNode = el;
      const idx = children.indexOf(refNode);
      if (idx === -1) {
        children.push(child);
      } else {
        children.splice(idx, 0, child);
      }
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const siblings = el.parentNode.children;
      const idx = siblings.indexOf(el);
      if (idx !== -1) siblings.splice(idx, 1);
      el.parentNode = null;
    },
    querySelector(selector) {
      for (const child of children) {
        if (selector.startsWith(".") && child.className.split(/\s+/).includes(selector.slice(1))) {
          return child;
        }
        if (selector.startsWith("#") && child.id === selector.slice(1)) {
          return child;
        }
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    getElementById(id) {
      if (el.id === id) return el;
      for (const child of children) {
        const found = child.getElementById(id);
        if (found) return found;
      }
      return null;
    },
    addEventListener(type, fn, opts = {}) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      const bucket = listeners.get(type);
      const entry = { fn, once: Boolean(opts?.once) };
      bucket.add(entry);
      if (opts?.signal) {
        opts.signal.addEventListener("abort", () => bucket.delete(entry), { once: true });
      }
    },
    dispatchEvent(ev) {
      const bucket = listeners.get(ev.type);
      if (!bucket) return !ev.defaultPrevented;
      for (const entry of Array.from(bucket)) {
        if (entry.once) bucket.delete(entry);
        entry.fn(ev);
      }
      return !ev.defaultPrevented;
    },
  };

  return el;
}

function createMockEvent(type, extra = {}) {
  const ev = {
    type,
    key: "",
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
    ...extra,
  };
  return ev;
}

function createMockWindow() {
  const root = createMockElement("window");
  const container = createMockElement("hbox");
  container.setAttribute("id", "urlbar-input-container");
  const inputBox = createMockElement("hbox");
  inputBox.setAttribute("class", "urlbar-input-box");
  const inputField = createMockElement("input");
  inputBox.appendChild(inputField);
  container.appendChild(inputBox);
  root.appendChild(container);

  const tabContainer = createMockElement("tabs");
  const openedLinks = [];
  const loadURICalls = [];
  let viewClosedCount = 0;

  const doc = {
    documentElement: root,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    getElementById: (id) => root.getElementById(id),
  };

  const win = {
    document: doc,
    gURLBar: {
      inputField,
      view: {
        close() {
          viewClosedCount++;
        },
      },
    },
    gBrowser: {
      tabContainer,
      loadURI(uri, options) {
        loadURICalls.push({ spec: uri.spec, options });
      },
    },
    openWebLinkIn(url, where) {
      openedLinks.push({ url, where });
    },
    openTrustedLinkIn(url, where) {
      openedLinks.push({ url, where });
    },
    addEventListener: (type, fn, opts) => root.addEventListener(type, fn, opts),
    dispatchEvent: (ev) => root.dispatchEvent(ev),
    _openedLinks: openedLinks,
    _loadURICalls: loadURICalls,
    _getViewClosedCount: () => viewClosedCount,
    _container: container,
    _inputField: inputField,
    _tabContainer: tabContainer,
  };

  return win;
}

add_task(function test_bang_registry_invariants() {
  Assert.equal(BANGS_ENABLED_PREF, "breeze.bangs.enabled");
  Assert.equal(BREEZE_BANGS.length, 50, "Must contain exactly 50 curated bangs");
  Assert.ok(Object.isFrozen(BREEZE_BANGS), "BREEZE_BANGS array must be frozen");

  const seenTokens = new Set();
  for (const bang of BREEZE_BANGS) {
    Assert.ok(Object.isFrozen(bang), `Bang entry !${bang.tag} must be frozen`);
    Assert.ok(Object.isFrozen(bang.aliases), `Bang aliases for !${bang.tag} must be frozen`);
    Assert.ok(typeof bang.tag === "string" && bang.tag.length > 0, "tag must be non-empty");
    Assert.ok(typeof bang.name === "string" && bang.name.length > 0, "name must be non-empty");
    Assert.ok(typeof bang.category === "string" && bang.category.length > 0, "category must be non-empty");
    Assert.ok(
      bang.template.startsWith("https://"),
      `Template for !${bang.tag} must use https://`
    );
    Assert.ok(
      bang.template.includes("{query}"),
      `Template for !${bang.tag} must include {query}`
    );
    Assert.ok(
      bang.homeUrl.startsWith("https://"),
      `homeUrl for !${bang.tag} must use https://`
    );

    const tagKey = bang.tag.toLowerCase();
    Assert.ok(!seenTokens.has(tagKey), `Duplicate tag: ${tagKey}`);
    seenTokens.add(tagKey);

    for (const alias of bang.aliases) {
      const aliasKey = alias.toLowerCase();
      Assert.ok(!seenTokens.has(aliasKey), `Duplicate alias/tag: ${aliasKey}`);
      seenTokens.add(aliasKey);
    }
  }
});

add_task(function test_bang_pref_and_lookup() {
  Assert.equal(isBangsEnabled(null), true, "Defaults to true without prefs branch");
  Assert.equal(
    isBangsEnabled({ getBoolPref: (_k, def) => def }),
    true,
    "Defaults to true when pref unset"
  );
  Assert.equal(
    isBangsEnabled({ getBoolPref: () => false }),
    false,
    "Honors false pref value"
  );

  Assert.equal(lookupBang("yt")?.name, "YouTube");
  Assert.equal(lookupBang("!YT")?.name, "YouTube");
  Assert.equal(lookupBang("!tw")?.tag, "x", "Alias resolves to canonical bang");
  Assert.equal(lookupBang("!chatgpt")?.tag, "gpt");
  Assert.equal(lookupBang("!notabango"), null);
  Assert.equal(lookupBang(""), null);
  Assert.equal(lookupBang(null), null);
});

add_task(function test_parse_bang_query() {
  const prefix = parseBangQuery("!yt lofi beats");
  Assert.equal(prefix?.tag, "yt");
  Assert.equal(prefix?.matchedToken, "!yt");
  Assert.equal(prefix?.query, "lofi beats");
  Assert.equal(prefix?.url, "https://www.youtube.com/results?search_query=lofi%20beats");

  const suffix = parseBangQuery("rust traits !g");
  Assert.equal(suffix?.tag, "g");
  Assert.equal(suffix?.matchedToken, "!g");
  Assert.equal(suffix?.query, "rust traits");
  Assert.equal(suffix?.url, "https://www.google.com/search?q=rust%20traits");

  const alias = parseBangQuery("!tw news");
  Assert.equal(alias?.tag, "x");
  Assert.equal(alias?.matchedToken, "!tw");
  Assert.equal(alias?.url, "https://x.com/search?q=news");

  const upper = parseBangQuery("!GH firefox");
  Assert.equal(upper?.tag, "gh");
  Assert.equal(upper?.query, "firefox");
  Assert.equal(upper?.url, "https://github.com/search?q=firefox");

  const bare = parseBangQuery("!mdn");
  Assert.equal(bare?.tag, "mdn");
  Assert.equal(bare?.query, "");
  Assert.equal(bare?.url, "https://developer.mozilla.org/");

  const encoded = parseBangQuery("!g a&b?c=1 $& spaces");
  Assert.equal(
    encoded?.url,
    "https://www.google.com/search?q=a%26b%3Fc%3D1%20%24%26%20spaces",
    "Special query characters and $& replacement tokens must encode cleanly"
  );

  Assert.equal(
    parseBangQuery("https://example.com/#!/route"),
    null,
    "Must ignore scheme:// URLs with hashbangs"
  );
  Assert.equal(parseBangQuery("http://example.com/ !g"), null, "Must ignore http:// URLs");
  Assert.equal(parseBangQuery("!notabango hello"), null, "Must ignore unknown bang tags");
  Assert.equal(parseBangQuery("just a normal query"), null);
  Assert.equal(parseBangQuery("   "), null);
});

add_task(function test_search_bangs() {
  const gHits = searchBangs("!g");
  Assert.ok(gHits.length >= 2 && gHits.length <= 8);
  Assert.equal(gHits[0].tag, "g", "Exact tag match ranks first for !g");
  Assert.ok(gHits.some((b) => b.tag === "gh"), "!g matches gh");

  const pyHits = searchBangs("py");
  Assert.ok(pyHits.length >= 2);
  Assert.equal(pyHits[0].tag, "py", "Exact tag match ranks first for py");
  Assert.equal(pyHits[1].tag, "pypi", "Tag prefix match ranks second for py");

  Assert.equal(searchBangs("", 5).length, 5, "Empty prefix honors limit");
});

add_task(function test_urlbar_controller_lifecycle_and_enter() {
  const win = createMockWindow();

  try {
    Services.prefs.setBoolPref(BANGS_ENABLED_PREF, true);

    Assert.equal(attachBangsUrlBarController(win), true);
    const badge = win.document.getElementById("breeze-urlbar-bang-badge");
    Assert.ok(badge, "Badge element created inside #urlbar-input-container");
    Assert.equal(badge.hidden, true, "Badge starts hidden");
    Assert.equal(
      win._container.children[0],
      badge,
      "Badge inserted before .urlbar-input-box"
    );

    // Typing a valid bang shows the badge
    win._inputField.value = "!yt jazz";
    win._inputField.dispatchEvent(createMockEvent("input"));
    Assert.equal(badge.hidden, false, "Badge becomes visible on matching bang");
    Assert.ok(
      badge.textContent.includes("YouTube"),
      "Badge displays matched bang name"
    );

    // Modified Enter or composing Enter does NOT intercept
    const shiftEnter = createMockEvent("keydown", { key: "Enter", shiftKey: true });
    win._inputField.dispatchEvent(shiftEnter);
    Assert.equal(shiftEnter.defaultPrevented, false);
    Assert.equal(win._openedLinks.length, 0);

    const composingEnter = createMockEvent("keydown", { key: "Enter", isComposing: true });
    win._inputField.dispatchEvent(composingEnter);
    Assert.equal(composingEnter.defaultPrevented, false);
    Assert.equal(win._openedLinks.length, 0);

    // Highlighted non-heuristic autocomplete suggestion passes Enter through untouched
    win.gURLBar.view.selectedRowIndex = 2;
    const suggestionEnter = createMockEvent("keydown", { key: "Enter" });
    win._inputField.dispatchEvent(suggestionEnter);
    Assert.equal(suggestionEnter.defaultPrevented, false);
    Assert.equal(win._openedLinks.length, 0);
    win.gURLBar.view.selectedRowIndex = 0;

    // Plain Enter intercepts and navigates
    const enter = createMockEvent("keydown", { key: "Enter" });
    win._inputField.dispatchEvent(enter);
    Assert.equal(enter.defaultPrevented, true, "Enter event prevented for bang");
    Assert.equal(enter.propagationStopped, true, "Enter propagation stopped for bang");
    Assert.equal(win._openedLinks.length, 1);
    Assert.equal(
      win._openedLinks[0].url,
      "https://www.youtube.com/results?search_query=jazz"
    );
    Assert.equal(win._openedLinks[0].where, "current");
    Assert.equal(badge.hidden, true, "Badge hides after execution");
    Assert.equal(win._getViewClosedCount(), 1, "URL bar popup view closed");

    // Re-show badge, then TabSelect hides it
    win._inputField.value = "!gh gecko";
    win._inputField.dispatchEvent(createMockEvent("input"));
    Assert.equal(badge.hidden, false);
    win._tabContainer.dispatchEvent(createMockEvent("TabSelect"));
    Assert.equal(badge.hidden, true, "Badge hides on TabSelect");

    // Disabled pref hides badge and ignores Enter
    Services.prefs.setBoolPref(BANGS_ENABLED_PREF, false);
    win._inputField.value = "!yt disabled";
    win._inputField.dispatchEvent(createMockEvent("input"));
    Assert.equal(badge.hidden, true);
    const disabledEnter = createMockEvent("keydown", { key: "Enter" });
    win._inputField.dispatchEvent(disabledEnter);
    Assert.equal(disabledEnter.defaultPrevented, false);
    Assert.equal(win._openedLinks.length, 1);

    // Detach removes badge and aborts listeners
    Assert.equal(detachBangsUrlBarController(win), true);
    Assert.equal(win.document.getElementById("breeze-urlbar-bang-badge"), null);
    Services.prefs.setBoolPref(BANGS_ENABLED_PREF, true);
    win._inputField.value = "!yt after detach";
    const afterDetachEnter = createMockEvent("keydown", { key: "Enter" });
    win._inputField.dispatchEvent(afterDetachEnter);
    Assert.equal(afterDetachEnter.defaultPrevented, false, "Detached controller ignores Enter");
    Assert.equal(detachBangsUrlBarController(win), false, "Second detach is a no-op");

    // Fallback to gBrowser.loadURI with Null Principal when openWebLinkIn/openTrustedLinkIn are absent
    const fallbackWin = createMockWindow();
    delete fallbackWin.openWebLinkIn;
    delete fallbackWin.openTrustedLinkIn;
    Assert.equal(attachBangsUrlBarController(fallbackWin), true);
    fallbackWin._inputField.value = "!w firefox";
    const fbEnter = createMockEvent("keydown", { key: "Enter" });
    fallbackWin._inputField.dispatchEvent(fbEnter);
    Assert.equal(fbEnter.defaultPrevented, true);
    Assert.equal(fallbackWin._loadURICalls.length, 1);
    Assert.equal(
      fallbackWin._loadURICalls[0].spec,
      "https://en.wikipedia.org/w/index.php?search=firefox"
    );
    Assert.ok(
      fallbackWin._loadURICalls[0].options?.triggeringPrincipal?.isNullPrincipal,
      "Fallback loadURI must use a Null Principal"
    );
    fallbackWin.dispatchEvent(createMockEvent("unload"));
    Assert.equal(
      fallbackWin.document.getElementById("breeze-urlbar-bang-badge"),
      null,
      "unload event cleans up badge"
    );
  } finally {
    Services.prefs.clearUserPref(BANGS_ENABLED_PREF);
  }
});
