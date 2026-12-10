/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeDuskChild — Content-Process Native-First Page Darkener.
 *
 * Checks the page's real computed background luminance and `color-scheme` first:
 * if a page is already natively dark (luminance < 0.35 or dark-only color-scheme),
 * Dusk leaves it untouched so dark sites are never double-inverted.
 */

const DUSK_STYLE_ID = "breeze-dusk-style";

const ActorChildBase =
  typeof JSWindowActorChild !== "undefined" ? JSWindowActorChild : class {};

export class BreezeDuskChild extends ActorChildBase {
  handleEvent(event) {
    if (event.type === "DOMContentLoaded") {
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

  #parseOpaqueLuminance(el) {
    const win = this.contentWindow;
    if (!el || !win) return null;
    const bg = win.getComputedStyle(el)?.backgroundColor || "";
    const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/);
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number.parseFloat(m[4]) : 1;
    if (!Number.isFinite(alpha) || alpha <= 0.15) return null;
    const r = Number.parseFloat(m[1]);
    const g = Number.parseFloat(m[2]);
    const b = Number.parseFloat(m[3]);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  #applyDusk(enable, css) {
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc?.documentElement || !win) return false;

    let existing = doc.getElementById(DUSK_STYLE_ID);
    if (!enable || !css) {
      if (existing) existing.remove();
      return false;
    }

    // Temporarily disable existing Dusk stylesheet to measure the page's true native background
    if (existing) existing.disabled = true;

    let lum = this.#parseOpaqueLuminance(doc.body);
    if (lum === null) lum = this.#parseOpaqueLuminance(doc.documentElement);

    const cs = String(win.getComputedStyle(doc.documentElement)?.colorScheme || "").toLowerCase();
    const declaredDarkOnly = cs.includes("dark") && !cs.includes("light");

    if ((lum !== null && lum < 0.35) || (lum === null && declaredDarkOnly)) {
      if (existing) existing.remove();
      return false;
    }

    if (!existing) {
      existing = doc.createElement("style");
      existing.id = DUSK_STYLE_ID;
      (doc.head || doc.documentElement).appendChild(existing);
    }
    existing.disabled = false;
    existing.textContent = css;
    return true;
  }
}
