/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const {
  BREEZE_FTL_RESOURCE,
  BREEZE_FALLBACK_STRINGS,
  formatBreezeString,
  setBreezeL10nText,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeL10n.sys.mjs");

const {
  FOCUSABLE_SELECTOR,
  getFocusableElements,
  attachFocusTrap,
} = ChromeUtils.importESModule("resource:///modules/breeze/BreezeFocusTrap.sys.mjs");

const CORE_L10N_IDS = [
  // Command Bar
  "breeze-cmd-title",
  "breeze-cmd-placeholder",
  "breeze-cmd-empty",
  "breeze-cmd-esc",
  // Site Card
  "breeze-sitecard-title",
  "breeze-sitecard-internal",
  "breeze-sitecard-close",
  "breeze-sitecard-shield",
  "breeze-sitecard-dusk",
  "breeze-sitecard-curtain",
  "breeze-sitecard-awake",
  "breeze-sitecard-permissions",
  "breeze-sitecard-settings",
  "breeze-sitecard-hide",
  "breeze-sitecard-unveil",
  "breeze-sitecard-manage",
  // Curtain Unveil Panel
  "breeze-unveil-title",
  "breeze-unveil-close",
  "breeze-unveil-empty",
  "breeze-unveil-restore",
  "breeze-unveil-clear-all",
  // Space Editor
  "breeze-space-edit-title",
  "breeze-space-save",
  "breeze-space-delete",
  "breeze-space-new",
  // Link Peek
  "breeze-peek-title",
  "breeze-peek-open-tab",
  "breeze-peek-open-split",
  "breeze-peek-close",
  // Tab Archive
  "breeze-archive-heading",
  "breeze-archive-empty",
  "breeze-archive-restore",
  "breeze-archive-clear",
  // Updater
  "breeze-update-available",
  "breeze-update-download",
  "breeze-update-dismiss",
  "breeze-update-check",
  // Welcome Onboarding
  "breeze-welcome-title",
  "breeze-welcome-subtitle",
  "breeze-welcome-start",
  "breeze-welcome-skip",
  "breeze-welcome-import",
];

function makeMockFocusNode(doc, tagName, id = "", opts = {}) {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();

  const el = {
    tagName,
    id,
    ownerDocument: doc,
    parentNode: null,
    children,
    disabled: Boolean(opts.disabled),
    hidden: Boolean(opts.hidden),
    isConnected: true,
    textContent: "",
    focusCount: 0,
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode || null;
      }
      return false;
    },
    focus() {
      el.focusCount++;
      doc.activeElement = el;
    },
    querySelectorAll(selector) {
      if (selector !== FOCUSABLE_SELECTOR) return [];
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          const isFocusableTag =
            c.tagName === "button" ||
            c.tagName === "input" ||
            c.tagName === "select" ||
            c.tagName === "textarea" ||
            c.hasAttribute("href") ||
            (c.hasAttribute("tabindex") && c.getAttribute("tabindex") !== "-1");
          if (isFocusableTag && !c.disabled) {
            out.push(c);
          }
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    addEventListener(type, fn, listenerOpts = {}) {
      if (listenerOpts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      const entry = { fn, once: Boolean(listenerOpts?.once) };
      listeners.get(type).add(entry);
      if (listenerOpts?.signal) {
        listenerOpts.signal.addEventListener(
          "abort",
          () => listeners.get(type)?.delete(entry),
          { once: true }
        );
      }
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.once) set.delete(entry);
        entry.fn(ev);
      }
    },
    _listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };

  if (Object.prototype.hasOwnProperty.call(opts, "offsetParent")) {
    el.offsetParent = opts.offsetParent;
  }
  if (opts.ariaDisabled) {
    el.setAttribute("aria-disabled", "true");
  }
  return el;
}

function makeKeyEvent(key, extra = {}) {
  let prevented = false;
  return {
    type: "keydown",
    key,
    shiftKey: Boolean(extra.shiftKey),
    ctrlKey: Boolean(extra.ctrlKey),
    altKey: Boolean(extra.altKey),
    metaKey: Boolean(extra.metaKey),
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
  };
}

