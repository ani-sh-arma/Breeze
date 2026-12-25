// Breeze Browser — Anti-Zen Efficiency, Privacy & Native-Minimalism Defaults
// Loaded into Firefox's default profile preferences (overlay/browser/app/profile/breeze-prefs.js).
// Every invariant here is statically enforced by scripts/audit-anti-zen.mjs (Layer 0)
// and runtime-verified inside live Gecko by Layer 2 & Layer 5 tests.

// ============================================================================
// 1. ANTI-ZEN MEMORY, CACHE & PROCESS EFFICIENCY (NEVER HOARD RAM)
// ============================================================================

// NEVER disable disk cache (Zen/Betterfox disables disk cache and balloons RAM).
pref("browser.cache.disk.enable", true);
pref("browser.cache.disk.smart_size.enabled", true);

// Cap in-memory object & media caches sensibly so video/social feeds stay lean.
pref("browser.cache.memory.enable", true);
pref("browser.cache.memory.capacity", 65536); // 64 MB max
pref("media.memory_cache_max_size", 65536); // 64 MB max
pref("media.memory_caches_combined_limit_kb", 262144); // 256 MB combined ceiling

// Trim Fission idle process overhead without weakening site isolation.
pref("dom.ipc.processPrelaunch.fission.number", 1); // Stock is 3 idle processes
pref("dom.ipc.processCount.webIsolated", 2); // Stock is 4 per-origin processes
pref("browser.sessionhistory.max_total_viewers", 4); // Bound bfcache pages in RAM

// Native lazy session restore & tab unloading (eliminates long-session RAM creep).
pref("browser.sessionstore.restore_on_demand", true);
pref("browser.sessionstore.restore_pinned_tabs_on_demand", true);
pref("browser.tabs.unloadOnLowMemory", true);
pref("browser.tabs.unloadTabInContextMenu", true);
pref("browser.tabs.min_inactive_duration_before_unload", 600000); // 10 min floor
pref("browser.tabs.fadeOutUnloadedTabs", true);
pref("browser.tabs.fadeOutExplicitlyUnloadedTabs", true);

// ============================================================================
// 2. WEBRENDER & LINUX HARDWARE EFFICIENCY (ZERO GPU-TAXING CHROME)
// ============================================================================

// Keep native Linux hardware video decode (VA-API + DMA-BUF + Vulkan Video) and Linux EME/Widevine DRM.
pref("media.hardware-video-decoding.enabled", true);
pref("media.eme.enabled", true);
pref("media.gmp-widevinecdm.enabled", true);
pref("gfx.webrender.all", false); // Respect safe HW detection; never force software
pref("widget.gtk.rounded-bottom-corners.enabled", false); // Avoid Linux WebRender scroll chop

// Fast, restrained sidebar behavior (no slow continuous animations).
pref("sidebar.animation.enabled", false);
pref("sidebar.animation.expand-on-hover.duration-ms", 80);
// Leave ui.prefersReducedMotion unset so Gecko inherits OS GNOME/KDE reduced-motion settings unless user enables breeze.ui.reduceAnimations.

// ============================================================================
// 3. NATIVE 2026 FIREFOX UX PRIMITIVES (ZERO RE-IMPLEMENTATION BLOAT)
// ============================================================================

// Native Vertical Tabs + Revamped Sidebar + Split View + Manual Tab Groups + Containers
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.position_start", true);
pref("sidebar.visibility", "always-show");
pref("sidebar.main.tools", "bookmarks,history,passwords"); // Strip AI chat & Mozilla Synced Tabs bloat
pref("browser.tabs.splitView.enabled", true);
pref("browser.tabs.groups.enabled", true);
pref("browser.tabs.groups.hoverPreview.enabled", false); // Minimalist; avoids preview repaint cost
pref("privacy.userContext.enabled", true); // Native Containers backing Breeze Spaces
pref("privacy.userContext.ui.enabled", true);
pref("browser.tabs.allowTabDetach", true);
pref("browser.compactmode.show", true);
pref("browser.uidensity", 1); // Compact density
pref("sidebar.verticalTabs.dragToPinPromo.dismissed", true); // Clean Zen-style sidebar without purple promo card
pref("browser.ctrlTab.sortByRecentlyUsed", true); // MRU Ctrl+Tab switcher matching Breeze UX
pref("browser.aboutwelcome.enabled", false); // Skip Firefox onboarding splash
pref("trailhead.firstrun.didSeeAboutWelcome", true);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("browser.startup.homepage_override.mstone", "ignore");
pref("browser.shell.checkDefaultBrowser", false);

