import { ipcRenderer, webFrame } from 'electron';

// Isolated preload for web pages (no Node/Electron APIs exposed to page world).
// Handles:
// - Document-start Shield cosmetic CSS & YouTube ad scrubber
// - Bottom-left exact URL hover status pill (driven by Chromium update-target-url + DOM hover)
// - Shift/Alt-Shift Peek, Alt-Click Split View, Curtain DOM picker, scroll & password form hooks
// - W3C WebAuthn / Passkey bridge (Breeze Passkey Vault + Hardware FIDO2 fallback)

document.addEventListener('__searchCurtainPicked', (e) => {
  const detail = (e as CustomEvent<{ selector?: unknown; label?: unknown; note?: unknown }>).detail;
  if (!detail || typeof detail.selector !== 'string') return;
  const selector = detail.selector.trim();
  if (!selector || selector.length > 512) return;
  const label = typeof detail.label === 'string' ? detail.label.slice(0, 120) : selector;
  const note = typeof detail.note === 'string' ? detail.note.slice(0, 48) : undefined;
  ipcRenderer.send('curtain:picked', { selector, label, note });
});

document.addEventListener('__searchCurtainCancelled', () => {
  ipcRenderer.send('curtain:cancelled');
});

const ytHosts = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

// Run document-start Shield cosmetic CSS, W3C Global Privacy Control, & YouTube ad scrubber across all frames
let sendGpcEnabled = true;
let autoscrollEnabled = false;
try {
  const shouldProtect = ipcRenderer.sendSync('shield:shouldProtectPage', location.href) as {
    enabled: boolean;
    sendGpc?: boolean;
    autoscroll?: boolean;
    youtubeScript: string;
    cosmeticCss?: string;
  };
  if (typeof shouldProtect?.sendGpc === 'boolean') {
    sendGpcEnabled = shouldProtect.sendGpc;
  }
  if (typeof shouldProtect?.autoscroll === 'boolean') {
    autoscrollEnabled = shouldProtect.autoscroll;
  }
  if (shouldProtect?.enabled) {
    if (shouldProtect.cosmeticCss) {
      void webFrame.insertCSS(shouldProtect.cosmeticCss);
    }
    if (shouldProtect.youtubeScript && ytHosts.has(location.hostname.toLowerCase())) {
      void webFrame.executeJavaScript(shouldProtect.youtubeScript, true).catch(() => {});
    }
  } else if (shouldProtect?.youtubeScript && ytHosts.has(location.hostname.toLowerCase())) {
    void webFrame.executeJavaScript(shouldProtect.youtubeScript, true).catch(() => {});
  }
} catch {
  // ignore
}

// W3C Global Privacy Control (https://w3c.github.io/gpc/) DOM signal
try {
  void webFrame
    .executeJavaScript(
      `(function(gpc){
        try {
          Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
            get: function(){ return gpc; },
            configurable: true,
            enumerable: true
          });
        } catch (e) {}
      })(${JSON.stringify(sendGpcEnabled)});`,
      true
    )
    .catch(() => {});
} catch {
  // ignore
}

