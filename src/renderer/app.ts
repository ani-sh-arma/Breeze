import type {
  BookmarkNode,
  BrowserStatePayload,
  InternalPageKind,
  Prefs,
  Suggestion,
  TabSnapshot,
} from '../shared/types';

declare global {
  interface Window {
    searchUI: {
      getState(): Promise<BrowserStatePayload>;
      onState(cb: (state: BrowserStatePayload) => void): () => void;
      onHoverLink(cb: (href: string) => void): () => void;
      onRefusal(cb: () => void): () => void;
      onToast(cb: (msg: string) => void): () => void;
      onTabSwitcher(cb: (open: boolean) => void): () => void;
      onOpenSiteCard(cb: () => void): () => void;
      onOpenUnveil(cb: () => void): () => void;
      action(name: string, payload?: unknown): Promise<unknown>;
      suggest(typed: string): Promise<Suggestion[]>;
      setOverlayActive(active: boolean): Promise<void>;
    };
  }
}

const SPACE_COLORS = ['transparent', '#4285f5', '#33a873', '#f59e33', '#e65466', '#9e66e6'];

let state: BrowserStatePayload | null = null;
let siteCardOpen = false;
let unveilOpen = false;
let downloadsPopoverOpen = false;
let newSpaceOpen = false;
let newSpaceName = '';
let newSpaceColour = 1;
let switcherOpen = false;
let switcherIdx = 0;

let omniboxText = '';
let omniboxKey = ''; // tracks which omnibox session was initialized for focus/select
let renderedStageKey = ''; // `${tabId}:${url}:${settingsQuery...}` — forces stage re-render when tab/page changes
let modalSessionCounter = 0;
let suggestions: Suggestion[] = [];
let pickedSuggestion = -1;
let refusedFlag = false;

let settingsQuery = '';
let revealedSecret: Record<string, string> = {};
let extInput = '';
let extStatus = '';
let discoveredImportSources: Array<{ browser: string; path: string }> = [];

const appEl = document.getElementById('app')!;
const chromeRoot = document.getElementById('chrome-root')!;
const overlayRoot = document.getElementById('overlay-root')!;

