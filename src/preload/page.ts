import { ipcRenderer, webFrame } from 'electron';

// Minimal isolated preload for web pages (no page-world bridge exposed).
// Injects page-world YouTube ad scrubber at document start when on YouTube,
// provides hover-link pill, Shift/Alt-Shift Peek, Alt-Click Split View,
// Curtain DOM picker relay, scroll tracking, and password form detection.
document.addEventListener('__searchCurtainPicked', (e) => {
  const detail = (e as CustomEvent<{ selector?: unknown; label?: unknown; note?: unknown }>).detail;
  if (!detail || typeof detail.selector !== 'string') return;
  const selector = detail.selector.trim();
  if (!selector || selector.length > 512) return;
  const label = typeof detail.label === 'string' ? detail.label.slice(0, 120) : selector;
  const note = typeof detail.note === 'string' ? detail.note.slice(0, 48) : undefined;
  ipcRenderer.send('curtain:picked', { selector, label, note });
});

document.addEventListener('__searchCurtainCancelled', () => {
  ipcRenderer.send('curtain:cancelled');
});

const ytHosts = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

// Run document-start Shield cosmetic CSS + YouTube ad scrubber across all frames
try {
  const shouldProtect = ipcRenderer.sendSync('shield:shouldProtectPage', location.href) as {
    enabled: boolean;
    youtubeScript: string;
    cosmeticCss?: string;
  };
  if (shouldProtect?.enabled) {
    if (shouldProtect.cosmeticCss) {
      void webFrame.insertCSS(shouldProtect.cosmeticCss);
    }
    if (shouldProtect.youtubeScript && ytHosts.has(location.hostname.toLowerCase())) {
      void webFrame.executeJavaScript(shouldProtect.youtubeScript, true).catch(() => {});
    }
  }
} catch {
  // ignore
}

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

// Mouse edge/exit handling is driven directly by OS cursor coordinates in SearchWindow
// so nested cross-origin iframes and DevTools panes never emit conflicting mouse signals.

window.addEventListener(
  'click',
  (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey) return;
    const target = e.target as Element | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || !anchor.href) return;
    if (!anchor.href.startsWith('http://') && !anchor.href.startsWith('https://')) return;
    if (e.altKey && !e.shiftKey) {
      // Optional Alt-click opens link in Split View (when enabled in settings)
      ipcRenderer.send('page:altSplit', { url: anchor.href });
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      ipcRenderer.send('page:peek', { url: anchor.href, alt: e.altKey });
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
