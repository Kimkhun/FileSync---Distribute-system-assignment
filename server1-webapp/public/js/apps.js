// Every window except File Explorer: Server Monitor, Recycle Bin, Activity,
// Users, Notepad, Photos, Version history, Permissions, and the Sync command.
import {
  h, icon, picture, kind, size, date, dateLong, versionDate, plural, api, confirm, dialog, alertBox, askName, toast, operate,
  changed, stepList, mark, SERVERS, menuUnder,
} from './ui.js';
import { openWindow } from './wm.js';

const CANCEL = { label: 'Cancel', value: null };
const empty = (pic, title, text) => h('div', { class: 'empty' }, picture(pic), h('b', {}, title), text && h('p', {}, text));
const loading = (text) => h('div', { class: 'empty' }, h('progress', { 'aria-label': text }), h('p', {}, text));
const serverName = (k) => `${SERVERS[k][0]} (${SERVERS[k][1]})`;

/* ---------- Sync ---------- */

let syncing = false;
export async function runSync(mode, force = false) {
  if (syncing) return;
  syncing = true;
  dispatchEvent(new Event('syncstart'));
  const t = toast(mode === 'merge' ? 'Restoring and syncing' : 'Syncing servers', 'servers');
  t.progress('Comparing and copying between Servers 2, 3 and 4…');
  try {
    const r = await api('POST', '/api/sync', { mode, force });
    const files = r.compare.rows.filter((x) => !x.dir).length;
    const folders = r.compare.rows.length - files;
    t.result(r.ok ? 'All three servers are the same' : 'Sync finished with problems',
      r.ok ? `${plural(files, 'file')} and ${plural(folders, 'folder')}, checked by SHA-256.`
        : Object.values(r.compare.errors).join('\n') || `${plural(r.compare.rows.filter((x) => !x.same).length, 'difference')} left. Open Server Monitor for details.`, r.steps);
  } catch (e) {
    if (e.code === 'main_empty') {
      t.fail('Sync stopped', e.message);
      syncing = false;
      const choice = await dialog({
        title: 'Server 2 is empty', body: 'Server 2 (main) has no files, so a normal sync would empty Server 3 and Server 4 as well. You can copy the files back to Server 2 instead.',
        buttons: [{ label: 'Copy files back', value: 'merge', primary: true }, { label: 'Sync anyway', value: 'force', danger: true }, CANCEL],
      });
      if (choice) await runSync(choice === 'merge' ? 'merge' : 'mirror', choice === 'force');
      return;
    }
    t.fail('Sync failed', e.message);
  } finally {
    syncing = false;
    dispatchEvent(new Event('syncend'));
    changed();
  }
}

export const syncMenu = () => [
  { label: 'Sync', hint: 'Make Servers 3 and 4 match Server 2', icon: 'sync', run: () => runSync('mirror') },
  {
    label: 'Restore missing, then sync', hint: 'First copy files that only Server 3 or 4 has back to Server 2', icon: 'restore',
    run: async () => {
      if (await confirm('Restore missing files?', 'Files deleted since the last sync that Server 4 still holds will come back on Servers 2 and 3.', 'Restore and sync')) runSync('merge');
    },
  },
];

/* ---------- Server Monitor ---------- */

