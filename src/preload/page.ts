import { contextBridge, ipcRenderer } from 'electron';

// Minimal isolated preload bridge for web pages.
// Keeps Search invisible to page scripts while supporting:
// - Hovered link status line
// - Shift+click Peek
// - Hide Elements picker bridge
// - Password field autofill offer & submit capture
contextBridge.exposeInMainWorld('__searchBridge', {
  send: (channel: string, payload: unknown) => {
    const allowed = new Set([
      'curtain:picked',
      'curtain:cancelled',
      'page:hoverLink',
      'page:peek',
      'page:loginFocus',
      'page:loginSubmit',
      'page:scroll',
      'page:shortcut',
    ]);
    if (allowed.has(channel)) {
      ipcRenderer.send(channel, payload);
    }
  },
});

let hoverPill: HTMLDivElement | null = null;
function showHoverPill(href: string): void {
  if (!href) {
    if (hoverPill) hoverPill.style.display = 'none';
    return;
  }
  if (!hoverPill && document.documentElement) {
    hoverPill = document.createElement('div');
    hoverPill.style.cssText =
      'position:fixed;left:12px;bottom:10px;z-index:2147483646;max-width:440px;padding:3px 9px;border-radius:7px;background:rgba(28,28,28,0.88);color:#f3f3f3;font:11.5px/1.4 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,0.2);';
    document.documentElement.appendChild(hoverPill);
  }
  if (hoverPill) {
    hoverPill.textContent = href;
    hoverPill.style.display = 'block';
  }
}

window.addEventListener(
  'mouseover',
  (e) => {
    const target = e.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    showHoverPill(anchor ? anchor.href : '');
  },
  { passive: true, capture: true }
);

window.addEventListener(
  'click',
  (e) => {
    if (!e.shiftKey || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || !anchor.href) return;
    if (anchor.href.startsWith('http://') || anchor.href.startsWith('https://')) {
      e.preventDefault();
      e.stopPropagation();
      ipcRenderer.send('page:peek', anchor.href);
    }
  },
  { capture: true }
);

let scrollTimer: ReturnType<typeof setTimeout> | null = null;
window.addEventListener(
  'scroll',
  () => {
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      ipcRenderer.send('page:scroll', window.scrollY || 0);
    }, 250);
  },
  { passive: true }
);

// Detect focus on password / login fields for vault suggestions
window.addEventListener(
  'focusin',
  (e) => {
    const el = e.target as HTMLInputElement | null;
    if (!el || el.tagName !== 'INPUT') return;
    const type = (el.type || 'text').toLowerCase();
    const ac = (el.autocomplete || '').toLowerCase();
    if (type === 'password' || ac.includes('username') || ac.includes('email')) {
      const rect = el.getBoundingClientRect();
      ipcRenderer.send('page:loginFocus', {
        host: location.hostname,
        isPassword: type === 'password',
        rect: { left: rect.left, bottom: rect.bottom, width: rect.width },
      });
    }
  },
  { passive: true, capture: true }
);

// Offer to save password on form submit
window.addEventListener(
  'submit',
  (e) => {
    const form = e.target as HTMLFormElement | null;
    if (!form) return;
    const passInput = form.querySelector('input[type="password"]') as HTMLInputElement | null;
    if (!passInput || !passInput.value) return;
    const userInput = form.querySelector(
      'input[type="email"], input[type="text"], input[name*="user" i], input[name*="email" i], input[autocomplete*="user" i]'
    ) as HTMLInputElement | null;
    ipcRenderer.send('page:loginSubmit', {
      host: location.hostname,
      user: userInput?.value ?? '',
      password: passInput.value,
      clear: location.protocol === 'http:',
    });
  },
  { passive: true, capture: true }
);
