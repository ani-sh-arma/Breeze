import { Session, WebContents } from 'electron';
import { registrableDomain, withoutWww } from './address';
import { Store } from './store';

/**
 * Network-level + cosmetic ad & tracker blocker, matching Search's Shield.swift + YouTubeAds.swift:
 * - Third-party tracker & ad network domain blocking before requests leave Chromium
 * - YouTube ad path blocking + ad_status.js anti-wall allowlist + Google pagead/imasdk on YouTube
 * - Click-ID query parameter stripping (gclid, fbclid, etc.) & Sec-GPC: 1 header
 * - Cosmetic CSS slot hiding + YouTube player JSON/fetch/XHR scrubber + 16x muted ad skipper
 */
export function cleanUserAgent(ua: string, chromeVersion = process.versions.chrome || '134.0.0.0'): string {
  const cleaned = ua
    .replace(/\s+Electron\/[^\s)]+/gi, '')
    .replace(/\s+(?:search-linux|breeze-browser|Breeze|Search)\/[^\s)]+/gi, '');
  if (/Chrome\/[^\s]+/i.test(cleaned)) {
    return cleaned.replace(/\s{2,}/g, ' ').trim();
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
}

export function cleanSecChUa(
  headerVal: string,
  chromeMajor = (process.versions.chrome || '134').split('.')[0],
  chromeFullVersion = process.versions.chrome || `${chromeMajor}.0.0.0`
): string {
  const isFullList = /;\s*v="\d+\.\d+/.test(headerVal);
  const ver = isFullList ? chromeFullVersion : chromeMajor;
  let cleaned = headerVal
    .replace(/"Electron";v="[^"]*"/gi, `"Google Chrome";v="${ver}"`)
    .replace(/"(?:search-linux|breeze-browser|Breeze|Search)";v="[^"]*"/gi, `"Google Chrome";v="${ver}"`);
  if (!/"Google Chrome"/i.test(cleaned)) {
    cleaned = cleaned.trim()
      ? `${cleaned.replace(/,\s*$/, '')}, "Google Chrome";v="${ver}"`
      : `"Chromium";v="${ver}", "Not:A-Brand";v="24", "Google Chrome";v="${ver}"`;
  }
  return cleaned;
}

export class Shield {
  static readonly UNWANTED_DOMAINS = [
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
    'googletagservices.com', 'google-analytics.com', 'googletagmanager.com',
    'adservice.google.com', 'amazon-adsystem.com', 'adnxs.com', 'adsrvr.org',
    'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com',
    'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com',
    'smartadserver.com', 'sharethrough.com', 'indexww.com', 'bidswitch.net',
    '33across.com', 'teads.tv', 'moatads.com', 'adroll.com',
    'scorecardresearch.com', 'quantserve.com', 'chartbeat.com',
    'hotjar.com', 'mouseflow.com', 'fullstory.com', 'clarity.ms',
    'mixpanel.com', 'amplitude.com', 'segment.com', 'segment.io',
    'branch.io', 'appsflyer.com', 'adjust.com', 'analytics.tiktok.com',
    'connect.facebook.net', 'ads-twitter.com', 'analytics.twitter.com',
    'intergient.com', 'btloader.com', 'ad-delivery.net', 'mentorsticks.com',
    'dns-finder.com', 'confiant-integrations.net', 'cloudflareinsights.com',
    '2mdn.net', 'adcolony.com', 'adform.net', 'adsafeprotected.com',
    'adsymptotic.com', 'advertising.com', 'agkn.com', 'bidr.io',
    'bluekai.com', 'bounceexchange.com', 'brightroll.com', 'chartboost.com',
    'comscore.com', 'connexity.net', 'contextweb.com', 'crwdcntrl.net',
    'demdex.net', 'dotomi.com', 'doubleverify.com', 'dynamicyield.com',
    'everesttech.net', 'exelator.com', 'exponential.com', 'eyeota.net',
    'fastclick.net', 'flashtalking.com', 'gumgum.com', 'innovid.com',
    'integralads.com', 'kargo.com', 'krxd.net', 'liadm.com', 'lijit.com',
    'liveintent.com', 'liveramp.com', 'lotame.com', 'mathtag.com',
    'media.net', 'mediaplex.com', 'mgid.com', 'ml314.com', 'omtrdc.net',
    'onetrust.com', 'cookielaw.org', 'optimizely.com', 'pendo.io',
    'permutive.com', 'px.ads.linkedin.com', 'ads.linkedin.com', 'snap.licdn.com',
    'sc-static.net', 'bat.bing.com', 'quantcount.com', 'revcontent.com',
    'rfihub.com', 'rlcdn.com', 'serving-sys.com', 'skimresources.com',
    'sonobi.com', 'spotx.tv', 'spotxchange.com', 'springserve.com',
    'stackadapt.com', 'steelhousemedia.com', 'stickyadstv.com', 'tapad.com',
    'tidaltv.com', 'turn.com', 'undertone.com', 'vdo.ai', 'videoamp.com',
    'yieldmo.com', 'zedo.com', 'zemanta.com', 'sentry.io', 'bugsnag.com',
    'datadoghq-browser-agent.com', 'newrelic.com', 'bam.nr-data.net',
    'mc.yandex.ru', 'popads.net', 'popcash.net', 'propellerads.com',
    'exoclick.com', 'trafficjunky.net', 'juicyads.com', 'hilltopads.net',
    'adsterra.com', 'a-ads.com', 'coinzilla.com', 'carbonads.net', 'buysellads.com',
  ];

