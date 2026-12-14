// Small building blocks shared by every window: elements, icons, API calls,
// dialogs, menus and notifications.

/** Build an element. Text is always inserted as text, never as HTML. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

/* ---------- icons ---------- */

const line = {
  back: 'M16 10H4m5-5-5 5 5 5',
  forward: 'M4 10h12m-5-5 5 5-5 5',
  up: 'M10 16V4m-5 5 5-5 5 5',
  refresh: 'M16 10a6 6 0 1 1-1.800-4.300L16 7.500M16 3.500v4h-4',
  sync: 'M4 9a6 6 0 0 1 10.500-3L16 7.500M16 3.500v4h-4M16 11a6 6 0 0 1-10.500 3L4 12.500M4 16.500v-4h4',
  plus: 'M10 4v12M4 10h12',
  upload: 'M10 13V4M6 7.500 10 3.500l4 4M4 13v2.500h12V13',
  download: 'M10 3.500V13M6 9l4 4 4-4M4 13.500V16h12v-2.500',
  trash: 'M4 5.500h12M8 5.500V4h4v1.500M5.500 5.500l.8 11h7.400l.8-11M8.500 8.500v5M11.500 8.500v5',
  history: 'M4 10a6 6 0 1 0 2-4.500L4 7.500M4 3.500v4h4M10 7v3.500l2.500 1.500',
  key: 'M10 10a3.200 3.200 0 1 0-3.200 3.200A3.200 3.200 0 0 0 10 10zm0 0h6.500v2.500M14 10v2',
  chevron: 'M7.500 5l5 5-5 5',
  down: 'M5 7.500l5 5 5-5',
  search: 'M9 14A5 5 0 1 0 9 4a5 5 0 0 0 0 10zm3.600-1.400L16.500 16.500',
  list: 'M4 5.500h12M4 10h12M4 14.500h12',
  grid: 'M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z',
  min: 'M5 10h10',
  max: 'M5.500 5.500h9v9h-9z',
  close: 'M5.500 5.500l9 9m0-9-9 9',
  power: 'M10 3.500V10M6.300 5.800a6 6 0 1 0 7.400 0',
  check: 'M4.500 10.500 8.500 14.500 15.500 6',
  open: 'M4 5h5M4 5v11h11v-5M11 4h5v5M16 4 9.500 10.500',
  restore: 'M5 8h7a4 4 0 0 1 0 8H8M8 4.500 4.500 8 8 11.500',
};

const svg = (body, box) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 ${box} ${box}" aria-hidden="true">${body}</svg>`;
  return t.content.firstChild;
};

/** Thin command icon. */
export function icon(name) {
  const el = svg(`<path d="${line[name]}" fill="none" stroke="currentColor" stroke-width="1.300" stroke-linecap="round" stroke-linejoin="round"/>`, 20);
  el.classList.add('ico');
  return el;
}

const page = (c, mark) => `<path fill="#fff" stroke="#b9bec6" d="M7 2.500h12l7 7v19a1.500 1.500 0 0 1-1.500 1.500h-17A1.500 1.500 0 0 1 6 28.500v-24A2 2 0 0 1 7 2.500z"/><path fill="#e4e7ec" stroke="#b9bec6" d="M19 2.500l7 7h-7z"/>${mark.replaceAll('$', c)}`;
const lines = '<path stroke="$" stroke-width="1.600" stroke-linecap="round" d="M10 14h12M10 18h12M10 22h8"/>';
const badge = (t) => `<rect x="3" y="16" width="20" height="10" rx="2" fill="$"/><text x="13" y="23.600" text-anchor="middle" font-family="Segoe UI,sans-serif" font-weight="700" font-size="7.500" fill="#fff">${t}</text>`;

