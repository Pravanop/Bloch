// Key names for the platform: the UI text is written with Mac symbols (⌘ ⌥ ⇧ ⌃); Windows and Linux show Ctrl / Alt / Shift.
// "?keys=win" in the address forces the Windows names (handy for checking them on a Mac).
const forced = (() => { try { return new URLSearchParams(location.search).get('keys'); } catch { return null; } })();
export const isMac = forced ? forced === 'mac' : /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');

/** Text with Mac key symbols → the same text with this platform's key names. */
export function keyText(s) {
  if (isMac || !s) return s;
  return s
    .replace(/⌃⇧/g, 'Ctrl+Shift+').replace(/⇧⌘/g, 'Ctrl+Shift+').replace(/⌥⌘/g, 'Ctrl+Alt+')
    .replace(/⌘(?=[-+])/g, 'Ctrl').replace(/⌘/g, 'Ctrl+').replace(/⌃/g, 'Ctrl+')
    .replace(/⌥(?=[A-Za-z])/g, 'Alt+').replace(/⌥/g, 'Alt')
    .replace(/⇧/g, 'Shift')
    .replace(/Option/g, 'Alt');
}

/** Rewrite the tooltips and the visible text under `root` (once, at start-up). */
export function localizeKeys(root = document.body) {
  // a browser keeps New tab / Close tab / Next tab for itself, so the shortcuts card must not promise them
  if (!window.blochHost) {
    for (const tr of root.querySelectorAll('#help tr')) {
      if (!tr.textContent.includes('⌘T')) continue;
      const [k, d] = tr.children;
      k.textContent = '+ · ×';
      d.textContent = 'In a browser, use the + button to open a tab and the × on a tab to close it (the browser keeps its own tab keys)';
    }
  }
  if (isMac) return;
  const has = /[⌘⌥⇧⌃]|Option/;
  for (const el of root.querySelectorAll('[title]')) { const t = el.getAttribute('title'); if (has.test(t)) el.setAttribute('title', keyText(t)); }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (has.test(n.nodeValue)) n.nodeValue = keyText(n.nodeValue);
}
