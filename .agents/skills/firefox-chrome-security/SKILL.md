---
name: firefox-chrome-security
description: Security rules for privileged Firefox chrome JavaScript/XHTML, system-principal XSS prevention, JSWindowActor untrusted message validation, about: page CSP, content sandbox, and Ubuntu 26.04 AppArmor ABI 4.0. Use whenever writing chrome JS, IPC actors, internal about: pages, or modifying security/privacy prefs.
---

# Firefox Chrome & Platform Security (Breeze)

Privileged chrome code (`chrome://`, `resource:///modules/breeze/*.sys.mjs`, `about:preferences`) runs with **System Principal** — any XSS or unsafe eval in chrome equals full arbitrary code execution on the user's machine.

## 1. Zero-Tolerance Chrome XSS Rules

1. **NEVER use unsafe DOM/HTML sinks in chrome code:**
   - Forbidden: `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `document.writeln`, `eval()`, `new Function()`, `setTimeout("string")`.
   - Use instead: `document.createElement(...)`, `element.textContent = ...`, `element.setAttribute(...)`, Fluent `document.l10n.setAttributes(el, "l10n-id", args)`, or static-literal `MozXULElement.parseXULToFragment(...)` (never interpolate user/page data!).
2. **Never construct `javascript:` or untrusted `chrome:`/`file:` URLs** from web content data.
3. **Strict CSP on custom `about:` pages:** Every custom Breeze internal document MUST enforce `default-src chrome: resource:; object-src 'none'; script-src chrome: resource:;` with zero inline scripts or inline `on*` handlers.

## 2. Hardening `JSWindowActor` Boundaries (Curtain / Dusk)

Content-process actors (`*Child.sys.mjs`) interact with hostile web pages:
1. Never trust `message.data` inside `*Parent.sys.mjs`.
2. **Validate every field strictly:**
   - Hostnames: parse via `URL` / `Services.io.newURI`, require `http:` or `https:`, reject IP-spoofing or control characters.
   - CSS selectors (Curtain): enforce max length (≤ 256 chars), reject `@import`, `url(`, `expression(`, `{`, `}`, `</style>`, newlines, and test syntax safely before persisting.
3. Never expose privileged methods or objects onto content `window` (`exportFunction` / `wrappedJSObject` is forbidden for Breeze APIs).

## 3. Non-Negotiable Runtime Security Invariants

Never weaken these Gecko defaults in `breeze-prefs.js` or patches:
- `fission.autostart = true` (Full Site Isolation)
- `security.sandbox.content.level >= 4` (Linux seccomp-bpf + userns sandbox)
- `dom.security.https_only_mode = true` (HTTPS-Only Mode)
- `privacy.globalprivacycontrol.enabled = true` (W3C GPC)
- `network.cookie.cookieBehavior = 5` (Total Cookie Protection / dFPI)
- `browser.contentblocking.category = "strict"` (Enhanced Tracking Protection Strict)
- `security.tls.version.min = 3` (TLS 1.2+ floor)

## 4. Verification

- Run `npm run audit:static` (Layer 0) to catch unsafe sinks statically.
- Run `npm run verify:compliance` (Layer 5) to verify content-to-chrome isolation (`ChromeUtils`, `Components`, `Services` are `undefined` in content), runtime sandbox/Fission/HTTPS-Only prefs, and AppArmor profile validity.
