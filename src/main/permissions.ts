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

const AUTO_ALLOW_PERMISSIONS = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
]);

const PROMPTABLE_PERMISSIONS = new Set([
  'notifications',
  'geolocation',
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'clipboard-read',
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

export function permissionLabel(permission: string): string {
  switch (permission) {
    case 'media': return 'Camera & Microphone';
    case 'geolocation': return 'Location';
    case 'notifications': return 'Notifications';
    case 'display-capture': return 'Screen Sharing';
    case 'clipboard-read': return 'Clipboard Read';
    case 'midi':
    case 'midiSysex': return 'MIDI Devices';
    case 'hid': return 'HID Devices';
    case 'usb': return 'USB Devices';
    case 'serial': return 'Serial Ports';
    case 'bluetooth': return 'Bluetooth Devices';
    case 'window-management': return 'Window Management';
    case 'idle-detection': return 'Idle Detection';
    case 'speaker-selection': return 'Audio Output Selection';
    case 'keyboardLock': return 'Keyboard Lock';
    case 'pointerLock': return 'Pointer Lock';
    case 'storage-access':
    case 'top-level-storage-access': return 'Cross-Site Storage Access';
    case 'openExternal': return 'External Application';
    default: return permission;
  }
}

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

  /**
   * Synchronous permission check (used by setPermissionCheckHandler):
   * Never silently grants powerful capabilities unless the user has explicitly
   * allowed the origin, or the permission is a benign standard capability.
   */
  evaluate(opts: {
    originUrl: string;
    permission: string;
    isShy: boolean;
    notificationsAsk: boolean;
  }): boolean {
    return this.resolveRequest(opts) === 'allow';
  }

  /**
   * Resolves a permission request to 'allow', 'deny', or 'prompt'.
   */
  resolveRequest(opts: {
    originUrl: string;
    permission: string;
    isShy: boolean;
    notificationsAsk: boolean;
  }): 'allow' | 'deny' | 'prompt' {
    const { originUrl, permission, isShy, notificationsAsk } = opts;

    // Powerful features strictly require a W3C Secure Context (HTTPS or loopback).
    if (POWERFUL_PERMISSIONS.has(permission) && !isSecureOrigin(originUrl)) {
      return 'deny';
    }

    // Never allow notifications in Private/Shy tabs.
    if (isShy && permission === 'notifications') {
      return 'deny';
    }

    if (permission === 'notifications' && !notificationsAsk) {
      return 'deny';
    }

    const key = originKey(originUrl);
    const saved = key ? this.byOrigin[key]?.[permission] : undefined;
    if (saved === 'deny') return 'deny';
    if (saved === 'allow') return 'allow';

    if (AUTO_ALLOW_PERMISSIONS.has(permission)) {
      return isSecureOrigin(originUrl) ? 'allow' : 'deny';
    }

    if (PROMPTABLE_PERMISSIONS.has(permission)) {
      return 'prompt';
    }

    void isLocalOrLanHost;
    return 'deny';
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
