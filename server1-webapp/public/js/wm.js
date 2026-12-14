// Window manager: windows you can move, resize, snap, minimise and maximise.
import { h, icon, picture } from './ui.js';

const windows = new Map();
let top = 10;
let active = null;
let onchange = () => {};
export const onWindows = (f) => { onchange = f; };
export const openWindows = () => [...windows.values()];

const desktop = document.getElementById('desktop');
const snapBox = document.getElementById('snap');
const small = () => innerWidth < 760;

/** Opens a window, or brings the existing one with the same id to the front. */
export function openWindow({ id, title, pic, width = 900, height = 560, build }) {
  if (windows.has(id)) {
    const w = windows.get(id);
    focusWindow(w);
    return w;
  }
  const titleEl = h('span', {}, title);
  const maxBtn = h('button', { 'aria-label': 'Maximize', onclick: () => win.toggleMax() }, icon('max'));
  const bar = h('header', { class: 'titlebar' }, picture(pic), titleEl,
    h('div', { class: 'winbtns' },
      h('button', { 'aria-label': 'Minimize', onclick: () => win.minimize() }, icon('min')),
      maxBtn,
      h('button', { class: 'x', 'aria-label': 'Close', onclick: () => win.close() }, icon('close'))));
  const content = h('div', { class: 'content' });
  const el = h('section', { class: 'window', role: 'dialog', 'aria-label': title, tabindex: -1 }, bar, content,
    ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h('i', { class: `rs ${d}`, 'data-d': d })));

  const win = {
    id, pic, el, content, title, cleanup: [],
    setTitle(t) { win.title = t; titleEl.textContent = t; el.setAttribute('aria-label', t); onchange(); },
    /** Listen to a global event for as long as the window is open. */
    listen(ev, f) { addEventListener(ev, f); win.cleanup.push(() => removeEventListener(ev, f)); },
    beforeClose: null,
    async close() {
      if (win.beforeClose && !(await win.beforeClose())) return;
      win.destroy();
    },
    destroy() {
      win.cleanup.forEach((f) => f());
      windows.delete(id);
      el.remove();
      active = null;
      focusTop();
    },
    minimize() { el.hidden = true; active = null; focusTop(); },
    toggleMax(force) {
      el.classList.remove('left', 'right');
      el.classList.toggle('max', force);
    },
  };
  windows.set(id, win);

  const W = desktop.clientWidth;
  const H = desktop.clientHeight;
  const n = (windows.size - 1) % 6;
  const w = Math.min(width, W - 40);
  const ht = Math.min(height, H - 40);
  place(el, Math.max(8, Math.min((W - w) / 2 + n * 28, W - w - 8)), Math.max(8, Math.min((H - ht) / 2.6 + n * 26, H - ht - 8)), w, ht);
  if (small()) el.classList.add('max');

  el.addEventListener('pointerdown', () => focusWindow(win), true);
  bar.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) win.toggleMax(); });
  bar.addEventListener('pointerdown', (e) => drag(e, win));
  el.querySelectorAll('.rs').forEach((r) => r.addEventListener('pointerdown', (e) => resize(e, el, r.dataset.d)));

  desktop.append(el);
  build(win);
  focusWindow(win);
  return win;
}

function place(el, x, y, w, hh) {
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${hh}px` });
}

export function focusWindow(win) {
  const was = active;
  win.el.hidden = false;
  if (was === win) return;
  active = win;
  win.el.style.zIndex = ++top;
  windows.forEach((x) => x.el.classList.toggle('active', x === win));
  if (!win.el.contains(document.activeElement)) win.el.focus({ preventScroll: true });
  onchange();
}
export const activeWindow = () => active;

function focusTop() {
  const next = openWindows().filter((w) => !w.el.hidden).sort((a, b) => b.el.style.zIndex - a.el.style.zIndex)[0];
  if (next) focusWindow(next);
  else onchange();
}

export function taskClick(win) {
  if (win === active && !win.el.hidden) win.minimize();
  else focusWindow(win);
}

export function closeAll() { openWindows().forEach((w) => w.destroy()); }

function drag(e, { el }) {
  if (e.button || e.target.closest('button') || small()) return;
  const bar = e.currentTarget;
  bar.setPointerCapture(e.pointerId);
  const start = { x: e.clientX, y: e.clientY };
  let { offsetLeft: x, offsetTop: y } = el;
  let zone = '';
  let moved = false;
  const move = (m) => {
    const dx = m.clientX - start.x;
    const dy = m.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved && el.matches('.max,.left,.right')) { // pull a maximised window off the edge
      const ratio = (start.x - el.offsetLeft) / el.offsetWidth;
      el.classList.remove('max', 'left', 'right');
      x = start.x - el.offsetWidth * ratio;
      y = 0;
    }
    moved = true;
    el.style.left = `${Math.min(Math.max(x + dx, 120 - el.offsetWidth), innerWidth - 120)}px`;
    el.style.top = `${Math.min(Math.max(y + dy, 0), desktop.clientHeight - 36)}px`;
    zone = m.clientX < 10 ? 'left' : m.clientX > innerWidth - 10 ? 'right' : m.clientY < 6 ? 'max' : '';
    snapBox.hidden = !zone;
    snapBox.className = zone;
  };
  const up = () => {
    bar.removeEventListener('pointermove', move);
    bar.removeEventListener('pointerup', up);
    bar.removeEventListener('pointercancel', up);
    snapBox.hidden = true;
    if (zone) el.classList.add(zone);
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', up);
  bar.addEventListener('pointercancel', up);
}

function resize(e, el, d) {
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  const s = { x: e.clientX, y: e.clientY, l: el.offsetLeft, t: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
  const move = (m) => {
    const dx = m.clientX - s.x;
    const dy = m.clientY - s.y;
    let { l, t, w, h: hh } = s;
    if (d.includes('e')) w = Math.max(380, s.w + dx);
    if (d.includes('s')) hh = Math.max(260, s.h + dy);
    if (d.includes('w')) { w = Math.max(380, s.w - dx); l = s.l + s.w - w; }
    if (d.includes('n')) { hh = Math.max(260, s.h - dy); t = s.t + s.h - hh; }
    place(el, l, t, w, hh);
  };
  const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
}