  static readonly POPUNDER_DOMAINS = [
    'popads.net', 'popcash.net', 'propellerads.com', 'exoclick.com',
    'trafficjunky.net', 'juicyads.com', 'hilltopads.net', 'adsterra.com',
    'doubleclick.net', 'googleadservices.com',
  ];

  static readonly COSMETIC_SLOTS = [
    '.adsbygoogle', 'ins.adsbygoogle', '[id^="google_ads_"]',
    '[id^="div-gpt-ad"]', '[id^="taboola-"]', '#taboola-below-article',
    'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication"]',
    'iframe[src*="amazon-adsystem"]', 'iframe[src*="adnxs.com"]',
    '.ad-slot', '.ad-slot-container', '.top-banner-ad-container',
    '.ad-leaderboard', '.ad-billboard', '.ad-giga', '.ad-mpu', '.ad-mrec',
    '.ad-unit', '.adunit', '.adslot', '.dfp-ad', '.gpt-ad', '.w_ad',
    '.ad-container', '.ad-wrapper', '.advertisement', '.sponsored-content',
    '[aria-label="Advertisement"]', '[data-ad-slot]', '[data-google-query-id]',
    'ytd-ad-slot-renderer', 'ytd-banner-promo-renderer',
    'ytd-promoted-sparkles-web-renderer', 'ytd-display-ad-renderer',
    'ytd-promoted-video-renderer', 'ytd-companion-slot-renderer',
    'ytd-action-companion-ad-renderer', '#player-ads', '#masthead-ad',
    '[data-testid="placementTracking"]',
  ];

  static readonly SITE_SLOTS: Array<{ hosts: string[]; css: string }> = [
    { hosts: ['as.com', 'elpais.com'], css: '.ad' },
    { hosts: ['theguardian.com'], css: '.top-fronts-banner-ad-container' },
    { hosts: ['independent.co.uk', 'the-independent.com'], css: '#billboard-wrapper' },
    { hosts: ['cnn.com'], css: '.ad-slot-header__wrapper' },
    { hosts: ['albumoftheyear.org'], css: '.headerAd, .homePageAdSquare' },
    {
      hosts: ['reddit.com'],
      css: 'shreddit-ad-post, shreddit-comments-page-ad, shreddit-sidebar-ad, shreddit-dynamic-ad-link, comment-tree-ad, .promotedlink',
    },
  ];