function esc(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function prettyHost(rawUrl: string): string {
  if (!rawUrl || rawUrl === 'about:blank') return 'New Tab';
  if (rawUrl.startsWith('search://')) {
    const kind = rawUrl.slice('search://'.length).split('/')[0];
    return kind.charAt(0).toUpperCase() + kind.slice(1);
  }
  try {
    const u = new URL(rawUrl);
    return u.hostname.replace(/^www\./, '') || rawUrl;
  } catch {
    return rawUrl;
  }
}

function activeTab(): TabSnapshot | null {
  if (!state?.activeTabId) return null;
  return state.tabs.find((t) => t.id === state!.activeTabId) ?? null;
}

function hasLiveWebStage(s: BrowserStatePayload): boolean {
  const cur = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  return Boolean(cur && cur.url !== 'about:blank' && !cur.internalPage);
}

function syncOverlayFlag(): void {
  if (!state) return;
  const webVisible = hasLiveWebStage(state);
  const needsOverlay = Boolean(
    (state.omniboxOpen && state.omniboxOverPage) ||
      siteCardOpen ||
      unveilOpen ||
      downloadsPopoverOpen ||
      newSpaceOpen ||
      switcherOpen ||
      state.find.active ||
      state.peek ||
      (webVisible && state.prefs.folded)
  );
  void window.searchUI.setOverlayActive(needsOverlay);
}

function spaceWashCss(s: BrowserStatePayload): string {
  const space = s.spaces.find((x) => x.id === s.currentSpaceId);
  if (!space || !space.colour || space.colour <= 0) return 'transparent';
  const hex = SPACE_COLORS[space.colour] ?? 'transparent';
  if (hex === 'transparent') return 'transparent';
  const alpha = s.effectiveDark ? 0.11 : 0.07;
  return `color-mix(in srgb, ${hex} ${Math.round(alpha * 100)}%, transparent)`;
}

function homeStyleAttr(prefs: Prefs): string {
  if (prefs.homeTheme === 'solid') return `background:${esc(prefs.homeColor)}`;
  if (prefs.homeTheme === 'gradient') {
    return `background:linear-gradient(135deg, ${esc(prefs.homeGradient[0])}, ${esc(prefs.homeGradient[1])})`;
  }
  if (prefs.homeTheme === 'custom' && prefs.homeImagePath) {
    return `background:url('file://${encodeURI(prefs.homeImagePath)}') center/cover no-repeat`;
  }
  return '';
}

function renderAll(): void {
  if (!state) return;
  const s = state;
  const prefs = s.prefs;
  const cur = activeTab();
  const isInternal = Boolean(cur?.internalPage);
  const isBlank = !cur || cur.url === 'about:blank';

  document.documentElement.classList.toggle('dark', s.effectiveDark);
  appEl.className = `app${s.effectiveDark ? ' dark' : ''}${prefs.sidebar && prefs.cardEdge && !s.isFullscreen ? '' : ' no-card'}`;
  appEl.style.setProperty('--space-wash', spaceWashCss(s));

  renderChrome(s, cur, isInternal, isBlank);
  renderOverlays(s, cur);
}

function renderChrome(
  s: BrowserStatePayload,
  cur: TabSnapshot | null,
  isInternal: boolean,
  isBlank: boolean
): void {
  const prefs = s.prefs;
  const showTopStrip = !prefs.sidebar && !prefs.folded;
  const showSidebar = prefs.sidebar && !prefs.folded;
  const showBookmarksBar = prefs.bookmarksBar && (!prefs.bookmarksBarNewTabOnly || isBlank);
  const opaqueStage = isInternal || isBlank;

  const stageKey = `${cur?.id ?? 'none'}:${cur?.url ?? ''}:${cur?.internalPage?.kind ?? ''}:${s.omniboxOpen && s.omniboxOverPage ? 'modal' : 'stage'}`;
  const stageSame = renderedStageKey === stageKey;

  const activeEl = document.activeElement as HTMLElement | null;
  const stageHasFocus = Boolean(
    stageSame &&
      activeEl &&
      (activeEl.id === 'omnibox-input' || activeEl.id === 'settings-search' || activeEl.id === 'ext-store-input') &&
      chromeRoot.contains(activeEl)
  );

  // If chrome layout hasn't been mounted yet, or the active tab/page changed, mount/update stage cleanly
  if (!document.getElementById('stage-slot') || !stageHasFocus) {
    renderedStageKey = stageKey;
    let html = '';
    html += `<div id="strip-slot">${showTopStrip ? renderTopStrip(s, cur) : ''}</div>`;
    html += `<div id="workspace-slot" class="workspace${prefs.sidePosition === 'right' ? ' side-right' : ''}">`;
    html += `<div id="sidebar-slot" style="display:flex">${showSidebar ? renderSidebar(s, cur) : ''}</div>`;
    html += `<div class="main-col"><div class="card-frame-shell${opaqueStage ? ' opaque' : ''}">`;
    html += `<div id="bookmarks-slot">${showBookmarksBar ? renderBookmarksBar(s.bookmarks, prefs.bookmarksBarIconsOnly) : ''}</div>`;
    html += `<div id="stage-slot" class="stage-wrap${opaqueStage ? ' opaque-stage' : ''}">`;
    if (isInternal && cur?.internalPage) {
      html += renderInternalPage(s, cur.internalPage.kind);
    } else if (isBlank) {
      html += renderHomeStage(s);
    }
    html += `</div></div></div></div>`;
    chromeRoot.innerHTML = html;
    bindChromeEvents();
    if (isBlank && !s.omniboxOpen) {
      initOmniboxInput(`blank:${cur?.id ?? 'none'}`, false);
    }
    return;
  }

  // Focused input is inside stage-slot: update strip/sidebar/bookmarks slots without touching stage-slot!
  const stripSlot = document.getElementById('strip-slot');
  const sidebarSlot = document.getElementById('sidebar-slot');
  const bookmarksSlot = document.getElementById('bookmarks-slot');
  const wsSlot = document.getElementById('workspace-slot');
  if (wsSlot) wsSlot.className = `workspace${prefs.sidePosition === 'right' ? ' side-right' : ''}`;
  if (stripSlot) stripSlot.innerHTML = showTopStrip ? renderTopStrip(s, cur) : '';
  if (sidebarSlot) sidebarSlot.innerHTML = showSidebar ? renderSidebar(s, cur) : '';
  if (bookmarksSlot) bookmarksSlot.innerHTML = showBookmarksBar ? renderBookmarksBar(s.bookmarks, prefs.bookmarksBarIconsOnly) : '';
  bindChromeEvents();
  if (activeEl?.id === 'omnibox-input') updateOffersDom();
  if (activeEl?.id === 'settings-search' && cur?.internalPage?.kind === 'settings') {
    const body = document.getElementById('settings-sections');
    if (body) {
      body.innerHTML = renderSettingsSections(s);
      bindChromeEvents();
    }
  }
}

function renderOverlays(s: BrowserStatePayload, cur: TabSnapshot | null): void {
  const activeEl = document.activeElement as HTMLElement | null;
  if (activeEl && overlayRoot.contains(activeEl) && activeEl.id === 'find-input' && s.find.active) {
    const countEl = document.getElementById('find-count');
    if (countEl) {
      countEl.textContent = s.find.totalMatches > 0 ? `${s.find.matchOrdinal} of ${s.find.totalMatches}` : '0';
      return;
    }
  }
  if (activeEl && overlayRoot.contains(activeEl) && activeEl.id === 'omnibox-input' && s.omniboxOpen && s.omniboxOverPage) {
    updateOffersDom();
    return;
  }

  let html = '';
  if (s.omniboxOpen && s.omniboxOverPage) {
    html += renderOmniboxModal(s);
  }
  if (siteCardOpen && cur) {
    html += `<div class="popover-dismiss" id="popover-dismiss" style="position:fixed;inset:0;z-index:49"></div>`;
    html += renderSiteCard(s, cur);
  }
  if (unveilOpen && cur) {
    html += `<div class="popover-dismiss" id="popover-dismiss" style="position:fixed;inset:0;z-index:49"></div>`;
    html += renderUnveilModal(s, cur);
  }
  if (downloadsPopoverOpen) {
    html += `<div class="popover-dismiss" id="popover-dismiss" style="position:fixed;inset:0;z-index:49"></div>`;
    html += renderDownloadsPopover(s);
  }
  if (newSpaceOpen) {
    html += `<div class="popover-dismiss" id="popover-dismiss" style="position:fixed;inset:0;z-index:49"></div>`;
    html += renderNewSpacePopover();
  }
  if (s.find.active) {
    html += renderFindBar(s);
  }
  if (switcherOpen) {
    html += renderSwitcher(s);
  }
  if (s.peek) {
    html += renderPeekHeader(s);
  }
  if (s.hidingMode) {
    html += `<div class="hiding-banner"><span>Click any element to hide it permanently on this site</span><button class="btn" data-action="curtain:stopPicker">Done (Esc)</button></div>`;
  }
  if (s.prefs.folded) {
    html += `<button class="icon-btn unfold-fab" data-action="command:run" data-cmd="view.fold" title="Unfold Sidebar (Ctrl+S)">◧</button>`;
  }

  const split = s.splits.find((sp) => s.activeTabId && sp.tabs.includes(s.activeTabId));
  if (s.prefs.splitView && split && s.prefs.splitControls) {
    html += `<div class="split-bar"><button class="btn" data-action="split:separate">Separate Split</button></div>`;
  }

  overlayRoot.innerHTML = html;
  bindOverlayEvents();

  if (s.omniboxOpen && s.omniboxOverPage) {
    initOmniboxInput(`modal:${modalSessionCounter}`, true);
  }
}

function initOmniboxInput(sessionKey: string, selectAll: boolean): void {
  const input = document.getElementById('omnibox-input') as HTMLInputElement | null;
  if (!input) return;
  if (omniboxKey !== sessionKey) {
    omniboxKey = sessionKey;
    input.focus();
    if (selectAll && input.value) {
      input.setSelectionRange(0, input.value.length);
    } else {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    }
  }
}

function renderOmniboxInner(s: BrowserStatePayload, placeholder: string): string {
  return `<div class="omnibox-box">
    <div class="omnibox-field-wrap${refusedFlag ? ' refused' : ''}" id="omnibox-field-wrap">
      <input id="omnibox-input" class="omnibox-input" type="text" placeholder="${esc(placeholder)}" value="${esc(omniboxText)}" autocomplete="off" spellcheck="false" />
    </div>
    <div id="omnibox-list-slot">${renderOffersHtml()}</div>
  </div>`;
}

function renderOffersHtml(): string {
  if (suggestions.length === 0) return '';
  return `<div class="omnibox-list">${suggestions
    .map(
      (sg, i) => `<div class="offer-row${i === pickedSuggestion ? ' picked' : ''}" data-pick-offer="${i}">
        <div class="offer-main">
          <div class="offer-title">${esc(sg.title)}</div>
          <div class="offer-sub">${esc(sg.kind === 'command' ? 'Command' : sg.url)}</div>
        </div>
        <span class="offer-kind">${esc(sg.shortcut || sg.kind)}</span>
      </div>`
    )
    .join('')}</div>`;
}

function updateOffersDom(): void {
  const slot = document.getElementById('omnibox-list-slot');
  if (!slot) return;
  slot.innerHTML = renderOffersHtml();
  slot.querySelectorAll<HTMLElement>('[data-pick-offer]').forEach((el) => {
    el.onmousedown = (e) => {
      e.preventDefault();
      const sg = suggestions[Number(el.dataset.pickOffer)];
      if (sg) applySuggestion(sg);
    };
  });
}

function renderWinControls(): string {
  return `<div class="win-controls">
    <button class="win-dot close" data-action="window:close" title="Close"></button>
    <button class="win-dot min" data-action="window:minimize" title="Minimize"></button>
    <button class="win-dot max" data-action="window:maximize" title="Maximize"></button>
  </div>`;
}

function renderTabGlyph(tab: TabSnapshot): string {
  if (tab.bench) return `<span class="tab-glyph">⚗</span>`;
  if (tab.shy) return `<span class="tab-glyph">🕶</span>`;
  if (state?.prefs.glyph === 'icons' && tab.favicon) {
    return `<span class="tab-glyph"><img src="${esc(tab.favicon)}" alt="" /></span>`;
  }
  const letter = (tab.pin || tab.name || tab.title || prettyHost(tab.url) || 'S').charAt(0).toUpperCase();
  return `<span class="tab-glyph">${esc(letter)}</span>`;
}

function renderTopStrip(s: BrowserStatePayload, cur: TabSnapshot | null): string {
  return `<div class="top-strip${s.prefs.compactStrip ? ' compact' : ''}" data-drag-header="1">
    ${s.isFullscreen ? '' : renderWinControls()}
    <button class="icon-btn" data-action="tab:back" ${cur?.canGoBack ? '' : 'disabled'} title="Back">←</button>
    <button class="icon-btn" data-action="tab:forward" ${cur?.canGoForward ? '' : 'disabled'} title="Forward">→</button>
    <button class="icon-btn" data-action="tab:reload" title="Reload">↻</button>
    <div class="strip-tabs">
      ${s.tabs
        .map(
          (t) => `<div class="tab-pill${t.id === s.activeTabId ? ' active' : ''}" data-select-tab="${esc(t.id)}" data-context-tab="${esc(t.id)}">
            ${renderTabGlyph(t)}
            <span class="tab-title">${esc(t.name || t.title || prettyHost(t.url))}</span>
            <button class="tab-close" data-close-tab="${esc(t.id)}" title="Close">×</button>
          </div>`
        )
        .join('')}
      <button class="icon-btn" data-action="tab:new" title="New Tab (Ctrl+T)">+</button>
    </div>
    <button class="icon-btn" data-open-omnibox="1" title="Address (Ctrl+L)">⌘</button>
    <button class="icon-btn" data-toggle-sitecard="1" title="Site Info">ⓘ</button>
    <button class="icon-btn" data-toggle-downloads="1" title="Downloads">↓</button>
    <button class="icon-btn" data-open-internal="settings" title="Settings (Ctrl+,)">⚙</button>
  </div>`;
}

function renderSidebar(s: BrowserStatePayload, cur: TabSnapshot | null): string {
  const iconsOnly = s.prefs.iconColumn;
  const pins = s.tabs.filter((t) => Boolean(t.pin));
  const normal = s.tabs.filter((t) => !t.pin);
  const addrLabel = cur
    ? cur.url === 'about:blank'
      ? 'Search or enter address…'
      : prettyHost(cur.url)
    : 'Search or enter address…';
  const secClass = cur?.security === 'https' ? 'safe' : cur?.security === 'http' ? 'unsafe' : 'local';

  return `<aside class="sidebar${iconsOnly ? ' icons-only' : ''}" style="width:${iconsOnly ? 54 : s.prefs.columnWidth}px">
    <div class="side-head" data-drag-header="1">
      ${s.isFullscreen ? '' : renderWinControls()}
      ${
        iconsOnly
          ? ''
          : `<div class="side-helm">
        <button class="icon-btn" data-action="tab:back" ${cur?.canGoBack ? '' : 'disabled'} title="Back">←</button>
        <button class="icon-btn" data-action="tab:forward" ${cur?.canGoForward ? '' : 'disabled'} title="Forward">→</button>
        <button class="icon-btn" data-action="tab:reload" title="Reload">↻</button>
        <button class="icon-btn" data-action="command:run" data-cmd="view.fold" title="Fold Sidebar (Ctrl+S)">◧</button>
      </div>`
      }
    </div>

    ${
      iconsOnly
        ? ''
        : `<button class="side-address-btn" data-open-omnibox="1" title="Edit address (Ctrl+L)">
            <span class="sec-dot ${secClass}" data-toggle-sitecard="1" title="Site Information"></span>
            <span class="addr-text">${esc(addrLabel)}</span>
            ${cur?.audible ? '<span class="tab-badge">♪</span>' : ''}
          </button>`
    }

    ${
      pins.length > 0
        ? `<div class="pins-grid">${pins
            .map(
              (p) => `<div class="pin-tile${p.id === s.activeTabId ? ' active' : ''}" data-select-tab="${esc(p.id)}" data-context-tab="${esc(p.id)}" title="${esc(p.title)}">${renderTabGlyph(p)}</div>`
            )
            .join('')}</div><div class="divider-line"></div>`
        : ''
    }

    ${iconsOnly ? `<button class="icon-btn" data-action="tab:new" title="New Tab">+</button>` : `<button class="new-tab-row" data-action="tab:new"><span>+</span><span>New Tab</span></button>`}

    <div class="tabs-scroll">
      ${normal
        .map(
          (t) => `<div class="tab-row${t.id === s.activeTabId ? ' active' : ''}${t.sleeping ? ' sleeping' : ''}" data-select-tab="${esc(t.id)}" data-context-tab="${esc(t.id)}" title="${esc(t.title)}">
            ${renderTabGlyph(t)}
            ${iconsOnly ? '' : `<span class="tab-title">${esc(t.name || t.title || prettyHost(t.url))}</span>`}
            ${t.audible && !iconsOnly ? `<button class="icon-btn" data-mute-tab="${esc(t.id)}" title="Mute">${t.muted ? '🔇' : '🔊'}</button>` : ''}
            ${iconsOnly ? '' : `<button class="tab-close" data-close-tab="${esc(t.id)}" title="Close">×</button>`}
          </div>`
        )
        .join('')}
    </div>

    <div class="side-foot">
      <div class="spaces-bar">
        ${s.spaces
          .map(
            (sp) => `<button class="space-dot-btn${sp.id === s.currentSpaceId ? ' active' : ''}" data-switch-space="${esc(sp.id)}" title="${esc(sp.name)}" style="color:${sp.colour > 0 ? SPACE_COLORS[sp.colour] : 'inherit'}">${esc(sp.name.charAt(0).toUpperCase())}</button>`
          )
          .join('')}
        <button class="space-dot-btn" id="open-new-space" title="New Space">+</button>
      </div>
      ${
        iconsOnly
          ? ''
          : `<div class="side-helm">
        <button class="icon-btn" data-toggle-downloads="1" title="Downloads (Ctrl+Shift+J)">↓</button>
        <button class="icon-btn" data-open-internal="bookmarks" title="Bookmarks">☆</button>
        <button class="icon-btn" data-open-internal="settings" title="Settings (Ctrl+,)">⚙</button>
      </div>`
      }
    </div>
    <div class="resize-handle" id="sidebar-resize"></div>
  </aside>`;
}

function renderBookmarksBar(nodes: BookmarkNode[], iconsOnly: boolean): string {
  const flat = nodes.slice(0, 18);
  return `<div class="bookmarks-bar">
    ${flat
      .map((b) =>
        b.url
          ? `<button class="bm-chip" data-open-url="${esc(b.url)}" title="${esc(b.url)}">${esc(iconsOnly ? b.title.charAt(0).toUpperCase() : b.title)}</button>`
          : `<button class="bm-chip">📁 ${esc(b.title)}</button>`
      )
      .join('')}
  </div>`;
}

function renderHomeStage(s: BrowserStatePayload): string {
  const sites = s.prefs.homeTiles ? s.bookmarks.filter((b) => b.url).slice(0, 8) : [];
  return `<div class="home-stage" style="${homeStyleAttr(s.prefs)}">
    ${renderOmniboxInner(s, 'Search or enter address…')}
    ${
      sites.length > 0
        ? `<div class="home-tiles">${sites
            .map((b) => `<button class="home-tile" data-open-url="${esc(b.url!)}">${esc(b.title)}</button>`)
            .join('')}</div>`
        : ''
    }
  </div>`;
}

function renderOmniboxModal(s: BrowserStatePayload): string {
  const overCls = s.prefs.fieldHidesPage ? 'opaque' : '';
  const highCls = s.prefs.fieldHigh ? ' high' : '';
  return `<div class="omnibox-backdrop${highCls} ${overCls}" id="omnibox-backdrop">
    ${renderOmniboxInner(s, 'Search or enter address…')}
  </div>`;
}

function renderSiteCard(s: BrowserStatePayload, cur: TabSnapshot): string {
  const host = prettyHost(cur.url);
  const shieldPaused = s.shieldPausedHosts.includes(host);
  return `<div class="popover-card" style="top:86px;left:18px" id="site-card">
    <div style="padding:6px 8px;font-weight:600">${esc(host)}</div>
    <div style="padding:2px 8px 8px;font-size:12px;color:var(--muted)">
      ${cur.security === 'https' ? '● Secure connection (HTTPS)' : cur.security === 'local' ? '● Local / LAN' : '▲ Not encrypted (HTTP)'}
    </div>
    <div class="divider-line"></div>
    <div class="setting-row" style="padding:8px"><span>Block ads & trackers</span><input type="checkbox" data-toggle-shield-host="${esc(host)}" ${!shieldPaused ? 'checked' : ''} /></div>
    <div class="setting-row" style="padding:8px"><span>Keep this site awake</span><input type="checkbox" data-action="tab:keepAwake" ${cur.keepAwake ? 'checked' : ''} /></div>
    <div class="setting-row" style="padding:8px">
      <span>Zoom (${Math.round(cur.zoom * 100)}%)</span>
      <div style="display:flex;gap:4px">
        <button class="btn" data-zoom="-0.1">−</button>
        <button class="btn" data-zoom="0">100%</button>
        <button class="btn" data-zoom="0.1">+</button>
      </div>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px">
      <button class="btn" data-action="reader:toggle">Reading Mode</button>
      <button class="btn" data-action="curtain:startPicker">Hide Elements</button>
      <button class="btn" data-action="page:copyCleanLink">Copy Clean Link</button>
      <button class="btn" data-action="page:exportPdf">Export PDF</button>
      <button class="btn" data-action="page:devtools">DevTools</button>
    </div>
  </div>`;
}

function renderNewSpacePopover(): string {
  return `<div class="popover-card" style="bottom:50px;left:14px;width:280px">
    <div style="font-weight:600;margin-bottom:8px">New Space</div>
    <input id="space-name-input" class="input" style="width:100%;margin-bottom:10px" placeholder="Space name (e.g. Work)" value="${esc(newSpaceName)}" />
    <div style="display:flex;gap:6px;margin-bottom:12px">
      ${[1, 2, 3, 4, 5]
        .map(
          (c) => `<button class="win-dot" data-space-color="${c}" style="width:20px;height:20px;background:${SPACE_COLORS[c]};outline:${newSpaceColour === c ? '2px solid var(--ink)' : 'none'}"></button>`
        )
        .join('')}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button class="btn" id="cancel-new-space">Cancel</button>
      <button class="btn primary" id="create-new-space">Create</button>
    </div>
  </div>`;
}

function renderUnveilModal(s: BrowserStatePayload, cur: TabSnapshot): string {
  const host = prettyHost(cur.url);
  const list = s.curtainByHost[host] ?? [];
  return `<div class="popover-card" style="top:90px;left:50%;transform:translateX(-50%);width:420px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <strong>Hidden on ${esc(host)}</strong>
      <button class="btn" id="close-unveil">Close</button>
    </div>
    ${
      list.length === 0
        ? `<div style="color:var(--muted);padding:12px 0">Nothing hidden on this site yet. Press Ctrl+Shift+H to hide elements.</div>`
        : list
            .map(
              (v) => `<div class="setting-row" style="padding:8px 0">
                <div><div style="font-weight:500">${esc(v.label)}</div><div style="font-size:11px;color:var(--muted)">${esc(v.selector)}</div></div>
                <button class="btn" data-unhide-host="${esc(host)}" data-unhide-sel="${esc(v.selector)}">Show</button>
              </div>`
            )
            .join('')
    }
  </div>`;
}

function renderDownloadsPopover(s: BrowserStatePayload): string {
  return `<div class="popover-card" style="bottom:48px;left:14px;width:340px;max-height:380px;overflow-y:auto">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <strong>Downloads</strong>
      <button class="btn" data-open-internal="downloads">All</button>
    </div>
    ${s.activeDownloads
      .map(
        (d) => `<div class="setting-row" style="padding:8px 0">
          <div style="min-width:0;flex:1">
            <div style="font-weight:500;overflow:hidden;text-overflow:ellipsis">${esc(d.name)}</div>
            <div style="font-size:11px;color:var(--muted)">${d.stalled ? 'Stalled' : d.state} ${d.fraction !== null ? `${Math.round(d.fraction * 100)}%` : ''}</div>
          </div>
          <button class="btn" data-dl-cancel="${esc(d.id)}">Cancel</button>
        </div>`
      )
      .join('')}
    ${s.keptDownloads.slice(0, 6)
      .map(
        (k) => `<div class="setting-row" style="padding:8px 0">
          <div style="min-width:0;flex:1">
            <div style="font-weight:500;overflow:hidden;text-overflow:ellipsis">${esc(k.name)}</div>
            <div style="font-size:11px;color:var(--muted)">${esc(k.from)}</div>
          </div>
          <button class="btn" data-dl-reveal="${esc(k.path)}">Files</button>
        </div>`
      )
      .join('')}
    ${s.activeDownloads.length === 0 && s.keptDownloads.length === 0 ? `<div style="color:var(--muted);padding:10px 0">No downloads yet.</div>` : ''}
  </div>`;
}

function renderFindBar(s: BrowserStatePayload): string {
  return `<div class="find-bar">
    <input id="find-input" class="input" style="width:190px;height:26px" placeholder="Find on page…" value="${esc(s.find.query)}" />
    <span id="find-count" style="font-size:12px;color:var(--muted)">${s.find.totalMatches > 0 ? `${s.find.matchOrdinal} of ${s.find.totalMatches}` : '0'}</span>
    <button class="icon-btn" data-find-step="0">↑</button>
    <button class="icon-btn" data-find-step="1">↓</button>
    <button class="icon-btn" data-action="find:close">×</button>
  </div>`;
}

function renderSwitcher(s: BrowserStatePayload): string {
  return `<div class="switcher-backdrop" id="switcher-backdrop">
    <div class="switcher-card">
      ${s.tabs
        .map(
          (t, i) => `<div class="switcher-tile${i === switcherIdx ? ' picked' : ''}" data-pick-switch="${esc(t.id)}">
            ${t.thumbnailDataUrl ? `<img class="switcher-thumb" src="${t.thumbnailDataUrl}" alt="" />` : `<div class="switcher-thumb"></div>`}
            <div style="font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.title)}</div>
          </div>`
        )
        .join('')}
    </div>
  </div>`;
}

function renderPeekHeader(s: BrowserStatePayload): string {
  if (!s.peek) return '';
  return `<div class="peek-backdrop" id="peek-backdrop">
    <div class="peek-header">
      <span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.peek.title)}</span>
      <div style="display:flex;gap:8px">
        <button class="btn" data-action="peek:promote">Open in Tab</button>
        <button class="btn" data-action="peek:close">Close (Esc)</button>
      </div>
    </div>
  </div>`;
}

function renderSettingsSections(s: BrowserStatePayload): string {
  const p = s.prefs;
  const matches = (txt: string) => !settingsQuery || txt.toLowerCase().includes(settingsQuery.toLowerCase());
  return `<div class="card-section">
    <div class="card-section-title">Appearance & Tabs</div>
    ${matches('appearance look dark light system') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Appearance</div><div class="setting-desc">Frame and pages follow your choice</div></div><select class="input" data-pref="look"><option value="system" ${p.look === 'system' ? 'selected' : ''}>System</option><option value="light" ${p.look === 'light' ? 'selected' : ''}>Light</option><option value="dark" ${p.look === 'dark' ? 'selected' : ''}>Dark</option></select></div>` : ''}
    ${matches('sidebar tabs column top strip') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Show tabs in sidebar</div><div class="setting-desc">Ctrl+Shift+S switches between sidebar and top strip</div></div><input type="checkbox" data-pref-bool="sidebar" ${p.sidebar ? 'checked' : ''} /></div>` : ''}
    ${matches('sidebar position left right') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Sidebar side</div></div><select class="input" data-pref="sidePosition"><option value="left" ${p.sidePosition === 'left' ? 'selected' : ''}>Left</option><option value="right" ${p.sidePosition === 'right' ? 'selected' : ''}>Right</option></select></div>` : ''}
    ${matches('icons only narrow column') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Icons-only sidebar</div></div><input type="checkbox" data-pref-bool="iconColumn" ${p.iconColumn ? 'checked' : ''} /></div>` : ''}
    ${matches('bookmarks bar') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Show bookmarks bar</div></div><input type="checkbox" data-pref-bool="bookmarksBar" ${p.bookmarksBar ? 'checked' : ''} /></div>` : ''}
    ${matches('spaces') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Spaces</div><div class="setting-desc">Separate tab sets with their own Chromium cookie partitions</div></div><input type="checkbox" data-pref-bool="usesSpaces" ${p.usesSpaces ? 'checked' : ''} /></div>` : ''}
    ${matches('split view') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Split View</div><div class="setting-desc">Ctrl+Alt+N splits the current page</div></div><input type="checkbox" data-pref-bool="splitView" ${p.splitView ? 'checked' : ''} /></div>` : ''}
  </div>

  <div class="card-section">
    <div class="card-section-title">Search & Privacy</div>
    ${matches('search engine google duckduckgo kagi brave') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Search engine</div></div><select class="input" data-pref="engine">${['google', 'duckduckgo', 'bing', 'ecosia', 'startpage', 'kagi', 'brave', 'qwant', 'custom'].map((e) => `<option value="${e}" ${p.engine === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>` : ''}
    ${matches('shield ad blocker trackers') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Block ads and trackers (Shield)</div><div class="setting-desc">Enforced in Chromium networking before requests leave</div></div><input type="checkbox" data-pref-bool="shieldEnabled" ${p.shieldEnabled ? 'checked' : ''} /></div>` : ''}
    ${matches('https first') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Try HTTPS first</div></div><input type="checkbox" data-pref-bool="httpsFirst" ${p.httpsFirst ? 'checked' : ''} /></div>` : ''}
    ${matches('darken pages dusk') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Darken light pages in dark mode (Dusk)</div></div><input type="checkbox" data-pref-bool="duskEnabled" ${p.duskEnabled ? 'checked' : ''} /></div>` : ''}
    ${matches('videos wait click autoplay') ? `<div class="setting-row"><div class="setting-meta"><div class="setting-title">Videos wait for a click</div></div><input type="checkbox" data-pref-bool="videosWaitForClick" ${p.videosWaitForClick ? 'checked' : ''} /></div>` : ''}
  </div>

  <div class="card-section">
    <div class="card-section-title">Chrome Extensions (Chromium Native)</div>
    <div class="setting-row">
      <div class="setting-meta"><div class="setting-title">Install from Chrome Web Store</div><div class="setting-desc">Paste a Chrome Web Store URL or 32-char extension ID</div></div>
      <div style="display:flex;gap:8px">
        <input id="ext-store-input" class="input" style="width:240px" placeholder="https://chromewebstore.google.com/detail/..." value="${esc(extInput)}" />
        <button class="btn primary" id="ext-store-add">Add</button>
        <button class="btn" data-action="ext:installUnpacked">Load Unpacked…</button>
      </div>
    </div>
    ${extStatus ? `<div style="padding:8px 16px;font-size:12px;color:var(--muted)">${esc(extStatus)}</div>` : ''}
    ${s.extensions
      .map(
        (e) => `<div class="setting-row">
          <div class="setting-meta"><div class="setting-title">${esc(e.name)} <span style="color:var(--muted);font-weight:400">v${esc(e.version)}</span></div><div class="setting-desc">${esc(e.id)}</div></div>
          <div style="display:flex;gap:8px;align-items:center">
            <input type="checkbox" data-ext-toggle="${esc(e.id)}" ${e.enabled ? 'checked' : ''} />
            <button class="btn" data-ext-remove="${esc(e.id)}">Remove</button>
          </div>
        </div>`
      )
      .join('')}
  </div>

  <div class="card-section">
    <div class="card-section-title">Themes (New Tab Backdrop)</div>
    <div class="setting-row">
      <div class="setting-meta"><div class="setting-title">Background</div></div>
      <div style="display:flex;gap:8px">
        <select class="input" data-pref="homeTheme">
          <option value="off" ${p.homeTheme === 'off' ? 'selected' : ''}>Off</option>
          <option value="solid" ${p.homeTheme === 'solid' ? 'selected' : ''}>Solid colour</option>
          <option value="gradient" ${p.homeTheme === 'gradient' ? 'selected' : ''}>Gradient</option>
          <option value="custom" ${p.homeTheme === 'custom' ? 'selected' : ''}>Image</option>
        </select>
        <button class="btn" data-action="theme:chooseImage">Choose Image…</button>
      </div>
    </div>
  </div>

  <div class="card-section">
    <div class="card-section-title">About Search for Linux</div>
    <div class="setting-row">
      <div class="setting-meta">
        <div class="setting-title">${esc(s.platformInfo.distro)} · Chromium ${esc(s.platformInfo.chromiumVersion)}</div>
        <div class="setting-desc">Electron ${esc(s.platformInfo.electronVersion)} · Keyring encryption: ${s.platformInfo.safeStorageAvailable ? 'Active (libsecret/GNOME Keyring)' : 'Fallback (keyring locked/headless)'}</div>
      </div>
      <button class="btn" data-open-internal="import">Bring Things Over…</button>
    </div>
  </div>`;
}

function renderInternalPage(s: BrowserStatePayload, kind: InternalPageKind): string {
  if (kind === 'settings') {
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header">
        <h1>Settings</h1>
        <input id="settings-search" class="input" placeholder="Filter settings…" value="${esc(settingsQuery)}" />
      </div>
      <div id="settings-sections">${renderSettingsSections(s)}</div>
    </div></div>`;
  }

  if (kind === 'history') {
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header"><h1>History</h1><button class="btn" data-action="history:clear">Clear History</button></div>
      <div class="card-section">
        ${s.history.length === 0 ? `<div style="padding:20px;color:var(--muted)">No history yet.</div>` : s.history
          .map(
            (v) => `<div class="setting-row">
              <div class="setting-meta" style="min-width:0;flex:1;cursor:pointer" data-open-url="${esc(v.url)}"><div class="setting-title">${esc(v.title)}</div><div class="setting-desc">${esc(v.url)}</div></div>
              <button class="btn" data-history-remove="${esc(v.url)}">Remove</button>
            </div>`
          )
          .join('')}
      </div>
    </div></div>`;
  }

  if (kind === 'bookmarks') {
    const flat = s.bookmarks.filter((b) => b.url);
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header"><h1>Bookmarks</h1><button class="btn" data-open-internal="import">Import…</button></div>
      <div class="card-section">
        ${flat.length === 0 ? `<div style="padding:20px;color:var(--muted)">No bookmarks yet. Press Ctrl+Shift+B on any page.</div>` : flat
          .map(
            (b) => `<div class="setting-row">
              <div class="setting-meta" style="cursor:pointer" data-open-url="${esc(b.url!)}"><div class="setting-title">${esc(b.title)}</div><div class="setting-desc">${esc(b.url!)}</div></div>
              <button class="btn" data-bm-remove="${esc(b.id)}">Delete</button>
            </div>`
          )
          .join('')}
      </div>
    </div></div>`;
  }

  if (kind === 'downloads') {
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header"><h1>Downloads</h1><button class="btn" data-action="download:clear">Clear List</button></div>
      <div class="card-section">
        ${s.keptDownloads.length === 0 ? `<div style="padding:20px;color:var(--muted)">No kept downloads yet.</div>` : s.keptDownloads
          .map(
            (k) => `<div class="setting-row">
              <div class="setting-meta"><div class="setting-title">${esc(k.name)}</div><div class="setting-desc">${esc(k.path)}</div></div>
              <div style="display:flex;gap:8px">
                <button class="btn" data-dl-reveal="${esc(k.path)}">Show in Files</button>
                <button class="btn" data-dl-open="${esc(k.path)}">Open</button>
              </div>
            </div>`
          )
          .join('')}
      </div>
    </div></div>`;
  }

  if (kind === 'passwords') {
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header"><h1>Passwords</h1><button class="btn" data-action="vault:importCsv">Import CSV…</button></div>
      <div class="card-section">
        ${s.vaultLogins.length === 0 ? `<div style="padding:20px;color:var(--muted)">No saved passwords yet.</div>` : s.vaultLogins
          .map(
            (l) => `<div class="setting-row">
              <div class="setting-meta"><div class="setting-title">${esc(l.host)}</div><div class="setting-desc">${esc(l.user || '(no username)')}${revealedSecret[l.id] ? ` · ${esc(revealedSecret[l.id])}` : ''}</div></div>
              <div style="display:flex;gap:8px">
                <button class="btn" data-vault-reveal="${esc(l.id)}" data-host="${esc(l.host)}" data-user="${esc(l.user)}">${revealedSecret[l.id] ? 'Hide' : 'Show'}</button>
                <button class="btn" data-vault-remove-host="${esc(l.host)}" data-vault-remove-user="${esc(l.user)}">Delete</button>
              </div>
            </div>`
          )
          .join('')}
      </div>
    </div></div>`;
  }

  if (kind === 'import') {
    return `<div class="internal-page"><div class="internal-inner">
      <div class="internal-header"><h1>Bring Things Over</h1><button class="btn" id="discover-browsers">Scan Linux Browsers</button></div>
      <div class="card-section">
        <div class="card-section-title">Detected Chromium Browsers on Ubuntu</div>
        ${discoveredImportSources.length === 0 ? `<div style="padding:16px;color:var(--muted)">Click Scan Linux Browsers or import a Bookmarks HTML/JSON file directly.</div>` : discoveredImportSources
          .map(
            (src) => `<div class="setting-row">
              <div class="setting-meta"><div class="setting-title">${esc(src.browser)}</div><div class="setting-desc">${esc(src.path)}</div></div>
              <button class="btn primary" data-import-path="${esc(src.path)}">Import Bookmarks</button>
            </div>`
          )
          .join('')}
        <div class="setting-row">
          <div class="setting-meta"><div class="setting-title">Import Bookmarks File (HTML or Chrome JSON)</div></div>
          <button class="btn" data-action="import:bookmarksFile">Choose File…</button>
        </div>
      </div>
    </div></div>`;
  }

  return `<div class="internal-page"><div class="internal-inner">
    <div class="internal-header"><h1>${esc(prettyHost(`search://${kind}`))}</h1></div>
    <div class="card-section"><div style="padding:20px">Search for Linux (Ubuntu 26.04 LTS · Chromium ${esc(s.platformInfo.chromiumVersion)}).</div></div>
  </div></div>`;
}

function bindCommonEvents(scope: HTMLElement): void {
  scope.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const act = el.dataset.action!;
      const cmd = el.dataset.cmd;
      void window.searchUI.action(act, cmd ? { id: cmd } : {});
    };
  });

  scope.querySelectorAll<HTMLElement>('[data-open-url]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('tab:openUrl', { url: el.dataset.openUrl, foreground: true });
  });

  scope.querySelectorAll<HTMLElement>('[data-open-internal]').forEach((el) => {
    el.onclick = () => {
      downloadsPopoverOpen = false;
      siteCardOpen = false;
      syncOverlayFlag();
      void window.searchUI.action('tab:openUrl', { url: `search://${el.dataset.openInternal}`, foreground: true });
    };
  });

  const omniInput = scope.querySelector<HTMLInputElement>('#omnibox-input');
  if (omniInput) {
    omniInput.oninput = async () => {
      omniboxText = omniInput.value;
      refusedFlag = false;
      document.getElementById('omnibox-field-wrap')?.classList.remove('refused');
      suggestions = await window.searchUI.suggest(omniboxText);
      pickedSuggestion = -1;
      updateOffersDom();
    };
    omniInput.onkeydown = (e) => {
      if (e.key === 'Escape') {
        if (state?.omniboxOpen) void window.searchUI.action('omnibox:close');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (suggestions.length > 0) {
          pickedSuggestion = (pickedSuggestion + 1) % suggestions.length;
          updateOffersDom();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (suggestions.length > 0) {
          pickedSuggestion = (pickedSuggestion - 1 + suggestions.length) % suggestions.length;
          updateOffersDom();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = pickedSuggestion >= 0 ? suggestions[pickedSuggestion] : null;
        if (picked) applySuggestion(picked);
        else void window.searchUI.action('omnibox:submit', { text: omniInput.value });
      }
    };
    updateOffersDom();
  }
}

function bindChromeEvents(): void {
  bindCommonEvents(chromeRoot);

  chromeRoot.querySelectorAll<HTMLElement>('[data-select-tab]').forEach((el) => {
    el.onclick = () => {
      omniboxText = '';
      suggestions = [];
      omniboxKey = '';
      void window.searchUI.action('tab:select', { id: el.dataset.selectTab });
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-context-tab]').forEach((el) => {
    el.oncontextmenu = (e) => {
      e.preventDefault();
      void window.searchUI.action('tab:contextMenu', { id: el.dataset.contextTab });
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-close-tab]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      void window.searchUI.action('tab:close', { id: el.dataset.closeTab });
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-mute-tab]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      void window.searchUI.action('tab:mute', { id: el.dataset.muteTab });
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-switch-space]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('space:switch', { id: el.dataset.switchSpace });
  });

  const newSpaceBtn = chromeRoot.querySelector<HTMLElement>('#open-new-space');
  if (newSpaceBtn) {
    newSpaceBtn.onclick = () => {
      newSpaceOpen = true;
      newSpaceName = '';
      syncOverlayFlag();
      if (state) renderOverlays(state, activeTab());
    };
  }

  chromeRoot.querySelectorAll<HTMLElement>('[data-open-omnibox]').forEach((el) => {
    el.onclick = () => {
      const cur = activeTab();
      omniboxText = cur && cur.url !== 'about:blank' ? cur.url : '';
      omniboxKey = '';
      pickedSuggestion = -1;
      void window.searchUI.action('omnibox:open', { overPage: Boolean(cur && cur.url !== 'about:blank') });
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-toggle-sitecard]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      siteCardOpen = !siteCardOpen;
      syncOverlayFlag();
      if (state) renderOverlays(state, activeTab());
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-toggle-downloads]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      downloadsPopoverOpen = !downloadsPopoverOpen;
      syncOverlayFlag();
      if (state) renderOverlays(state, activeTab());
    };
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-drag-header]').forEach((el) => {
    el.ondblclick = (e) => {
      if ((e.target as HTMLElement).closest('button, .tab-pill')) return;
      void window.searchUI.action('window:maximize');
    };
  });

  chromeRoot.querySelectorAll<HTMLSelectElement>('[data-pref]').forEach((el) => {
    el.onchange = () => void window.searchUI.action('prefs:update', { [el.dataset.pref!]: el.value });
  });

  chromeRoot.querySelectorAll<HTMLInputElement>('[data-pref-bool]').forEach((el) => {
    el.onchange = () => void window.searchUI.action('prefs:update', { [el.dataset.prefBool!]: el.checked });
  });

  const extBtn = chromeRoot.querySelector<HTMLElement>('#ext-store-add');
  const extField = chromeRoot.querySelector<HTMLInputElement>('#ext-store-input');
  if (extField) extField.oninput = () => { extInput = extField.value; };
  if (extBtn) {
    extBtn.onclick = async () => {
      extStatus = 'Installing extension from Chrome Web Store…';
      if (state) renderAll();
      try {
        await window.searchUI.action('ext:installStore', { input: extInput });
        extInput = '';
        extStatus = 'Extension installed.';
      } catch (err) {
        extStatus = String(err);
      }
      if (state) renderAll();
    };
  }

  chromeRoot.querySelectorAll<HTMLInputElement>('[data-ext-toggle]').forEach((el) => {
    el.onchange = () => void window.searchUI.action('ext:toggle', { id: el.dataset.extToggle, enabled: el.checked });
  });
  chromeRoot.querySelectorAll<HTMLElement>('[data-ext-remove]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('ext:remove', { id: el.dataset.extRemove });
  });

  const settingsSearch = chromeRoot.querySelector<HTMLInputElement>('#settings-search');
  if (settingsSearch) {
    settingsSearch.oninput = () => {
      settingsQuery = settingsSearch.value;
      if (state) {
        const body = document.getElementById('settings-sections');
        if (body) {
          body.innerHTML = renderSettingsSections(state);
          bindChromeEvents();
        }
      }
    };
  }

  chromeRoot.querySelectorAll<HTMLElement>('[data-history-remove]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('history:remove', { url: el.dataset.historyRemove });
  });
  chromeRoot.querySelectorAll<HTMLElement>('[data-bm-remove]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('bookmark:remove', { id: el.dataset.bmRemove });
  });
  chromeRoot.querySelectorAll<HTMLElement>('[data-dl-reveal]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('download:reveal', { path: el.dataset.dlReveal });
  });
  chromeRoot.querySelectorAll<HTMLElement>('[data-dl-open]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('download:open', { path: el.dataset.dlOpen });
  });

  chromeRoot.querySelectorAll<HTMLElement>('[data-vault-reveal]').forEach((el) => {
    el.onclick = async () => {
      const id = el.dataset.vaultReveal!;
      if (revealedSecret[id]) delete revealedSecret[id];
      else {
        const sec = (await window.searchUI.action('vault:secret', {
          host: el.dataset.host,
          user: el.dataset.user,
        })) as string | null;
        if (sec) revealedSecret[id] = sec;
      }
      if (state) renderAll();
    };
  });
  chromeRoot.querySelectorAll<HTMLElement>('[data-vault-remove-host]').forEach((el) => {
    el.onclick = () =>
      void window.searchUI.action('vault:remove', {
        host: el.dataset.vaultRemoveHost,
        user: el.dataset.vaultRemoveUser,
      });
  });

  const discoverBtn = chromeRoot.querySelector<HTMLElement>('#discover-browsers');
  if (discoverBtn) {
    discoverBtn.onclick = async () => {
      discoveredImportSources = (await window.searchUI.action('import:discover')) as typeof discoveredImportSources;
      if (state) renderAll();
    };
  }
  chromeRoot.querySelectorAll<HTMLElement>('[data-import-path]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('import:bookmarksFile', { path: el.dataset.importPath });
  });

  const resizeHandle = chromeRoot.querySelector<HTMLElement>('#sidebar-resize');
  if (resizeHandle && state) {
    resizeHandle.onmousedown = (downEvent) => {
      downEvent.preventDefault();
      const startX = downEvent.clientX;
      const startW = state!.prefs.columnWidth;
      const rightSide = state!.prefs.sidePosition === 'right';
      const onMove = (moveEvent: MouseEvent) => {
        const delta = rightSide ? startX - moveEvent.clientX : moveEvent.clientX - startX;
        const nextW = Math.min(420, Math.max(170, startW + delta));
        void window.searchUI.action('prefs:update', { columnWidth: nextW });
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };
  }
}