// Inject WebAuthn / Passkey bridge into the page world at document start
const webAuthnChannel = `__breeze_wa_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
const reqEventName = `${webAuthnChannel}:req`;
const resEventName = `${webAuthnChannel}:res`;
const abortNativeEventName = `${webAuthnChannel}:abortNative`;

ipcRenderer.on('passkey:abortNative', (_e, data?: { callId?: string }) => {
  const callId = data && typeof data.callId === 'string' ? data.callId : '';
  if (!callId) return;
  window.dispatchEvent(new CustomEvent(abortNativeEventName, { detail: JSON.stringify({ callId }) }));
});

window.addEventListener(reqEventName, (ev) => {
  const raw = (ev as CustomEvent<string>).detail;
  if (typeof raw !== 'string') return;
  let parsed: { callId?: string; [key: string]: unknown };
  try {
    parsed = JSON.parse(raw) as { callId?: string; [key: string]: unknown };
  } catch {
    return;
  }
  void ipcRenderer
    .invoke('passkey:request', parsed)
    .then((result) => {
      const errObj =
        result && typeof result === 'object' && '__webauthnError' in result
          ? (result as { __webauthnError: { name: string; message: string } }).__webauthnError
          : null;
      window.dispatchEvent(
        new CustomEvent(resEventName, {
          detail: JSON.stringify(errObj ? { callId: parsed.callId, error: errObj } : { callId: parsed.callId, result }),
        })
      );
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      const nameMatch = msg.match(/\b(AbortError|NotAllowedError|NotSupportedError|SecurityError|InvalidStateError)\b/);
      const errName = nameMatch ? nameMatch[1] : 'NotAllowedError';
      window.dispatchEvent(
        new CustomEvent(resEventName, {
          detail: JSON.stringify({
            callId: parsed.callId,
            error: { name: errName, message: msg },
          }),
        })
      );
    });
});

const passkeyBridgeScript = `(function(reqEv, resEv, abortNativeEv){
  'use strict';
  if (window.__breezePasskeyBridge) return;
  window.__breezePasskeyBridge = true;
  if (!window.isSecureContext || !navigator.credentials || typeof window.PublicKeyCredential === 'undefined') return;

  var pending = new Map();
  var nativeControllers = new Map();
  var seq = 0;
  window.addEventListener(resEv, function(ev){
    try {
      var msg = JSON.parse(ev.detail);
      var entry = pending.get(msg.callId);
      if (!entry) return;
      pending.delete(msg.callId);
      entry(msg);
    } catch (e) {}
  });
  window.addEventListener(abortNativeEv, function(ev){
    try {
      var msg = JSON.parse(ev.detail);
      var ac = nativeControllers.get(msg.callId);
      if (ac) {
        nativeControllers.delete(msg.callId);
        ac.abort(new DOMException('Passkey request cancelled by user', 'NotAllowedError'));
      }
    } catch (e) {}
  });

  function callMain(payload, signal, timeoutMs) {
    return new Promise(function(resolve, reject){
      if (signal && signal.aborted) {
        reject(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      var callId = 'wa_' + (++seq) + '_' + Date.now();
      var timerId = null;
      var finish = function() {
        if (timerId !== null) { clearTimeout(timerId); timerId = null; }
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      var onAbort = function() {
        pending.delete(callId);
        finish();
        callMain({ op: 'abort', abortCallId: callId }, null).catch(function(){});
        reject((signal && signal.reason) || new DOMException('The operation was aborted.', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      if (typeof timeoutMs === 'number' && isFinite(timeoutMs) && timeoutMs > 0) {
        timerId = setTimeout(function(){
          if (!pending.has(callId)) return;
          pending.delete(callId);
          finish();
          callMain({ op: 'abort', abortCallId: callId }, null).catch(function(){});
          reject(new DOMException('The operation timed out.', 'NotAllowedError'));
        }, Math.min(timeoutMs, 600000));
      }
      pending.set(callId, function(msg){
        finish();
        if (msg.error) {
          reject(new DOMException(msg.error.message || 'Passkey operation failed', msg.error.name || 'NotAllowedError'));
          return;
        }
        resolve(msg.result);
      });
      payload.callId = callId;
      window.dispatchEvent(new CustomEvent(reqEv, { detail: JSON.stringify(payload) }));
    });
  }

  function toU8(input) {
    if (!input) return new Uint8Array(0);
    if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === '[object ArrayBuffer]') {
      return new Uint8Array(input);
    }
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return new Uint8Array(0);
  }

  function bufToB64(input) {
    var u8 = toU8(input);
    if (!u8.length) return '';
    var bin = '';
    for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
    return btoa(bin);
  }

  function b64ToBuf(b64) {
    var bin = atob(b64);
    var u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }

  function b64UrlToBuf(b64u) {
    var norm = b64u.replace(/-/g, '+').replace(/_/g, '/');
    while (norm.length % 4) norm += '=';
    return b64ToBuf(norm);
  }

  function bufToB64Url(input) {
    var u8 = toU8(input);
    var bin = '';
    for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
    return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  }

  function buildAttestationCredential(res, requestedCredProps) {
    var rawId = b64UrlToBuf(res.rawIdB64);
    var clientDataJSON = b64ToBuf(res.clientDataJSONB64);
    var attestationObject = b64ToBuf(res.attestationObjectB64);
    var authData = b64ToBuf(res.authDataB64);
    var spki = b64ToBuf(res.publicKeySpkiB64);
    var transports = Array.isArray(res.transports) ? res.transports.slice() : ['internal'];
    var extResults = requestedCredProps ? { credProps: { rk: true } } : {};

    var resp = Object.create(
      typeof AuthenticatorAttestationResponse !== 'undefined' ? AuthenticatorAttestationResponse.prototype : Object.prototype
    );
    Object.defineProperties(resp, {
      clientDataJSON: { get: function(){ return clientDataJSON; }, enumerable: true },
      attestationObject: { get: function(){ return attestationObject; }, enumerable: true },
      getTransports: { value: function(){ return transports.slice(); }, enumerable: true },
      getAuthenticatorData: { value: function(){ return authData.slice(0); }, enumerable: true },
      getPublicKey: { value: function(){ return spki.slice(0); }, enumerable: true },
      getPublicKeyAlgorithm: { value: function(){ return res.alg; }, enumerable: true }
    });

    var cred = Object.create(PublicKeyCredential.prototype);
    Object.defineProperties(cred, {
      id: { get: function(){ return res.id; }, enumerable: true },
      rawId: { get: function(){ return rawId; }, enumerable: true },
      type: { get: function(){ return 'public-key'; }, enumerable: true },
      authenticatorAttachment: { get: function(){ return res.authenticatorAttachment || 'platform'; }, enumerable: true },
      response: { get: function(){ return resp; }, enumerable: true },
      getClientExtensionResults: { value: function(){ return Object.assign({}, extResults); }, enumerable: true },
      toJSON: {
        value: function(){
          return {
            id: res.id,
            rawId: bufToB64Url(rawId),
            type: 'public-key',
            authenticatorAttachment: res.authenticatorAttachment || 'platform',
            clientExtensionResults: Object.assign({}, extResults),
            response: {
              clientDataJSON: bufToB64Url(clientDataJSON),
              attestationObject: bufToB64Url(attestationObject),
              transports: transports.slice(),
              authenticatorData: bufToB64Url(authData),
              publicKey: bufToB64Url(spki),
              publicKeyAlgorithm: res.alg
            }
          };
        },
        enumerable: true
      }
    });
    return cred;
  }

  function buildAssertionCredential(res) {
    var rawId = b64UrlToBuf(res.rawIdB64);
    var clientDataJSON = b64ToBuf(res.clientDataJSONB64);
    var authenticatorData = b64ToBuf(res.authenticatorDataB64);
    var signature = b64ToBuf(res.signatureB64);
    var userHandle = res.userHandleB64 ? b64ToBuf(res.userHandleB64) : null;

    var resp = Object.create(
      typeof AuthenticatorAssertionResponse !== 'undefined' ? AuthenticatorAssertionResponse.prototype : Object.prototype
    );
    Object.defineProperties(resp, {
      clientDataJSON: { value: clientDataJSON, enumerable: true },
      authenticatorData: { value: authenticatorData, enumerable: true },
      signature: { value: signature, enumerable: true },
      userHandle: { value: userHandle, enumerable: true }
    });

    var cred = Object.create(PublicKeyCredential.prototype);
    Object.defineProperties(cred, {
      id: { value: res.id, enumerable: true },
      rawId: { value: rawId, enumerable: true },
      type: { value: 'public-key', enumerable: true },
      authenticatorAttachment: { value: res.authenticatorAttachment || 'platform', enumerable: true },
      response: { value: resp, enumerable: true },
      getClientExtensionResults: { value: function(){ return {}; }, enumerable: true },
      toJSON: {
        value: function(){
          return {
            id: res.id,
            rawId: bufToB64Url(rawId),
            type: 'public-key',
            authenticatorAttachment: res.authenticatorAttachment || 'platform',
            clientExtensionResults: {},
            response: {
              clientDataJSON: bufToB64Url(clientDataJSON),
              authenticatorData: bufToB64Url(authenticatorData),
              signature: bufToB64Url(signature),
              userHandle: userHandle ? bufToB64Url(userHandle) : null
            }
          };
        },
        enumerable: true
      }
    });
    return cred;
  }

  var origCreate = navigator.credentials.create.bind(navigator.credentials);
  var origGet = navigator.credentials.get.bind(navigator.credentials);

  try {
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = function() {
      return Promise.resolve(true);
    };
    PublicKeyCredential.isConditionalMediationAvailable = function() {
      return Promise.resolve(false);
    };
    if (typeof PublicKeyCredential.getClientCapabilities === 'function') {
      var origGetClientCapabilities = PublicKeyCredential.getClientCapabilities.bind(PublicKeyCredential);
      PublicKeyCredential.getClientCapabilities = async function() {
        var base = {};
        try {
          base = await origGetClientCapabilities();
        } catch (e) {}
        return Object.assign({}, base, {
          conditionalCreate: false,
          conditionalGet: false,
          userVerifyingPlatformAuthenticator: true,
          passkeyPlatformAuthenticator: true,
          hybridTransport: false,
        });
      };
    }
  } catch (e) {}

  function isCrossOriginFrame() {
    try {
      if (window.top === window) return false;
      return window.top.location.origin !== window.location.origin;
    } catch (e) {
      return true;
    }
  }

  function isFeatureAllowedByPolicy(featureName) {
    try {
      var pol = document.permissionsPolicy || document.featurePolicy;
      if (pol && typeof pol.allowsFeature === 'function') {
        return Boolean(pol.allowsFeature(featureName));
      }
    } catch (e) {}
    return !isCrossOriginFrame();
  }

  async function runNativeFallback(origFn, options, requestId) {
    var reqKey = requestId ? String(requestId) : ('native_' + (++seq));
    var nativeAc = new AbortController();
    var callerSignal = options && options.signal;
    var onCallerAbort = function() {
      nativeAc.abort((callerSignal && callerSignal.reason) || new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    nativeControllers.set(reqKey, nativeAc);
    var nativeOpts = Object.assign({}, options, { signal: nativeAc.signal });
    try {
      return await origFn(nativeOpts);
    } finally {
      nativeControllers.delete(reqKey);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
      window.dispatchEvent(new CustomEvent(reqEv, { detail: JSON.stringify({ op: 'nativeDone', abortCallId: reqKey }) }));
    }
  }

  navigator.credentials.create = async function(options) {
    if (!options || !options.publicKey) {
      return origCreate(options);
    }
    var crossOrigin = isCrossOriginFrame();
    if (crossOrigin && !isFeatureAllowedByPolicy('publickey-credentials-create')) {
      throw new DOMException('PublicKeyCredential create is not allowed in cross-origin iframe by Permissions-Policy', 'NotAllowedError');
    }
    var pk = options.publicKey;
    var payload = {
      op: 'create',
      crossOrigin: crossOrigin,
      rpId: pk.rp && pk.rp.id ? String(pk.rp.id) : undefined,
      rpName: pk.rp && pk.rp.name ? String(pk.rp.name) : undefined,
      userIdB64: bufToB64(pk.user && pk.user.id),
      userName: pk.user && pk.user.name ? String(pk.user.name) : '',
      userDisplayName: pk.user && pk.user.displayName ? String(pk.user.displayName) : '',
      challengeB64: bufToB64(pk.challenge),
      pubKeyCredParams: Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [],
      excludeCredentialIds: Array.isArray(pk.excludeCredentials)
        ? pk.excludeCredentials.map(function(c){ return bufToB64Url(c && c.id); }).filter(Boolean)
        : [],
      authenticatorAttachment: pk.authenticatorSelection && pk.authenticatorSelection.authenticatorAttachment
    };
    var res = await callMain(payload, options.signal, pk.timeout);
    if (res && res.fallbackNative) {
      return runNativeFallback(origCreate, options, res.requestId);
    }
    return buildAttestationCredential(res, Boolean(pk.extensions && pk.extensions.credProps));
  };

  navigator.credentials.get = async function(options) {
    if (!options || !options.publicKey) {
      return origGet(options);
    }
    if (options.mediation === 'conditional' || options.mediation === 'silent') {
      return origGet(options);
    }
    var crossOrigin = isCrossOriginFrame();
    if (crossOrigin && !isFeatureAllowedByPolicy('publickey-credentials-get')) {
      throw new DOMException('PublicKeyCredential get is not allowed in cross-origin iframe by Permissions-Policy', 'NotAllowedError');
    }
    var pk = options.publicKey;
    var payload = {
      op: 'get',
      crossOrigin: crossOrigin,
      rpId: pk.rpId ? String(pk.rpId) : undefined,
      challengeB64: bufToB64(pk.challenge),
      allowCredentialIds: Array.isArray(pk.allowCredentials)
        ? pk.allowCredentials.map(function(c){ return bufToB64Url(c && c.id); }).filter(Boolean)
        : []
    };
    var res = await callMain(payload, options.signal, pk.timeout);
    if (res && res.fallbackNative) {
      return runNativeFallback(origGet, options, res.requestId);
    }
    return buildAssertionCredential(res);
  };
})(${JSON.stringify(reqEventName)}, ${JSON.stringify(resEventName)}, ${JSON.stringify(abortNativeEventName)});`;

const chromeFullVersion = process.versions.chrome || '134.0.6998.205';
const chromeMajorVersion = chromeFullVersion.split('.')[0] || '134';

const browserIdentityScript = `(function(chromeFull, chromeMajor){
  'use strict';
  if (window.__breezeIdentityPatched) return;
  window.__breezeIdentityPatched = true;
  var brands = [
    { brand: 'Chromium', version: chromeMajor },
    { brand: 'Not:A-Brand', version: '24' },
    { brand: 'Google Chrome', version: chromeMajor }
  ];
  var fullList = [
    { brand: 'Chromium', version: chromeFull },
    { brand: 'Not:A-Brand', version: '24.0.0.0' },
    { brand: 'Google Chrome', version: chromeFull }
  ];
  try {
    var origUAD = navigator.userAgentData;
    if (origUAD) {
      var origHigh = typeof origUAD.getHighEntropyValues === 'function'
        ? origUAD.getHighEntropyValues.bind(origUAD)
        : null;
      var patchedUAD = Object.create(Object.getPrototypeOf(origUAD));
      Object.defineProperties(patchedUAD, {
        brands: { get: function(){ return brands.map(function(b){ return { brand: b.brand, version: b.version }; }); }, enumerable: true },
        mobile: { get: function(){ return Boolean(origUAD.mobile); }, enumerable: true },
        platform: { get: function(){ return origUAD.platform || 'Linux'; }, enumerable: true },
        toJSON: {
          value: function(){
            return { brands: brands.slice(), mobile: Boolean(origUAD.mobile), platform: origUAD.platform || 'Linux' };
          },
          enumerable: true
        },
        getHighEntropyValues: {
          value: async function(hints){
            var res = origHigh ? await origHigh(hints) : { brands: brands.slice(), mobile: false, platform: 'Linux' };
            var out = Object.assign({}, res);
            if (!Array.isArray(hints) || hints.indexOf('brands') >= 0 || 'brands' in out) {
              out.brands = brands.map(function(b){ return { brand: b.brand, version: b.version }; });
            }
            if (!Array.isArray(hints) || hints.indexOf('fullVersionList') >= 0 || 'fullVersionList' in out) {
              out.fullVersionList = fullList.map(function(b){ return { brand: b.brand, version: b.version }; });
            }
            if (!Array.isArray(hints) || hints.indexOf('uaFullVersion') >= 0) {
              out.uaFullVersion = chromeFull;
            }
            return out;
          },
          enumerable: true
        }
      });
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: function(){ return patchedUAD; },
        configurable: true,
        enumerable: true
      });
    }
  } catch (e) {}
  try {
    if (typeof window.chrome !== 'object' || window.chrome === null) {
      Object.defineProperty(window, 'chrome', { value: {}, writable: true, configurable: true, enumerable: true });
    }
    if (!window.chrome.app) {
      window.chrome.app = {
        isInstalled: false,
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
      };
    }
    if (!window.chrome.csi) window.chrome.csi = function(){ return {}; };
    if (!window.chrome.loadTimes) window.chrome.loadTimes = function(){ return {}; };
  } catch (e) {}
})(${JSON.stringify(chromeFullVersion)}, ${JSON.stringify(chromeMajorVersion)});`;

try {
  void webFrame.executeJavaScript(browserIdentityScript, true).catch(() => {});
  void webFrame.executeJavaScript(passkeyBridgeScript, true).catch(() => {});
} catch {
  // ignore
}

// Bottom-left exact URL hover status pill inside an isolated Shadow DOM host
let hoverHost: HTMLDivElement | null = null;
let hoverPill: HTMLDivElement | null = null;
let lastTargetUrl = '';
let lastDomHref = '';

function ensureHoverPill(): HTMLDivElement | null {
  if (!document.documentElement) return null;
  if (hoverHost && hoverHost.isConnected && hoverPill) return hoverPill;
  hoverHost = document.createElement('div');
  hoverHost.setAttribute('data-breeze-url-pill', '1');
  hoverHost.style.cssText =
    'all:initial !important;position:fixed !important;left:0 !important;bottom:0 !important;z-index:2147483647 !important;pointer-events:none !important;display:block !important;';
  const shadow = hoverHost.attachShadow({ mode: 'closed' });
  hoverPill = document.createElement('div');
  hoverPill.style.cssText = [
    'all:initial',
    'display:none',
    'max-width:min(82vw, 760px)',
    'padding:3px 9px 3px 8px',
    'border-top-right-radius:6px',
    'background:rgba(20, 22, 27, 0.92)',
    'color:#f1f5f9',
    'border-top:1px solid rgba(255,255,255,0.12)',
    'border-right:1px solid rgba(255,255,255,0.12)',
    'font-family:Inter,Ubuntu Sans,system-ui,-apple-system,sans-serif',
    'font-size:11px',
    'line-height:1.35',
    'letter-spacing:0.01em',
    'white-space:nowrap',
    'overflow:hidden',
    'text-overflow:ellipsis',
    'pointer-events:none',
    'box-shadow:0 -2px 10px rgba(0,0,0,0.22)',
  ].join(';');
  shadow.appendChild(hoverPill);
  document.documentElement.appendChild(hoverHost);
  return hoverPill;
}

function renderHoverUrl(url: string): void {
  const pill = ensureHoverPill();
  if (!pill) return;
  if (!url) {
    pill.style.display = 'none';
    pill.textContent = '';
    return;
  }
  pill.textContent = url;
  pill.style.display = 'block';
}

function extractAnchorHref(target: Element | null): string {
  const anchor = target?.closest?.('a[href], area[href]') as (HTMLAnchorElement | HTMLAreaElement | null);
  if (!anchor) return '';
  const propHref = (anchor as { href?: unknown }).href;
  if (typeof propHref === 'string') return propHref;
  const attrHref = anchor.getAttribute('href');
  if (!attrHref) return '';
  try {
    return new URL(attrHref, location.href).href;
  } catch {
    return attrHref;
  }
}

ipcRenderer.on('page:targetUrl', (_e, url: string) => {
  lastTargetUrl = typeof url === 'string' ? url : '';
  renderHoverUrl(lastTargetUrl || lastDomHref);
});

window.addEventListener(
  'mouseover',
  (e) => {
    lastDomHref = extractAnchorHref(e.target as Element | null);
    renderHoverUrl(lastDomHref || lastTargetUrl);
  },
  { passive: true, capture: true }
);

window.addEventListener(
  'mouseout',
  (e) => {
    const related = (e as MouseEvent).relatedTarget as Element | null;
    if (!related) {
      lastDomHref = '';
      lastTargetUrl = '';
      renderHoverUrl('');
    }
  },
  { passive: true, capture: true }
);

window.addEventListener(
  'blur',
  () => {
    lastDomHref = '';
    lastTargetUrl = '';
    renderHoverUrl('');
  },
  { passive: true }
);

// Mouse edge/exit handling is driven directly by OS cursor coordinates in BreezeWindow
// so nested cross-origin iframes and DevTools panes never emit conflicting mouse signals.

window.addEventListener(
  'click',
  (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey) return;
    const target = e.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || typeof anchor.href !== 'string' || !anchor.href) return;
    if (!anchor.href.startsWith('http://') && !anchor.href.startsWith('https://')) return;
    if (e.altKey && !e.shiftKey) {
      // Optional Alt-click opens link in Split View (when enabled in settings)
      ipcRenderer.send('page:altSplit', { url: anchor.href });
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      ipcRenderer.send('page:peek', { url: anchor.href, alt: e.altKey });
    }
  },
  { capture: true }
);

let scrollTimer: ReturnType<typeof setTimeout> | null = null;
window.addEventListener(
  'scroll',
  () => {
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      ipcRenderer.send('page:scroll', window.scrollY || 0);
    }, 250);
  },
  { passive: true }
);

window.addEventListener(
  'focusin',
  (e) => {
    const el = e.target as HTMLInputElement | null;
    if (!el || el.tagName !== 'INPUT') return;
    const type = (el.type || 'text').toLowerCase();
    const ac = (el.autocomplete || '').toLowerCase();
    if (type === 'password' || ac.includes('username') || ac.includes('email')) {
      const rect = el.getBoundingClientRect();
      ipcRenderer.send('page:loginFocus', {
        host: location.hostname,
        isPassword: type === 'password',
        rect: { left: rect.left, bottom: rect.bottom, width: rect.width },
      });
    }
  },
  { passive: true, capture: true }
);

window.addEventListener(
  'submit',
  (e) => {
    const form = e.target as HTMLFormElement | null;
    if (!form) return;
    const passInput = form.querySelector('input[type="password"]') as HTMLInputElement | null;
    if (!passInput || !passInput.value) return;
    const userInput = form.querySelector(
      'input[type="email"], input[type="text"], input[name*="user" i], input[name*="email" i], input[autocomplete*="user" i]'
    ) as HTMLInputElement | null;
    ipcRenderer.send('page:loginSubmit', {
      host: location.hostname,
      user: userInput?.value ?? '',
      password: passInput.value,
      clear: location.protocol === 'http:',
    });
  },
  { passive: true, capture: true }
);

// Middle-click autoscroll (when enabled in Keyboard & Mouse settings)
if (autoscrollEnabled) {
  let active = false;
  let anchorX = 0;
  let anchorY = 0;
  let curX = 0;
  let curY = 0;
  let rafId = 0;
  let marker: HTMLDivElement | null = null;

  const stopAutoscroll = () => {
    if (!active) return;
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    marker?.remove();
    marker = null;
  };

  const tick = () => {
    if (!active) return;
    const dx = curX - anchorX;
    const dy = curY - anchorY;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      window.scrollBy(
        Math.abs(dx) > 10 ? (dx - Math.sign(dx) * 10) * 0.22 : 0,
        Math.abs(dy) > 10 ? (dy - Math.sign(dy) * 10) * 0.22 : 0
      );
    }
    rafId = requestAnimationFrame(tick);
  };

  window.addEventListener('mousedown', (e) => {
    if (active) {
      stopAutoscroll();
      e.preventDefault();
      return;
    }
    if (e.button !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('a[href], input, textarea, select, button, [contenteditable="true"]')) return;
    e.preventDefault();
    active = true;
    anchorX = e.clientX;
    anchorY = e.clientY;
    curX = e.clientX;
    curY = e.clientY;
    if (document.documentElement) {
      marker = document.createElement('div');
      marker.style.cssText = `position:fixed;left:${anchorX - 11}px;top:${anchorY - 11}px;width:22px;height:22px;border-radius:50%;border:2px solid #3b82f6;background:rgba(15,23,42,0.85);z-index:2147483647;pointer-events:none;`;
      document.documentElement.appendChild(marker);
    }
    rafId = requestAnimationFrame(tick);
  }, true);

  window.addEventListener('mousemove', (e) => {
    if (active) { curX = e.clientX; curY = e.clientY; }
  }, { passive: true, capture: true });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopAutoscroll(); }, true);
  window.addEventListener('blur', stopAutoscroll);
}
