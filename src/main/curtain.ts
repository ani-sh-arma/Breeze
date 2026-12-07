import { WebContents } from 'electron';
import { Veil } from '../shared/types';
import { withoutWww } from './address';
import { Store } from './store';

/**
 * Hide Elements (Curtain.swift): per-site CSS rules injected on load and
 * interactive element picker (Ctrl+Shift+H) / unveil list (Ctrl+Shift+U).
 */
export class Curtain {
  private byHost: Record<string, Veil[]> = {};

  constructor(private readonly store: Store) {
    this.byHost = store.readJson<Record<string, Veil[]>>('curtain.json', {});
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

  snapshot(): Record<string, Veil[]> {
    return { ...this.byHost };
  }

  veilsFor(host: string | null): Veil[] {
    if (!host) return [];
    return this.byHost[withoutWww(host)] ?? [];
  }

  static isSafeSelector(sel: string): boolean {
    const trimmed = sel.trim();
    if (!trimmed || trimmed.length > 512) return false;
    if (/[{};\0\r\n]|@import|expression\(/i.test(trimmed)) return false;
    return true;
  }

  hide(host: string, veil: Veil): void {
    if (!Curtain.isSafeSelector(veil.selector)) return;
    const clean = withoutWww(host);
    const list = [...(this.byHost[clean] ?? [])];
    if (list.some((v) => v.selector === veil.selector)) return;
    list.push(veil);
    this.byHost[clean] = list;
    this.save();
  }

  unhide(host: string, selector: string): void {
    const clean = withoutWww(host);
    const list = (this.byHost[clean] ?? []).filter((v) => v.selector !== selector);
    if (list.length === 0) delete this.byHost[clean];
    else this.byHost[clean] = list;
    this.save();
  }

  clearHost(host: string): void {
    const clean = withoutWww(host);
    delete this.byHost[clean];
    this.save();
  }

  private save(): void {
    this.store.writeJson('curtain.json', this.byHost);
  }

  cssFor(pageUrl: string): string | null {
    const host = this.hostOf(pageUrl);
    const list = this.veilsFor(host).filter((v) => Curtain.isSafeSelector(v.selector));
    if (list.length === 0) return null;
    return list.map((v) => `${v.selector} { display: none !important; }`).join('\n');
  }

  async applyToPage(webContents: WebContents, pageUrl: string): Promise<void> {
    const css = this.cssFor(pageUrl);
    if (!css) return;
    try {
      await webContents.insertCSS(css, { cssOrigin: 'user' });
    } catch {
      // ignore
    }
  }

  static startPickerScript(): string {
    return `(function(){
      if (window.__searchCurtainPicker) return;
      var box = document.createElement('div');
      box.id = '__search-curtain-box';
      box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,0.14);border-radius:4px;transition:all 60ms ease-out;display:none;';
      document.documentElement.appendChild(box);
      var current = null;
      function selectorFor(el) {
        if (!el || el.nodeType !== 1) return null;
        if (el.id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(el.id)) return '#' + el.id;
        var parts = [];
        var cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
          var part = cur.tagName.toLowerCase();
          if (cur.id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(cur.id)) {
            parts.unshift('#' + cur.id);
            break;
          }
          var cls = Array.from(cur.classList).filter(c => /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c)).slice(0, 2);
          if (cls.length) part += '.' + cls.join('.');
          else if (cur.parentElement) {
            var sibs = Array.from(cur.parentElement.children).filter(s => s.tagName === cur.tagName);
            if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
          }
          parts.unshift(part);
          cur = cur.parentElement;
        }
        return parts.join(' > ');
      }
      function labelFor(el) {
        var text = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 48);
        return text || el.tagName.toLowerCase();
      }
      function onMove(e) {
        var el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || el === box || el === document.documentElement || el === document.body) {
          box.style.display = 'none';
          current = null;
          return;
        }
        current = el;
        var r = el.getBoundingClientRect();
        box.style.display = 'block';
        box.style.left = r.left + 'px';
        box.style.top = r.top + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
      }
      function cleanup() {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        box.remove();
        delete window.__searchCurtainPicker;
      }
      function onClick(e) {
        e.preventDefault();
        e.stopPropagation();
        if (current) {
          var sel = selectorFor(current);
          var lbl = labelFor(current);
          var r = current.getBoundingClientRect();
          current.style.setProperty('display', 'none', 'important');
          if (sel) {
            document.dispatchEvent(new CustomEvent('__searchCurtainPicked', {
              detail: {
                selector: sel,
                label: lbl,
                note: Math.round(r.width) + '×' + Math.round(r.height)
              }
            }));
          }
        }
        cleanup();
      }
      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          cleanup();
          document.dispatchEvent(new CustomEvent('__searchCurtainCancelled'));
        }
      }
      window.__searchCurtainPicker = { stop: cleanup };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
    })();`;
  }

  static stopPickerScript(): string {
    return `window.__searchCurtainPicker && window.__searchCurtainPicker.stop();`;
  }
}