function bindOverlayEvents(): void {
  bindCommonEvents(overlayRoot);

  const dismiss = overlayRoot.querySelector<HTMLElement>('#popover-dismiss');
  if (dismiss) {
    dismiss.onclick = () => {
      siteCardOpen = false;
      unveilOpen = false;
      downloadsPopoverOpen = false;
      newSpaceOpen = false;
      syncOverlayFlag();
      if (state) renderOverlays(state, activeTab());
    };
  }

  const omniBackdrop = overlayRoot.querySelector<HTMLElement>('#omnibox-backdrop');
  if (omniBackdrop) {
    omniBackdrop.onclick = (e) => {
      if (e.target === omniBackdrop) void window.searchUI.action('omnibox:close');
    };
  }

  overlayRoot.querySelectorAll<HTMLInputElement>('[data-toggle-shield-host]').forEach((el) => {
    el.onchange = () => void window.searchUI.action('shield:toggleHost', { host: el.dataset.toggleShieldHost });
  });
  overlayRoot.querySelectorAll<HTMLElement>('[data-zoom]').forEach((el) => {
    el.onclick = () => {
      const d = Number(el.dataset.zoom);
      void window.searchUI.action('tab:zoom', d === 0 ? { reset: true } : { delta: d });
    };
  });

  const spaceNameInput = overlayRoot.querySelector<HTMLInputElement>('#space-name-input');
  if (spaceNameInput) {
    spaceNameInput.focus();
    spaceNameInput.oninput = () => { newSpaceName = spaceNameInput.value; };
    spaceNameInput.onkeydown = (e) => {
      if (e.key === 'Escape') {
        newSpaceOpen = false;
        syncOverlayFlag();
        if (state) renderOverlays(state, activeTab());
      } else if (e.key === 'Enter' && newSpaceName.trim()) {
        newSpaceOpen = false;
        void window.searchUI.action('space:create', { name: newSpaceName.trim(), colour: newSpaceColour });
      }
    };
  }
  overlayRoot.querySelectorAll<HTMLElement>('[data-space-color]').forEach((el) => {
    el.onclick = () => {
      newSpaceColour = Number(el.dataset.spaceColor);
      if (state) renderOverlays(state, activeTab());
    };
  });
  const cancelSpace = overlayRoot.querySelector<HTMLElement>('#cancel-new-space');
  if (cancelSpace) {
    cancelSpace.onclick = () => {
      newSpaceOpen = false;
      syncOverlayFlag();
      if (state) renderOverlays(state, activeTab());
    };
  }
  const createSpace = overlayRoot.querySelector<HTMLElement>('#create-new-space');
  if (createSpace) {
    createSpace.onclick = () => {
      if (!newSpaceName.trim()) return;
      newSpaceOpen = false;
      syncOverlayFlag();
      void window.searchUI.action('space:create', { name: newSpaceName.trim(), colour: newSpaceColour });
    };
  }

  const findInput = overlayRoot.querySelector<HTMLInputElement>('#find-input');
  if (findInput) {
    findInput.focus();
    findInput.oninput = () => void window.searchUI.action('find:query', { query: findInput.value });
    findInput.onkeydown = (e) => {
      if (e.key === 'Enter') void window.searchUI.action('find:step', { forward: !e.shiftKey });
      if (e.key === 'Escape') void window.searchUI.action('find:close');
    };
  }
  overlayRoot.querySelectorAll<HTMLElement>('[data-find-step]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('find:step', { forward: el.dataset.findStep === '1' });
  });

  overlayRoot.querySelectorAll<HTMLElement>('[data-unhide-host]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('curtain:unhide', { host: el.dataset.unhideHost, selector: el.dataset.unhideSel });
  });
  const closeUnveil = overlayRoot.querySelector<HTMLElement>('#close-unveil');
  if (closeUnveil) {
    closeUnveil.onclick = () => { unveilOpen = false; syncOverlayFlag(); if (state) renderOverlays(state, activeTab()); };
  }

  overlayRoot.querySelectorAll<HTMLElement>('[data-dl-reveal]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('download:reveal', { path: el.dataset.dlReveal });
  });
  overlayRoot.querySelectorAll<HTMLElement>('[data-dl-cancel]').forEach((el) => {
    el.onclick = () => void window.searchUI.action('download:cancel', { id: el.dataset.dlCancel });
  });
  overlayRoot.querySelectorAll<HTMLElement>('[data-pick-switch]').forEach((el) => {
    el.onclick = () => {
      switcherOpen = false;
      syncOverlayFlag();
      void window.searchUI.action('tab:select', { id: el.dataset.pickSwitch });
    };
  });
}