  static readonly YOUTUBE_HOSTS = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
  ]);

  static readonly YOUTUBE_AD_PATHS = [
    '/api/stats/ads',
    '/pagead/',
    '/ptracking',
    '/get_midroll_info',
    '/youtubei/v1/player/ad_break',
    '/pcs/activeview',
  ];

  static readonly CLICK_TRACKING_PARAMS = new Set([
    'gclid', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'yclid',
    'mc_cid', 'mc_eid', 'igshid', '_hsenc', '_hsmi', 'msclkid', 'twclid',
    'ttclid', 'wickedid', 'oly_enc_id', 'oly_anon_id', '__s', 'vero_conv',
    'vero_id', 'mkt_tok',
  ]);

  enabled = true;
  stripClickIds = true;
  sendGpc = true;
  keepsSignIns = true;
  private paused = new Set<string>();
  private attachedSessions = new WeakSet<Session>();

  constructor(private readonly store: Store) {
    const saved = store.readJson<string[]>('shield-paused.json', []);
    this.paused = new Set(saved.map((h) => withoutWww(h)));
  }

  get pausedHosts(): string[] {
    return Array.from(this.paused).sort();
  }

  isPaused(host: string | null): boolean {
    if (!host) return false;
    return this.paused.has(withoutWww(host));
  }

  setPaused(host: string, off: boolean): void {
    const clean = withoutWww(host);
    if (off) this.paused.add(clean);
    else this.paused.delete(clean);
    this.store.writeJson('shield-paused.json', this.pausedHosts);
  }

  static matchesDomain(hostname: string, domain: string): boolean {
    const h = hostname.toLowerCase();
    return h === domain || h.endsWith(`.${domain}`);
  }

  static stripClickTrackingParams(rawUrl: string): string | null {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      let changed = false;
      for (const k of Array.from(u.searchParams.keys())) {
        if (Shield.CLICK_TRACKING_PARAMS.has(k.toLowerCase())) {
          u.searchParams.delete(k);
          changed = true;
        }
      }
      return changed ? u.toString() : null;
    } catch {
      return null;
    }
  }

  static stripTrackingParamsForCopy(rawUrl: string): { url: string; cleaned: boolean } {
    try {
      const u = new URL(rawUrl);
      let removed = false;
      for (const k of Array.from(u.searchParams.keys())) {
        const lower = k.toLowerCase();
        if (
          Shield.CLICK_TRACKING_PARAMS.has(lower) ||
          lower.startsWith('utm_') ||
          lower.startsWith('mc_') ||
          lower.startsWith('_hs') ||
          lower === 'ref' ||
          lower === 'si'
        ) {
          u.searchParams.delete(k);
          removed = true;
        }
      }
      return { url: u.toString(), cleaned: removed };
    } catch {
      return { url: rawUrl, cleaned: false };
    }
  }

  shouldBlockRequest(requestUrl: string, firstPartyUrl: string | undefined): boolean {
    if (!this.enabled) return false;
    let req: URL;
    try {
      req = new URL(requestUrl);
    } catch {
      return false;
    }
    if (req.protocol !== 'http:' && req.protocol !== 'https:') return false;

    let pageHost: string | null = null;
    if (firstPartyUrl) {
      try {
        pageHost = new URL(firstPartyUrl).hostname.toLowerCase();
      } catch {
        pageHost = null;
      }
    }
    if (pageHost && this.isPaused(pageHost)) return false;

    const reqHost = req.hostname.toLowerCase();
    const isYtPage = Boolean(pageHost && Shield.YOUTUBE_HOSTS.has(pageHost));

    // YouTube anti-wall check: static.doubleclick.net/instream/ad_status.js must load on YouTube
    if (isYtPage && reqHost === 'static.doubleclick.net' && req.pathname.startsWith('/instream/ad_status.js')) {
      return false;
    }

    // YouTube ad endpoints & Google video ads SDK on YouTube
    if (isYtPage || Shield.YOUTUBE_HOSTS.has(reqHost)) {
      if (Shield.YOUTUBE_HOSTS.has(reqHost)) {
        if (Shield.YOUTUBE_AD_PATHS.some((p) => req.pathname.startsWith(p))) return true;
        if (req.pathname.startsWith('/api/stats/qoe') && /[?&]adformat=/.test(req.search)) return true;
      }
      if (isYtPage && (Shield.matchesDomain(reqHost, 'google.com') && req.pathname.startsWith('/pagead/'))) {
        return true;
      }
      if (isYtPage && Shield.matchesDomain(reqHost, 'imasdk.googleapis.com')) {
        return true;
      }
    }

    // Allow first-party requests (other than YouTube ad endpoints above)
    if (pageHost && withoutWww(pageHost) === withoutWww(reqHost)) {
      return false;
    }

    if (Shield.UNWANTED_DOMAINS.some((domain) => Shield.matchesDomain(reqHost, domain))) {
      return true;
    }

    // Block cross-origin tracker ping / adserver / pagead URL patterns
    if (/(\/pagead\/|\/adserver\/|\/ads\/ga-audiences|\/pcs\/activeview)/i.test(req.pathname)) {
      return true;
    }

    return false;
  }

  shouldStripThirdPartyCookies(requestUrl: string, firstPartyUrl: string | undefined): boolean {
    if (this.keepsSignIns || !firstPartyUrl) return false;
    try {
      const req = new URL(requestUrl);
      const page = new URL(firstPartyUrl);
      if (req.protocol !== 'http:' && req.protocol !== 'https:') return false;
      if (page.protocol !== 'http:' && page.protocol !== 'https:') return false;
      if (this.isPaused(page.hostname)) return false;
      const reqDom = registrableDomain(req.hostname);
      const pageDom = registrableDomain(page.hostname);
      return Boolean(reqDom && pageDom && reqDom !== pageDom);
    } catch {
      return false;
    }
  }

  attachSession(ses: Session): void {
    if (this.attachedSessions.has(ses)) return;
    this.attachedSessions.add(ses);

    ses.webRequest.onBeforeRequest((details, callback) => {
      if (details.resourceType === 'mainFrame') {
        if (this.enabled) {
          try {
            const host = new URL(details.url).hostname.toLowerCase();
            if (Shield.POPUNDER_DOMAINS.some((d) => Shield.matchesDomain(host, d))) {
              callback({ cancel: true });
              return;
            }
          } catch {
            // ignore
          }
        }
        if (this.stripClickIds && details.method === 'GET') {
          const cleaned = Shield.stripClickTrackingParams(details.url);
          if (cleaned && cleaned !== details.url) {
            callback({ redirectURL: cleaned });
            return;
          }
        }
        callback({ cancel: false });
        return;
      }
      const det = details as Electron.OnBeforeRequestListenerDetails & { initiator?: string };
      const topOrInitiator = details.webContents?.getURL() || det.initiator || details.referrer;
      const cancel = this.shouldBlockRequest(details.url, topOrInitiator);
      callback({ cancel });
    });

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (this.sendGpc) {
        details.requestHeaders['Sec-GPC'] = '1';
      }
      // Strip Electron / app brand hints so OAuth & WebAuthn providers (Google, Microsoft, etc.)
      // recognize Breeze as standard Chromium and do not block sign-in or hide passkeys.
      const chromeVer = process.versions.chrome || '134.0.0.0';
      const chromeMajor = chromeVer.split('.')[0] || '134';
      let hasSecChUa = false;
      let hasSecChUaMobile = false;
      let hasSecChUaPlatform = false;
      for (const k of Object.keys(details.requestHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'user-agent' && typeof details.requestHeaders[k] === 'string') {
          details.requestHeaders[k] = cleanUserAgent(details.requestHeaders[k] as string, chromeVer);
        } else if (
          (lower === 'sec-ch-ua' || lower === 'sec-ch-ua-full-version-list') &&
          typeof details.requestHeaders[k] === 'string'
        ) {
          if (lower === 'sec-ch-ua') hasSecChUa = true;
          details.requestHeaders[k] = cleanSecChUa(details.requestHeaders[k] as string, chromeMajor, chromeVer);
        } else if (lower === 'sec-ch-ua-mobile') {
          hasSecChUaMobile = true;
        } else if (lower === 'sec-ch-ua-platform') {
          hasSecChUaPlatform = true;
        }
      }
      // Electron's setUserAgent() suppresses default low-entropy Client Hints on HTTPS;
      // restore standard Chrome Sec-CH-UA headers so OAuth / BotGuard checks match JS navigator.userAgentData.
      if (details.url.startsWith('https://')) {
        if (!hasSecChUa) {
          details.requestHeaders['Sec-CH-UA'] = `"Chromium";v="${chromeMajor}", "Not:A-Brand";v="24", "Google Chrome";v="${chromeMajor}"`;
        }
        if (!hasSecChUaMobile) {
          details.requestHeaders['Sec-CH-UA-Mobile'] = '?0';
        }
        if (!hasSecChUaPlatform) {
          const plat =
            process.platform === 'darwin' ? '"macOS"' : process.platform === 'win32' ? '"Windows"' : '"Linux"';
          details.requestHeaders['Sec-CH-UA-Platform'] = plat;
        }
      }
      if (!this.keepsSignIns && details.resourceType !== 'mainFrame') {
        const det = details as Electron.OnBeforeSendHeadersListenerDetails & { initiator?: string };
        const pageUrl = details.webContents?.getURL() || det.initiator || details.referrer || details.frame?.url;
        if (this.shouldStripThirdPartyCookies(details.url, pageUrl)) {
          for (const k of Object.keys(details.requestHeaders)) {
            if (k.toLowerCase() === 'cookie') delete details.requestHeaders[k];
          }
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    });

    ses.webRequest.onHeadersReceived((details, callback) => {
      if (!this.keepsSignIns && details.resourceType !== 'mainFrame' && details.responseHeaders) {
        const det = details as Electron.OnHeadersReceivedListenerDetails & { initiator?: string };
        const pageUrl = details.webContents?.getURL() || det.initiator || details.referrer || details.frame?.url;
        if (this.shouldStripThirdPartyCookies(details.url, pageUrl)) {
          for (const k of Object.keys(details.responseHeaders)) {
            if (k.toLowerCase() === 'set-cookie') delete details.responseHeaders[k];
          }
        }
      }
      callback({ responseHeaders: details.responseHeaders });
    });
  }

  cosmeticCssFor(pageUrl: string): string | null {
    if (!this.enabled) return null;
    let host = '';
    try {
      host = withoutWww(new URL(pageUrl).hostname);
    } catch {
      return null;
    }
    if (this.isPaused(host)) return null;

    const selectors = [...Shield.COSMETIC_SLOTS];
    for (const site of Shield.SITE_SLOTS) {
      if (site.hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
        selectors.push(site.css);
      }
    }
    return `${selectors.join(', ')} { display: none !important; }`;
  }

  async applyToPage(webContents: WebContents, pageUrl: string, videoKeys = true): Promise<void> {
    const css = this.cosmeticCssFor(pageUrl);
    if (css) {
      try {
        await webContents.insertCSS(css, { cssOrigin: 'user' });
      } catch {
        // ignore if navigated away
      }
    }
    try {
      const host = new URL(pageUrl).hostname.toLowerCase();
      if (this.enabled && !this.isPaused(host) && Shield.YOUTUBE_HOSTS.has(host)) {
        await webContents.executeJavaScript(Shield.youtubeScrubberScript()).catch(() => {});
        await webContents.executeJavaScript(Shield.youtubeSkipperScript(videoKeys)).catch(() => {});
      } else if (videoKeys && Shield.YOUTUBE_HOSTS.has(host)) {
        await webContents.executeJavaScript(Shield.youtubeSkipperScript(true, false)).catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  /**
   * Direct port of YouTubeAds.swift's page-world scrubber.
   */
  static youtubeScrubberScript(): string {
    return `(function(){
      'use strict';
      if (window.__searchYtPage) return;
      window.__searchYtPage = true;
      var apply = Reflect.apply, owns = Object.prototype.hasOwnProperty,
          define = Object.defineProperty, isArray = Array.isArray;
      var ads = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
      var marks = ['responseContext', 'playabilityStatus', 'streamingData', 'videoDetails'];
      function plain(o) { return o !== null && typeof o === 'object' && !isArray(o); }
      function youtubes(o) {
        for (var i = 0; i < marks.length; i++) if (apply(owns, o, [marks[i]])) return true;
        return false;
      }
      function strip(o) {
        if (!plain(o) || !youtubes(o)) return false;
        var cut = false;
        for (var i = 0; i < ads.length; i++) if (apply(owns, o, [ads[i]])) { delete o[ads[i]]; cut = true; }
        return cut;
      }
      var wall = 'bkaEnforcementMessageViewModel';
      function walled(v) {
        return plain(v) && plain(v.errorScreen) && apply(owns, v.errorScreen, ['enforcementMessageViewModel']);
      }
      function hold(o) {
        var aux = o.auxiliaryUi, shown = plain(aux) && plain(aux.messageRenderers) && aux.messageRenderers;
        if (!shown || !apply(owns, shown, [wall]) || !apply(owns, o, ['playabilityStatus'])) return;
        var status = o.playabilityStatus, details = o.videoDetails, refused = false;
        define(o, 'playabilityStatus', {
          get: function () { return status; },
          set: function (v) { if (walled(v)) refused = true; else status = v; },
          enumerable: true, configurable: true
        });
        define(o, 'videoDetails', {
          get: function () { return details; },
          set: function (v) { if (v !== undefined || !refused) details = v; },
          enumerable: true, configurable: true
        });
      }
      function one(o) {
        if (!plain(o)) return;
        strip(o);
        if (youtubes(o)) hold(o);
        if (apply(owns, o, ['playerResponse']) && plain(o.playerResponse)) {
          strip(o.playerResponse);
          if (youtubes(o.playerResponse)) hold(o.playerResponse);
        }
      }
      function prune(value) {
        try {
          if (isArray(value)) { for (var i = 0; i < value.length && i < 8; i++) one(value[i]); }
          else one(value);
        } catch (e) {}
        return value;
      }
      try {
        var parse = JSON.parse;
        if (typeof parse === 'function') {
          define(JSON, 'parse', {
            value: function(text, reviver) { return prune(apply(parse, JSON, arguments)); },
            writable: true, enumerable: false, configurable: true
          });
        }
      } catch (e) {}
      try {
        var json = typeof Response === 'function' && Response.prototype.json;
        var then = Promise.prototype.then;
        if (typeof json === 'function') {
          define(Response.prototype, 'json', {
            value: function() { return apply(then, apply(json, this, []), [prune]); },
            writable: true, enumerable: true, configurable: true
          });
        }
      } catch (e) {}
      var tested = /^https?:\\/\\/(?:googleads\\.g\\.doubleclick\\.net\\/pagead\\/id|(?:[^\\/]+\\.)?youtube\\.com(?:\\/api\\/stats\\/ads|\\/pagead\\/|\\/ptracking|\\/api\\/stats\\/qoe\\?.*adformat=))/;
      function answered(u) { try { return tested.test(String(new URL(u, location.href))); } catch (e) { return false; } }
      try {
        var origFetch = window.fetch;
        if (typeof origFetch === 'function') {
          window.fetch = function(input) {
            var u = typeof input === 'string' || input instanceof URL ? input : input && input.url;
            if (u && answered(u)) return Promise.resolve(new Response('', { status: 200, statusText: 'OK' }));
            return apply(origFetch, this, arguments);
          };
        }
      } catch (e) {}
      try {
        var X = XMLHttpRequest.prototype, open = X.open, send = X.send, asked = new WeakMap();
        X.open = function(method, u) {
          if (answered(u)) asked.set(this, String(new URL(u, location.href))); else asked.delete(this);
          return apply(open, this, arguments);
        };
        X.send = function() {
          var u = asked.get(this);
          if (!u) return apply(send, this, arguments);
          var request = this;
          define(request, 'readyState', { value: 4 });
          define(request, 'status', { value: 200 });
          define(request, 'statusText', { value: 'OK' });
          define(request, 'responseText', { value: '' });
          define(request, 'response', { value: '' });
          define(request, 'responseURL', { value: u });
          setTimeout(function () {
            request.dispatchEvent(new Event('readystatechange'));
            request.dispatchEvent(new ProgressEvent('load'));
            request.dispatchEvent(new ProgressEvent('loadend'));
          }, 0);
        };
      } catch (e) {}
      try {
        var beacon = navigator.sendBeacon;
        if (typeof beacon === 'function') {
          navigator.sendBeacon = function(u) {
            return answered(u) ? true : apply(beacon, this, arguments);
          };
        }
      } catch (e) {}
      var cutFirst = false;
      ['ytInitialPlayerResponse', 'ytInitialData'].forEach(function (name) {
        try {
          if (apply(owns, window, [name])) { prune(window[name]); return; }
          var held;
          define(window, name, {
            get: function () { return held; },
            set: function (value) {
              if (name === 'ytInitialPlayerResponse') {
                try { if (strip(value)) cutFirst = true; } catch (e) {}
              }
              held = prune(value);
            },
            enumerable: true, configurable: true
          });
        } catch (e) {}
      });
    })();`;
  }

  /**
   * Fallback 16x muted ad skipper & optional J/K/L video keyboard shortcuts.
   */
  static youtubeSkipperScript(enableVideoKeys = true, enableAdSkip = true): string {
    return `(function(enableKeys, enableSkip){
      'use strict';
      if (window.__searchYtSkipper) return;
      window.__searchYtSkipper = true;
      var held = new WeakMap();
      function look(event) {
        if (!enableSkip) return;
        var video = event.target;
        if (!(video instanceof HTMLVideoElement)) return;
        var player = video.closest('.html5-video-player');
        var ad = !!player && player.classList.contains('ad-showing');
        var was = held.get(video);
        try {
          if (ad) {
            if (!was) {
              was = { muted: video.muted, rate: video.playbackRate };
              held.set(video, was);
              video.muted = true;
            }
            if (video.playbackRate !== 16) video.playbackRate = 16;
            var skip = document.querySelector('.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern');
            if (skip) skip.click();
          } else if (was) {
            held.delete(video);
            video.playbackRate = was.rate;
            video.muted = was.muted;
          }
        } catch (e) {}
      }
      if (enableSkip) {
        ['playing', 'timeupdate', 'durationchange', 'emptied'].forEach(function (type) {
          document.addEventListener(type, look, true);
        });
      }
      if (enableKeys) {
        document.addEventListener('keydown', function (e) {
          if (e.ctrlKey || e.altKey || e.metaKey) return;
          var active = document.activeElement;
          if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
          var k = (e.key || '').toLowerCase();
          if (k !== 'j' && k !== 'k' && k !== 'l') return;
          var video = document.querySelector('.html5-video-player video') || document.querySelector('video');
          if (!video) return;
          if (k === 'j') { video.currentTime = Math.max(0, video.currentTime - 10); }
          else if (k === 'l') { video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10); }
          else if (k === 'k') { if (video.paused) video.play().catch(function(){}); else video.pause(); }
        }, false);
      }
    })(${JSON.stringify(enableVideoKeys)}, ${JSON.stringify(enableAdSkip)});`;
  }
}
