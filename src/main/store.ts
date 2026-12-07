import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * XDG-compliant persistent storage for Ubuntu / Linux:
 * - Isolated test world when BREEZE_PROBE (or legacy SEARCH_PROBE) is set (never touches real user files).
 * - Atomic writes (write temp file then rename) and corrupt-file quarantine.
 */
export class Store {
  readonly testing: boolean;
  readonly world: string | null;
  readonly folder: string;

  constructor(overrideFolder?: string) {
    const probe = process.env.BREEZE_PROBE || process.env.SEARCH_PROBE;
    this.testing = Boolean(probe || overrideFolder);
    if (probe) {
      const cleaned = probe.toLowerCase().replace(/[^a-z0-9-]/g, '');
      this.world = !cleaned || cleaned === '1' || cleaned === 'test' ? 'test' : cleaned;
    } else {
      this.world = overrideFolder ? 'custom' : null;
    }

    if (overrideFolder) {
      this.folder = overrideFolder;
    } else {
      const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
      const dirName = this.world ? `breeze-browser-${this.world}` : 'breeze-browser';
      this.folder = path.join(xdgData, dirName);
    }
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
  }

  file(name: string): string {
    return path.join(this.folder, name);
  }

  subdir(name: string): string {
    const dir = path.join(this.folder, name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  readJson<T>(fileName: string, fallback: T): T {
    const filePath = this.file(fileName);
    if (!fs.existsSync(filePath)) return fallback;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      this.quarantine(filePath);
      return fallback;
    }
  }

  writeJson(fileName: string, value: unknown): void {
    const filePath = this.file(fileName);
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  removeFile(fileName: string): void {
    const filePath = this.file(fileName);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }

  quarantine(filePath: string): void {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(filePath, `${filePath}.corrupt-${stamp}`);
    } catch {
      // ignore
    }
  }

  /**
   * Chromium partition name for a Space or Private ("shy") tab.
   * Mirrors Search's WKWebsiteDataStore isolation per Space/Profile/Private tab.
   */
  partitionFor(opts: { shy: boolean; spaceId: string; profileId: string; sharesSignIns: boolean; homeSpaceId: string }): string {
    const prefix = this.world ? `probe-${this.world}-` : '';
    if (opts.shy) {
      // Non-persistent partition (no 'persist:' prefix) -> in-memory only, destroyed when tab closes.
      return `${prefix}shy-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    }
    if (opts.sharesSignIns) {
      return `persist:${prefix}profile-${opts.profileId}`;
    }
    if (opts.spaceId === opts.homeSpaceId) {
      return `persist:${prefix}profile-${opts.profileId}`;
    }
    return `persist:${prefix}space-${opts.spaceId}`;
  }
}
