import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Session } from 'electron';
import { InstalledExtension } from '../shared/types';
import { Store } from './store';

const execFileAsync = promisify(execFile);

/**
 * Chrome extensions on Linux Chromium (Extensions.swift + Crx.swift port).
 * Uses Chromium's native extension engine (session.extensions / session.loadExtension)
 * and verifies CRX3 downloads from Chrome Web Store by SHA-256 public key -> 32-char [a-p] ID.
 */
export class ExtensionsManager {
  static readonly CHROME_VERSION = '136.0.0.0';
  private installed: InstalledExtension[] = [];
  private loadedBySession = new WeakMap<Session, Map<string, string>>(); // extId -> chromium runtime id

  constructor(private readonly store: Store) {
    this.installed = store.readJson<InstalledExtension[]>('extensions.json', []);
  }

  list(): InstalledExtension[] {
    return this.installed;
  }

  static extractId(input: string): string | null {
    const match = input.toLowerCase().match(/(?<![a-z])([a-p]{32})(?![a-z])/);
    return match ? match[1] : null;
  }

  static storeIdFromUrl(rawUrl: string): string | null {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'https:' || u.username || u.password) return null;
      const host = u.hostname.toLowerCase();
      if (host === 'chromewebstore.google.com') {
        const m = u.pathname.match(/^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/.*)?$/);
        return m ? m[1] : null;
      }
      if (host === 'chrome.google.com') {
        const m = u.pathname.match(/^\/webstore\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/.*)?$/);
        return m ? m[1] : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  static lettersIdFromPublicKey(pubKeyDer: Buffer): string {
    const hash = crypto.createHash('sha256').update(pubKeyDer).digest();
    let out = '';
    for (let i = 0; i < 16; i++) {
      const byte = hash[i];
      out += String.fromCharCode(97 + ((byte >> 4) & 0xf));
      out += String.fromCharCode(97 + (byte & 0xf));
    }
    return out;
  }

  static unpackedIdForFolder(folderPath: string): string {
    const real = fs.realpathSync(folderPath);
    const hash = crypto.createHash('sha256').update(real, 'utf8').digest();
    let out = '';
    for (let i = 0; i < 16; i++) {
      const byte = hash[i];
      out += String.fromCharCode(97 + ((byte >> 4) & 0xf));
      out += String.fromCharCode(97 + (byte & 0xf));
    }
    return out;
  }

  /**
   * Parse CRX3 magic + header length and extract ZIP payload.
   * Layout: "Cr24" (4) + version=3 (uint32 LE) + header_len (uint32 LE) + header (protobuf) + zip bytes.
   */
  static extractZipFromCrx3(buf: Buffer): { zip: Buffer; publicKeys: Buffer[] } {
    if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'Cr24') {
      throw new Error("What came back isn't a Chrome extension (not Cr24)");
    }
    const version = buf.readUInt32LE(4);
    if (version !== 3) {
      throw new Error(`Unsupported CRX version ${version} (expected CRX3)`);
    }
    const headerLen = buf.readUInt32LE(8);
    if (12 + headerLen >= buf.length) {
      throw new Error('Malformed CRX3 header');
    }
    const header = buf.subarray(12, 12 + headerLen);
    const zip = buf.subarray(12 + headerLen);
    const publicKeys = ExtensionsManager.parseCrx3PublicKeys(header);
    return { zip, publicKeys };
  }

  private static parseCrx3PublicKeys(header: Buffer): Buffer[] {
    const keys: Buffer[] = [];
    let offset = 0;
    const readVarint = (): number => {
      let val = 0;
      let shift = 0;
      while (offset < header.length) {
        const b = header[offset++];
        val += (b & 0x7f) * 2 ** shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      return val;
    };
    while (offset < header.length) {
      const tag = readVarint();
      const field = tag >> 3;
      const wire = tag & 0x7;
      if (wire === 2) {
        const len = readVarint();
        const slice = header.subarray(offset, offset + len);
        offset += len;
        // Field 2 = sha256_with_rsa (AsymmetricKeyProof), field 3 = sha256_with_ecdsa
        if (field === 2 || field === 3) {
          // Inside AsymmetricKeyProof: field 1 = public_key (bytes)
          let inner = 0;
          while (inner < slice.length) {
            let t = 0;
            let s = 0;
            while (inner < slice.length) {
              const b = slice[inner++];
              t += (b & 0x7f) * 2 ** s;
              if ((b & 0x80) === 0) break;
              s += 7;
            }
            const f = t >> 3;
            const w = t & 0x7;
            if (w === 2) {
              let l = 0;
              let ls = 0;
              while (inner < slice.length) {
                const b = slice[inner++];
                l += (b & 0x7f) * 2 ** ls;
                if ((b & 0x80) === 0) break;
                ls += 7;
              }
              const val = slice.subarray(inner, inner + l);
              inner += l;
              if (f === 1) keys.push(val);
            } else {
              break;
            }
          }
        }
      } else if (wire === 0) {
        readVarint();
      } else {
        break;
      }
    }
    return keys;
  }

  async installFromStore(idOrUrl: string): Promise<InstalledExtension> {
    const id = ExtensionsManager.storeIdFromUrl(idOrUrl) ?? ExtensionsManager.extractId(idOrUrl);
    if (!id) throw new Error("That isn't a Chrome Web Store link or extension id");

    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const nacl = process.arch === 'arm64' ? 'arm' : 'x86-64';
    const url =
      `https://clients2.google.com/service/update2/crx?response=redirect&os=linux&arch=${arch}&nacl_arch=${nacl}` +
      `&prodversion=${ExtensionsManager.CHROME_VERSION}&acceptformat=crx3&x=${encodeURIComponent(`id=${id}&installsource=ondemand&uc`)}`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`The Chrome Web Store answered ${res.status}`);
    const crxBytes = Buffer.from(await res.arrayBuffer());
    if (crxBytes.length === 0) throw new Error('The Chrome Web Store returned an empty package');

    const { zip, publicKeys } = ExtensionsManager.extractZipFromCrx3(crxBytes);
    if (publicKeys.length > 0 && !publicKeys.some((k) => ExtensionsManager.lettersIdFromPublicKey(k) === id)) {
      throw new Error("The extension's signature doesn't match the requested ID");
    }

    const extRoot = this.store.subdir('extensions');
    const targetDir = path.join(extRoot, id);
    const stagingDir = path.join(extRoot, `.staging-${id}-${Date.now()}`);
    const zipPath = path.join(extRoot, `.tmp-${id}-${Date.now()}.zip`);
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(zipPath, zip);

    try {
      await execFileAsync('python3', [
        '-c',
        'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        zipPath,
        stagingDir,
      ]);
    } finally {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    }

    const manifestPath = path.join(stagingDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw new Error('The extension package has no manifest.json');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    if (manifest.theme) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw new Error(
        "Chrome themes aren't supported in Search. Colour a space from its menu, or choose a new tab's picture in Settings > Themes"
      );
    }

    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(stagingDir, targetDir);

    const ext: InstalledExtension = {
      id,
      name: String(manifest.name ?? id),
      version: String(manifest.version ?? '0.0.0'),
      enabled: true,
      fromStore: true,
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [],
      pinned: false,
      source: null,
      path: targetDir,
      iconDataUrl: this.readManifestIcon(targetDir, manifest),
    };
    this.upsert(ext);
    return ext;
  }

  installUnpacked(folderPath: string): InstalledExtension {
    const resolved = fs.realpathSync(folderPath);
    const manifestPath = path.join(resolved, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('Selected folder does not contain manifest.json');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    if (manifest.theme) {
      throw new Error("Chrome themes aren't supported in Search");
    }
    const id = ExtensionsManager.unpackedIdForFolder(resolved);
    const ext: InstalledExtension = {
      id,
      name: String(manifest.name ?? path.basename(resolved)),
      version: String(manifest.version ?? '0.0.0'),
      enabled: true,
      fromStore: false,
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : [],
      pinned: false,
      source: resolved,
      path: resolved,
      iconDataUrl: this.readManifestIcon(resolved, manifest),
    };
    this.upsert(ext);
    return ext;
  }

  async attachToSession(ses: Session): Promise<void> {
    let map = this.loadedBySession.get(ses);
    if (!map) {
      map = new Map();
      this.loadedBySession.set(ses, map);
    }
    for (const ext of this.installed) {
      if (!ext.enabled || map.has(ext.id)) continue;
      if (!fs.existsSync(path.join(ext.path, 'manifest.json'))) continue;
      try {
        const loader = (ses as unknown as { extensions?: { loadExtension: (p: string) => Promise<{ id: string }> } }).extensions;
        const loaded = loader
          ? await loader.loadExtension(ext.path)
          : await ses.loadExtension(ext.path, { allowFileAccess: false });
        map.set(ext.id, loaded.id);
      } catch {
        // some MV3 APIs or invalid unpacked manifests may fail to load
      }
    }
  }

  async setEnabled(id: string, enabled: boolean, sessions: Session[]): Promise<void> {
    const ext = this.installed.find((e) => e.id === id);
    if (!ext) return;
    ext.enabled = enabled;
    this.save();
    for (const ses of sessions) {
      const map = this.loadedBySession.get(ses);
      if (!enabled && map?.has(id)) {
        const runtimeId = map.get(id)!;
        try {
          const remover = (ses as unknown as { extensions?: { removeExtension: (r: string) => void } }).extensions;
          if (remover) remover.removeExtension(runtimeId);
          else ses.removeExtension(runtimeId);
        } catch {
          // ignore
        }
        map.delete(id);
      } else if (enabled) {
        await this.attachToSession(ses);
      }
    }
  }

  async remove(id: string, sessions: Session[]): Promise<void> {
    await this.setEnabled(id, false, sessions);
    const target = this.installed.find((e) => e.id === id);
    if (target?.fromStore && target.path.startsWith(this.store.subdir('extensions'))) {
      fs.rmSync(target.path, { recursive: true, force: true });
    }
    this.installed = this.installed.filter((e) => e.id !== id);
    this.save();
  }

  setPinned(id: string, pinned: boolean): void {
    const ext = this.installed.find((e) => e.id === id);
    if (!ext) return;
    ext.pinned = pinned;
    this.save();
  }

  private readManifestIcon(dir: string, manifest: Record<string, unknown>): string | null {
    const icons = manifest.icons as Record<string, string> | undefined;
    if (!icons) return null;
    const picked = icons['48'] || icons['32'] || icons['128'] || icons['16'] || Object.values(icons)[0];
    if (!picked) return null;
    const full = path.join(dir, picked);
    if (!fs.existsSync(full)) return null;
    try {
      const ext = path.extname(full).toLowerCase() === '.svg' ? 'image/svg+xml' : 'image/png';
      return `data:${ext};base64,${fs.readFileSync(full).toString('base64')}`;
    } catch {
      return null;
    }
  }

  private upsert(ext: InstalledExtension): void {
    const idx = this.installed.findIndex((e) => e.id === ext.id);
    if (idx >= 0) this.installed[idx] = ext;
    else this.installed.push(ext);
    this.save();
  }

  private save(): void {
    this.store.writeJson('extensions.json', this.installed);
  }
}