// What the monitor showed when it was last closed. Anything else counts as new.
const SEEN = 'filesync.seen';
const signature = (r) => (r.dir ? 'folder' : Object.values(r.servers).find(Boolean)?.sha256 || '');
function readSeen() {
  try { return new Map(Object.entries(JSON.parse(localStorage.getItem(SEEN)))); } catch { return null; }
}
function writeSeen(rows) {
  try { localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(rows.map((r) => [r.path, signature(r)])))); } catch { /* storage is off: nothing is remembered */ }
}
const parentOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function openServers() {
  openWindow({
    id: 'servers', title: 'Server Monitor', pic: 'servers', width: 980, height: 620,
    build(win) {
      const cards = h('div', { class: 'cards' }, ...Object.keys(SERVERS).map((k) => h('div', { class: 'card' }, h('b', {}, SERVERS[k][0]), h('p', {}, 'Connecting…'))));
      const head = h('div', { class: 'verdict' });
      const table = h('div', { class: 'tablewrap' }, loading('Reading the disks of all three servers…'));
      const onlyDiff = h('input', { type: 'checkbox', onchange: () => draw() });
      const syncBtn = h('button', { class: 'btn primary', onclick: () => runSync('mirror') }, icon('sync'), 'Sync');
      const more = h('button', { class: 'btn primary more', 'aria-label': 'More sync options', onclick: () => menuUnder(more, syncMenu()) }, icon('down'));
      win.content.classList.add('monitor');
      win.content.append(cards, h('div', { class: 'verdictbar' }, head, h('label', { class: 'check' }, onlyDiff, 'Only differences'),
        h('button', { class: 'btn', onclick: () => refresh() }, icon('refresh'), 'Check again'), h('div', { class: 'split' }, syncBtn, more)), table);
      let cmp = null;
      let n = 0;
      let seen = readSeen();
      const open = new Set(); // expanded folders; all start collapsed
      const revealed = new Set(); // changes already expanded once, so a folder you close stays closed
      win.cleanup.push(() => { if (cmp && !Object.keys(cmp.errors).length) writeSeen(cmp.rows); });

      /** Expand the folders that contain something new or different. */
      function reveal() {
        if (!seen) seen = new Map(cmp.rows.map((r) => [r.path, signature(r)])); // first visit: nothing is new yet
        for (const r of cmp.rows) {
          r.isNew = seen.get(r.path) !== signature(r);
          const key = `${r.path}\n${signature(r)}\n${r.same}`;
          if ((r.same && !r.isNew) || revealed.has(key)) continue;
          revealed.add(key);
          for (let d = parentOf(r.path); d; d = parentOf(d)) open.add(d);
        }
      }

      async function refresh() {
        const my = ++n;
        head.replaceChildren(h('span', { class: 'muted' }, 'Checking…'));
        api('GET', '/api/servers').then((list) => { if (my === n) drawCards(list); }, () => {});
        try {
          const c = await api('GET', '/api/compare');
          if (my === n) { cmp = c; reveal(); draw(); }
        } catch (e) {
          if (my !== n) return;
          head.replaceChildren(mark(false), h('b', {}, 'Could not compare'));
          table.replaceChildren(empty('servers', 'No comparison available', e.message));
        }
      }
      function drawCards(list) {
        cards.replaceChildren(...list.map((s) => h('div', { class: `card ${s.online ? '' : 'off'}` },
          h('div', { class: 'card-head' }, h('div', {}, h('b', {}, `${s.label}  ${s.role}`), h('small', {}, `${s.region} · ${s.hostname || s.host}`)),
            h('span', { class: `state ${s.online ? 'ok' : 'bad'}` }, s.online ? 'Online' : 'Offline')),
          s.online ? [
            h('progress', { max: s.total, value: s.used, 'aria-label': 'Disk used' }),
            h('div', { class: 'card-foot' }, h('span', {}, `${size(s.used)} of ${size(s.total)} used`), h('span', {}, `${s.ms} ms`)),
            h('div', { class: 'card-foot' }, h('span', {}, `${plural(s.files, 'file')}, ${plural(s.folders, 'folder')}`), s.key === 'archive' && h('span', {}, plural(s.kept, 'old version'))),
          ] : h('p', { class: 'error' }, s.error || 'No answer'))));
      }
      function draw() {
        if (!cmp) return;
        const diff = cmp.rows.filter((r) => !r.same).length;
        const down = Object.keys(cmp.errors);
        head.replaceChildren(mark(cmp.identical), h('b', {}, down.length ? `${down.map((k) => SERVERS[k][0]).join(' and ')} could not be read`
          : cmp.identical ? 'All three servers are the same' : plural(diff, 'difference')));
        const flat = onlyDiff.checked;
        if (!(flat ? diff : cmp.rows.length)) {
          table.replaceChildren(empty('servers', cmp.rows.length ? 'No differences' : 'The servers are empty', cmp.rows.length ? '' : 'Create a folder in File Explorer to begin.'));
          return;
        }
        const keys = Object.keys(SERVERS);
        const kids = new Map();
        const inside = new Map(); // folder -> file count per server, and whether anything in it differs or is new
        for (const r of cmp.rows) {
          const up = parentOf(r.path);
          if (!kids.has(up)) kids.set(up, []);
          kids.get(up).push(r);
          for (let d = up; d; d = parentOf(d)) {
            if (!inside.has(d)) inside.set(d, { diff: false, isNew: false });
            const t = inside.get(d);
            t.diff ||= !r.same;
            t.isNew ||= r.isNew;
            if (!r.dir) keys.forEach((k) => { if (r.servers[k]) t[k] = (t[k] || 0) + 1; });
          }
        }
        const base = (r) => r.path.split('/').pop();
        const order = (x, y) => y.dir - x.dir || base(x).localeCompare(base(y), undefined, { numeric: true });
        const walk = (parent) => (kids.get(parent) || []).sort(order).flatMap((r) => [r, ...(r.dir && open.has(r.path) ? walk(r.path) : [])]);

        const toggle = (path) => {
          if (open.has(path)) open.delete(path); else open.add(path);
          draw();
          [...table.querySelectorAll('.foldbtn')].find((b) => b.dataset.path === path)?.focus();
        };
        const row = (r) => {
          const t = inside.get(r.path);
          const isOpen = open.has(r.path);
          const closed = !flat && r.dir && !isOpen;
          const label = [picture(r.dir ? 'folder' : kind(r.path)), h('span', {}, flat ? r.path : base(r)),
            (r.isNew || (closed && t?.isNew)) && h('em', { class: 'new' }, 'New')];
          const indent = `padding-left:${flat ? 0 : (r.path.split('/').length - 1) * 18}px`;
          return h('tr', { class: !r.same || (closed && t?.diff) ? 'diff' : '' },
            h('td', { title: r.path }, !flat && t
              ? h('button', { class: 'c-name foldbtn', style: indent, 'data-path': r.path, 'aria-expanded': String(isOpen), onclick: () => toggle(r.path) },
                h('i', { class: `twist${isOpen ? ' open' : ''}` }, icon('chevron')), label)
              : h('span', { class: 'c-name', style: indent }, !flat && h('i', { class: 'twist' }), label)),
            keys.map((k) => {
              if (cmp.errors[k]) return h('td', { class: 'muted' }, 'Unknown');
              const e = r.servers[k];
              if (!e) return h('td', {}, h('span', { class: 'cell missing' }, mark(false), 'Not here'));
              return h('td', {}, h('span', { class: 'cell' }, mark(true), e.dir ? plural(t?.[k] || 0, 'file') : `${size(e.size)} · ${e.sha256.slice(0, 8)}`));
            }));
        };
        const all = (label, run) => h('button', { class: 'link', onclick: () => { run(); draw(); } }, label);
        table.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Path', !flat && inside.size > 0 && [
          all('Expand all', () => inside.forEach((_, d) => open.add(d))), all('Collapse all', () => open.clear())]), keys.map((k) => h('th', {}, serverName(k))))),
        h('tbody', {}, (flat ? cmp.rows.filter((r) => !r.same) : walk('')).map(row))));
      }
      win.listen('fileschanged', refresh);
      win.listen('syncstart', () => { syncBtn.disabled = more.disabled = true; });
      win.listen('syncend', () => { syncBtn.disabled = more.disabled = false; });
      refresh();
    },
  });
}

