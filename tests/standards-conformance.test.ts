import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');

test('Standards [Electron/CSP]: renderer index.html enforces strict CSP without inline scripts', () => {
  const srcHtml = fs.readFileSync(path.join(SRC, 'renderer', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(ROOT, 'dist', 'renderer', 'index.html'), 'utf8');

  for (const html of [srcHtml, distHtml]) {
    assert.match(html, /http-equiv="Content-Security-Policy"/i);
    assert.match(html, /default-src 'self'/);
    assert.match(html, /script-src 'self'/);
    assert.match(html, /object-src 'none'/);
    assert.match(html, /base-uri 'none'/);
    assert.equal(/unsafe-eval/i.test(html), false);
    // No inline <script> bodies
    const scriptTags = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi));
    assert.ok(scriptTags.length >= 2);
    for (const m of scriptTags) {
      assert.equal(m[1].trim(), '', 'Inline <script> body violates strict script-src self CSP');
    }
  }
});

test('Standards [Electron/XSS]: renderer sources have zero eval, new Function, inline handlers, or javascript: URLs', () => {
  const rendererDir = path.join(SRC, 'renderer');
  for (const file of fs.readdirSync(rendererDir)) {
    if (!file.endsWith('.ts') && !file.endsWith('.html')) continue;
    const text = fs.readFileSync(path.join(rendererDir, file), 'utf8');
    assert.equal(/\beval\s*\(/.test(text), false, `Found eval() in ${file}`);
    assert.equal(/\bnew\s+Function\s*\(/.test(text), false, `Found new Function() in ${file}`);
    assert.equal(/\bjavascript:/i.test(text), false, `Found javascript: in ${file}`);
    assert.equal(/\son(?:click|load|error|input|change|submit|keydown)=["']/i.test(text), false, `Found inline handler in ${file}`);
  }
});

test('Standards [Electron/Chromium Isolation]: all BrowserWindow/WebContentsView enable contextIsolation & sandbox and disable nodeIntegration', () => {
  const bwSrc = fs.readFileSync(path.join(SRC, 'main', 'browser-window.ts'), 'utf8');
  const webPrefBlocks = Array.from(bwSrc.matchAll(/webPreferences:\s*\{([\s\S]*?)\}/g));
  assert.ok(webPrefBlocks.length >= 5, 'Expected at least 5 webPreferences blocks (chrome, overlay, tab, peek, sidePanel, popup)');

  for (const match of webPrefBlocks) {
    const block = match[1];
    assert.match(block, /contextIsolation:\s*true/);
    assert.match(block, /nodeIntegration:\s*false/);
    assert.match(block, /sandbox:\s*true/);
    assert.equal(/webSecurity:\s*false/.test(block), false);
    assert.equal(/allowRunningInsecureContent:\s*true/.test(block), false);
    assert.equal(/experimentalFeatures:\s*true/.test(block), false);
  }

  // Chrome & overlay webContents navigation lockdown and IPC sender verification
  assert.match(bwSrc, /lockChromeWebContents/);
  assert.match(bwSrc, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(bwSrc, /isAllowedWebNavigationUrl/);

  // Chromium web platform handlers: unload protection, cert errors, HTTP auth, fullscreen, displayMedia
  assert.match(bwSrc, /will-prevent-unload/);
  assert.match(bwSrc, /certificate-error/);
  assert.match(bwSrc, /'login'/);
  assert.match(bwSrc, /setDisplayMediaRequestHandler/);
  assert.match(bwSrc, /enter-html-full-screen/);

  const indexSrc = fs.readFileSync(path.join(SRC, 'main', 'index.ts'), 'utf8');
  assert.match(indexSrc, /isPrivilegedChromeSender/);
  assert.match(indexSrc, /--private/);
});

test('Standards [W3C GPC & WebAuthn & Permissions]: GPC DOM + HTTP header and secure context modules are wired', () => {
  const pagePreload = fs.readFileSync(path.join(SRC, 'preload', 'page.ts'), 'utf8');
  assert.match(pagePreload, /globalPrivacyControl/);
  assert.match(pagePreload, /PublicKeyCredential/);
  assert.match(pagePreload, /userAgentData/);

  const shieldSrc = fs.readFileSync(path.join(SRC, 'main', 'shield.ts'), 'utf8');
  assert.match(shieldSrc, /Sec-GPC/);
  assert.match(shieldSrc, /Sec-CH-UA/);

  const permsSrc = fs.readFileSync(path.join(SRC, 'main', 'permissions.ts'), 'utf8');
  assert.match(permsSrc, /isSecureOrigin/);
});

test('Standards [Linux XDG & Freedesktop & Ubuntu 26 AppArmor]: desktop entry, AppArmor ABI 4.0, and dist assets valid', () => {
  const desktop = fs.readFileSync(path.join(ROOT, 'packaging', 'ubuntu26', 'breeze-browser.desktop'), 'utf8');
  assert.match(desktop, /^\[Desktop Entry\]/m);
  assert.match(desktop, /^Type=Application$/m);
  assert.match(desktop, /^Categories=.*WebBrowser;/m);
  assert.match(desktop, /^MimeType=.*text\/html;.*x-scheme-handler\/http;x-scheme-handler\/https;/m);
  assert.match(desktop, /^Exec=\/opt\/breeze-browser\/breeze-browser %U$/m);

  const apparmor = fs.readFileSync(path.join(ROOT, 'packaging', 'ubuntu26', 'breeze-browser.apparmor'), 'utf8');
  assert.match(apparmor, /abi <abi\/4\.0>/);
  assert.match(apparmor, /\buserns,/);

  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'main', 'index.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'preload', 'chrome.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'preload', 'page.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'renderer', 'app.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'renderer', 'cjs-shim.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'dist', 'renderer', 'styles.css')), true);
});
