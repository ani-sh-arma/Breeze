export interface NavEntry {
  url: string;
  title: string;
  scrollY: number;
}

const MAX_NAV_STACK_ENTRIES = 200;

/**
 * Per-tab linear back/forward navigation stack.
 * Works uniformly across web pages, SPA navigations, internal breeze:// pages,
 * about:blank, and sleeping/restored tabs.
 */
export class TabNavigationStack {
  private entries: NavEntry[];
  private index: number;

  constructor(initialEntries: NavEntry[] = [], initialIndex?: number) {
    this.entries = initialEntries.map((e) => ({
      url: e.url,
      title: e.title,
      scrollY: Number.isFinite(e.scrollY) ? e.scrollY : 0,
    }));
    if (this.entries.length === 0) {
      this.index = -1;
    } else if (typeof initialIndex === 'number' && Number.isInteger(initialIndex)) {
      this.index = Math.max(0, Math.min(this.entries.length - 1, initialIndex));
    } else {
      this.index = this.entries.length - 1;
    }
  }

  get length(): number {
    return this.entries.length;
  }

  get activeIndex(): number {
    return this.index;
  }

  allEntries(): NavEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  current(): NavEntry | null {
    if (this.index < 0 || this.index >= this.entries.length) return null;
    return { ...this.entries[this.index] };
  }

  canGoBack(): boolean {
    return this.index > 0;
  }

  canGoForward(): boolean {
    return this.index >= 0 && this.index < this.entries.length - 1;
  }

  push(url: string, title?: string): void {
    const cleanUrl = url || 'about:blank';
    const cur = this.entries[this.index];
    if (cur && cur.url === cleanUrl) {
      if (title) cur.title = title;
      return;
    }
    if (this.index < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.index + 1);
    }
    this.entries.push({
      url: cleanUrl,
      title: title || cleanUrl,
      scrollY: 0,
    });
    if (this.entries.length > MAX_NAV_STACK_ENTRIES) {
      const overflow = this.entries.length - MAX_NAV_STACK_ENTRIES;
      this.entries.splice(0, overflow);
    }
    this.index = this.entries.length - 1;
  }

  replaceCurrent(url: string, title?: string): void {
    const cleanUrl = url || 'about:blank';
    if (this.index < 0 || !this.entries[this.index]) {
      this.push(cleanUrl, title);
      return;
    }
    this.entries[this.index].url = cleanUrl;
    if (title) this.entries[this.index].title = title;
  }

  updateCurrentMeta(patch: { title?: string; scrollY?: number }): void {
    if (this.index < 0 || !this.entries[this.index]) return;
    if (patch.title !== undefined && patch.title) {
      this.entries[this.index].title = patch.title;
    }
    if (patch.scrollY !== undefined && Number.isFinite(patch.scrollY)) {
      this.entries[this.index].scrollY = Math.max(0, patch.scrollY);
    }
  }

  goBack(): NavEntry | null {
    if (!this.canGoBack()) return null;
    this.index -= 1;
    return { ...this.entries[this.index] };
  }

  goForward(): NavEntry | null {
    if (!this.canGoForward()) return null;
    this.index += 1;
    return { ...this.entries[this.index] };
  }

  stepBy(delta: number): NavEntry | null {
    if (delta === 0) return this.current();
    const target = this.index + delta;
    if (target < 0 || target >= this.entries.length) return null;
    this.index = target;
    return { ...this.entries[this.index] };
  }

  goToIndex(idx: number): NavEntry | null {
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.entries.length) return null;
    this.index = idx;
    return { ...this.entries[this.index] };
  }
}
