import crypto from 'node:crypto';
import { KeptLogin } from '../shared/types';
import { registrableDomain } from './address';
import { Store } from './store';

interface StoredLoginRecord {
  id: string;
  host: string;
  user: string;
  used: number | null;
  clear: boolean;
  /** Base64 encoded safeStorage ciphertext or fallback UTF-8 envelope */
  secretB64: string;
  encryptedWithKeyring: boolean;
}

export interface SecretBackend {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(buf: Buffer): string;
}

/**
 * Linux password vault (Vault.swift port):
 * On Ubuntu 26 LTS, uses Electron's safeStorage (GNOME Keyring / libsecret / KWallet).
 * Never stores plaintext secrets when system keyring encryption is available;
 * in headless/CI tests without a keyring daemon, marks fallback explicitly.
 */
export class Vault {
  private records: StoredLoginRecord[] = [];

  constructor(
    private readonly store: Store,
    private readonly backend: SecretBackend
  ) {
    this.records = store.readJson<StoredLoginRecord[]>('vault.json', []);
  }

  get keyringAvailable(): boolean {
    try {
      return this.backend.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  all(): KeptLogin[] {
    return this.records
      .map(({ id, host, user, used, clear, encryptedWithKeyring }) => ({
        id,
        host,
        user,
        used,
        clear,
        encryptedWithKeyring,
      }))
      .sort((a, b) => (a.host === b.host ? a.user.localeCompare(b.user) : a.host.localeCompare(b.host)));
  }

  static registrable(host: string): string {
    return registrableDomain(host);
  }

  matching(host: string, wide = true): KeptLogin[] {
    const clean = host.toLowerCase();
    const dom = Vault.registrable(clean);
    const exact = this.records.filter((r) => r.host === clean);
    const wider = wide
      ? this.records.filter((r) => r.host !== clean && Vault.registrable(r.host) === dom)
      : [];
    const byNewest = (a: StoredLoginRecord, b: StoredLoginRecord) => (b.used ?? 0) - (a.used ?? 0);
    return [...exact.sort(byNewest), ...wider.sort(byNewest)].map(
      ({ id, host: h, user, used, clear, encryptedWithKeyring }) => ({
        id,
        host: h,
        user,
        used,
        clear,
        encryptedWithKeyring,
      })
    );
  }

  secret(host: string, user: string): string | null {
    const rec = this.records.find((r) => r.host === host.toLowerCase() && r.user === user);
    if (!rec) return null;
    try {
      const buf = Buffer.from(rec.secretB64, 'base64');
      if (rec.encryptedWithKeyring) {
        return this.backend.decryptString(buf);
      }
      return buf.toString('utf8');
    } catch {
      return null;
    }
  }

  save(host: string, user: string, password: string, clear = false): boolean {
    const cleanHost = host.trim().toLowerCase();
    if (!cleanHost || !password) return false;
    const id = `${cleanHost}\u0001${user}`;
    const useKeyring = this.keyringAvailable;
    const payload = useKeyring ? this.backend.encryptString(password) : Buffer.from(password, 'utf8');

    const record: StoredLoginRecord = {
      id,
      host: cleanHost,
      user,
      used: Date.now(),
      clear,
      secretB64: payload.toString('base64'),
      encryptedWithKeyring: useKeyring,
    };

    const idx = this.records.findIndex((r) => r.id === id);
    if (idx >= 0) this.records[idx] = record;
    else this.records.push(record);
    this.store.writeJson('vault.json', this.records);
    return true;
  }

  remove(host: string, user: string): void {
    const cleanHost = host.trim().toLowerCase();
    this.records = this.records.filter((r) => !(r.host === cleanHost && r.user === user));
    this.store.writeJson('vault.json', this.records);
  }

  importCsv(csvText: string): number {
    const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return 0;
    const header = parseCsvRow(lines[0]).map((h) => h.trim().toLowerCase());
    const urlIdx = header.findIndex((h) => h === 'url' || h === 'origin');
    const userIdx = header.findIndex((h) => h === 'username' || h === 'user');
    const passIdx = header.findIndex((h) => h === 'password');
    if (urlIdx < 0 || passIdx < 0) return 0;
    let imported = 0;
    for (let i = 1; i < lines.length; i++) {
      const row = parseCsvRow(lines[i]);
      const rawUrl = row[urlIdx] ?? '';
      const user = userIdx >= 0 ? (row[userIdx] ?? '') : '';
      const pass = row[passIdx] ?? '';
      if (!rawUrl || !pass) continue;
      let host = rawUrl;
      let clear = false;
      try {
        const u = new URL(rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`);
        host = u.hostname;
        clear = u.protocol === 'http:';
      } catch {
        // keep raw host
      }
      if (this.save(host, user, pass, clear)) imported++;
    }
    return imported;
  }

  static generateId(): string {
    return crypto.randomUUID();
  }
}

function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}
