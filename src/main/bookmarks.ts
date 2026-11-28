import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BookmarkNode } from '../shared/types';
import { prettyHost } from './address';
import { Store } from './store';

/**
 * Bookmarks tree + Chrome/Chromium/HTML import (Bookmarks.swift + Import.swift).
 */
export class BookmarksStore {
  private roots: BookmarkNode[] = [];

  constructor(
    private readonly store: Store,
    private readonly fileName = 'bookmarks.json'
  ) {
    this.roots = store.readJson<BookmarkNode[]>(fileName, []);
  }

  all(): BookmarkNode[] {
    return this.roots;
  }

  contains(url: string): boolean {
    const walk = (nodes: BookmarkNode[]): boolean =>
      nodes.some((n) => (n.url ? n.url === url : n.children ? walk(n.children) : false));
    return walk(this.roots);
  }

  addSite(title: string, url: string, folderId?: string): BookmarkNode {
    const node: BookmarkNode = {
      id: crypto.randomUUID(),
      title: title.trim() || prettyHost(url),
      url,
    };
    if (folderId) {
      const folder = this.findFolder(this.roots, folderId);
      if (folder) {
        folder.children = folder.children ?? [];
        folder.children.push(node);
        this.save();
        return node;
      }
    }
    this.roots.push(node);
    this.save();
    return node;
  }

  addFolder(title: string, parentId?: string): BookmarkNode {
    const folder: BookmarkNode = {
      id: crypto.randomUUID(),
      title: title.trim() || 'Folder',
      url: null,
      children: [],
    };
    if (parentId) {
      const parent = this.findFolder(this.roots, parentId);
      if (parent) {
        parent.children = parent.children ?? [];
        parent.children.push(folder);
        this.save();
        return folder;
      }
    }
    this.roots.push(folder);
    this.save();
    return folder;
  }

  remove(id: string): void {
    const filter = (nodes: BookmarkNode[]): BookmarkNode[] =>
      nodes
        .filter((n) => n.id !== id)
        .map((n) => (n.children ? { ...n, children: filter(n.children) } : n));
    this.roots = filter(this.roots);
    this.save();
  }

  removeByUrl(url: string): void {
    const filter = (nodes: BookmarkNode[]): BookmarkNode[] =>
      nodes
        .filter((n) => n.url !== url)
        .map((n) => (n.children ? { ...n, children: filter(n.children) } : n));
    this.roots = filter(this.roots);
    this.save();
  }

  flatSites(): BookmarkNode[] {
    const out: BookmarkNode[] = [];
    const walk = (nodes: BookmarkNode[]) => {
      for (const n of nodes) {
        if (n.url) out.push(n);
        else if (n.children) walk(n.children);
      }
    };
    walk(this.roots);
    return out;
  }

  search(query: string, limit = 8): BookmarkNode[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return this.flatSites().slice(0, limit);
    return this.flatSites()
      .filter((b) => {
        const hay = `${b.title} ${b.url ?? ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, limit);
  }

  /**
   * Import Chrome / Chromium / Brave / Edge Bookmarks JSON on Linux.
   */
  importChromiumFile(filePath: string): number {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        roots?: Record<string, ChromeNode>;
      };
      if (!raw.roots) return 0;
      let count = 0;
      const convert = (node: ChromeNode): BookmarkNode | null => {
        if (node.type === 'url' && node.url) {
          if (this.contains(node.url)) return null;
          count++;
          return { id: crypto.randomUUID(), title: node.name || prettyHost(node.url), url: node.url };
        }
        if (node.type === 'folder' && Array.isArray(node.children)) {
          const children = node.children.map(convert).filter((x): x is BookmarkNode => x !== null);
          if (children.length === 0) return null;
          return { id: crypto.randomUUID(), title: node.name || 'Imported', url: null, children };
        }
        return null;
      };
      for (const rootKey of ['bookmark_bar', 'other', 'synced']) {
        const root = raw.roots[rootKey];
        if (!root?.children) continue;
        for (const child of root.children) {
          const converted = convert(child);
          if (converted) this.roots.push(converted);
        }
      }
      if (count > 0) this.save();
      return count;
    } catch {
      return 0;
    }
  }

  importHtml(html: string): number {
    const re = /<A\s+[^>]*HREF="([^"]+)"[^>]*>([^<]*)<\/A>/gi;
    let match: RegExpExecArray | null;
    let count = 0;
    while ((match = re.exec(html)) !== null) {
      const url = match[1];
      const title = match[2];
      if (!url || this.contains(url)) continue;
      this.roots.push({ id: crypto.randomUUID(), title: title.trim() || prettyHost(url), url });
      count++;
    }
    if (count > 0) this.save();
    return count;
  }

  static discoverLinuxChromiumBookmarks(): Array<{ browser: string; path: string }> {
    const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    const candidates = [
      { browser: 'Google Chrome', path: path.join(config, 'google-chrome', 'Default', 'Bookmarks') },
      { browser: 'Chromium', path: path.join(config, 'chromium', 'Default', 'Bookmarks') },
      { browser: 'Chromium (Snap)', path: path.join(os.homedir(), 'snap', 'chromium', 'common', 'chromium', 'Default', 'Bookmarks') },
      { browser: 'Brave', path: path.join(config, 'BraveSoftware', 'Brave-Browser', 'Default', 'Bookmarks') },
      { browser: 'Microsoft Edge', path: path.join(config, 'microsoft-edge', 'Default', 'Bookmarks') },
    ];
    return candidates.filter((c) => fs.existsSync(c.path));
  }

  private findFolder(nodes: BookmarkNode[], id: string): BookmarkNode | null {
    for (const n of nodes) {
      if (n.id === id && n.url === null) return n;
      if (n.children) {
        const found = this.findFolder(n.children, id);
        if (found) return found;
      }
    }
    return null;
  }

  private save(): void {
    this.store.writeJson(this.fileName, this.roots);
  }
}

interface ChromeNode {
  type?: string;
  name?: string;
  url?: string;
  children?: ChromeNode[];
}