/* ---------- Recycle Bin: what only Server 4 still has ---------- */

export function openBin() {
  openWindow({
    id: 'bin', title: 'Recycle Bin', pic: 'bin', width: 820, height: 480,
    build(win) {
      const body = h('div', { class: 'tablewrap' }, loading('Reading the archive on Server 4…'));
      win.content.append(h('p', { class: 'note' }, 'Deleted from Servers 2 and 3, still kept on Server 4 (archive).'), body);
      async function load() {
        try {
          const list = await api('GET', '/api/archive');
          if (!list.length) { body.replaceChildren(empty('bin', 'The Recycle Bin is empty', 'Files you delete stay on Server 4 and appear here.')); return; }
          body.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Original location', 'Size', 'Modified', ''].map((t) => h('th', {}, t)))),
            h('tbody', {}, list.map((v) => {
              const parts = v.path.split('/');
              const name = parts.pop();
              return h('tr', {}, h('td', {}, h('span', { class: 'c-name' }, picture(kind(name)), h('span', {}, name))), h('td', {}, parts.join(' › ') || 'All folders'),
                h('td', {}, size(v.size)), h('td', {}, date(v.mtime)),
                h('td', { class: 'acts' }, h('button', {
                  class: 'btn', onclick: () => operate(`Restoring ${name}`, 'Copying from Server 4 to Servers 2 and 3…',
                    () => api('POST', '/api/archive/restore', { path: v.path, version: v.id }), `${name} restored`, 'bin'),
                }, 'Restore')));
            }))));
        } catch (e) { body.replaceChildren(empty('bin', 'The archive could not be read', e.message)); }
      }
      win.listen('fileschanged', load);
      load();
    },
  });
}

