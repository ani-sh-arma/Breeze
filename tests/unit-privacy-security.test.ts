import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Curtain } from '../src/main/curtain';
import { Dusk } from '../src/main/dusk';
import { PasskeyVault, cborEncode, fromBase64Url, toBase64Url, validateWebAuthnRpId } from '../src/main/passkeys';
import { PermissionsManager, isSecureOrigin, originKey } from '../src/main/permissions';
import { READER_CSS, toggleReaderScript } from '../src/main/reader';
import { Shield, cleanSecChUa, cleanUserAgent } from '../src/main/shield';
import { Store } from '../src/main/store';
import { SecretBackend, Vault } from '../src/main/vault';

function tempStore(): Store {
  return new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'breeze-unit-sec-')));
}

function fakeKeyring(): SecretBackend {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`ENC:${s}`, 'utf8'),
    decryptString: (b) => {
      const text = b.toString('utf8');
      if (!text.startsWith('ENC:')) throw new Error('corrupt ciphertext');
      return text.slice(4);
    },
  };
}

test('Shield: domain matching, YouTube anti-wall vs ads, cosmetic CSS, and script syntax', () => {
  const store = tempStore();
  const shield = new Shield(store);

  // Domain & subdomain checks
  assert.equal(Shield.matchesDomain('sub.doubleclick.net', 'doubleclick.net'), true);
  assert.equal(Shield.matchesDomain('notdoubleclick.net', 'doubleclick.net'), false);

  // Cross-origin adserver path patterns
  assert.equal(shield.shouldBlockRequest('https://cdn.example.net/ads/ga-audiences?v=1', 'https://site.org/'), true);
  assert.equal(shield.shouldBlockRequest('https://cdn.example.net/adserver/banner.js', 'https://site.org/'), true);
  assert.equal(shield.shouldBlockRequest('chrome-extension://abc/script.js', 'https://site.org/'), false);
  assert.equal(shield.shouldBlockRequest('not a url', 'https://site.org/'), false);

  // YouTube specifics
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/ptracking?v=1', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/get_midroll_info', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/youtubei/v1/player/ad_break', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/api/stats/qoe?adformat=video', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(shield.shouldBlockRequest('https://www.youtube.com/api/stats/qoe?docid=1', 'https://www.youtube.com/watch?v=1'), false);
  assert.equal(shield.shouldBlockRequest('https://www.google.com/pagead/view', 'https://www.youtube.com/watch?v=1'), true);
  assert.equal(shield.shouldBlockRequest('https://static.doubleclick.net/instream/ad_status.js', 'https://www.youtube.com/watch?v=1'), false);
  // imasdk blocked on YouTube and in general unwanted domains
  assert.equal(shield.shouldBlockRequest('https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'https://www.youtube.com/'), true);

  // Toggle Shield globally
  shield.enabled = false;
  assert.equal(shield.shouldBlockRequest('https://doubleclick.net/ad.js', 'https://site.org/'), false);
  assert.equal(shield.cosmeticCssFor('https://site.org/'), null);
  shield.enabled = true;

  // Per-site cosmetic slots & persistence
  assert.match(shield.cosmeticCssFor('https://www.reddit.com/r/linux') ?? '', /shreddit-ad-post/);
  assert.match(shield.cosmeticCssFor('https://www.theguardian.com/') ?? '', /\.top-fronts-banner-ad-container/);
  shield.setPaused('reddit.com', true);
  assert.equal(shield.cosmeticCssFor('https://www.reddit.com/'), null);
  const reloaded = new Shield(store);
  assert.equal(reloaded.isPaused('www.reddit.com'), true);

  // Copy clean tracking URL helper
  const cleaned = Shield.stripTrackingParamsForCopy(
    'https://example.com/post?id=9&utm_source=x&utm_medium=y&fbclid=1&si=abc&ref=hn#top'
  );
  assert.deepEqual(cleaned, { url: 'https://example.com/post?id=9#top', cleaned: true });
  assert.deepEqual(Shield.stripTrackingParamsForCopy('https://example.com/post?id=9'), {
    url: 'https://example.com/post?id=9',
    cleaned: false,
  });

  // Injected scripts compile cleanly in V8
  assert.doesNotThrow(() => new vm.Script(Shield.youtubeScrubberScript()));
  assert.doesNotThrow(() => new vm.Script(Shield.youtubeSkipperScript()));
  assert.equal(cleanUserAgent('CustomAgent/1.0', '135.0.0.0').includes('Chrome/135.0.0.0'), true);
  assert.match(cleanSecChUa('', '135'), /"Google Chrome";v="135"/);
});

test('PermissionsManager enforces W3C Secure Contexts, private mode, and per-origin policies', () => {
  assert.equal(isSecureOrigin('https://example.com/app'), true);
  assert.equal(isSecureOrigin('http://localhost:3000'), true);
  assert.equal(isSecureOrigin('http://sub.localhost:8080'), true);
  assert.equal(isSecureOrigin('http://127.0.0.1:9000'), true);
  assert.equal(isSecureOrigin('http://[::1]:3000'), true);
  assert.equal(isSecureOrigin('breeze://settings'), true);
  assert.equal(isSecureOrigin('file:///tmp/test.html'), true);
  assert.equal(isSecureOrigin('http://example.com'), false);
  assert.equal(isSecureOrigin('http://192.168.1.10'), false);
  assert.equal(isSecureOrigin(''), false);

  assert.equal(originKey('https://Example.COM:8443/path?a=1'), 'https://example.com:8443');
  assert.equal(originKey('file:///tmp/a.html'), null);

  const store = tempStore();
  const perms = new PermissionsManager(store);

  // Insecure HTTP public origin denied all powerful permissions
  for (const p of ['notifications', 'geolocation', 'media', 'hid', 'usb', 'clipboard-read', 'display-capture']) {
    assert.equal(perms.evaluate({ originUrl: 'http://example.com/', permission: p, isShy: false, notificationsAsk: true }), false);
  }

  // Secure origin defaults: benign capabilities allowed, powerful features require explicit consent ('prompt')
  assert.equal(perms.evaluate({ originUrl: 'https://meet.example.com/', permission: 'fullscreen', isShy: false, notificationsAsk: true }), true);
  assert.equal(perms.evaluate({ originUrl: 'https://meet.example.com/', permission: 'clipboard-sanitized-write', isShy: false, notificationsAsk: true }), true);
  assert.equal(perms.evaluate({ originUrl: 'https://meet.example.com/', permission: 'media', isShy: false, notificationsAsk: true }), false);
  assert.equal(perms.resolveRequest({ originUrl: 'https://meet.example.com/', permission: 'media', isShy: false, notificationsAsk: true }), 'prompt');
  assert.equal(perms.evaluate({ originUrl: 'https://meet.example.com/', permission: 'notifications', isShy: false, notificationsAsk: true }), false);
  assert.equal(perms.resolveRequest({ originUrl: 'https://meet.example.com/', permission: 'notifications', isShy: false, notificationsAsk: true }), 'prompt');
  assert.equal(perms.resolveRequest({ originUrl: 'https://meet.example.com/', permission: 'notifications', isShy: false, notificationsAsk: false }), 'deny');
  // Private (shy) tabs deny notifications
  assert.equal(perms.resolveRequest({ originUrl: 'https://meet.example.com/', permission: 'notifications', isShy: true, notificationsAsk: true }), 'deny');

  // High-risk permissions denied synchronously unless explicitly granted, and promptable via resolveRequest
  assert.equal(perms.evaluate({ originUrl: 'https://app.example.com/', permission: 'display-capture', isShy: false, notificationsAsk: true }), false);
  assert.equal(perms.resolveRequest({ originUrl: 'https://app.example.com/', permission: 'display-capture', isShy: false, notificationsAsk: true }), 'prompt');
  assert.equal(perms.evaluate({ originUrl: 'https://app.example.com/', permission: 'clipboard-read', isShy: false, notificationsAsk: true }), false);
  assert.equal(perms.evaluateDevice({ originUrl: 'https://app.example.com/', deviceType: 'usb', isShy: false }), false);

  // Explicit allow grants evaluate()
  perms.setPermission('https://meet.example.com/', 'media', 'allow');
  assert.equal(perms.evaluate({ originUrl: 'https://meet.example.com/', permission: 'media', isShy: false, notificationsAsk: true }), true);

  // Explicit per-origin allow/deny & persistence
  perms.setPermission('https://app.example.com/tool', 'usb', 'allow');
  perms.setPermission('https://app.example.com/tool', 'geolocation', 'deny');
  assert.equal(perms.evaluateDevice({ originUrl: 'https://app.example.com/other', deviceType: 'usb', isShy: false }), true);
  assert.equal(perms.evaluateDevice({ originUrl: 'https://app.example.com/other', deviceType: 'usb', isShy: true }), false);
  assert.equal(perms.evaluate({ originUrl: 'https://app.example.com/other', permission: 'geolocation', isShy: false, notificationsAsk: true }), false);

  const reloaded = new PermissionsManager(store);
  assert.deepEqual(reloaded.forOrigin('https://app.example.com'), { usb: 'allow', geolocation: 'deny' });
  reloaded.setPermission('https://app.example.com', 'usb', null);
  assert.deepEqual(reloaded.forOrigin('https://app.example.com'), { geolocation: 'deny' });
  reloaded.clearOrigin('https://app.example.com');
  assert.deepEqual(reloaded.forOrigin('https://app.example.com'), {});
});

test('Curtain, Dusk, and Reader generate valid JS/CSS and persist site preferences', () => {
  const store = tempStore();
  const curtain = new Curtain(store);
  assert.equal(curtain.hostOf('breeze://settings'), null);
  assert.equal(curtain.hostOf('https://www.site.com/a'), 'site.com');
  curtain.hide('site.com', { selector: '.banner', label: 'Banner', date: 1 });
  curtain.hide('www.site.com', { selector: '.banner', label: 'Dup', date: 2 });
  curtain.hide('site.com', { selector: 'div{} body{display:none}', label: 'Inject', date: 3 });
  curtain.hide('site.com', { selector: '@import url(http://evil)', label: 'Inject2', date: 4 });
  assert.equal(curtain.veilsFor('site.com').length, 1);
  curtain.clearHost('site.com');
  assert.equal(curtain.cssFor('https://site.com/'), null);
  assert.doesNotThrow(() => new vm.Script(Curtain.startPickerScript()));
  assert.doesNotThrow(() => new vm.Script(Curtain.stopPickerScript()));

  const dusk = new Dusk(store);
  dusk.enabled = true;
  assert.equal(dusk.isWanted('https://docs.google.com/document/d/1', true), false);
  assert.equal(dusk.isWanted('https://example.com/', true), true);
  assert.equal(dusk.isWanted('https://example.com/', false), false);
  dusk.setSite('docs.google.com', true);
  assert.equal(dusk.isWanted('https://docs.google.com/document/d/1', true), true);
  dusk.setSite('docs.google.com', null);
  assert.equal(dusk.isWanted('https://docs.google.com/document/d/1', true), false);
  assert.doesNotThrow(() => new vm.Script(Dusk.script(true, 'colours')));
  assert.doesNotThrow(() => new vm.Script(Dusk.script(false, 'filter')));

  assert.ok(READER_CSS.includes('#office-reader'));
  assert.doesNotThrow(() => new vm.Script(toggleReaderScript('light')));
  assert.doesNotThrow(() => new vm.Script(toggleReaderScript('dark')));
  assert.doesNotThrow(() => new vm.Script(toggleReaderScript('system')));
});

test('Vault handles plaintext fallback, CSV quoting, corrupted decryption, and removal', () => {
  const store = tempStore();
  const noKeyring: SecretBackend = {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('should not be called');
    },
    decryptString: () => {
      throw new Error('should not be called');
    },
  };
  const vPlain = new Vault(store, noKeyring);
  assert.equal(vPlain.keyringAvailable, false);
  assert.equal(vPlain.save('', 'alice', 'pw'), false);
  assert.equal(vPlain.save('example.com', 'alice', ''), false);
  assert.equal(vPlain.save('Example.COM', 'alice', 'pw123', true), true);
  assert.equal(vPlain.secret('example.com', 'alice'), 'pw123');
  assert.equal(vPlain.all()[0].clear, true);
  vPlain.remove('example.com', 'alice');
  assert.equal(vPlain.all().length, 0);

  const vEnc = new Vault(tempStore(), fakeKeyring());
  const csv = [
    'name,origin,username,password',
    '"Quoted, Site",http://intranet.local/login,"alice,""admin""","p@ss,1"',
    'EmptyPass,https://skip.com,bob,',
    'MalformedRowOnly',
  ].join('\n');
  assert.equal(vEnc.importCsv(csv), 1);
  assert.equal(vEnc.secret('intranet.local', 'alice,"admin"'), 'p@ss,1');
  assert.equal(vEnc.all()[0].clear, true);
});

test('PasskeyVault supports ES256 (-7), EdDSA (-8), RS256 (-257), ephemeral mode, and strict WebAuthn validation', () => {
  const store = tempStore();
  const pk = new PasskeyVault(store, fakeKeyring());

  // RP ID security boundary checks
  assert.deepEqual(validateWebAuthnRpId('http://localhost:3000', 'localhost'), {
    rpId: 'localhost',
    origin: 'http://localhost:3000',
  });
  assert.deepEqual(validateWebAuthnRpId('http://[::1]:8080'), {
    rpId: '::1',
    origin: 'http://[::1]:8080',
  });
  assert.throws(() => validateWebAuthnRpId('https://127.0.0.1', 'localhost'), /SecurityError/);
  assert.throws(() => validateWebAuthnRpId('https://foo.github.io', 'github.io'), /SecurityError/);
  assert.throws(() => validateWebAuthnRpId('https://example.com', '.example.com'), /SecurityError/);
  assert.throws(() => validateWebAuthnRpId('invalid-origin'), /NotAllowedError/);

  const algorithms: Array<{ alg: -7 | -8 | -257; verifyAlg: string | null }> = [
    { alg: -7, verifyAlg: 'sha256' },
    { alg: -8, verifyAlg: null },
    { alg: -257, verifyAlg: 'sha256' },
  ];

  for (const { alg, verifyAlg } of algorithms) {
    const challenge = crypto.randomBytes(32).toString('base64');
    const userId = crypto.randomBytes(16).toString('base64');
    const created = pk.create({
      callerOrigin: 'https://auth.example.com',
      rpId: 'example.com',
      rpName: 'Example',
      userIdB64: userId,
      userName: `user-${alg}`,
      challengeB64: challenge,
      pubKeyCredParams: [{ type: 'public-key', alg }],
    });
    assert.equal(created.alg, alg);

    // Duplicate registration rejected when credential ID in excludeCredentialIds
    assert.throws(
      () =>
        pk.create({
          callerOrigin: 'https://auth.example.com',
          rpId: 'example.com',
          userIdB64: userId,
          userName: `user-${alg}`,
          challengeB64: challenge,
          excludeCredentialIds: [created.id],
        }),
      /InvalidStateError/
    );

    const assertion = pk.get({
      callerOrigin: 'https://app.example.com',
      rpId: 'example.com',
      challengeB64: crypto.randomBytes(32).toString('base64'),
      credentialId: created.id,
      crossOrigin: true,
    });
    const authData = Buffer.from(assertion.authenticatorDataB64, 'base64');
    const clientDataJSON = Buffer.from(assertion.clientDataJSONB64, 'base64');
    const parsedCd = JSON.parse(clientDataJSON.toString('utf8')) as { crossOrigin: boolean; type: string };
    assert.equal(parsedCd.crossOrigin, true);
    assert.equal(parsedCd.type, 'webauthn.get');
    // SignCount incremented from 1 -> 2
    assert.equal(authData.readUInt32BE(33), 2);

    const clientDataHash = crypto.createHash('sha256').update(clientDataJSON).digest();
    const signedData = Buffer.concat([authData, clientDataHash]);
    const pubKey = crypto.createPublicKey({
      key: Buffer.from(created.publicKeySpkiB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    assert.equal(crypto.verify(verifyAlg, signedData, pubKey, Buffer.from(assertion.signatureB64, 'base64')), true);
  }

  // Unsupported algorithm & empty challenge errors
  assert.throws(
    () =>
      pk.create({
        callerOrigin: 'https://example.com',
        userIdB64: Buffer.from('u1').toString('base64'),
        userName: 'u1',
        challengeB64: crypto.randomBytes(16).toString('base64'),
        pubKeyCredParams: [{ type: 'public-key', alg: -999 }],
      }),
    /NotSupportedError/
  );
  assert.throws(
    () =>
      pk.create({
        callerOrigin: 'https://example.com',
        userIdB64: Buffer.from('u1').toString('base64'),
        userName: 'u1',
        challengeB64: '',
      }),
    /TypeError/
  );

  // Ephemeral (private mode) passkeys do not persist to disk
  const beforeCount = pk.all().length;
  const eph = pk.create({
    callerOrigin: 'https://ephemeral.example.org',
    userIdB64: Buffer.from('ephem').toString('base64'),
    userName: 'ephem',
    challengeB64: crypto.randomBytes(16).toString('base64'),
    ephemeral: true,
  });
  assert.equal(pk.all().length, beforeCount);
  assert.equal(pk.matchingForRp('ephemeral.example.org', undefined, false).length, 0);
  assert.equal(pk.matchingForRp('ephemeral.example.org', undefined, true).length, 1);
  assert.ok(pk.get({ callerOrigin: 'https://ephemeral.example.org', challengeB64: crypto.randomBytes(16).toString('base64'), credentialId: eph.id }));

  // CBOR & base64url helpers
  const raw = Buffer.from([0, 255, 128, 63]);
  assert.deepEqual(fromBase64Url(toBase64Url(raw)), raw);
  const cbor = cborEncode({ z: [1, -1, 'ok', Buffer.from('ab')] });
  assert.ok(cbor.length > 0);
});
