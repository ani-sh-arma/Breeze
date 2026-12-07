/**
 * Reading mode (Reader.swift): prose-vs-link-density article extraction
 * and Search's exact #office-reader typography & light/dark sheet.
 */
export const READER_CSS = [
  ':root{color-scheme:light;--r-ground:#fff;--r-ink:#171717;--r-quiet:#a3a3a3;--r-aside:#555;--r-rule:#e8e8e8;--r-code:#f5f5f5;--r-picture:none}',
  '@media (prefers-color-scheme:dark){:root:not([data-office-look=light]){color-scheme:dark;--r-ground:#1c1c1c;--r-ink:#e0e0e0;--r-quiet:#8a8a8a;--r-aside:#a8a8a8;--r-rule:#333;--r-code:#2a2a2a;--r-picture:brightness(.92)}}',
  ':root[data-office-look=dark]{color-scheme:dark;--r-ground:#1c1c1c;--r-ink:#e0e0e0;--r-quiet:#8a8a8a;--r-aside:#a8a8a8;--r-rule:#333;--r-code:#2a2a2a;--r-picture:brightness(.92)}',
  'html,body{background:var(--r-ground) !important;margin:0 !important;padding:0 !important}',
  '#office-reader{max-width:38em;margin:0 auto;padding:72px 24px 160px;font:400 18px/1.72 Georgia,"Times New Roman",serif;color:var(--r-ink)}',
  '#office-reader h1{font:600 30px/1.24 system-ui,-apple-system,Ubuntu,sans-serif;margin:0 0 8px;letter-spacing:-0.01em}',
  '#office-reader .office-from{font:400 12px/1 system-ui,-apple-system,Ubuntu,sans-serif;color:var(--r-quiet);margin:0 0 40px;text-transform:uppercase;letter-spacing:.06em}',
  '#office-reader p{margin:0 0 1.35em}',
  '#office-reader img,#office-reader video,#office-reader iframe{max-width:100%;height:auto;border-radius:6px;margin:1.6em 0;display:block}',
  '#office-reader img{filter:var(--r-picture)}',
  '#office-reader a{color:var(--r-ink);text-underline-offset:3px}',
  '#office-reader h2,#office-reader h3{font:600 20px/1.3 system-ui,-apple-system,Ubuntu,sans-serif;margin:2em 0 .6em}',
  '#office-reader pre,#office-reader code{font-family:ui-monospace,monospace;font-size:14px}',
  '#office-reader pre{background:var(--r-code);padding:14px;border-radius:8px;overflow:auto}',
  '#office-reader blockquote{margin:1.6em 0;padding-left:1.2em;border-left:2px solid var(--r-rule);color:var(--r-aside)}',
  '#office-reader ul,#office-reader ol{margin:0 0 1.35em;padding-left:1.4em}',
  '#office-reader li{margin:.3em 0}',
  '#office-reader hr{border:0;border-top:1px solid var(--r-rule);margin:2.4em 0}',
].join('');

export function toggleReaderScript(look: 'light' | 'dark' | 'system'): string {
  return `(function(){
    var saved = window.__breezeReaderState;
    if (saved) {
      var readerEl = document.getElementById('office-reader');
      if (readerEl) readerEl.remove();
      var sheetEl = document.getElementById('office-reader-sheet');
      if (sheetEl) sheetEl.remove();
      if (saved.prevLook === null) document.documentElement.removeAttribute('data-office-look');
      else document.documentElement.setAttribute('data-office-look', saved.prevLook);
      for (var i = 0; i < saved.sheets.length; i++) {
        try {
          saved.sheets[i].el.disabled = saved.sheets[i].wasDisabled;
        } catch (e) {}
      }
      for (var j = 0; j < saved.nodes.length; j++) {
        document.body.appendChild(saved.nodes[j]);
      }
      window.scrollTo(0, saved.scrollY || 0);
      delete window.__breezeReaderState;
      return false;
    }
    var candidates = Array.from(document.querySelectorAll('article, main, [role="main"], .post-content, .article-body, .entry-content, section, div'));
    var best = null;
    var bestScore = 0;
    for (var el of candidates) {
      if (el.closest('nav, header, footer, aside')) continue;
      var ps = el.querySelectorAll('p');
      var textLen = 0;
      for (var p of ps) textLen += (p.innerText || '').trim().length;
      if (textLen < 120) continue;
      var linkLen = 0;
      for (var a of el.querySelectorAll('a')) linkLen += (a.innerText || '').trim().length;
      var density = linkLen / Math.max(1, textLen);
      var score = textLen * (1 - Math.min(0.85, density));
      if (score > bestScore) { bestScore = score; best = el; }
    }
    if (!best) best = document.body;
    var title = (document.querySelector('h1') && document.querySelector('h1').innerText.trim()) || document.title;
    var clone = best.cloneNode(true);
    clone.querySelectorAll('script, style, nav, aside, form, button, iframe[src*="ads"]').forEach(n => n.remove());

    var sheetRecords = [];
    document.querySelectorAll('style, link[rel~="stylesheet" i]').forEach(function (s) {
      sheetRecords.push({ el: s, wasDisabled: Boolean(s.disabled) });
      try { s.disabled = true; } catch (e) {}
    });
    var origNodes = Array.from(document.body.childNodes);
    window.__breezeReaderState = {
      nodes: origNodes,
      sheets: sheetRecords,
      prevLook: document.documentElement.getAttribute('data-office-look'),
      scrollY: window.scrollY || 0,
    };

    var chosen = ${JSON.stringify(look)};
    if (chosen === 'system') document.documentElement.removeAttribute('data-office-look');
    else document.documentElement.setAttribute('data-office-look', chosen);

    for (var k = 0; k < origNodes.length; k++) {
      if (origNodes[k].parentNode === document.body) document.body.removeChild(origNodes[k]);
    }
    var style = document.createElement('style');
    style.id = 'office-reader-sheet';
    style.textContent = ${JSON.stringify(READER_CSS)};
    document.head.appendChild(style);
    var wrap = document.createElement('div');
    wrap.id = 'office-reader';
    var h1 = document.createElement('h1');
    h1.textContent = title;
    var from = document.createElement('p');
    from.className = 'office-from';
    from.textContent = location.hostname.replace(/^www\\./, '');
    wrap.appendChild(h1);
    wrap.appendChild(from);
    while (clone.firstChild) wrap.appendChild(clone.firstChild);
    document.body.appendChild(wrap);
    window.scrollTo(0, 0);
    return true;
  })();`;
}
