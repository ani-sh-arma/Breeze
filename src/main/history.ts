import { HistoryVisit } from '../shared/types';
import { withoutWww } from './address';
import { Store } from './store';

/**
 * History store + omnibox ranking (History.swift port).
 */
export class HistoryStore {
  private visits = new Map<string, HistoryVisit>();

  constructor(
    private readonly store: Store,
    private readonly fileName = 'history.json'
  ) {
    const saved = store.readJson<HistoryVisit[]>(fileName, []);
    for (const v of saved) {
      this.visits.set(HistoryStore.identity(v.url), v);
    }
  }

  static identity(rawUrl: string): string {
    try {
      const u = new URL(rawUrl);
      const host = withoutWww(u.hostname);
      const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
      return `${host}${path}${u.search}`.toLowerCase();
    } catch {
      return rawUrl.toLowerCase();
    }
  }

  all(): HistoryVisit[] {
    return Array.from(this.visits.values()).sort((a, b) => b.last - a.last);
  }

  record(rawUrl: string, title: string): void {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      const id = HistoryStore.identity(rawUrl);
      const prev = this.visits.get(id);
      const key = `${withoutWww(u.hostname)}${u.pathname === '/' ? '' : u.pathname}${u.search}`;
      const visit: HistoryVisit = {
        url: rawUrl,
        key,
        title: title.trim() || prev?.title || key,
        count: (prev?.count ?? 0) + 1,
        last: Date.now(),
      };
      this.visits.set(id, visit);
      this.save();
    } catch {
      // ignore invalid URL
    }
  }

  remove(rawUrl: string): void {
    this.visits.delete(HistoryStore.identity(rawUrl));
    this.save();
  }

  clear(): void {
    this.visits.clear();
    this.save();
  }

  search(query: string, limit = 8): HistoryVisit[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.all().slice(0, limit);
    const words = q.split(/\s+/).filter(Boolean);
    const now = Date.now();
    const scored: Array<{ visit: HistoryVisit; score: number }> = [];

    for (const v of this.visits.values()) {
      const hay = `${v.key} ${v.title} ${v.url}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      let score = Math.log1p(v.count) * 10;
      const ageHours = Math.max(0.1, (now - v.last) / 3600000);
      score += 40 / (1 + Math.log1p(ageHours));
      if (v.key.toLowerCase().startsWith(q)) score += 60;
      else if (v.title.toLowerCase().startsWith(q)) score += 35;
      scored.push({ visit: v, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.visit);
  }

  private save(): void {
    // Cap at 5000 entries to keep JSON small & fast
    const list = this.all().slice(0, 5000);
    this.store.writeJson(this.fileName, list);
  }
}
