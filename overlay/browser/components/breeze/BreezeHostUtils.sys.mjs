/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeHostUtils — Canonical HTTP(S) host normalization shared across
 * BreezeShield, BreezeCurtain, BreezeDusk, and BreezeTabSleep.
 */

const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i;
const WWW_MULTI_LABEL_RE = /^www\.(?=[^.]+\.[^.]+$)/i;

/**
 * Extracts a canonical lowercase HTTP(S) hostname from either a URL or bare host[:port].
 * Safely handles IPv6 literals (e.g. "[::1]:8080" -> "[::1]"), trailing DNS dots,
 * and rejects non-HTTP(S) schemes (about:, chrome:, file:, blob:, data:, etc.).
 * Preserves "www.com" instead of stripping to a bare TLD.
 */
export function normalizeHttpHost(raw, { stripWww = true } = {}) {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return "";

  const lower = trimmed.toLowerCase();
  let urlToParse;
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    urlToParse = trimmed;
  } else if (SCHEME_PREFIX_RE.test(trimmed)) {
    // Reject non-HTTP(S) schemes such as about:, chrome:, file:, data:, blob:, javascript:, moz-extension:
    return "";
  } else {
    // Bare host or host:port/path or bare IPv6 (e.g. "::1" -> wrap in brackets if >=2 colons without brackets)
    const bareCandidate =
      !trimmed.startsWith("[") && (trimmed.match(/:/g)?.length || 0) >= 2 && !trimmed.includes("/")
        ? `[${trimmed}]`
        : trimmed;
    urlToParse = `http://${bareCandidate}`;
  }

  try {
    const u = new URL(urlToParse);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return "";
    }
    let host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (!host) return "";
    if (stripWww && !host.startsWith("[")) {
      host = host.replace(WWW_MULTI_LABEL_RE, "");
    }
    return host;
  } catch {
    return "";
  }
}
