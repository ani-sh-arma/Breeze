/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeLinkPeekChild — Content-Process Modified Link Click Classifier.
 *
 * Security & Anti-Zen Guarantees:
 *  - Pure declarative event binding (`click` & `keydown` with `capture: true`) via
 *    `ChromeUtils.registerWindowActor` — zero manual `addEventListener` calls.
 *  - Strictly read-only inspection of `event.composedPath()` / `event.target`.
 *  - Never exposes properties or functions onto content `window`.
 *  - Parent re-validates every forwarded URL and pref before acting.
 */

const ActorChildBase =
  typeof JSWindowActorChild !== "undefined" ? JSWindowActorChild : class {};

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function getNodeTag(node) {
  return String(node?.tagName || node?.localName || "").toUpperCase();
}

function isEditableNode(node) {
  if (!node || typeof node !== "object") {
    return false;
  }
  const tag = getNodeTag(node);
  if (EDITABLE_TAGS.has(tag)) {
    return true;
  }
  if (node.isContentEditable === true) {
    return true;
  }
  if (typeof node.getAttribute === "function") {
    const ce = node.getAttribute("contenteditable");
    if (ce !== null && ce !== undefined) {
      const normalized = String(ce).trim().toLowerCase();
      if (normalized === "" || normalized === "true" || normalized === "plaintext-only") {
        return true;
      }
    }
  }
  return false;
}

function getClickPath(event) {
  if (typeof event?.composedPath === "function") {
    const path = event.composedPath();
    if (Array.isArray(path) && path.length > 0) {
      return path;
    }
  }
  const path = [];
  let cur = event?.target || null;
  const seen = new Set();
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    path.push(cur);
    cur = cur.parentNode || cur.host || null;
  }
  return path;
}

function hasDownloadAttr(anchor) {
  if (typeof anchor?.hasAttribute === "function" && anchor.hasAttribute("download")) {
    return true;
  }
  if (typeof anchor?.download === "string" && anchor.download.length > 0) {
    return true;
  }
  if (anchor?.download === true) {
    return true;
  }
  return false;
}

function getAnchorHref(anchor) {
  if (typeof anchor?.href === "string" && anchor.href.length > 0) {
    return anchor.href;
  }
  if (typeof anchor?.getAttribute === "function") {
    const raw = anchor.getAttribute("href");
    if (typeof raw === "string" && raw.length > 0) {
      return raw;
    }
  }
  return "";
}

/**
 * Classifies a click event for Breeze Link Peek (`Shift+Click`) or
 * Quick Split View (`Alt+Click`).
 *
 * Returns `{ action: "peek" | "split", url: string }` or `null`.
 */
export function classifyLinkClick(event) {
  if (
    !event ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey
  ) {
    return null;
  }

  const action =
    event.shiftKey && !event.altKey
      ? "peek"
      : event.altKey && !event.shiftKey
        ? "split"
        : null;
  if (!action) {
    return null;
  }

  const path = getClickPath(event);
  let anchor = null;

  for (const node of path) {
    if (!node || typeof node !== "object") {
      continue;
    }
    if (isEditableNode(node)) {
      return null;
    }
    if (!anchor && getNodeTag(node) === "A") {
      const candidateHref = getAnchorHref(node);
      if (candidateHref) {
        anchor = node;
      }
    }
  }

  if (!anchor || hasDownloadAttr(anchor)) {
    return null;
  }

  const rawHref = getAnchorHref(anchor).trim();
  if (!rawHref) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawHref);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  return { action, url: parsed.href };
}

export class BreezeLinkPeekChild extends ActorChildBase {
  handleEvent(event) {
    if (!event) {
      return;
    }
    if (event.type === "keydown") {
      if (event.key !== "Escape" || event.isComposing) {
        return;
      }
      try {
        // Parent strictly validates embedderElement?.id === "breeze-peek-browser"
        // before dismissing Link Peek so normal web tabs keep standard Escape handling.
        this.sendAsyncMessage?.("BreezeLinkPeek:Escape", {});
      } catch {
        // Actor may be shutting down.
      }
      return;
    }
    if (event.type !== undefined && event.type !== "click") {
      return;
    }
    const res = classifyLinkClick(event);
    if (!res) {
      return;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    try {
      this.sendAsyncMessage?.("BreezeLinkPeek:Action", res);
    } catch {
      // Actor may be shutting down.
    }
  }
}