function applySuggestion(sg: Suggestion): void {
  omniboxKey = '';
  if (sg.kind === 'command' && sg.commandId) {
    void window.searchUI.action('command:run', { id: sg.commandId });
  } else if (sg.kind === 'open' && sg.tabId) {
    void window.searchUI.action('omnibox:close');
    void window.searchUI.action('tab:select', { id: sg.tabId });
  } else {
    void window.searchUI.action('tab:openUrl', { url: sg.url, foreground: true, inActiveTab: true });
  }
}

window.addEventListener('keydown', (e) => {
  if (!switcherOpen || !state) return;
  const count = state.tabs.length;
  if (count === 0) return;
  if (e.key === 'Tab' || e.key === 'ArrowRight') {
    e.preventDefault();
    switcherIdx = e.shiftKey ? (switcherIdx - 1 + count) % count : (switcherIdx + 1) % count;
    renderOverlays(state, activeTab());
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    switcherIdx = (switcherIdx - 1 + count) % count;
    renderOverlays(state, activeTab());
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const picked = state.tabs[switcherIdx];
    switcherOpen = false;
    syncOverlayFlag();
    if (picked) void window.searchUI.action('tab:select', { id: picked.id });
  } else if (e.key === 'Escape') {
    e.preventDefault();
    switcherOpen = false;
    syncOverlayFlag();
    renderOverlays(state, activeTab());
  }
});

