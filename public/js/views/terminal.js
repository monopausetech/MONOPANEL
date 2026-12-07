import { esc, icon, $, pageHead } from '../core.js';

let xtermLoaded = null;
function loadXterm() {
  if (xtermLoaded) return xtermLoaded;
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  xtermLoaded = load('/vendor/xterm/lib/xterm.js').then(() => load('/vendor/xterm-fit/lib/addon-fit.js'));
  return xtermLoaded;
}

// Mounts an interactive terminal into `box`. Returns a cleanup function.
export async function mountTerminal(box, { target = 'shell', id } = {}) {
  await loadXterm();
  const term = new window.Terminal({ cursorBlink: true, fontSize: 13.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    theme: { background: '#0c1219', foreground: '#d7e1ec', cursor: '#7fb2ff', selectionBackground: '#2c4a73' }, scrollback: 5000, allowProposedApi: true });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(box);
  fit.fit();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const qs = new URLSearchParams({ target, cols: term.cols, rows: term.rows, ...(id ? { id } : {}) });
  const ws = new WebSocket(`${proto}://${location.host}/ws/terminal?${qs}`);
  ws.onopen = () => term.focus();
  ws.onmessage = (e) => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
  ws.onclose = () => term.write('\r\n\x1b[90m[disconnected — reload the page to reconnect]\x1b[0m\r\n');
  term.onData((d) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'i', d })); });
  const resize = () => { try { fit.fit(); if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); } catch (_) {} };
  term.onResize(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); });
  const ro = new ResizeObserver(resize); ro.observe(box);
  return () => { ro.disconnect(); try { ws.close(); } catch (_) {} term.dispose(); };
}

export async function render(el, { admin }) {
  el.innerHTML = pageHead({ title: 'Terminal', icon: 'terminal', color: '#4f5d75',
    intro: admin ? 'Root shell on this server. Commands run with full privileges — be careful.' : 'Command-line access to your account. Your files are in your home directory.',
    actions: `<button class="btn light sm" data-new>${icon('external-link', 'sm')} Open in new tab</button>` }) + '<div class="term-wrap"></div>';
  $('[data-new]', el).onclick = () => window.open(location.href, '_blank');
  return mountTerminal($('.term-wrap', el), { target: 'shell' });
}
