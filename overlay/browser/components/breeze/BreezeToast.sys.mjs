/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeToast — Lightweight, non-animated chrome action confirmation toasts.
 *
 * Anti-Zen & Security Guarantees:
 *  - ZERO `innerHTML` / `outerHTML` (safe XHTML DOM APIs + `textContent` only).
 *  - ZERO `setInterval` / continuous animations (single bounded `setTimeout`).
 *  - WeakMap per-window state + AbortController `unload` cleanup (0 ghost windows).
 */

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const VALID_TONES = new Set(["info", "success", "warn"]);
const MIN_DURATION_MS = 800;
const MAX_DURATION_MS = 8000;
const DEFAULT_DURATION_MS = 2400;

const toastStates = new WeakMap();

function createHtmlEl(doc, tag) {
  return typeof doc.createElementNS === "function"
    ? doc.createElementNS(XHTML_NS, tag)
    : doc.createElement(tag);
}

function resolvePrefsBranch(explicitBranch) {
  if (explicitBranch !== undefined) return explicitBranch;
  return typeof Services !== "undefined" ? Services.prefs : null;
}

export function dismissToast(win) {
  if (!win) return;
  const state = toastStates.get(win);
  if (state) {
    if (state.timerId !== null && state.timerId !== undefined) {
      try {
        state.cancelTimeout(state.timerId);
      } catch {
        // ignore if window is already tearing down
      }
      state.timerId = null;
    }
    state.ac.abort();
    toastStates.delete(win);
  }
  try {
    win?.document?.getElementById("breeze-toast-container")?.remove();
  } catch {
    // ignore
  }
}

export const clearToasts = dismissToast;

export function showToast(
  win,
  message,
  { tone = "info", durationMs = DEFAULT_DURATION_MS, prefsBranch } = {}
) {
  const doc = win?.document;
  if (!doc?.documentElement || win?.closed) return false;

  const text = typeof message === "string" ? message.trim() : String(message ?? "").trim();
  if (!text) return false;

  const prefs = resolvePrefsBranch(prefsBranch);
  if (prefs && !prefs.getBoolPref("breeze.ui.showToasts", true)) {
    return false;
  }

  const safeTone = VALID_TONES.has(tone) ? tone : "info";
  const parsedDuration = Number(durationMs);
  const clampedMs = Number.isFinite(parsedDuration)
    ? Math.max(MIN_DURATION_MS, Math.min(MAX_DURATION_MS, parsedDuration))
    : DEFAULT_DURATION_MS;

  const scheduleTimeout =
    typeof win.setTimeout === "function" ? win.setTimeout.bind(win) : setTimeout;
  const cancelTimeout =
    typeof win.clearTimeout === "function" ? win.clearTimeout.bind(win) : clearTimeout;

  let state = toastStates.get(win);
  if (state?.timerId !== null && state?.timerId !== undefined) {
    try {
      state.cancelTimeout(state.timerId);
    } catch {
      // ignore
    }
    state.timerId = null;
  }

  let container = doc.getElementById("breeze-toast-container");
  if (!container) {
    container = createHtmlEl(doc, "div");
    container.id = "breeze-toast-container";
    container.className = "breeze-toast-container";
    container.setAttribute("role", "status");
    container.setAttribute("aria-live", "polite");
    container.setAttribute("aria-atomic", "true");
    doc.documentElement.appendChild(container);
  }

  let pill = doc.getElementById("breeze-toast-pill");
  if (!pill || pill.parentNode !== container) {
    pill = createHtmlEl(doc, "div");
    pill.id = "breeze-toast-pill";
    pill.className = "breeze-toast-pill";
    container.replaceChildren(pill);
  }

  pill.setAttribute("data-tone", safeTone);
  pill.textContent = text;

  if (!state) {
    const ac = new AbortController();
    win.addEventListener("unload", () => dismissToast(win), {
      once: true,
      signal: ac.signal,
    });
    state = {
      ac,
      timerId: null,
      cancelTimeout,
    };
    toastStates.set(win, state);
  } else {
    state.cancelTimeout = cancelTimeout;
  }

  state.timerId = scheduleTimeout(() => {
    const cur = toastStates.get(win);
    if (cur === state) {
      cur.timerId = null;
      dismissToast(win);
    }
  }, clampedMs);

  return true;
}
