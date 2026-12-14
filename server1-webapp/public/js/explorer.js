// File Explorer window.
import {
  h, icon, picture, kind, typeName, isText, isImage, size, date, dateLong, plural, api, ApiError, menu, menuUnder,
  confirm, alertBox, askName, toast, changed, operate,
} from './ui.js';
import { openWindow, activeWindow } from './wm.js';
import { openNotepad, openPhoto, openVersions, openAccess, runSync, syncMenu } from './apps.js';

let count = 0;
const ROOT = 'All folders';

/** Uploads one file body with progress. fetch() cannot report upload progress, XHR can. */
function send(folderId, name, body, onprogress) {
  return new Promise((resolve, reject) => {
    const q = new URLSearchParams({ name });
    if (folderId) q.set('folder', folderId);
    const x = new XMLHttpRequest();
    x.open('POST', `/api/files?${q}`);
    x.upload.onprogress = (e) => e.lengthComputable && onprogress(e.loaded / e.total);
    x.onerror = () => reject(new ApiError(0, { error: 'The connection was lost during the upload.' }));
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* not JSON: handled by status */ }
      if (x.status === 200) resolve(data); else reject(new ApiError(x.status, data));
    };
    x.send(body);
  });
}

async function upload(folder, files, existing) {
  const clash = files.filter((f) => existing.has(f.name));
  if (clash.length && !(await confirm(
    clash.length === 1 ? `Replace “${clash[0].name}”?` : `Replace ${clash.length} files?`,
    'A file with this name is already here. Server 4 keeps the current copy as an older version.', 'Replace'))) return;
  const t = toast(files.length === 1 ? `Uploading ${files[0].name}` : `Uploading ${files.length} files`, 'explorer');
  const failed = [];
  const merged = {};
  for (const [i, f] of files.entries()) {
    const n = files.length > 1 ? `${i + 1} of ${files.length}: ${f.name}` : f.name;
    t.progress(n, 0);
    try {
      const r = await send(folder?.id, f.name, f, (p) => (p < 1 ? t.progress(n, p) : t.progress(`Copying ${f.name} to Servers 2, 3 and 4…`)));
      for (const s of r.steps) if (!merged[s.server] || !s.ok) merged[s.server] = s; // one row per server, problems win
      changed();
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
      if (e.status === 401) break;
    }
  }
  const good = files.length - failed.length;
  if (!good) t.fail('Upload failed', failed.join('\n'));
  else {
    t.result(`${plural(good, 'file')} uploaded${failed.length ? `, ${failed.length} failed` : ''}`,
      failed.join('\n') || (folder ? folder.path : ROOT), Object.values(merged));
  }
}

export function openExplorer(user, startId = null) {
  openWindow({ id: `explorer-${++count}`, title: ROOT, pic: 'explorer', width: 1040, height: 620, build: (win) => build(win, user, startId) });
}

