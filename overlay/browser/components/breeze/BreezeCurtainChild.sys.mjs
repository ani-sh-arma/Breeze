/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * BreezeCurtainChild — Content-Process Element Zapper & CSP-Proof CSS Injector.
 *
 * Security & Anti-Zen Guarantees:
 *  - Uses `windowUtils.loadSheetUsingURIString(..., USER_SHEET)` so strict page CSP
 *    (`style-src 'self'`) cannot block veils and page DOM scripts cannot tamper with them.
 *  - Zero MutationObserver overhead; applies CSS once on DOMContentLoaded / BFCache pageshow.
 *  - Never exposes any property or function onto content `window` (`wrappedJSObject` untouched).
 *  - Picker listeners strictly scoped with AbortController and torn down on pick, Escape, or didDestroy.
 */

const CURTAIN_BOX_ID = "breeze-curtain-picker-box";
const CURTAIN_HUD_ID = "breeze-curtain-picker-hud";

const ActorChildBase =
  typeof JSWindowActorChild !== "undefined" ? JSWindowActorChild : class {};

export class BreezeCurtainChild extends ActorChildBase {
  #pickerAc = null;
  #pickerBox = null;
  #pickerHud = null;
  #currentTarget = null;
  #activeSheetUri = null;

  handleEvent(event) {
    if (event.type === "DOMContentLoaded" || (event.type === "pageshow" && event.persisted)) {
      this.#requestAndApplyCss();
    }
  }

  receiveMessage(message) {
    switch (message.name) {
      case "BreezeCurtain:ApplyCss":
        this.#applyCss(typeof message.data?.css === "string" ? message.data.css : "");
        return true;
      case "BreezeCurtain:StartPicker":
        this.#startPicker();
        return true;
      case "BreezeCurtain:StopPicker":
        this.#stopPicker();
        return true;
      default:
        return null;
    }
  }

  didDestroy() {
    this.#stopPicker();
    this.#removeActiveSheet();
  }