const art = {
  folder: '<path fill="#d9971a" d="M2 8.500A2.500 2.500 0 0 1 4.500 6h7.200a2 2 0 0 1 1.400.6L15 8.500h12.500A2.500 2.500 0 0 1 30 11v4H2z"/><path fill="#ffcf4d" d="M2 12.500h28v12a2.500 2.500 0 0 1-2.500 2.500h-23A2.500 2.500 0 0 1 2 24.500z"/><path fill="#ffe08a" d="M2 12.500h28v1.200H2z"/>',
  txt: page('#7b8694', lines),
  file: page('#7b8694', ''),
  pdf: page('#c4314b', badge('PDF')),
  doc: page('#185abd', badge('DOC')),
  xls: page('#107c41', badge('XLS')),
  ppt: page('#c43e1c', badge('PPT')),
  zip: page('#8a6a1f', badge('ZIP')),
  code: page('#5b5fc7', '<path fill="none" stroke="$" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round" d="M13 14.500 9.500 18l3.500 3.500M19 14.500l3.500 3.500-3.500 3.500"/>'),
  audio: page('#8f4fbf', '<path fill="$" d="M14 13l7-1.500v9.300a2.500 2.500 0 1 1-1.500-2.300v-4l-4 .9v6.900A2.500 2.500 0 1 1 14 20z"/>'),
  video: page('#0f7c8c', '<path fill="$" d="M12 13.500v9l8-4.500z"/>'),
  image: '<rect x="3" y="5" width="26" height="22" rx="2.500" fill="#fff" stroke="#b9bec6"/><path fill="#8cc8f0" d="M5 7h22v18H5z"/><circle cx="21.500" cy="12" r="2.500" fill="#ffe08a"/><path fill="#2d7d46" d="M5 25v-4l6.500-7 8 11z"/><path fill="#4aa564" d="M14 25l6-7 7 7z"/>',
  explorer: '<path fill="#d9971a" d="M2 8a2.500 2.500 0 0 1 2.500-2.500h7L14.500 8h13A2.500 2.500 0 0 1 30 10.500V16H2z"/><path fill="#ffcf4d" d="M2 12h28v12.500a2.500 2.500 0 0 1-2.500 2.500h-23A2.500 2.500 0 0 1 2 24.500z"/><path fill="#1a73c9" d="M8 27v-5.500A2.500 2.500 0 0 1 10.500 19h11a2.500 2.500 0 0 1 2.500 2.500V27h-3.500v-4h-9v4z"/>',
  bin: '<path fill="#dfe9f3" stroke="#7d93aa" d="M6.500 9h19l-1.800 18.600a1.800 1.800 0 0 1-1.800 1.600H10.100a1.800 1.800 0 0 1-1.800-1.600z"/><path fill="#f5f9fd" stroke="#7d93aa" d="M5 6.500h22V9H5z"/><path fill="none" stroke="#1a73c9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 19.500a4.200 4.200 0 0 1 7.400-2.700M20 20.500a4.200 4.200 0 0 1-7.400 2.700M19.800 13.700v3.200h-3.200M12.200 26.300v-3.200h3.200"/>',
  servers: '<g stroke="#3b4a5c"><rect x="4" y="4" width="24" height="7" rx="1.500" fill="#e6ebf1"/><rect x="4" y="12.500" width="24" height="7" rx="1.500" fill="#e6ebf1"/><rect x="4" y="21" width="24" height="7" rx="1.500" fill="#e6ebf1"/></g><g fill="#1f9d55"><circle cx="8.500" cy="7.500" r="1.400"/><circle cx="8.500" cy="16" r="1.400"/><circle cx="8.500" cy="24.500" r="1.400"/></g><path stroke="#8593a3" stroke-width="1.500" stroke-linecap="round" d="M15 7.500h9M15 16h9M15 24.500h9"/>',
  activity: '<rect x="4" y="3" width="24" height="26" rx="2.500" fill="#fff" stroke="#8593a3"/><path fill="#1a73c9" d="M4 5.500A2.500 2.500 0 0 1 6.500 3h19A2.500 2.500 0 0 1 28 5.500V9H4z"/><g fill="#1f9d55"><circle cx="9" cy="14" r="1.500"/><circle cx="9" cy="19" r="1.500"/><circle cx="9" cy="24" r="1.500"/></g><path stroke="#8593a3" stroke-width="1.500" stroke-linecap="round" d="M13 14h11M13 19h11M13 24h7"/>',
  users: '<circle cx="21.500" cy="11.500" r="4" fill="#7fb2e5"/><path fill="#7fb2e5" d="M15 27c0-6 3-9 6.500-9s7.500 3 7.500 9z"/><circle cx="12" cy="10" r="5" fill="#1a73c9"/><path fill="#1a73c9" d="M2.500 28c0-7.500 4-11 9.500-11s9.500 3.500 9.500 11z"/>',
  notepad: '<rect x="5" y="4" width="22" height="25" rx="2" fill="#fff" stroke="#8593a3"/><path fill="#4aa3df" d="M5 6a2 2 0 0 1 2-2h18a2 2 0 0 1 2 2v4H5z"/><path stroke="#8593a3" stroke-width="1.500" stroke-linecap="round" d="M9 15h14M9 19h14M9 23h9"/>',
  start: '<g fill="#005fb8"><rect x="4" y="4" width="11" height="11" rx="1.500"/><rect x="17" y="4" width="11" height="11" rx="1.500"/><rect x="4" y="17" width="11" height="11" rx="1.500"/></g><path fill="none" stroke="#005fb8" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round" d="M18.500 23.500 21.500 26.500 27.500 19"/>',
};

/** Colour picture (files, folders, apps). */
export function picture(name) {
  const el = svg(art[name] || art.file, 32);
  el.classList.add('pic');
  return el;
}

