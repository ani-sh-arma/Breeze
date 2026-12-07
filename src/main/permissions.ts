import { Store } from './store';
import { isLocalOrLanHost } from './address';

export type PermissionDecision = 'allow' | 'deny';

/**
 * W3C Secure Contexts (https://w3c.github.io/webappsec-secure-contexts/):
 * Powerful web features (WebAuthn, Geolocation, Media, Clipboard, Notifications,
 * WebHID/WebUSB) must only be granted to trustworthy origins.
 */
export function isSecureOrigin(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    const proto = u.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'breeze:' || proto === 'search:' || proto === 'chrome-extension:' || proto === 'devtools:' || proto === 'file:') {
      return true;
    }
    if (proto === 'http:') {
      const cleanHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      return (
        cleanHost === 'localhost' ||
        cleanHost.endsWith('.localhost') ||
        cleanHost === '::1' ||
        /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(cleanHost)
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function originKey(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.origin.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

const POWERFUL_PERMISSIONS = new Set([
  'notifications',
  'geolocation',
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'clipboard-read',
  'clipboard-sanitized-write',
  'display-capture',
  'idle-detection',
  'speaker-selection',
  'window-management',
  'keyboardLock',
  'pointerLock',
  'hid',
  'usb',
  'serial',
  'bluetooth',
  'storage-access',
  'top-level-storage-access',
]);

const EXPLICIT_CONSENT_ONLY = new Set([
  'display-capture',
  'midiSysex',
  'clipboard-read',
  'hid',
  'usb',
  'serial',
  'bluetooth',
  'openExternal',
]);

/**
 * Per-origin W3C Permissions & Device Access Policy Manager.
 */
export class PermissionsManager {
  private byOrigin: Record<string, Record<string, PermissionDecision>> = {};

  constructor(private readonly store: Store) {
    this.byOrigin = store.readJson<Record<string, Record<string, PermissionDecision>>>('permissions.json', {});
  }

  snapshot(): Record<string, Record<string, PermissionDecision>> {
    const out: Record<string, Record<string, PermissionDecision>> = {};
    for (const [origin, map] of Object.entries(this.byOrigin)) {
      out[origin] = { ...map };
    }
    return out;
  }

  forOrigin(rawUrl: string): Record<string, PermissionDecision> {
    const key = originKey(rawUrl);
    if (!key) return {};
    return { ...(this.byOrigin[key] ?? {}) };
  }

  setPermission(rawUrl: string, permission: string, decision: PermissionDecision | null): void {
    const key = originKey(rawUrl);
    if (!key) return;
    const current = { ...(this.byOrigin[key] ?? {}) };
    if (decision === null) {
      delete current[permission];
    } else {
      current[permission] = decision;
    }
    if (Object.keys(current).length === 0) {
      delete this.byOrigin[key];
    } else {
      this.byOrigin[key] = current;
    }
    this.store.writeJson('permissions.json', this.byOrigin);
  }

  clearOrigin(rawUrl: string): void {
    const key = originKey(rawUrl);
    if (!key) return;
    delete this.byOrigin[key];
    this.store.writeJson('permissions.json', this.byOrigin);
  }

  evaluate(opts: {
    originUrl: string;
    permission: string;
    isShy: boolean;
    notificationsAsk: boolean;
  }): boolean {
    const { originUrl, permission, isShy, notificationsAsk } = opts;

    // Powerful features strictly require a W3C Secure Context (HTTPS or loopback).
    if (POWERFUL_PERMISSIONS.has(permission) && !isSecureOrigin(originUrl)) {
      return false;
    }

    // Never leak notifications or persistent hardware prompts in Private/Shy tabs unless explicitly allowed.
    if (isShy && permission === 'notifications') {
      return false;
    }

    const key = originKey(originUrl);
    const saved = key ? this.byOrigin[key]?.[permission] : undefined;
    if (saved === 'deny') return false;
    if (saved === 'allow') {
      if (permission === 'notifications' && !notificationsAsk) return false;
      return true;
    }

    if (permission === 'notifications') {
      return notificationsAsk;
    }

    // High-risk capabilities (screen capture, raw clipboard read, WebHID/WebUSB/Serial/Bluetooth,
    // SysEx MIDI, external app launch) must never be silently auto-granted to arbitrary sites.
    if (EXPLICIT_CONSENT_ONLY.has(permission)) {
      return false;
    }

    // Allow standard capabilities (fullscreen, mediaKeySystem, pointerLock, local/HTTPS geolocation/media)
    // on secure contexts when not explicitly denied.
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') {
      return true;
    }

    // Local/LAN sites cannot get powerful permissions unless they were already in a secure context above.
    void isLocalOrLanHost;
    return isSecureOrigin(originUrl);
  }

  evaluateDevice(opts: {
    originUrl: string;
    deviceType: string;
    isShy: boolean;
  }): boolean {
    if (opts.isShy) return false;
    if (!isSecureOrigin(opts.originUrl)) return false;
    if (opts.deviceType !== 'hid' && opts.deviceType !== 'usb' && opts.deviceType !== 'serial' && opts.deviceType !== 'bluetooth') {
      return false;
    }
    const key = originKey(opts.originUrl);
    return key ? this.byOrigin[key]?.[opts.deviceType] === 'allow' : false;
  }
}
