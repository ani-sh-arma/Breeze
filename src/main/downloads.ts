import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, DownloadItem, Session, dialog, shell } from 'electron';
import { ActiveDownload, KeepDownload } from '../shared/types';
import { prettyHost } from './address';
import { Store } from './store';

/**
 * Downloads history (Loot.swift) + live download tracking (Fetching.swift).
 */
export class DownloadsStore {
  private kept: KeepDownload[] = [];
  private active = new Map<string, { info: ActiveDownload; item: DownloadItem; lastBytesAt: number }>();
  private attachedSessions = new WeakSet<Session>();

  constructor(
    private readonly store: Store,
    private readonly onChange: () => void,
    private readonly getDownloadsDir: () => string,
    private readonly getDownloadsAsk: () => boolean = () => false
  ) {
    this.kept = store.readJson<KeepDownload[]>('downloads.json', []);
    setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const entry of this.active.values()) {
        if (entry.info.state === 'downloading' && !entry.info.stalled && now - entry.lastBytesAt > 10_000) {
          entry.info.stalled = true;
          changed = true;
        }
      }
      if (changed) this.onChange();
    }, 2000).unref();
  }

  allKept(): KeepDownload[] {
    return this.kept.map((k) => ({ ...k, exists: fs.existsSync(k.path) }));
  }

  allActive(): ActiveDownload[] {
    return Array.from(this.active.values()).map((v) => ({ ...v.info }));
  }

  static sanitizeFilename(rawName: string): string {
    // Strip path segments across both POSIX and Windows separators, NULs, and control chars.
    const stripped = rawName
      .replace(/\0/g, '')
      .replace(/[\x01-\x1f\x7f]/g, '')
      .split(/[/\\]/)
      .pop()
      ?.trim() ?? '';
    const cleaned = stripped.replace(/^\.+/, '').trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') {
      return 'download';
    }
    return cleaned.slice(0, 200);
  }

  private uniqueTargetPath(dir: string, filename: string): string {
    const resolvedDir = path.resolve(dir);
    fs.mkdirSync(resolvedDir, { recursive: true });
    const safeName = DownloadsStore.sanitizeFilename(filename);
    const ext = path.extname(safeName);
    const stem = path.basename(safeName, ext) || 'download';
    let candidate = path.resolve(resolvedDir, safeName);
    if (!candidate.startsWith(`${resolvedDir}${path.sep}`)) {
      candidate = path.resolve(resolvedDir, 'download');
    }
    let n = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.resolve(resolvedDir, `${stem} ${n}${ext}`);
      n++;
    }
    return candidate;
  }

  attachSession(ses: Session, isShy: boolean): void {
    if (this.attachedSessions.has(ses)) return;
    this.attachedSessions.add(ses);

    ses.on('will-download', (_event, item) => {
      const id = crypto.randomUUID();
      const targetDir = this.getDownloadsDir();
      let savePath = this.uniqueTargetPath(targetDir, item.getFilename() || 'download');
      if (this.getDownloadsAsk()) {
        const parentWin = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const dialogOpts = {
          title: 'Save File As',
          defaultPath: savePath,
        };
        const picked = parentWin
          ? dialog.showSaveDialogSync(parentWin, dialogOpts)
          : dialog.showSaveDialogSync(dialogOpts);
        if (!picked) {
          item.cancel();
          return;
        }
        savePath = picked;
      }
      item.setSavePath(savePath);

      const urlChain = item.getURLChain();
      const sourceUrl = urlChain[0] ?? item.getURL();
      const cleanUrl = isShy ? null : DownloadsStore.sanitizeAddress(sourceUrl);

      const info: ActiveDownload = {
        id,
        name: path.basename(savePath),
        state: 'downloading',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        fraction: null,
        stalled: false,
        savePath,
        url: cleanUrl,
      };
      this.active.set(id, { info, item, lastBytesAt: Date.now() });
      this.onChange();

      item.on('updated', (_e, state) => {
        const entry = this.active.get(id);
        if (!entry) return;
        const received = item.getReceivedBytes();
        const total = item.getTotalBytes();
        if (received > entry.info.receivedBytes) {
          entry.lastBytesAt = Date.now();
          entry.info.stalled = false;
        }
        entry.info.receivedBytes = received;
        entry.info.totalBytes = total;
        entry.info.fraction = total > 0 ? received / total : null;
        entry.info.state = state === 'interrupted' ? 'failed' : item.isPaused() ? 'paused' : 'downloading';
        this.onChange();
      });

      item.once('done', (_e, state) => {
        const entry = this.active.get(id);
        if (!entry) return;
        if (state === 'completed') {
          this.active.delete(id);
          this.addKept({
            name: entry.info.name,
            from: prettyHost(sourceUrl),
            path: savePath,
            date: Date.now(),
            address: cleanUrl,
          });
        } else {
          entry.info.state = state === 'cancelled' ? 'cancelled' : 'failed';
          if (state === 'cancelled') this.active.delete(id);
        }
        this.onChange();
      });
    });
  }

  pause(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    entry.item.pause();
    entry.info.state = 'paused';
    this.onChange();
  }

  resume(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    if (entry.item.canResume()) {
      entry.item.resume();
      entry.info.state = 'downloading';
      this.onChange();
    }
  }

  cancel(id: string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    try {
      entry.item.cancel();
    } catch {
      // already interrupted/finished
    }
    this.active.delete(id);
    this.onChange();
  }

  dismiss(id: string): void {
    if (this.active.delete(id)) {
      this.onChange();
    }
  }

  addKept(keep: KeepDownload): void {
    this.kept = [keep, ...this.kept.filter((k) => k.path !== keep.path)].slice(0, 50);
    this.save();
  }

  forgetKept(filePath: string): void {
    this.kept = this.kept.filter((k) => k.path !== filePath);
    this.save();
    this.onChange();
  }

  forgetAll(): void {
    this.kept = [];
    this.save();
    this.onChange();
  }

  forgetAddresses(): void {
    this.kept = this.kept.map((k) => ({ ...k, address: null }));
    this.save();
    this.onChange();
  }

  reveal(filePath: string): void {
    shell.showItemInFolder(filePath);
  }

  open(filePath: string): void {
    void shell.openPath(filePath);
  }

  static sanitizeAddress(rawUrl: string): string | null {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.username = '';
      u.password = '';
      return u.toString();
    } catch {
      return null;
    }
  }

  private save(): void {
    this.store.writeJson('downloads.json', this.kept);
  }
}