const EXT = {
  txt: 'txt md log csv ini conf', pdf: 'pdf', doc: 'doc docx odt rtf', xls: 'xls xlsx ods', ppt: 'ppt pptx odp',
  zip: 'zip rar 7z gz tar', image: 'png jpg jpeg gif webp svg bmp', audio: 'mp3 wav ogg flac m4a', video: 'mp4 mkv mov avi webm',
  code: 'js ts go py java c cpp h cs php html css json xml yml yaml sql sh',
};
const LABEL = { txt: 'Text Document', doc: 'Word Document', xls: 'Excel Worksheet', ppt: 'PowerPoint Presentation', zip: 'Compressed Archive' };
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
export function kind(name) {
  const e = extOf(name);
  return Object.keys(EXT).find((k) => EXT[k].split(' ').includes(e)) || 'file';
}
export function typeName(name) {
  const k = kind(name);
  return (extOf(name) === 'txt' && LABEL.txt) || (k !== 'txt' && LABEL[k]) || (extOf(name) ? `${extOf(name).toUpperCase()} File` : 'File');
}
export const isText = (name) => ['txt', 'code'].includes(kind(name));
export const isImage = (name) => /\.(png|jpe?g|gif|webp)$/i.test(name);

/* ---------- formatting ---------- */

export function size(n) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
const df = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const dfs = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
export const date = (d) => df.format(new Date(d));
export const dateLong = (d) => dfs.format(new Date(d));
/** "2026-12-15_02-30-05.123" (UTC folder name on Server 4) to a Date. */
export const versionDate = (id) => new Date(id.replace(/_(\d\d)-(\d\d)-/, 'T$1:$2:') + 'Z');
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- talking to Server 5 ---------- */

export class ApiError extends Error {
  constructor(status, body) { super(body.error || `Request failed (${status})`); this.status = status; this.code = body.code; }
}

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw new ApiError(0, { error: 'Cannot reach the web server. Check your connection.' });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/login' && url !== '/api/me') dispatchEvent(new Event('signedout'));
    throw new ApiError(res.status, data);
  }
  return data;
}

/** Tell every open window that files on the servers changed. */
export const changed = () => dispatchEvent(new Event('fileschanged'));

/* ---------- menu ---------- */

