// Sign-in screen, desktop icons, Start menu and taskbar.
import { h, icon, picture, api } from './ui.js';
import { onWindows, openWindows, activeWindow, taskClick, closeAll } from './wm.js';
import { openExplorer } from './explorer.js';
import { openServers, openBin, openActivity, openUsers } from './apps.js';

const desktop = document.getElementById('desktop');
const taskbar = document.getElementById('taskbar');
let user = null;

const APPS = [
  { name: 'File Explorer', pic: 'explorer', run: () => openExplorer(user) },
  { name: 'Recycle Bin', pic: 'bin', admin: true, run: openBin },
  { name: 'Server Monitor', pic: 'servers', admin: true, run: openServers },
  { name: 'Activity', pic: 'activity', admin: true, run: openActivity },
  { name: 'Users', pic: 'users', admin: true, run: () => openUsers(user) },
];
const myApps = () => APPS.filter((a) => !a.admin || user.role === 'admin');

/* ---------- clock ---------- */

const clocks = new Set();
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const fmtShort = new Intl.DateTimeFormat(undefined, { dateStyle: 'short' });
const fmtLong = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
function tick() {
  const now = new Date();
  clocks.forEach((c) => {
    if (!c.time.isConnected) { clocks.delete(c); return; }
    c.time.textContent = fmtTime.format(now);
    c.date.textContent = c.fmt.format(now);
  });
}
setInterval(tick, 1000);
function clock(fmt) {
  const c = { time: h('span', { class: 'time' }), date: h('span', { class: 'date' }), fmt };
  clocks.add(c);
  queueMicrotask(tick);
  return [c.time, c.date];
}

/* ---------- sign in ---------- */

function showLogin(message) {
  user = null;
  closeAll();
  closeStart();
  document.querySelectorAll('dialog, .menu, .toast').forEach((d) => d.remove());
  taskbar.hidden = true;
  document.body.classList.add('locked');
  const name = h('input', { type: 'text', name: 'username', placeholder: 'Username', 'aria-label': 'Username', autocomplete: 'username', autocapitalize: 'none', required: true });
  const pw = h('input', { type: 'password', name: 'password', placeholder: 'Password', 'aria-label': 'Password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in');
  const err = h('p', { class: 'error', role: 'alert', hidden: !message }, message);
  desktop.replaceChildren(h('div', { class: 'lock' },
    h('div', { class: 'lockclock' }, clock(fmtLong)),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        btn.textContent = 'Signing in…';
        try {
          start(await api('POST', '/api/login', { username: name.value, password: pw.value }));
        } catch (x) {
          err.textContent = x.message;
          err.hidden = false;
          btn.disabled = false;
          btn.textContent = 'Sign in';
          pw.select();
        }
      },
    }, picture('explorer'), h('h1', {}, 'FileSync'), name, pw, btn, err)));
  name.focus();
}

async function signOut() {
  try { await api('POST', '/api/logout'); } catch { /* the session is already gone */ }
  showLogin();
}

/* ---------- desktop ---------- */

let startEl = null;
function closeStart() {
  startEl?.remove();
  startEl = null;
  removeEventListener('pointerdown', outside, true);
}
function outside(e) { if (!startEl.contains(e.target) && !e.target.closest('.startbtn')) closeStart(); }
function toggleStart() {
  if (startEl) { closeStart(); return; }
  startEl = h('div', { class: 'start', role: 'dialog', 'aria-label': 'Start', onkeydown: (e) => { if (e.key === 'Escape') { closeStart(); taskbar.querySelector('.startbtn').focus(); } } },
    h('h2', {}, 'Apps'),
    h('div', { class: 'startapps' }, myApps().map((a) => h('button', { onclick: () => { closeStart(); a.run(); } }, picture(a.pic), h('span', {}, a.name)))),
    h('footer', {}, h('span', { class: 'avatar' }, user.username[0].toUpperCase()),
      h('div', {}, h('b', {}, user.fullName || user.username), h('small', {}, user.role === 'admin' ? 'Administrator' : user.department || 'Normal user')),
      h('button', { class: 'btn', onclick: signOut }, icon('power'), 'Sign out')));
  document.body.append(startEl);
  startEl.querySelector('button').focus();
  addEventListener('pointerdown', outside, true);
}

function drawTaskbar() {
  if (!user) return;
  taskbar.replaceChildren(
    h('div', { class: 'tasks' },
      h('button', { class: 'startbtn', 'aria-label': 'Start', title: 'Start', onclick: toggleStart }, picture('start')),
      openWindows().map((w) => h('button', {
        class: `task${w === activeWindow() && !w.el.hidden ? ' on' : ''}`, title: w.title, 'aria-label': w.title, onclick: () => taskClick(w),
      }, picture(w.pic), h('span', {}, w.title)))),
    h('div', { class: 'clock' }, clock(fmtShort)));
}
onWindows(drawTaskbar);

function start(u) {
  user = u;
  document.body.classList.remove('locked');
  desktop.replaceChildren(h('nav', { class: 'icons', 'aria-label': 'Desktop' }, myApps().map((a) => h('button', {
    ondblclick: a.run,
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); a.run(); } },
    onclick: (e) => { if (e.pointerType === 'touch') a.run(); },
    title: `Double-click to open ${a.name}`,
  }, picture(a.pic), h('span', {}, a.name)))));
  taskbar.hidden = false;
  drawTaskbar();
  openExplorer(user);
}

addEventListener('signedout', () => { if (user) showLogin('Your session ended. Please sign in again.'); });
// A file dropped outside Explorer must not replace the page.
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => e.preventDefault());

api('GET', '/api/me').then(start, (e) => showLogin(e.status === 401 ? '' : e.message));