window.addEventListener('keyup', (e) => {
  if (!switcherOpen || !state) return;
  if (e.key === 'Control') {
    const picked = state.tabs[switcherIdx];
    switcherOpen = false;
    syncOverlayFlag();
    if (picked) void window.searchUI.action('tab:select', { id: picked.id });
    else renderOverlays(state, activeTab());
  }
});

async function init(): Promise<void> {
  state = await window.searchUI.getState();
  window.searchUI.onState((next) => {
    const becameModalOpen = !(state?.omniboxOpen && state?.omniboxOverPage) && (next.omniboxOpen && next.omniboxOverPage);
    state = next;
    if (becameModalOpen) {
      modalSessionCounter++;
      const cur = activeTab();
      omniboxText = cur && cur.url !== 'about:blank' ? cur.url : '';
      omniboxKey = '';
      pickedSuggestion = -1;
      void window.searchUI.suggest(omniboxText).then((sg) => {
        suggestions = sg;
        updateOffersDom();
      });
    } else if (!next.omniboxOpen && activeTab()?.url !== 'about:blank') {
      omniboxText = '';
      suggestions = [];
      omniboxKey = '';
    }
    syncOverlayFlag();
    renderAll();
  });
  window.searchUI.onRefusal(() => {
    refusedFlag = true;
    document.getElementById('omnibox-field-wrap')?.classList.add('refused');
  });
  window.searchUI.onOpenSiteCard(() => {
    siteCardOpen = !siteCardOpen;
    syncOverlayFlag();
    if (state) renderOverlays(state, activeTab());
  });
  window.searchUI.onOpenUnveil(() => {
    unveilOpen = true;
    syncOverlayFlag();
    if (state) renderOverlays(state, activeTab());
  });
  window.searchUI.onTabSwitcher((open) => {
    switcherOpen = open;
    switcherIdx = state && state.tabs.length > 1 ? 1 : 0;
    syncOverlayFlag();
    if (state) renderOverlays(state, activeTab());
  });
  syncOverlayFlag();
  renderAll();
}

void init();
