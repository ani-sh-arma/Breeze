import crypto from 'node:crypto';
import { PasskeySummary } from '../shared/types';
import { registrableDomain } from './address';
import { Store } from './store';
import { SecretBackend } from './vault';

interface StoredPasskeyRecord {
  id: string; // base64url credentialId
  rpId: string;
  rpName: string;
  userIdB64Url: string;
  userName: string;
  userDisplayName: string;
  alg: -7 | -8 | -257;
  signCount: number;
  createdAt: number;
  lastUsedAt: number | null;
  publicKeySpkiB64: string;
  privateKeyB64: string;
  encryptedWithKeyring: boolean;
}

export interface PasskeyCreateInput {
  callerOrigin: string;
  crossOrigin?: boolean;
  rpId?: string;
  rpName?: string;
  userIdB64: string;
  userName: string;
  userDisplayName?: string;
  challengeB64: string;
  pubKeyCredParams?: Array<{ type?: string; alg?: number }>;
  excludeCredentialIds?: string[]; // base64url
  ephemeral?: boolean;
}

export interface PasskeyCreateOutput {
  id: string;
  rawIdB64: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  alg: number;
  transports: string[];
  clientDataJSONB64: string;
  attestationObjectB64: string;
  authDataB64: string;
  publicKeySpkiB64: string;
}

export interface PasskeyGetInput {
  callerOrigin: string;
  crossOrigin?: boolean;
  rpId?: string;
  challengeB64: string;
  credentialId: string;
}

export interface PasskeyGetOutput {
  id: string;
  rawIdB64: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  clientDataJSONB64: string;
  authenticatorDataB64: string;
  signatureB64: string;
  userHandleB64: string;
}