// Clean New Tab & URL Bar (zero sponsored tiles, zero default Mozilla shortcuts, zero Firefox Suggest clutter)
pref("browser.toolbars.bookmarks.visibility", "never"); // Keep about:newtab clean; user can toggle via Ctrl+Shift+B
pref("browser.newtabpage.activity-stream.feeds.topsites", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.newtabpage.activity-stream.default.sites", "");
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.showSponsoredCheckboxes", false);
pref("browser.newtabpage.activity-stream.showWeather", false);
pref("browser.newtabpage.activity-stream.discoverystream.promoCard.visible", false);
pref("browser.newtabpage.activity-stream.sections.cards.enabled", false);
pref("browser.newtabpage.activity-stream.sections.personalization.inferred.user.enabled", false);
pref("browser.topsites.contile.enabled", false);
pref("browser.topsites.useRemoteSetting", false);
pref("browser.urlbar.suggest.topsites", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.urlbar.suggest.quicksuggest.nonsponsored", false);
pref("browser.urlbar.quicksuggest.online.enabled", false);
pref("browser.urlbar.groupLabels.enabled", false);
pref("browser.urlbar.suggest.trending", false);
pref("browser.urlbar.suggest.weather", false);
pref("browser.urlbar.suggest.recentsearches", false);
pref("browser.urlbar.suggest.clipboard", false);
pref("browser.urlbar.suggest.addons", false);
pref("browser.urlbar.suggest.mdn", false);
pref("browser.urlbar.suggest.yelp", false);
pref("browser.urlbar.suggest.amp", false);
pref("browser.urlbar.suggest.wikipedia", false);
pref("browser.urlbar.suggest.sports", false);
pref("browser.urlbar.suggest.importantDates", false);

// ============================================================================
// 4. STRIP MOZILLA AI/ML, TELEMETRY, STUDIES, FXA & BACKGROUND BLOAT
// ============================================================================

// Disable local AI/ML runtime, AI chat sidebar/menus/shortcuts, and AI Smart Tab Groups
pref("browser.ml.enable", false);
pref("browser.ml.chat.enabled", false);
pref("browser.ml.chat.sidebar", false);
pref("browser.ml.chat.menu", false);
pref("browser.ml.chat.page", false);
pref("browser.ml.chat.page.footerBadge", false);
pref("browser.ml.chat.page.menuBadge", false);
pref("browser.ml.chat.shortcuts", false);
pref("browser.ml.chat.shortcuts.custom", false);
pref("browser.ml.linkPreview.enabled", false);
pref("browser.tabs.groups.smart.enabled", false);
pref("browser.tabs.groups.smart.userEnabled", false);
pref("browser.tabs.groups.smart.optin", false);

// Disable Telemetry, Studies/Normandy, Nimbus rollouts, Mozilla Accounts & native background updater
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.archive.enabled", false);
pref("toolkit.telemetry.server", "data:,");
pref("toolkit.telemetry.shutdownPingSender.enabled", false);
pref("toolkit.telemetry.firstShutdownPing.enabled", false);
pref("toolkit.telemetry.newProfilePing.enabled", false);
pref("toolkit.telemetry.bhrPing.enabled", false);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("app.normandy.enabled", false);
pref("app.shield.optoutstudies.enabled", false);
pref("nimbus.rollouts.enabled", false);
pref("nimbus.telemetry.targetingContextEnabled", false);
pref("browser.messaging-system.askForFeedback", false);
pref("extensions.pocket.enabled", false);
pref("browser.vpn_promo.enabled", false);
pref("browser.discovery.enabled", false);
pref("browser.newtabpage.activity-stream.telemetry", false);
pref("browser.newtabpage.activity-stream.telemetry.privatePing.enabled", false);
pref("identity.fxaccounts.enabled", false);
pref("app.update.auto", false);

// ============================================================================
// 5. PRIVACY & SECURITY INVARIANTS (NEVER WEAKEN GECKO SANDBOX OR FISSION)
// ============================================================================

pref("fission.autostart", true);
pref("dom.security.https_only_mode", true);
pref("privacy.globalprivacycontrol.enabled", true);
pref("browser.contentblocking.category", "strict");
pref("network.cookie.cookieBehavior", 5); // Total Cookie Protection (dFPI)
pref("privacy.query_stripping.enabled", true);
pref("privacy.query_stripping.enabled.pbmode", true);
pref("privacy.trackingprotection.enabled", true);
pref("privacy.trackingprotection.socialtracking.enabled", true);
pref("security.tls.version.min", 3); // TLS 1.2+ floor
pref("network.prefetch-next", false); // Save bandwidth & RAM
pref("network.dns.disablePrefetch", true);

// ============================================================================
// 6. BREEZE-SPECIFIC PREFS (breeze.* NAMESPACE)
// ============================================================================

pref("breeze.theme.id", "github"); // github | ocean-slate | tokyo-night | nord | rose-pine
pref("breeze.theme.look", "dark"); // dark | light | system
pref("layout.css.prefers-color-scheme.content-override", 0); // 0=dark, 1=light, 2=system (prevents white newtab flash)
pref("breeze.ui.reduceAnimations", false);
pref("breeze.ui.roomyTabs", false);
pref("breeze.shortcuts.overrides", "{}");

// Phase 2: Tab Sleep Engine (ports legacy sleepPace, dimSleepingTabs, tabLife, keepAwakeHosts)
pref("breeze.sleep.pace", "normal"); // never | later | normal | sooner
pref("breeze.sleep.dimSleepingTabs", true);
pref("breeze.sleep.lazyBackgroundTabs", true);
pref("breeze.sleep.tabLifeHours", 0); // 0 = never auto-close; >0 = hours before closing idle tabs
pref("breeze.sleep.keepAwakeHosts", "");

// Phase 2: Container-backed Spaces (ports legacy Spaces & differentiators)
pref("breeze.spaces.enabled", true);
pref("breeze.spaces.differentiator", true);
pref("breeze.spaces.list", ""); // JSON array of Space records; empty initializes default Personal Space

// Phase 3: Shield, Element Curtain & Dusk Smart Darkener
pref("breeze.shield.enabled", true);
pref("breeze.shield.pausedHosts", "");
pref("breeze.curtain.rules", "{}");
pref("breeze.dusk.enabled", false);
pref("breeze.dusk.mode", "colours"); // colours | filter
pref("breeze.dusk.sites", "{}");

// Phase 7: Zen-Grade Daily-Driver Polish (Compact Mode, Essentials, Toasts, Onboarding)
pref("breeze.ui.compactToolbar", false); // True zero-strip floating Compact Zen mode
pref("breeze.ui.sidebarUrlBar", true); // Zen single-toolbar: embed URL bar + nav controls in vertical sidebar
pref("breeze.ui.sidebarWidth", "m"); // s (190px) | m (240px) | l (300px)
pref("breeze.ui.foldToRail", true); // Accel+B collapses expanded sidebar to compact icon rail
pref("breeze.ui.sidebarRail", false); // Mirror state for compact icon rail when SidebarController is absent
pref("breeze.ui.essentialsGrid", true); // Compact icon tile grid for native vertical pinned tabs
pref("breeze.tabs.pinsGoHome", false); // Return pinned tab to its saved home URL on demand
pref("breeze.ui.showToasts", true); // Lightweight non-animated action toast confirmations
pref("breeze.onboarding.completed", false); // Shown once on first run for real desktop profiles
pref("breeze.onboarding.suppressAutoOpen", false); // Explicit opt-out for automated/headless profiles

// Phase 8 & 9: Commercial Readiness, Link Peek, Tab Archive, Bangs & Updates
pref("breeze.ui.linkPeek", true); // Shift+Click opens solid-surface Link Peek preview modal
pref("breeze.ui.altClickSplit", true); // Alt+Click opens link directly in native Split View
pref("breeze.bangs.enabled", true); // Top 50 DuckDuckGo-style !bangs in URL bar & Command Bar
pref("breeze.sleep.archivedTabs", "[]"); // Recoverable archive for tabLifeHours auto-closed tabs (max 50)
pref("breeze.app.version", "0.1.0");
pref("breeze.updates.checkEnabled", true); // Privacy-first 24h GitHub Releases check (skipped in automation/headless)
pref("breeze.updates.lastCheckSec", 0);
pref("breeze.updates.dismissedVersion", "");

pref("breeze.log.level", "Warn");