  async #requestAndApplyCss() {
    try {
      const res = await this.sendQuery("BreezeCurtain:GetCss", {});
      if (res && typeof res.css === "string") {
        this.#applyCss(res.css);
      }
    } catch {
      // ignore if actor destroyed during navigation
    }
  }

  #removeActiveSheet() {
    if (!this.#activeSheetUri) return;
    const wu = this.contentWindow?.windowUtils;
    if (wu && typeof wu.removeSheetUsingURIString === "function") {
      try {
        wu.removeSheetUsingURIString(this.#activeSheetUri, wu.USER_SHEET);
      } catch {
        // ignore if already detached or window closing
      }
    }
    this.#activeSheetUri = null;
  }

  #applyCss(css) {
    const wu = this.contentWindow?.windowUtils;
    if (!wu || typeof wu.loadSheetUsingURIString !== "function") return;

    this.#removeActiveSheet();
    if (!css) return;

    const uriStr = `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;
    try {
      wu.loadSheetUsingURIString(uriStr, wu.USER_SHEET);
      this.#activeSheetUri = uriStr;
    } catch {
      this.#activeSheetUri = null;
    }
  }

  #escapeIdent(val) {
    const cssApi = this.contentWindow?.CSS;
    if (cssApi && typeof cssApi.escape === "function") {
      return cssApi.escape(val);
    }
    return String(val).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  #computeSelector(el) {
    const doc = this.document;
    if (!doc || !el || el.nodeType !== 1) return "";
    const isUnique = (sel) => {
      try {
        return doc.querySelectorAll(sel).length === 1;
      } catch {
        return false;
      }
    };

    if (el.id) {
      const byId = `#${this.#escapeIdent(el.id)}`;
      if (isUnique(byId)) return byId;
    }

    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== doc.documentElement) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${this.#escapeIdent(cur.id)}`);
        break;
      }
      const classes = Array.from(cur.classList || [])
        .filter((c) => c.length > 1 && c.length < 40)
        .slice(0, 2);
      if (classes.length) {
        part += "." + classes.map((c) => this.#escapeIdent(c)).join(".");
      }
      if (cur.parentElement) {
        const sameTagSibs = Array.from(cur.parentElement.children).filter(
          (s) => s.tagName === cur.tagName
        );
        if (sameTagSibs.length > 1) {
          part += `:nth-of-type(${sameTagSibs.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      if (isUnique(parts.join(" > "))) break;
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  #startPicker() {
    this.#stopPicker();
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc?.documentElement || !win) return;

    const ac = new AbortController();
    this.#pickerAc = ac;

    const box = doc.createElement("div");
    box.id = CURTAIN_BOX_ID;
    box.style.boxSizing = "border-box";
    box.style.position = "fixed";
    box.style.pointerEvents = "none";
    box.style.zIndex = "2147483647";
    box.style.border = "2px solid #2f81f7";
    box.style.backgroundColor = "rgba(47, 129, 247, 0.14)";
    box.style.borderRadius = "6px";
    box.style.display = "none";
    doc.documentElement.appendChild(box);
    this.#pickerBox = box;

    const updateBox = (el) => {
      if (!el || !this.#pickerBox) {
        if (this.#pickerBox) this.#pickerBox.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      this.#pickerBox.style.display = "block";
      this.#pickerBox.style.left = `${r.left}px`;
      this.#pickerBox.style.top = `${r.top}px`;
      this.#pickerBox.style.width = `${r.width}px`;
      this.#pickerBox.style.height = `${r.height}px`;
    };

    const onMove = (ev) => {
      const el = doc.elementFromPoint(ev.clientX, ev.clientY);
      if (
        !el ||
        el === box ||
        el === this.#pickerHud ||
        el === doc.documentElement ||
        el === doc.body
      ) {
        this.#currentTarget = null;
        updateBox(null);
        return;
      }
      this.#currentTarget = el;
      updateBox(el);
    };

    const hud = doc.createElement("div");
    hud.id = CURTAIN_HUD_ID;
    hud.textContent = "Breeze Curtain — Click an element to hide · Esc to cancel";
    hud.style.cssText =
      "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
      "pointer-events:none;background:#161b22;color:#e6edf3;border:1px solid #30363d;" +
      "border-radius:8px;padding:6px 14px;font:500 12px/1.4 system-ui,sans-serif;" +
      "box-shadow:0 8px 24px rgba(0,0,0,0.45);";
    doc.documentElement.appendChild(hud);
    this.#pickerHud = hud;

    const blockPointer = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };

    const onClick = (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const target = this.#currentTarget;
      let picked = false;
      if (target) {
        const selector = this.#computeSelector(target);
        const label = (target.innerText || target.getAttribute("aria-label") || target.tagName)
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 48);
        const r = target.getBoundingClientRect();
        const note = `${Math.round(r.width)}x${Math.round(r.height)}`;
        if (selector) {
          picked = true;
          this.sendQuery("BreezeCurtain:Picked", { selector, label, note }).catch(() => {});
        }
      }
      if (!picked) {
        try {
          this.sendAsyncMessage("BreezeCurtain:PickerStopped", {});
        } catch {}
      }
      this.#stopPicker();
    };

    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        try {
          this.sendAsyncMessage("BreezeCurtain:PickerStopped", {});
        } catch {}
        this.#stopPicker();
      }
    };

    const onScroll = () => {
      if (this.#currentTarget) updateBox(this.#currentTarget);
    };

    win.addEventListener("mousemove", onMove, { capture: true, signal: ac.signal });
    win.addEventListener("pointerdown", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("pointerup", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("mousedown", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("mouseup", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("auxclick", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("contextmenu", blockPointer, { capture: true, signal: ac.signal });
    win.addEventListener("click", onClick, { capture: true, signal: ac.signal });
    win.addEventListener("keydown", onKeyDown, { capture: true, signal: ac.signal });
    win.addEventListener("scroll", onScroll, { capture: true, signal: ac.signal });
    win.addEventListener("resize", onScroll, { capture: true, signal: ac.signal });
  }

  #stopPicker() {
    if (this.#pickerAc) {
      this.#pickerAc.abort();
      this.#pickerAc = null;
    }
    if (this.#pickerBox) {
      try {
        this.#pickerBox.remove();
      } catch {
        // ignore
      }
      this.#pickerBox = null;
    }
    if (this.#pickerHud) {
      try {
        this.#pickerHud.remove();
      } catch {
        // ignore
      }
      this.#pickerHud = null;
    }
    this.#currentTarget = null;
  }
}