export function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(b64u: string): Buffer {
  const normalized = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${pad}`, 'base64');
}

function cborHeader(majorType: number, len: number): Buffer {
  const mt = majorType << 5;
  if (len < 24) return Buffer.from([mt | len]);
  if (len <= 0xff) return Buffer.from([mt | 24, len]);
  if (len <= 0xffff) {
    const b = Buffer.allocUnsafe(3);
    b[0] = mt | 25;
    b.writeUInt16BE(len, 1);
    return b;
  }
  const b = Buffer.allocUnsafe(5);
  b[0] = mt | 26;
  b.writeUInt32BE(len, 1);
  return b;
}

export function cborEncode(val: unknown): Buffer {
  if (typeof val === 'number' && Number.isInteger(val)) {
    if (val >= 0) return cborHeader(0, val);
    return cborHeader(1, -1 - val);
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([cborHeader(2, val.length), val]);
  }
  if (typeof val === 'string') {
    const utf8 = Buffer.from(val, 'utf8');
    return Buffer.concat([cborHeader(3, utf8.length), utf8]);
  }
  if (Array.isArray(val)) {
    const parts = [cborHeader(4, val.length), ...val.map((v) => cborEncode(v))];
    return Buffer.concat(parts);
  }
  if (val instanceof Map) {
    const entries = Array.from(val.entries()).map(([k, v]) => [cborEncode(k), cborEncode(v)] as const);
    entries.sort((a, b) => (a[0].length !== b[0].length ? a[0].length - b[0].length : Buffer.compare(a[0], b[0])));
    const parts: Buffer[] = [cborHeader(5, entries.length)];
    for (const [k, v] of entries) {
      parts.push(k, v);
    }
    return Buffer.concat(parts);
  }
  if (val && typeof val === 'object') {
    const m = new Map<unknown, unknown>(Object.entries(val as Record<string, unknown>));
    return cborEncode(m);
  }
  throw new Error(`Unsupported CBOR value: ${typeof val}`);
}

/**
 * Validates a caller origin and requested WebAuthn RP ID according to the W3C
 * WebAuthn Relying Party ID rules.
 */
export function validateWebAuthnRpId(
  callerOrigin: string,
  requestedRpId?: string
): { rpId: string; origin: string } {
  let u: URL;
  try {
    u = new URL(callerOrigin);
  } catch {
    throw new Error('NotAllowedError: Invalid origin for WebAuthn');
  }

  const host = u.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new Error('SecurityError: WebAuthn requires a secure HTTPS or localhost origin');
  }

  const cleanHost = host.replace(/^\[|\]$/g, '');
  const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(cleanHost) || cleanHost.includes(':');
  const rpId = (requestedRpId ?? cleanHost).trim().toLowerCase();
  if (!rpId || rpId.includes('/') || (!isIp && rpId.includes(':')) || rpId.startsWith('.') || rpId.endsWith('.') || rpId.includes('..')) {
    throw new Error('SecurityError: Invalid Relying Party ID');
  }

  if (isIp) {
    if (rpId !== cleanHost) {
      throw new Error('SecurityError: RP ID must match IP host');
    }
    return { rpId, origin: u.origin };
  }

  if (rpId !== cleanHost) {
    const minDom = registrableDomain(cleanHost);
    const validSuffix = cleanHost.endsWith(`.${rpId}`);
    if (!validSuffix || rpId.length < minDom.length) {
      throw new Error(`SecurityError: RP ID "${rpId}" is not valid for origin "${u.origin}"`);
    }
  }

  return { rpId, origin: u.origin };
}

function chooseAlgorithm(params?: Array<{ type?: string; alg?: number }>): -7 | -8 | -257 {
  if (!params || params.length === 0) return -7;
  for (const p of params) {
    if (p.type && p.type !== 'public-key') continue;
    if (p.alg === -7 || p.alg === -8 || p.alg === -257) return p.alg;
  }
  throw new Error('NotSupportedError: No supported public-key credential algorithm requested');
}

/**
 * Software Platform Passkey Authenticator backed by Electron safeStorage (OS Keyring).
 * Implements W3C WebAuthn Level 2/3 registration & assertion with CBOR/COSE encoding
 * and ES256 (-7), EdDSA (-8), and RS256 (-257) cryptography.
 */
export class PasskeyVault {
  private records: StoredPasskeyRecord[] = [];
  private ephemeralRecords: StoredPasskeyRecord[] = [];

  constructor(
    private readonly store: Store,
    private readonly backend: SecretBackend
  ) {
    this.records = store.readJson<StoredPasskeyRecord[]>('passkeys.json', []);
  }

  private get keyringAvailable(): boolean {
    try {
      return this.backend.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private persist(): void {
    this.store.writeJson('passkeys.json', this.records);
  }

  private toSummary(r: StoredPasskeyRecord): PasskeySummary {
    return {
      id: r.id,
      rpId: r.rpId,
      rpName: r.rpName,
      userName: r.userName,
      userDisplayName: r.userDisplayName,
      alg: r.alg,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt,
      encryptedWithKeyring: r.encryptedWithKeyring,
    };
  }

  all(): PasskeySummary[] {
    return this.records
      .map((r) => this.toSummary(r))
      .sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
  }

  matchingForRp(rpId: string, allowIds?: string[], includeEphemeral = false): PasskeySummary[] {
    const cleanRp = rpId.trim().toLowerCase();
    const allowSet = allowIds && allowIds.length > 0 ? new Set(allowIds) : null;
    const pool = includeEphemeral ? [...this.ephemeralRecords, ...this.records] : this.records;
    return pool
      .filter((r) => r.rpId === cleanRp && (!allowSet || allowSet.has(r.id)))
      .sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt))
      .map((r) => this.toSummary(r));
  }

  hasExcludedCredential(rpId: string, excludeIds?: string[]): boolean {
    if (!excludeIds || excludeIds.length === 0) return false;
    const cleanRp = rpId.trim().toLowerCase();
    const excl = new Set(excludeIds);
    return this.records.some((r) => r.rpId === cleanRp && excl.has(r.id));
  }

  remove(id: string): boolean {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    this.ephemeralRecords = this.ephemeralRecords.filter((r) => r.id !== id);
    if (this.records.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }

  create(input: PasskeyCreateInput): PasskeyCreateOutput {
    const { rpId, origin } = validateWebAuthnRpId(input.callerOrigin, input.rpId);
    if (this.hasExcludedCredential(rpId, input.excludeCredentialIds)) {
      throw new Error('InvalidStateError: Credential already registered on this authenticator');
    }

    const alg = chooseAlgorithm(input.pubKeyCredParams);
    const credentialId = crypto.randomBytes(32);
    const credentialIdB64Url = toBase64Url(credentialId);

    let coseMap: Map<number, unknown>;
    let publicKeySpkiDer: Buffer;
    let privateKeyPkcs8Der: Buffer;

    if (alg === -7) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = publicKey.export({ format: 'jwk' }) as { x?: string; y?: string };
      if (!jwk.x || !jwk.y) throw new Error('Failed to export P-256 public key');
      const x = fromBase64Url(jwk.x);
      const y = fromBase64Url(jwk.y);
      coseMap = new Map<number, unknown>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, x],
        [-3, y],
      ]);
      publicKeySpkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      privateKeyPkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
    } else if (alg === -8) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
      if (!jwk.x) throw new Error('Failed to export Ed25519 public key');
      const x = fromBase64Url(jwk.x);
      coseMap = new Map<number, unknown>([
        [1, 1], // kty: OKP
        [3, -8], // alg: EdDSA
        [-1, 6], // crv: Ed25519
        [-2, x],
      ]);
      publicKeySpkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      privateKeyPkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
    } else {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      const jwk = publicKey.export({ format: 'jwk' }) as { n?: string; e?: string };
      if (!jwk.n || !jwk.e) throw new Error('Failed to export RSA public key');
      coseMap = new Map<number, unknown>([
        [1, 3], // kty: RSA
        [3, -257], // alg: RS256
        [-1, fromBase64Url(jwk.n)],
        [-2, fromBase64Url(jwk.e)],
      ]);
      publicKeySpkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      privateKeyPkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
    }

    const cosePublicKey = cborEncode(coseMap);
    const challenge = Buffer.from(input.challengeB64, 'base64');
    if (challenge.length === 0) {
      throw new Error('TypeError: WebAuthn challenge must not be empty');
    }
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.create',
        challenge: toBase64Url(challenge),
        origin,
        crossOrigin: Boolean(input.crossOrigin),
      }),
      'utf8'
    );

    const rpIdHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
    const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
    const signCountBuf = Buffer.allocUnsafe(4);
    signCountBuf.writeUInt32BE(1, 0);
    const aaguid = Buffer.alloc(16, 0); // zero AAGUID for 'none' attestation
    const credIdLenBuf = Buffer.allocUnsafe(2);
    credIdLenBuf.writeUInt16BE(credentialId.length, 0);

    const authData = Buffer.concat([
      rpIdHash,
      flags,
      signCountBuf,
      aaguid,
      credIdLenBuf,
      credentialId,
      cosePublicKey,
    ]);

    const attestationObject = cborEncode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ])
    );

    const useKeyring = this.keyringAvailable;
    const encPayload = useKeyring
      ? this.backend.encryptString(privateKeyPkcs8Der.toString('base64'))
      : privateKeyPkcs8Der;

    const userIdBuf = Buffer.from(input.userIdB64, 'base64');
    const userIdB64Url = toBase64Url(userIdBuf);
    const record: StoredPasskeyRecord = {
      id: credentialIdB64Url,
      rpId,
      rpName: input.rpName || rpId,
      userIdB64Url,
      userName: input.userName || 'Passkey user',
      userDisplayName: input.userDisplayName || input.userName || 'Passkey user',
      alg,
      signCount: 1,
      createdAt: Date.now(),
      lastUsedAt: null,
      publicKeySpkiB64: publicKeySpkiDer.toString('base64'),
      privateKeyB64: encPayload.toString('base64'),
      encryptedWithKeyring: useKeyring,
    };

    if (input.ephemeral) {
      this.ephemeralRecords.push(record);
    } else {
      // Replace existing credential for same rpId + userId if one already exists
      this.records = this.records.filter((r) => !(r.rpId === rpId && r.userIdB64Url === userIdB64Url));
      this.records.push(record);
      this.persist();
    }

    return {
      id: credentialIdB64Url,
      rawIdB64: credentialIdB64Url,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      alg,
      transports: ['internal'],
      clientDataJSONB64: clientDataJSON.toString('base64'),
      attestationObjectB64: attestationObject.toString('base64'),
      authDataB64: authData.toString('base64'),
      publicKeySpkiB64: publicKeySpkiDer.toString('base64'),
    };
  }

  get(input: PasskeyGetInput): PasskeyGetOutput {
    const { rpId, origin } = validateWebAuthnRpId(input.callerOrigin, input.rpId);
    const rec =
      this.records.find((r) => r.id === input.credentialId && r.rpId === rpId) ??
      this.ephemeralRecords.find((r) => r.id === input.credentialId && r.rpId === rpId);
    if (!rec) {
      throw new Error('NotAllowedError: Matching passkey not found');
    }

    const encBuf = Buffer.from(rec.privateKeyB64, 'base64');
    const pkcs8Der = rec.encryptedWithKeyring
      ? Buffer.from(this.backend.decryptString(encBuf), 'base64')
      : encBuf;
    const privateKey = crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });

    rec.signCount += 1;
    rec.lastUsedAt = Date.now();
    if (this.records.includes(rec)) {
      this.persist();
    }

    const challenge = Buffer.from(input.challengeB64, 'base64');
    if (challenge.length === 0) {
      throw new Error('TypeError: WebAuthn challenge must not be empty');
    }
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: toBase64Url(challenge),
        origin,
        crossOrigin: Boolean(input.crossOrigin),
      }),
      'utf8'
    );

    const rpIdHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
    const flags = Buffer.from([0x05]); // UP (0x01) | UV (0x04)
    const signCountBuf = Buffer.allocUnsafe(4);
    signCountBuf.writeUInt32BE(rec.signCount, 0);
    const authenticatorData = Buffer.concat([rpIdHash, flags, signCountBuf]);

    const clientDataHash = crypto.createHash('sha256').update(clientDataJSON).digest();
    const signedPayload = Buffer.concat([authenticatorData, clientDataHash]);
    const signature =
      rec.alg === -8
        ? crypto.sign(null, signedPayload, privateKey)
        : crypto.sign('sha256', signedPayload, privateKey);

    return {
      id: rec.id,
      rawIdB64: rec.id,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientDataJSONB64: clientDataJSON.toString('base64'),
      authenticatorDataB64: authenticatorData.toString('base64'),
      signatureB64: signature.toString('base64'),
      userHandleB64: fromBase64Url(rec.userIdB64Url).toString('base64'),
    };
  }
}
