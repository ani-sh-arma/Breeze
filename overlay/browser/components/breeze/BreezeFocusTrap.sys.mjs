/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeFocusTrap — Shared keyboard focus-trap and ARIA modal lifecycle helper
 * for Breeze floating chrome dialogs (Command Bar, Site Card, Curtain Unveil).
 *
 * Anti-Zen & Lifecycle Guarantees:
 *  - Every `addEventListener` attaches `{ signal: internalAc.signal }` (or `{ once: true }`).
 *  - Restores focus to the previously focused element on release if still connected.
 *  - Gracefully handles minimal mock DOMs in xpcshell unit tests.
 */

export const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function nodeContains(container, target) {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === "function") {
    return container.contains(target);
  }
  let cur = target;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function isElementVisible(el, win) {
  if (!el) return false;
  if (el.disabled === true) return false;
  if (el.hidden === true || el.hasAttribute?.("hidden")) return false;
  if (el.getAttribute?.("aria-disabled") === "true") return false;

  const gcs =
    typeof win?.getComputedStyle === "function"
      ? (n) => win.getComputedStyle(n)
      : typeof getComputedStyle === "function"
        ? (n) => getComputedStyle(n)
        : null;
  if (gcs) {
    try {
      const style = gcs(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) {
        return false;
      }
      if (style?.position === "fixed") {
        return true;
      }
    } catch {
      // ignore detached or mock style lookup errors
    }
  }

  if (typeof el.offsetParent !== "undefined" && el.offsetParent === null) {
    return false;
  }
  return true;
}

/**
 * Returns visible, enabled focusable elements within `container`.
 */
export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== "function") {
    return [];
  }
  const win = container.ownerDocument?.defaultView || null;
  let candidates = [];
  try {
    candidates = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
  } catch {
    return [];
  }
  return candidates.filter((el) => isElementVisible(el, win));
}

/**
 * Attaches a Tab / Shift+Tab focus trap to a modal chrome dialog container,
 * sets `aria-modal="true"` (and `role="dialog"` if missing), focuses the
 * initial target, and restores focus to `previouslyFocused` on `release()`.
 */
export function attachFocusTrap(
  container,
  { win = null, signal = null, initialFocus = null, restoreFocus = true } = {}
) {
  if (!container) {
    return { release() {} };
  }

  const doc = win?.document || container.ownerDocument || null;
  const targetWin = win || doc?.defaultView || null;
  const previouslyFocused = doc?.activeElement || null;

  container.setAttribute?.("aria-modal", "true");
  if (!container.getAttribute?.("role")) {
    container.setAttribute?.("role", "dialog");
  }

  const internalAc = new AbortController();
  let released = false;

  const release = () => {
    if (released) return;
    released = true;
    internalAc.abort();
    if (restoreFocus && previouslyFocused && previouslyFocused.isConnected !== false) {
      try {
        previouslyFocused.focus?.();
      } catch {
        // ignore detached or unfocusable element
      }
    }
  };

  if (signal) {
    if (signal.aborted) {
      released = true;
      internalAc.abort();
      return { release };
    }
    signal.addEventListener("abort", release, { once: true, signal: internalAc.signal });
  }

  const onKeyDown = (ev) => {
    if (ev.key !== "Tab" || ev.ctrlKey || ev.altKey || ev.metaKey) {
      return;
    }
    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      ev.preventDefault?.();
      try {
        container.focus?.();
      } catch {
        // ignore
      }
      return;
    }
    const active = doc?.activeElement || null;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const inside = nodeContains(container, active);

    if (ev.shiftKey) {
      if (!inside || active === first || active === container) {
        ev.preventDefault?.();
        try {
          last.focus?.();
        } catch {
          // ignore
        }
      }
    } else if (!inside || active === last) {
      ev.preventDefault?.();
      try {
        first.focus?.();
      } catch {
        // ignore
      }
    }
  };

  const eventTarget = targetWin || container;
  eventTarget.addEventListener("keydown", onKeyDown, {
    capture: true,
    signal: internalAc.signal,
  });

  const focusables = getFocusableElements(container);
  const focusTarget = initialFocus || focusables[0] || container;
  try {
    focusTarget.focus?.();
  } catch {
    // ignore
  }

  return { release };
}