add_task(function test_breeze_l10n_fallbacks_and_override() {
  Assert.equal(BREEZE_FTL_RESOURCE, "branding/breeze.ftl", "FTL resource path matches jar.mn");
  Assert.ok(Object.isFrozen(BREEZE_FALLBACK_STRINGS), "Fallback string map is frozen");

  for (const id of CORE_L10N_IDS) {
    Assert.ok(
      Object.prototype.hasOwnProperty.call(BREEZE_FALLBACK_STRINGS, id) &&
        typeof BREEZE_FALLBACK_STRINGS[id] === "string" &&
        BREEZE_FALLBACK_STRINGS[id].length > 0,
      `Fallback string exists for ${id}`
    );
  }

  const nullL10n = { formatValueSync: () => null };
  Assert.equal(
    formatBreezeString("breeze-update-available", { version: "1.4.0" }, nullL10n),
    "Breeze 1.4.0 is available",
    "Substitutes { $version } placeholder in fallback"
  );
  Assert.equal(
    formatBreezeString("breeze-unveil-title-host", { host: "example.com" }, nullL10n),
    "Hidden on example.com",
    "Substitutes { $host } placeholder in fallback"
  );
  Assert.equal(
    formatBreezeString("breeze-update-available", {}, nullL10n),
    "Breeze { $version } is available",
    "Missing param preserves placeholder"
  );
  Assert.equal(
    formatBreezeString("breeze-nonexistent-id", {}, nullL10n),
    "breeze-nonexistent-id",
    "Unknown ID falls back to ID itself"
  );

  const customOverride = {
    formatValueSync(id, args) {
      if (id === "breeze-update-available") {
        return `OVERRIDE:${args.version}`;
      }
      throw new Error("boom");
    },
  };
  Assert.equal(
    formatBreezeString("breeze-update-available", { version: "2.0.0" }, customOverride),
    "OVERRIDE:2.0.0",
    "Custom l10nOverride takes precedence"
  );
  Assert.equal(
    formatBreezeString("breeze-cmd-esc", {}, customOverride),
    "Esc",
    "Throwing l10nOverride falls back cleanly"
  );

  const doc = { activeElement: null };
  const label = makeMockFocusNode(doc, "span", "lbl");
  const written = setBreezeL10nText(label, "breeze-cmd-title");
  Assert.equal(label.getAttribute("data-l10n-id"), "breeze-cmd-title");
  Assert.equal(label.textContent, written);
  Assert.ok(written.length > 0, "setBreezeL10nText writes non-empty textContent");
});

