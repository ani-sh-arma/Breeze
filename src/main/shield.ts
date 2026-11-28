import { Session, WebContents } from 'electron';
import { withoutWww } from './address';
import { Store } from './store';

/**
 * Network-level + cosmetic ad & tracker blocker, ported from Search's Shield.swift + YouTubeAds.swift.
 * Uses Chromium's session.webRequest.onBeforeRequest before any request hits the wire.
 */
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
  ];

  static readonly COSMETIC_SLOTS = [
    '.adsbygoogle', 'ins.adsbygoogle', '[id^="google_ads_"]',
    '[id^="div-gpt-ad"]', '[id^="taboola-"]', '#taboola-below-article',
    'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication"]',
    'iframe[src*="amazon-adsystem"]',
    '.ad-slot', '.ad-slot-container', '.top-banner-ad-container',
    '.ad-leaderboard', '.ad-billboard', '.ad-giga', '.ad-mpu', '.ad-mrec',
    '.ad-unit', '.adunit', '.adslot', '.dfp-ad', '.gpt-ad', '.w_ad',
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

  enabled = true;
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
    // Keep YouTube's ad_status beacon allowed on YouTube (matching YouTubeAds.swift anti-wall logic)
    if (pageHost && Shield.YOUTUBE_HOSTS.has(pageHost) && reqHost === 'static.doubleclick.net' && req.pathname.includes('ad_status')) {
      return false;
    }

    // First-party check: only block third-party tracker/ad requests
    if (pageHost && withoutWww(pageHost) === withoutWww(reqHost)) {
      // Except YouTube's own ad log endpoints
      if (Shield.YOUTUBE_HOSTS.has(pageHost) && (req.pathname.startsWith('/api/stats/ads') || req.pathname.startsWith('/pagead/'))) {
        return true;
      }
      return false;
    }

    return Shield.UNWANTED_DOMAINS.some((domain) => Shield.matchesDomain(reqHost, domain));
  }

  attachSession(ses: Session): void {
    if (this.attachedSessions.has(ses)) return;
    this.attachedSessions.add(ses);

    ses.webRequest.onBeforeRequest((details, callback) => {
      // Never block top-level document navigation
      if (details.resourceType === 'mainFrame') {
        callback({ cancel: false });
        return;
      }
      const initiator = details.referrer || details.webContents?.getURL();
      const cancel = this.shouldBlockRequest(details.url, initiator);
      callback({ cancel });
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

  async applyToPage(webContents: WebContents, pageUrl: string): Promise<void> {
    const css = this.cosmeticCssFor(pageUrl);
    if (css) {
      try {
        await webContents.insertCSS(css, { cssOrigin: 'user' });
      } catch {
        // ignore if page navigated away
      }
    }
    try {
      const host = new URL(pageUrl).hostname.toLowerCase();
      if (this.enabled && !this.isPaused(host) && Shield.YOUTUBE_HOSTS.has(host)) {
        await webContents.executeJavaScript(Shield.youtubeScrubberScript()).catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  static youtubeScrubberScript(): string {
    return `(function(){
      if (window.__searchYtScrubber) return;
      window.__searchYtScrubber = true;
      var adKeys = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
      function strip(obj) {
        if (!obj || typeof obj !== 'object') return;
        for (var k of adKeys) { if (k in obj) delete obj[k]; }
        if (obj.playerResponse && typeof obj.playerResponse === 'object') strip(obj.playerResponse);
      }
      if (window.ytInitialPlayerResponse) strip(window.ytInitialPlayerResponse);
      var origJson = Response.prototype.json;
      Response.prototype.json = function() {
        return origJson.apply(this, arguments).then(function(data) {
          strip(data);
          return data;
        });
      };
      setInterval(function() {
        var player = document.querySelector('.html5-video-player');
        var video = document.querySelector('video.html5-main-video');
        if (!player || !video) return;
        if (player.classList.contains('ad-showing')) {
          if (!video.__searchSaved) {
            video.__searchSaved = { muted: video.muted, rate: video.playbackRate };
          }
          video.muted = true;
          video.playbackRate = 16;
          var skip = document.querySelector('.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern');
          if (skip) skip.click();
        } else if (video.__searchSaved) {
          video.muted = video.__searchSaved.muted;
          video.playbackRate = video.__searchSaved.rate;
          delete video.__searchSaved;
        }
      }, 300);
    })();`;
  }
}