/* ---------- Activity ---------- */

export function openActivity() {
  openWindow({
    id: 'activity', title: 'Activity', pic: 'activity', width: 900, height: 560,
    build(win) {
      const list = h('div', { class: 'loglist' });
      const detail = h('div', { class: 'logdetail' });
      win.content.classList.add('log');
      win.content.append(list, detail);
      let chosen = null;
      const show = (x) => {
        chosen = x.id;
        list.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.id) === chosen));
        detail.replaceChildren(h('h2', {}, x.action), x.path && h('p', {}, x.path), h('p', { class: 'muted' }, `${x.username} · ${dateLong(x.at)}`),
          ...(x.steps.length ? [h('h3', {}, 'Instructions sent to the servers'), stepList(x.steps)] : [h('p', { class: 'muted' }, 'This change was made in the database only.')]));
      };
      async function load() {
        try {
          const rows = await api('GET', '/api/activity');
          if (!rows.length) { list.replaceChildren(empty('activity', 'No activity yet')); return; }
          list.replaceChildren(...rows.map((x) => h('button', { 'data-id': x.id, onclick: () => show(x) }, mark(x.ok),
            h('span', {}, h('b', {}, x.action), h('span', {}, x.path || 'All servers')), h('small', {}, date(x.at)))));
          show(rows.find((x) => x.id === chosen) || rows[0]);
        } catch (e) { list.replaceChildren(empty('activity', 'Activity could not be loaded', e.message)); }
      }
      win.listen('fileschanged', load);
      load();
    },
  });
}

/* ---------- Users and departments ---------- */

const field = (label, input) => h('label', { class: 'field' }, label, input);

export function openUsers(me) {
  openWindow({
    id: 'users', title: 'Users and Departments', pic: 'users', width: 860, height: 560,
    build(win) {
      const body = h('div', { class: 'settings' }, loading('Loading…'));
      win.content.append(body);
      let data = { users: [], departments: [] };
      const deptName = (id) => data.departments.find((d) => d.id === id)?.name || 'None';

      function editUser(u) {
        const name = h('input', { type: 'text', value: u?.username || '', required: true, pattern: '[A-Za-z0-9._\\-]{2,40}', title: '2–40 letters, digits, dots, dashes or underscores', autocomplete: 'off', disabled: !!u });
        const full = h('input', { type: 'text', value: u?.fullName || '', autocomplete: 'off' });
        const pw = h('input', { type: 'password', minlength: 8, maxlength: 72, required: !u, autocomplete: 'new-password' });
        const role = h('select', {}, h('option', { value: 'user' }, 'Normal user'), h('option', { value: 'admin' }, 'Administrator'));
        const dep = h('select', {}, h('option', { value: '' }, 'None'), data.departments.map((d) => h('option', { value: d.id }, d.name)));
        role.value = u?.role || 'user';
        dep.value = u?.departmentId || '';
        return dialog({
          title: u ? `Edit ${u.username}` : 'Add user',
          body: h('div', { class: 'fields' }, field('Username', name), field('Full name', full), field(u ? 'New password (leave empty to keep)' : 'Password (8 characters or more)', pw), field('Role', role), field('Department', dep)),
          buttons: [{ label: u ? 'Save' : 'Add user', value: true, primary: true }, CANCEL],
          submit: async () => {
            await api(u ? 'PATCH' : 'POST', u ? `/api/users/${u.id}` : '/api/users', {
              username: name.value, fullName: full.value, password: pw.value, role: role.value, departmentId: dep.value ? Number(dep.value) : null,
            });
            await load();
          },
        });
      }
      const remove = (what, label, url) => dialog({
        title: `Delete ${label}?`, body: what, buttons: [{ label: 'Delete', value: true, primary: true, danger: true }, CANCEL],
        submit: async () => { await api('DELETE', url); await load(); },
      });

      async function load() {
        try { data = await api('GET', '/api/users'); } catch (e) { body.replaceChildren(empty('users', 'Users could not be loaded', e.message)); return; }
        body.replaceChildren(
          h('div', { class: 'sec' }, h('h2', {}, 'Users'), h('button', { class: 'btn primary', onclick: () => editUser() }, 'Add user')),
          h('div', { class: 'rows' }, data.users.map((u) => h('div', { class: 'setrow' }, h('span', { class: 'avatar' }, u.username[0].toUpperCase()),
            h('div', {}, h('b', {}, u.fullName || u.username), h('small', {}, `${u.username} · ${u.role === 'admin' ? 'Administrator' : 'Normal user'} · Department: ${deptName(u.departmentId)}`)),
            h('button', { class: 'btn', onclick: () => editUser(u) }, 'Edit'),
            h('button', { class: 'btn', disabled: u.id === me.id, onclick: () => remove('This person will no longer be able to sign in. Their files stay.', u.username, `/api/users/${u.id}`) }, 'Delete')))),
          h('div', { class: 'sec' }, h('h2', {}, 'Departments'), h('button', {
            class: 'btn primary', onclick: () => askName({ title: 'Add department', label: 'Department name', value: '', action: 'Add', submit: async (v) => { await api('POST', '/api/departments', { name: v }); await load(); } }),
          }, 'Add department')),
          data.departments.length ? h('div', { class: 'rows' }, data.departments.map((d) => h('div', { class: 'setrow' }, picture('users'), h('div', {}, h('b', {}, d.name), h('small', {}, plural(d.users, 'member'))),
            h('button', { class: 'btn', onclick: () => remove('Its members lose access to folders assigned to this department.', d.name, `/api/departments/${d.id}`) }, 'Delete'))))
            : h('p', { class: 'muted' }, 'No departments yet. Add one to give a whole group access to a folder.'));
      }
      load();
    },
  });
}