add_task(function test_breeze_focus_trap_wrap_and_restore() {
  Assert.ok(FOCUSABLE_SELECTOR.includes("button:not([disabled])"));
  Assert.ok(FOCUSABLE_SELECTOR.includes('[tabindex]:not([tabindex="-1"])'));

  const doc = { activeElement: null };
  const winTarget = makeMockFocusNode(doc, "window", "win");
  const win = {
    document: doc,
    addEventListener: (type, fn, opts) => winTarget.addEventListener(type, fn, opts),
  };

  const triggerBtn = makeMockFocusNode(doc, "button", "trigger");
  triggerBtn.focus();
  Assert.equal(doc.activeElement, triggerBtn);

  const dialog = makeMockFocusNode(doc, "div", "dialog");
  const firstBtn = makeMockFocusNode(doc, "button", "first");
  const middleInput = makeMockFocusNode(doc, "input", "middle");
  const disabledBtn = makeMockFocusNode(doc, "button", "disabled", { disabled: true });
  const hiddenBtn = makeMockFocusNode(doc, "button", "hidden", { hidden: true });
  const ariaDisabledBtn = makeMockFocusNode(doc, "button", "aria-disabled", {
    ariaDisabled: true,
  });
  const nullOffsetBtn = makeMockFocusNode(doc, "button", "null-offset", {
    offsetParent: null,
  });
  const lastBtn = makeMockFocusNode(doc, "button", "last");

  dialog.appendChild(firstBtn);
  dialog.appendChild(middleInput);
  dialog.appendChild(disabledBtn);
  dialog.appendChild(hiddenBtn);
  dialog.appendChild(ariaDisabledBtn);
  dialog.appendChild(nullOffsetBtn);
  dialog.appendChild(lastBtn);

  const focusables = getFocusableElements(dialog);
  Assert.deepEqual(
    focusables.map((el) => el.id),
    ["first", "middle", "last"],
    "getFocusableElements filters disabled, hidden, aria-disabled, and null-offsetParent nodes"
  );

  const ac = new AbortController();
  attachFocusTrap(dialog, { win, signal: ac.signal, initialFocus: firstBtn });

  Assert.equal(dialog.getAttribute("aria-modal"), "true", "Sets aria-modal=true");
  Assert.equal(dialog.getAttribute("role"), "dialog", "Sets default role=dialog");
  Assert.equal(doc.activeElement, firstBtn, "Focuses initialFocus target");
  Assert.equal(winTarget._listenerCount("keydown"), 1, "Attaches single keydown listener");

  // Shift+Tab from first -> wraps to last
  const shiftTabFirst = makeKeyEvent("Tab", { shiftKey: true });
  winTarget.dispatchEvent(shiftTabFirst);
  Assert.ok(shiftTabFirst.defaultPrevented, "Shift+Tab on first prevents default");
  Assert.equal(doc.activeElement, lastBtn, "Shift+Tab wraps from first to last");

  // Tab from last -> wraps to first
  const tabLast = makeKeyEvent("Tab");
  winTarget.dispatchEvent(tabLast);
  Assert.ok(tabLast.defaultPrevented, "Tab on last prevents default");
  Assert.equal(doc.activeElement, firstBtn, "Tab wraps from last to first");

  // Tab on middle element does not intercept
  middleInput.focus();
  const tabMiddle = makeKeyEvent("Tab");
  winTarget.dispatchEvent(tabMiddle);
  Assert.ok(!tabMiddle.defaultPrevented, "Tab on middle element left to native focus order");

  // Ctrl+Tab is not trapped
  lastBtn.focus();
  const ctrlTab = makeKeyEvent("Tab", { ctrlKey: true });
  winTarget.dispatchEvent(ctrlTab);
  Assert.ok(!ctrlTab.defaultPrevented, "Ctrl+Tab is ignored by focus trap");

  // Aborting signal removes listener and restores focus to previouslyFocused
  ac.abort();
  Assert.equal(winTarget._listenerCount("keydown"), 0, "Abort removes keydown listener");
  Assert.equal(doc.activeElement, triggerBtn, "Abort restores focus to previous element");

  // Detached previouslyFocused does not steal focus on release
  const detachedTrigger = makeMockFocusNode(doc, "button", "detached");
  detachedTrigger.focus();
  detachedTrigger.isConnected = false;
  const emptyDialog = makeMockFocusNode(doc, "div", "empty-dialog");
  emptyDialog.setAttribute("role", "alertdialog");
  const trap2 = attachFocusTrap(emptyDialog, { win });
  Assert.equal(emptyDialog.getAttribute("role"), "alertdialog", "Preserves existing role");
  Assert.equal(doc.activeElement, emptyDialog, "Empty dialog focuses container itself");
  const tabEmpty = makeKeyEvent("Tab");
  winTarget.dispatchEvent(tabEmpty);
  Assert.ok(tabEmpty.defaultPrevented, "Empty dialog prevents Tab escape");
  const focusBeforeRelease = detachedTrigger.focusCount;
  trap2.release();
  Assert.equal(
    detachedTrigger.focusCount,
    focusBeforeRelease,
    "Does not restore focus to disconnected element"
  );
  Assert.equal(winTarget._listenerCount("keydown"), 0, "release() removes keydown listener");
});