function build(win, user, startId) {
  const admin = user.role === 'admin';
  let tree = [];
  let here = startId; // folder id, or null for the root
  let folder = null;
  let files = [];
  let canWrite = false;
  let items = []; // what is shown: {key, type, name, ...}
  const picked = new Set();
  let anchor = null;
  let sort = { by: 'name', dir: 1 };
  let grid = false;
  const past = [];
  const future = [];
  const expanded = new Set();
  let request = 0;

  /* ----- skeleton ----- */
  const nav = (name, label, run) => h('button', { class: 'iconbtn', 'aria-label': label, title: label, onclick: run }, icon(name));
  const backBtn = nav('back', 'Back', () => step(past, future));
  const fwdBtn = nav('forward', 'Forward', () => step(future, past));
  const upBtn = nav('up', 'Up one level', goUp);
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Location' });
  const search = h('input', { type: 'search', placeholder: 'Search this folder', 'aria-label': 'Search this folder', oninput: render });

  const cmd = (name, label, run, cls = '') => h('button', { class: `cmd ${cls}`, title: label, onclick: run }, icon(name), h('span', {}, label));
  const newBtn = cmd('plus', 'New', () => menuUnder(newBtn, newItems()));
  const upFileBtn = cmd('upload', 'Upload', () => picker.click());
  const dlBtn = cmd('download', 'Download', downloadPicked);
  const verBtn = cmd('history', 'Versions', () => openVersions(one()));
  const delBtn = cmd('trash', 'Delete', removePicked);
  const accBtn = cmd('key', 'Permissions', () => openAccess(one()?.type === 'folder' ? one() : folder));
  const viewBtn = h('button', { class: 'iconbtn', title: 'Change view', 'aria-label': 'Change view', onclick: () => { grid = !grid; render(); } }, icon('grid'));
  const syncBtn = h('button', { class: 'cmd sync', title: 'Make all three servers the same', onclick: () => runSync('mirror') }, icon('sync'), h('span', {}, 'Sync'));
  const syncMore = h('button', { class: 'cmd sync more', 'aria-label': 'More sync options', onclick: () => menuUnder(syncMore, syncMenu()) }, icon('down'));
  const picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { const l = [...picker.files]; picker.value = ''; start(l); } });

  const side = h('aside', { class: 'side', 'aria-label': 'Folders' });
  const view = h('div', { class: 'view', tabindex: 0, role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Files and folders' });
  const status = h('div', { class: 'statusbar' });
  win.content.classList.add('explorer');
  win.content.append(
    h('div', { class: 'addressbar' }, backBtn, fwdBtn, upBtn, nav('refresh', 'Refresh', load), crumbs, h('label', { class: 'search' }, icon('search'), search)),
    h('div', { class: 'commandbar' },
      newBtn, upFileBtn, picker, h('i'), dlBtn, verBtn, delBtn, admin && accBtn, h('i', { class: 'grow' }), viewBtn,
      admin && h('div', { class: 'split' }, syncBtn, syncMore)),
    h('div', { class: 'panes' }, side, view), status);

  /* ----- navigation ----- */
  function go(id) {
    if (id === here) { load(); return; }
    past.push(here);
    future.length = 0;
    show(id);
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(here);
    show(from.pop());
  }
  function goUp() { if (folder) go(folder.parentId); }
  function show(id) {
    here = id;
    picked.clear();
    anchor = null;
    search.value = '';
    load();
  }

  async function load() {
    const n = ++request;
    try {
      const [t, l] = await Promise.all([api('GET', '/api/tree'), api('GET', `/api/list${here ? `?folder=${here}` : ''}`)]);
      if (n !== request) return; // a newer request is already on its way
      tree = t;
      ({ folder, files, canWrite } = l);
    } catch (e) {
      if (n !== request) return;
      if (e.status === 404 && here) { show(null); return; } // the open folder was deleted
      view.replaceChildren(empty('file', 'This folder could not be opened', e.message));
      return;
    }
    for (let f = folder; f; f = tree.find((x) => x.id === f.parentId)) expanded.add(f.id);
    win.setTitle(folder ? folder.name : ROOT);
    renderSide();
    renderCrumbs();
    render();
  }

  function renderCrumbs() {
    const chain = [];
    for (let f = folder; f; f = tree.find((x) => x.id === f.parentId)) chain.unshift(f);
    crumbs.replaceChildren(h('button', { onclick: () => go(null) }, ROOT),
      ...chain.flatMap((f) => [icon('chevron'), h('button', { onclick: () => go(f.id) }, f.name)]));
    backBtn.disabled = !past.length;
    fwdBtn.disabled = !future.length;
    upBtn.disabled = !folder;
  }

  function renderSide() {
    const branch = (parent, depth) => tree.filter((f) => f.parentId === parent).flatMap((f) => {
      const kids = tree.some((x) => x.parentId === f.id);
      const open = expanded.has(f.id);
      return [
        h('div', { class: `node${f.id === here ? ' on' : ''}`, style: `padding-left:${depth * 14}px` },
          h('button', {
            class: `twist${open ? ' open' : ''}${kids ? '' : ' none'}`, 'aria-label': `${open ? 'Collapse' : 'Expand'} ${f.name}`, tabindex: kids ? 0 : -1,
            onclick: () => { if (open) expanded.delete(f.id); else expanded.add(f.id); renderSide(); },
          }, icon('chevron')),
          h('button', { class: 'name', onclick: () => go(f.id), 'aria-current': f.id === here ? 'true' : null }, picture('folder'), h('span', {}, f.name))),
        ...(open ? branch(f.id, depth + 1) : []),
      ];
    });
    side.replaceChildren(
      h('div', { class: `node top${here === null ? ' on' : ''}` }, h('button', { class: 'name', onclick: () => go(null) }, picture('explorer'), h('span', {}, ROOT))),
      ...branch(null, 0));
  }

  /* ----- item view ----- */
  function render() {
    const q = search.value.trim().toLowerCase();
    const val = { name: (x) => x.name.toLowerCase(), date: (x) => x.when, type: (x) => x.kindName, size: (x) => x.size ?? -1 }[sort.by];
    items = [
      ...tree.filter((f) => f.parentId === here).map((f) => ({ ...f, type: 'folder', key: `d${f.id}`, when: f.createdAt, kindName: 'File folder' })),
      ...files.map((f) => ({ ...f, type: 'file', key: `f${f.id}`, when: f.updatedAt, kindName: typeName(f.name) })),
    ].filter((x) => !q || x.name.toLowerCase().includes(q));
    items.sort((a, b) => (a.type === b.type ? 0 : a.type === 'folder' ? -1 : 1)
      || (typeof val(a) === 'string' ? val(a).localeCompare(val(b), undefined, { numeric: true }) : val(a) - val(b)) * sort.dir);
    for (const k of picked) if (!items.some((x) => x.key === k)) picked.delete(k);

    viewBtn.replaceChildren(icon(grid ? 'list' : 'grid'));
    view.classList.toggle('grid', grid);
    if (!items.length) {
      view.replaceChildren(q ? empty('file', 'No matches', `Nothing here matches “${search.value.trim()}”.`)
        : here === null && !admin ? empty('folder', 'No folders yet', 'An administrator has not assigned you to a folder.')
          : canWrite ? empty('folder', here === null ? 'Create the first folder' : 'This folder is empty',
            here === null ? 'It will appear on Servers 2, 3 and 4 at the same time.' : 'Drop files here, or choose Upload.')
            : empty('folder', 'This folder is empty', ''));
    } else {
      const row = (x) => h('div', { class: 'item', role: 'option', 'data-key': x.key, title: x.name },
        h('span', { class: 'c-name' }, picture(x.type === 'folder' ? 'folder' : kind(x.name)), h('span', {}, x.name)),
        !grid && [h('span', {}, date(x.when)), h('span', {}, x.kindName),
          h('span', { class: 'num' }, x.type === 'file' ? size(x.size) : ''), h('span', { class: 'num' }, x.type === 'file' ? x.revision : '')]);
      const head = (by, label, cls) => h('button', {
        class: cls, 'aria-label': `Sort by ${label}`, onclick: () => { sort = { by, dir: sort.by === by ? -sort.dir : 1 }; render(); },
      }, label, sort.by === by && h('span', { class: `arrow${sort.dir < 0 ? ' desc' : ''}` }, icon('up')));
      view.replaceChildren(...[!grid && h('div', { class: 'thead' }, head('name', 'Name'), head('date', 'Date modified'), head('type', 'Type'), head('size', 'Size', 'num'), h('span', { class: 'num' }, 'Version')),
        ...items.map(row)].filter(Boolean));
    }
    paint();
  }

  function paint() {
    view.querySelectorAll('.item').forEach((el) => {
      const on = picked.has(el.dataset.key);
      el.classList.toggle('on', on);
      el.setAttribute('aria-selected', on);
    });
    const sel = selection();
    const x = one();
    newBtn.disabled = upFileBtn.disabled = !canWrite;
    dlBtn.disabled = !sel.length || sel.some((s) => s.type === 'folder');
    verBtn.disabled = x?.type !== 'file';
    delBtn.disabled = !sel.length || !canWrite || (!admin && sel.some((s) => s.type === 'folder'));
    accBtn.disabled = !folder && x?.type !== 'folder';
    const total = sel.filter((s) => s.type === 'file').reduce((a, s) => a + s.size, 0);
    status.replaceChildren(h('span', {}, plural(items.length, 'item')),
      sel.length ? h('span', {}, `${plural(sel.length, 'item')} selected${total ? `  ${size(total)}` : ''}`) : '',
      h('span', { class: 'grow' }), canWrite ? '' : folder ? 'Read-only' : '');
  }

  const selection = () => items.filter((x) => picked.has(x.key));
  const one = () => (picked.size === 1 ? selection()[0] : undefined);
  const empty = (pic, title, text) => h('div', { class: 'empty' }, picture(pic), h('b', {}, title), h('p', {}, text));

  function pick(key, e) {
    if (e.shiftKey && anchor) {
      const [a, b] = [items.findIndex((x) => x.key === anchor), items.findIndex((x) => x.key === key)].sort((m, n) => m - n);
      picked.clear();
      items.slice(Math.max(a, 0), b + 1).forEach((x) => picked.add(x.key));
    } else {
      if (e.ctrlKey || e.metaKey) { if (picked.has(key)) picked.delete(key); else picked.add(key); } else { picked.clear(); picked.add(key); }
      anchor = key;
    }
    paint();
  }

  function open(x) {
    if (x.type === 'folder') go(x.id);
    else if (isText(x.name) && x.size < 1 << 20) openNotepad({ file: x, folder, canWrite });
    else if (isImage(x.name)) openPhoto(x);
    else download(x);
  }

  /* ----- actions ----- */
  const newItems = () => [
    admin && { label: 'Folder', picture: 'folder', run: newFolder },
    { label: 'Text Document', picture: 'txt', run: newText },
  ];
  function newFolder() {
    const taken = new Set(items.map((x) => x.name.toLowerCase()));
    let name = 'New folder';
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `New folder (${i})`;
    const parentId = here;
    askName({
      title: 'New folder', label: 'Folder name', value: name, action: 'Create',
      submit: async (v) => {
        if (tree.some((f) => f.parentId === parentId && f.name === v)) throw new Error(`“${v}” already exists in this folder.`);
        operate(`Creating “${v}”`, 'Creating the folder on Servers 2, 3 and 4…', () => api('POST', '/api/folders', { parentId, name: v }), 'Folder created', 'folder');
      },
    });
  }
  function newText() { openNotepad({ folder, canWrite: true }); }
  function start(list) {
    if (!list.length) return;
    upload(folder, list, new Set(files.map((f) => f.name)));
  }
  function download(x) { h('a', { href: x.url, download: x.name }).click(); }
  function downloadPicked() { selection().filter((x) => x.type === 'file').forEach((x, i) => setTimeout(() => download(x), i * 400)); }

  async function removePicked() {
    const sel = selection();
    if (!sel.length) return;
    const what = sel.length === 1 ? `“${sel[0].name}”` : `${sel.length} items`;
    if (!(await confirm(`Delete ${what}?`, 'It will be removed from Server 2 and Server 3. Server 4 keeps its archived copy, so you can restore it from the Recycle Bin.', 'Delete', true))) return;
    for (const x of sel) {
      await operate(`Deleting ${x.name}`, 'Removing from Servers 2 and 3…',
        () => api('DELETE', `/api/${x.type === 'folder' ? 'folders' : 'files'}/${x.id}`), `${x.name} deleted`, 'bin');
    }
  }

  function properties(x) {
    const row = (k, v) => [h('dt', {}, k), h('dd', {}, v)];
    alertBox(x.name, h('dl', { class: 'props' }, row('Type', x.kindName), row('Path', x.path),
      x.type === 'file' ? [row('Size', `${size(x.size)} (${x.size.toLocaleString()} bytes)`), row('Version', x.revision), row('Modified', dateLong(x.when)),
        row('Modified by', x.uploadedBy || 'Unknown'), row('URL', location.origin + x.url), row('SHA-256', h('code', {}, x.sha256))] : row('Created', dateLong(x.when))));
  }

  /* ----- events ----- */
  view.addEventListener('click', (e) => {
    const el = e.target.closest('.item');
    if (el) pick(el.dataset.key, e);
    else if (!e.target.closest('.thead')) { picked.clear(); paint(); }
  });
  view.addEventListener('dblclick', (e) => {
    const x = items.find((i) => i.key === e.target.closest('.item')?.dataset.key);
    if (x) open(x);
  });
  view.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const key = e.target.closest('.item')?.dataset.key;
    if (key && !picked.has(key)) { picked.clear(); picked.add(key); anchor = key; } else if (!key) picked.clear();
    paint();
    const x = one();
    menu(e.clientX, e.clientY, key ? [
      x && { label: 'Open', icon: 'open', key: 'Enter', run: () => open(x) },
      { label: 'Download', icon: 'download', disabled: dlBtn.disabled, run: downloadPicked },
      x?.type === 'file' && { label: 'Version history', icon: 'history', run: () => openVersions(x) },
      admin && x?.type === 'folder' && { label: 'Permissions', icon: 'key', run: () => openAccess(x) },
      '-',
      { label: 'Delete', icon: 'trash', key: 'Del', disabled: delBtn.disabled, danger: true, run: removePicked },
      x && '-',
      x && { label: 'Properties', icon: 'list', run: () => properties(x) },
    ] : [
      canWrite && admin && { label: 'New folder', picture: 'folder', run: newFolder },
      canWrite && { label: 'New text document', picture: 'txt', run: newText },
      canWrite && { label: 'Upload files', icon: 'upload', run: () => picker.click() },
      canWrite && '-',
      { label: 'Refresh', icon: 'refresh', key: 'F5', run: load },
      admin && { label: 'Sync', icon: 'sync', run: () => runSync('mirror') },
    ]);
  });
  win.el.addEventListener('keydown', (e) => {
    if (e.key === 'F5') { e.preventDefault(); load(); return; }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); step(past, future); return; }
    if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); goUp(); return; }
    if (!view.contains(e.target) || e.target.closest('.thead')) return;
    const i = items.findIndex((x) => x.key === anchor);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const x = items[Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (x) { picked.clear(); picked.add(x.key); anchor = x.key; paint(); view.querySelector('.item.on')?.scrollIntoView({ block: 'nearest' }); }
    } else if (e.key === 'Enter' && one()) open(one());
    else if (e.key === 'Delete' && !delBtn.disabled) removePicked();
    else if (e.key === 'Backspace') goUp();
    else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) { items.forEach((x) => picked.add(x.key)); paint(); } else if (e.key === 'Escape') { picked.clear(); paint(); } else return;
    e.preventDefault();
  });

  let depth = 0;
  const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
  win.content.addEventListener('dragenter', (e) => { if (hasFiles(e) && canWrite) { depth++; view.classList.add('drop'); } });
  win.content.addEventListener('dragleave', (e) => { if (hasFiles(e) && canWrite && --depth <= 0) { depth = 0; view.classList.remove('drop'); } });
  win.content.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = canWrite ? 'copy' : 'none'; } });
  win.content.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    view.classList.remove('drop');
    if (!canWrite) return;
    const list = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
    if (list.some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
      alertBox('Folders can’t be dropped here', 'Create the folder first, open it, then drop the files inside.');
      return;
    }
    start(list.map((i) => i.getAsFile()));
  });

  win.listen('fileschanged', load);
  load();
  if (activeWindow() === win) view.focus();
}