/* ---------- Permissions of a folder ---------- */

export async function openAccess(folder) {
  let people; let acc;
  try {
    [people, acc] = await Promise.all([api('GET', '/api/users'), api('GET', `/api/folders/${folder.id}/access`)]);
  } catch (e) { alertBox('Permissions could not be loaded', e.message); return; }
  const row = (type, id, label, pic) => {
    const g = acc.grants.find((x) => x[type] === id);
    const sel = h('select', { 'aria-label': `Access for ${label}`, 'data-type': type, 'data-id': id }, h('option', { value: '' }, 'No access'), h('option', { value: 'r' }, 'Read'), h('option', { value: 'w' }, 'Read and write'));
    sel.value = g ? (g.canWrite ? 'w' : 'r') : '';
    return h('div', { class: 'setrow' }, pic, h('div', {}, h('b', {}, label)), sel);
  };
  const users = people.users.filter((u) => u.role !== 'admin');
  const body = h('div', {},
    h('p', {}, acc.folder.id === folder.id ? 'Administrators always have full access. Folders inside this one inherit these permissions.'
      : `“${folder.name}” inherits its permissions from “${acc.folder.name}”. Changes apply to all of “${acc.folder.name}”.`),
    h('h3', {}, 'Departments'), people.departments.length ? people.departments.map((d) => row('departmentId', d.id, d.name, picture('users'))) : h('p', { class: 'muted' }, 'No departments yet.'),
    h('h3', {}, 'Users'), users.length ? users.map((u) => row('userId', u.id, u.fullName || u.username, h('span', { class: 'avatar' }, u.username[0].toUpperCase()))) : h('p', { class: 'muted' }, 'No normal users yet. Add them in Users and Departments.'));
  await dialog({
    title: `Permissions for ${acc.folder.name}`, body, wide: true, buttons: [{ label: 'Save', value: true, primary: true }, CANCEL],
    submit: async () => {
      const grants = [...body.querySelectorAll('select')].filter((s) => s.value).map((s) => ({ [s.dataset.type]: Number(s.dataset.id), canWrite: s.value === 'w' }));
      await api('PUT', `/api/folders/${acc.folder.id}/access`, { grants });
      changed();
    },
  });
}

/* ---------- Version history ---------- */