let closeMenu = () => {};
export function menu(x, y, items) {
  closeMenu();
  const before = document.activeElement;
  const el = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => (it === '-'
    ? h('hr')
    : h('button', {
      role: 'menuitem', disabled: it.disabled, class: it.danger ? 'danger' : '',
      onclick: () => { close(); it.run(); },
    }, it.picture ? picture(it.picture) : icon(it.icon), h('span', {}, it.label, it.hint && h('small', {}, it.hint)), it.key && h('kbd', {}, it.key)))));
  document.body.append(el);
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 8))}px`;
  const outside = (e) => { if (!el.contains(e.target)) close(); };
  const keys = (e) => {
    const btns = [...el.querySelectorAll('button:not(:disabled)')];
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') close();
    else if (e.key === 'ArrowDown') btns[(i + 1) % btns.length].focus();
    else if (e.key === 'ArrowUp') btns[(i - 1 + btns.length) % btns.length].focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  function close() {
    el.remove();
    removeEventListener('pointerdown', outside, true);
    el.removeEventListener('keydown', keys);
    closeMenu = () => {};
    if (before?.isConnected) before.focus();
  }
  closeMenu = close;
  addEventListener('pointerdown', outside, true);
  el.addEventListener('keydown', keys);
  el.querySelector('button:not(:disabled)')?.focus();
}
/** Open a menu under a button. */
export function menuUnder(btn, items) {
  const r = btn.getBoundingClientRect();
  menu(r.left, r.bottom + 4, items);
}

/* ---------- dialogs ---------- */

/**
 * Modal dialog. `body` is an element or text, `buttons` is [{label, value, primary, danger}].
 * `submit(value)` may throw to keep the dialog open and show the error.
 */
export function dialog({ title, body, buttons, submit, wide }) {
  return new Promise((resolve) => {
    const err = h('p', { class: 'error', role: 'alert', hidden: true });
    const el = h('dialog', { class: `dialog${wide ? ' wide' : ''}` },
      h('form', { method: 'dialog' },
        h('div', { class: 'dialog-body' }, h('h2', {}, title), typeof body === 'string' ? h('p', {}, body) : body, err),
        h('div', { class: 'dialog-buttons' }, buttons.map((b) => h('button', {
          type: b.primary ? 'submit' : 'button', class: `btn${b.danger ? ' danger' : b.primary ? ' primary' : ''}`,
          onclick: b.primary ? undefined : () => go(b),
        }, b.label)))));
    let busy = false;
    async function go(b) {
      if (busy) return;
      if (b.value && submit) {
        busy = true;
        err.hidden = true;
        const btns = el.querySelectorAll('.dialog-buttons button');
        btns.forEach((x) => { x.disabled = true; });
        try {
          b = { ...b, value: await submit(b.value) ?? b.value };
        } catch (e) {
          err.textContent = e.message;
          err.hidden = false;
          return;
        } finally {
          busy = false;
          btns.forEach((x) => { x.disabled = false; });
        }
      }
      el.close();
      el.remove();
      resolve(b.value);
    }
    el.addEventListener('submit', (e) => { e.preventDefault(); go(buttons.find((b) => b.primary)); });
    el.addEventListener('cancel', (e) => { e.preventDefault(); go({ value: null }); });
    document.body.append(el);
    el.showModal();
    const first = el.querySelector('input,select,textarea') || el.querySelector('button[type=submit]');
    first?.focus();
  });
}

const CANCEL = { label: 'Cancel', value: null };
export const confirm = (title, body, label, danger) => dialog({ title, body, buttons: [{ label, value: true, primary: true, danger }, CANCEL] });
export const alertBox = (title, body) => dialog({ title, body, buttons: [{ label: 'OK', value: true, primary: true }] });

/** Ask for a name. `submit(name)` does the work, so errors appear inside the dialog. */
export function askName({ title, label, value, action, submit }) {
  const input = h('input', { type: 'text', value, required: true, maxlength: 200, autocomplete: 'off', spellcheck: 'false' });
  const p = dialog({
    title, body: h('label', { class: 'field' }, label, input),
    buttons: [{ label: action, value: true, primary: true }, CANCEL],
    submit: () => submit(input.value.trim()),
  });
  const dot = value.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : value.length);
  return p;
}

/* ---------- notifications ---------- */

export const SERVERS = { main: ['Server 2', 'Main'], standby: ['Server 3', 'Standby'], archive: ['Server 4', 'Archive'] };

export const mark = (ok) => h('span', { class: `mark ${ok ? 'ok' : 'bad'}` }, icon(ok ? 'check' : 'close'));

/** Rows "Server 2 · Stored · 120 ms", with the real ssh/rsync command on demand. */
export function stepList(steps) {
  return h('ul', { class: 'steps' }, steps.map((s) => h('li', {},
    mark(s.ok),
    h('div', {},
      h('div', { class: 'step-head' }, h('b', {}, SERVERS[s.server][0]), ` ${s.action}`, s.ms ? h('small', {}, `${s.ms} ms`) : null),
      !s.ok && h('div', { class: 'error' }, s.output),
      s.command && h('details', {}, h('summary', {}, 'Show instruction'), h('pre', {}, s.command, s.ok && s.output ? `\n\n${s.output}` : ''))))));
}

/** A notification that can first show progress and then the outcome. */
export function toast(title, pictureName = 'explorer') {
  const head = h('b', {}, title);
  const body = h('div', { class: 'toast-body' });
  const el = h('section', { class: 'toast' },
    h('header', {}, picture(pictureName), head, h('button', { class: 'iconbtn', 'aria-label': 'Dismiss', onclick: () => el.remove() }, icon('close'))), body);
  document.getElementById('toasts').append(el);
  let timer;
  const later = (ms) => {
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => el.remove(), ms); };
    el.addEventListener('pointerenter', () => clearTimeout(timer));
    el.addEventListener('pointerleave', arm);
    arm();
  };
  return {
    progress(text, fraction) {
      const bar = h('progress', { max: 1, 'aria-label': text });
      if (fraction !== undefined) bar.value = fraction;
      body.replaceChildren(h('p', {}, text), bar);
    },
    result(newTitle, text, steps) {
      head.textContent = newTitle;
      body.replaceChildren(...[text && h('p', {}, text), steps && stepList(steps)].filter(Boolean));
      const ok = !steps || steps.every((s) => s.ok);
      later(ok ? 9000 : 25000);
    },
    fail(newTitle, text) {
      head.textContent = newTitle;
      body.replaceChildren(h('p', { class: 'error' }, text));
      later(25000);
    },
  };
}

/** Run one operation on the servers and report it in a notification. */
export async function operate(title, text, work, doneTitle, pic) {
  const t = toast(title, pic);
  t.progress(text);
  try {
    const r = await work(t);
    const partial = r.steps && !r.ok;
    t.result(partial ? `${doneTitle}, with a problem` : doneTitle,
      partial ? 'At least one server did not get the change. Press Sync when it is back online.' : r.path, r.steps);
    changed();
    return r;
  } catch (e) {
    t.fail(`${title} failed`, e.message);
    return null;
  }
}
