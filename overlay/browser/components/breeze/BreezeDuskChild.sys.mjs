/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeDuskChild — Content-Process Native-First Page Darkener.
 *
 * Checks real computed background luminance across body, html, primary layout containers,
 * and modern CSS Color 4 formats (`oklch`, `oklab`, `color(srgb ...)`), plus `color-scheme`.
 * Uses `windowUtils.loadSheetUsingURIString(..., USER_SHEET)` to bypass strict page CSP
 * and avoid DOM `<style>` node collisions.
 */

const ActorChildBase =
  typeof JSWindowActorChild !== "undefined" ? JSWindowActorChild : class {};

export class BreezeDuskChild extends ActorChildBase {
  #activeSheetUri = null;

  handleEvent(event) {
    if (event.type === "DOMContentLoaded" || (event.type === "pageshow" && event.persisted)) {
      this.#queryAndApply();
    }
  }

  receiveMessage(message) {
    if (message.name === "BreezeDusk:Apply") {
      const applied = this.#applyDusk(
        Boolean(message.data?.enable),
        typeof message.data?.css === "string" ? message.data.css : ""
      );
      return { applied };
    }
    return null;
  }

  didDestroy() {
    this.#removeActiveSheet();
  }

  async #queryAndApply() {
    try {
      const res = await this.sendQuery("BreezeDusk:Query", {});
      if (res && res.enable && typeof res.css === "string") {
        this.#applyDusk(true, res.css);
      }
    } catch {
      // ignore if actor torn down
    }
  }

  #removeActiveSheet() {
    if (!this.#activeSheetUri) return;
    const wu = this.contentWindow?.windowUtils;
    if (wu && typeof wu.removeSheetUsingURIString === "function") {
      try {
        wu.removeSheetUsingURIString(this.#activeSheetUri, wu.USER_SHEET);
      } catch {
        // ignore
      }
    }
    this.#activeSheetUri = null;
  }

  #parseColorToRgba(bg) {
    if (!bg || bg === "transparent") return null;
    const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
    if (m) {
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith("%") ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
      }
      return {
        r: Number.parseFloat(m[1]),
        g: Number.parseFloat(m[2]),
        b: Number.parseFloat(m[3]),
        a,
      };
    }

    // Modern CSS Color 4 fallback (oklch, oklab, color(srgb ...), lab, lch, color-mix)
    try {
      const doc = this.document;
      if (!doc) return null;
      const canvas = doc.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
    } catch {
      return null;
    }
  }

  #parseOpaqueLuminance(el) {
    const win = this.contentWindow;
    if (!el || !win) return null;
    const bg = win.getComputedStyle(el)?.backgroundColor || "";
    const parsed = this.#parseColorToRgba(bg);
    if (!parsed || !Number.isFinite(parsed.a) || parsed.a <= 0.15) return null;
    return (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255;
  }

  #samplePageLuminance() {
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc || !win) return null;
    const candidates = [
      doc.body,
      doc.documentElement,
      doc.querySelector("#root, #app, #__next, main, [role='main']"),
    ];
    for (const el of candidates) {
      const lum = this.#parseOpaqueLuminance(el);
      if (lum !== null) return lum;
    }
    try {
      const centerEl = doc.elementFromPoint(
        Math.max(1, Math.floor((win.innerWidth || 800) / 2)),
        Math.max(1, Math.floor((win.innerHeight || 600) / 2))
      );
      if (centerEl) return this.#parseOpaqueLuminance(centerEl);
    } catch {
      // ignore
    }
    return null;
  }

  #applyDusk(enable, css) {
    const doc = this.document;
    const win = this.contentWindow;
    const wu = win?.windowUtils;
    if (!doc?.documentElement || !win || !wu) return false;

    // Temporarily remove active sheet so we inspect the page's true native background luminance
    this.#removeActiveSheet();
    if (!enable || !css) {
      return false;
    }

    const lum = this.#samplePageLuminance();
    const cs = String(win.getComputedStyle(doc.documentElement)?.colorScheme || "").toLowerCase();
    const systemPrefersDark = win.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
    const declaredDark =
      (cs.includes("dark") && !cs.includes("light")) ||
      (cs.includes("dark") && systemPrefersDark);

    if ((lum !== null && lum < 0.35) || (lum === null && declaredDark)) {
      return false;
    }

    const uriStr = `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;
    try {
      wu.loadSheetUsingURIString(uriStr, wu.USER_SHEET);
      this.#activeSheetUri = uriStr;
      return true;
    } catch {
      this.#activeSheetUri = null;
      return false;
    }
  }
}