export function openVersions(file) {
  openWindow({
    id: `versions-${file.id}`, title: `Versions of ${file.name}`, pic: 'activity', width: 720, height: 400,
    build(win) {
      const body = h('div', { class: 'tablewrap' }, loading('Reading the archive on Server 4…'));
      win.content.append(body);
      async function load() {
        let d;
        try { d = await api('GET', `/api/files/${file.id}/versions`); } catch (e) {
          if (e.status === 404) win.destroy(); else body.replaceChildren(empty('activity', 'Versions could not be loaded', e.message));
          return;
        }
        body.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ['Version', 'Modified', 'Size', ''].map((t) => h('th', {}, t)))), h('tbody', {},
          h('tr', {}, h('td', {}, h('b', {}, 'Current')), h('td', {}, dateLong(d.file.updatedAt)), h('td', {}, size(d.file.size)), h('td', { class: 'acts' }, h('a', { class: 'btn', href: d.file.url }, 'Download'))),
          d.versions.map((v) => h('tr', {}, h('td', {}, `Replaced ${dateLong(versionDate(v.id))}`), h('td', {}, dateLong(v.mtime)), h('td', {}, size(v.size)),
            h('td', { class: 'acts' }, h('a', { class: 'btn', href: `/api/files/${file.id}/versions/${v.id}` }, 'Download'),
              h('button', {
                class: 'btn', onclick: () => operate(`Restoring ${file.name}`, 'Copying the old version from Server 4…',
                  () => api('POST', `/api/files/${file.id}/restore`, { version: v.id }), 'Version restored', 'activity'),
              }, 'Restore')))))),
        d.versions.length ? '' : h('p', { class: 'note' }, 'No older versions. Each time this file is replaced, Server 4 keeps the previous copy.'));
      }
      win.listen('fileschanged', load);
      load();
    },
  });
}

/* ---------- Notepad ---------- */

let untitled = 0;
export function openNotepad({ file, folder, canWrite }) {
  openWindow({
    id: file ? `note-${file.id}` : `note-new-${++untitled}`, title: file ? file.name : 'Untitled', pic: 'notepad', width: 680, height: 460,
    build(win) {
      const text = h('textarea', { spellcheck: 'false', 'aria-label': 'Text', readonly: !canWrite, disabled: !!file });
      const info = h('span', {}, file ? 'Opening…' : 'New document');
      const saveBtn = h('button', { class: 'cmd', onclick: save }, icon('upload'), h('span', {}, 'Save to servers'));
      let name = file?.name;
      let saved = '';
      const dirty = () => text.value !== saved;
      const base = () => name || 'Untitled';
      const upd = () => { win.setTitle(`${dirty() ? '● ' : ''}${base()}`); saveBtn.disabled = !canWrite || text.disabled || (!!name && !dirty()); };
      text.addEventListener('input', upd);
      win.content.classList.add('notepad');
      win.content.append(h('div', { class: 'commandbar' }, saveBtn), text, h('div', { class: 'statusbar' }, info, h('span', { class: 'grow' }), folder ? folder.path : 'All folders'));
      win.el.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (!saveBtn.disabled) save(); } });
      win.beforeClose = async () => !dirty() || confirm(`Discard changes to ${base()}?`, 'Your changes have not been saved to the servers.', 'Discard', true);

      if (file) {
        fetch(file.url).then(async (r) => {
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The file could not be opened.');
          text.value = await r.text();
          saved = text.value; // after the browser normalised line endings
          text.disabled = false;
          info.textContent = `Opened from ${r.headers.get('X-Served-By')}${canWrite ? '' : ' · Read-only'}`;
          upd();
          text.setSelectionRange(0, 0);
          text.focus();
        }).catch((e) => { info.textContent = e.message; info.className = 'error'; });
      } else text.focus();
      upd();

      async function put(n, isNew) {
        const q = new URLSearchParams({ name: n, ...(folder && { folder: folder.id }), ...(isNew && { new: 1 }) });
        const value = text.value;
        const res = await fetch(`/api/files?${q}`, { method: 'POST', body: value });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'The file could not be saved.');
        name = n;
        saved = value;
        upd();
        info.textContent = d.ok ? 'Saved on Servers 2, 3 and 4' : 'Saved, but not on every server';
        return d;
      }
      async function save() {
        if (name) { saveBtn.disabled = true; await operate(`Saving ${name}`, 'Copying to Servers 2, 3 and 4…', () => put(name), `${name} saved`, 'notepad'); upd(); return; }
        askName({
          title: 'Save as', label: 'File name', value: 'New Text Document.txt', action: 'Save',
          submit: async (v) => { const r = await put(v, true); toast(`${v} saved`, 'notepad').result(`${v} saved`, r.path, r.steps); changed(); },
        });
      }
    },
  });
}

/* ---------- Photos ---------- */

export function openPhoto(file) {
  openWindow({
    id: `photo-${file.id}`, title: file.name, pic: 'image', width: 760, height: 540,
    build(win) {
      const img = h('img', { src: `${file.url}?inline=1&v=${file.revision}`, alt: file.name });
      img.addEventListener('error', () => img.replaceWith(empty('image', 'This picture can’t be shown', 'Download it to open it on your computer.')));
      win.content.classList.add('photo');
      win.content.append(img);
    },
  });
}
