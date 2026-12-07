import { WebContents } from 'electron';
import { withoutWww } from './address';
import { Store } from './store';

/**
 * Darken light pages when Search is in dark mode (Dusk.swift).
 */
export class Dusk {
  enabled = false;
  paused = false;
  private sites: Record<string, boolean> = {};

  constructor(private readonly store: Store) {
    this.sites = store.readJson<Record<string, boolean>>('dusk-sites.json', {});
  }

  snapshotSites(): Record<string, boolean> {
    return { ...this.sites };
  }

  hostOf(rawUrl: string): string | null {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return withoutWww(u.hostname);
    } catch {
      return null;
    }
  }

  setSite(host: string, dark: boolean | null): void {
    const clean = withoutWww(host);
    if (dark === null) delete this.sites[clean];
    else this.sites[clean] = dark;
    this.store.writeJson('dusk-sites.json', this.sites);
  }

  isWanted(rawUrl: string, frameIsDark: boolean): boolean {
    if (!this.enabled || this.paused || !frameIsDark) return false;
    const host = this.hostOf(rawUrl);
    if (!host) return false;
    if (host in this.sites) return Boolean(this.sites[host]);
    return host !== 'docs.google.com';
  }

  async applyToPage(
    webContents: WebContents,
    rawUrl: string,
    frameIsDark: boolean,
    mode: 'colours' | 'filter' = 'colours'
  ): Promise<boolean> {
    const want = this.isWanted(rawUrl, frameIsDark);
    try {
      await webContents.executeJavaScript(Dusk.script(want, mode));
    } catch {
      // ignore
    }
    return want;
  }

  static script(enable: boolean, mode: 'colours' | 'filter' = 'colours'): string {
    const filterCss =
      mode === 'filter'
        ? 'html{filter:invert(0.92) hue-rotate(180deg) !important;background:#111 !important} img,video,picture,canvas,svg,iframe{filter:invert(1) hue-rotate(180deg) !important}'
        : 'html{filter:invert(0.88) hue-rotate(180deg) contrast(0.92) brightness(0.96) !important;background:#161616 !important} body{background-color:#161616 !important} img,video,picture,canvas,svg,iframe{filter:invert(1) hue-rotate(180deg) !important}';
    return `(function(){
      var id = '__search-dusk-style';
      var existing = document.getElementById(id);
      if (!${enable ? 'true' : 'false'}) {
        if (existing) existing.remove();
        return false;
      }
      function parseOpaqueBg(el) {
        if (!el) return null;
        var bg = getComputedStyle(el).backgroundColor;
        var m = bg && bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
        if (!m) return null;
        var a = m[4] !== undefined ? parseFloat(m[4]) : 1;
        if (a <= 0.15) return null;
        return (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255;
      }
      var lum = parseOpaqueBg(document.body);
      if (lum === null) lum = parseOpaqueBg(document.documentElement);
      var cs = (getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
      var declaredDarkOnly = cs.indexOf('dark') >= 0 && cs.indexOf('light') < 0;
      if ((lum !== null && lum < 0.35) || (lum === null && declaredDarkOnly)) {
        if (existing) existing.remove();
        return false;
      }
      if (!existing) {
        existing = document.createElement('style');
        existing.id = id;
        (document.head || document.documentElement).appendChild(existing);
      }
      existing.textContent = ${JSON.stringify(filterCss)};
      return true;
    })();`;
  }
}
