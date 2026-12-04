// Inguraidhoo Health Center – Inventory Management (front end)
// Plain JavaScript, no build step. Talks to /api/* (Netlify Function).
import { downloadXLSX } from './xlsx.js';
import { downloadRosterXlsx, downloadRosterPdf } from './roster-export.js';

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const val = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join('') : v === false || v == null ? '' : esc(v));
// Tagged template: everything interpolated is HTML-escaped unless it is itself html`` / raw()
function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < values.length ? val(values[i]) : ''); });
  return new Raw(out);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => {
  if (!d) return '';
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return d;
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
};
const fmtDateTime = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const fmtNum = (n, dp = 2) => {
  if (n === null || n === undefined || n === '') return '';
  const x = Number(n);
  return x.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: 0 });
};
const fmtMoney = (n) => 'MVR ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Indian/Maldives' }).format(new Date());
// Date-only arithmetic in UTC, so it gives the same answer in every time zone (Maldives is UTC+5).
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const firstOfMonth = () => today().slice(0, 8) + '01';

const KINDS = { medicine: 'Medicines', consumable: 'Consumables', equipment: 'Equipment', lab: 'Lab supplies', office: 'Office & housekeeping' };
const TYPE_LABEL = { receive: 'Received', issue: 'Issued', adjust: 'Adjusted', dispose: 'Disposed', return: 'Returned' };
const TYPE_BADGE = { receive: 'ok', issue: 'info', adjust: 'warn', dispose: 'bad', return: 'brand' };
const ASSET_STATUS = { in_use: ['In use', 'ok'], in_store: ['In store', 'info'], under_repair: ['Under repair', 'warn'], out_of_order: ['Out of order', 'bad'], condemned: ['Condemned', ''] };
const UNITS = ['pcs', 'tab', 'cap', 'bottle', 'vial', 'ampoule', 'box', 'pack', 'tube', 'sachet', 'roll', 'pair', 'kit', 'bag', 'ml', 'litre', 'g', 'kg', 'set', 'ream'];
const FORMS = ['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Infusion', 'Cream', 'Ointment', 'Gel', 'Eye drops', 'Ear drops', 'Nasal spray', 'Inhaler', 'Suppository', 'Powder', 'Solution', 'Lotion', 'Vaccine'];

const S = { token: null, user: null, settings: {}, meta: null };
try { S.token = localStorage.getItem('ihc_token'); } catch {}
// Access check: 'admin' = administrator only; otherwise one of the account's permissions (see PERM_GROUPS)
const can = (p) => !!S.user && (S.user.is_admin || (p !== 'admin' && (!p || (S.user.perms || []).includes(p))));
const canRoster = (sec) => can('roster_view_' + sec) || can('roster_edit_' + sec);
const firstRoster = () => ['hca', 'nurses', 'doctors'].find(canRoster);
const canAnyRoster = () => !!firstRoster();
// The access choices on the staff account form
const PERM_GROUPS = [
  { name: 'Inventory', perms: [['stock_view', 'View stock, transactions & suppliers'], ['stock_issue', 'Issue & return stock'], ['stock_manage', 'Add & edit items, receive stock, stock counts, disposal, suppliers']] },
  { name: 'Equipment', perms: [['equipment_view', 'View equipment register'], ['equipment_log', 'Log service / repair'], ['equipment_manage', 'Register & edit equipment']] },
  { name: 'Duty roster', roster: true },
  { name: 'Leave balance', perms: [['leave_view', 'View leave balances'], ['leave_edit', 'Adjust balances, joining dates & leave days per year']] },
  { name: 'Reports & settings', perms: [['reports', 'Reports'], ['settings', 'Settings, departments / units & item categories']] },
];
const PERM_SHORT = { stock_view: 'Stock', stock_issue: 'Issue', stock_manage: 'Manage stock', equipment_view: 'Equipment', equipment_log: 'Log equipment', equipment_manage: 'Manage equipment',
  leave_view: 'Leave', leave_edit: 'Edit leave', reports: 'Reports', settings: 'Settings' };

async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(S.token ? { authorization: 'Bearer ' + S.token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== '/login' && path !== '/me/password') {
    setToken(null); S.user = null; render();
    throw new Error(data.error || 'Please sign in');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const GET = (p) => api('GET', p);
const POST = (p, b) => api('POST', p, b ?? {});
const PUT = (p, b) => api('PUT', p, b ?? {});

function setToken(t) {
  S.token = t;
  try { t ? localStorage.setItem('ihc_token', t) : localStorage.removeItem('ihc_token'); } catch {}
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
}

function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else o[el.name] = el.value;
  }
  return o;
}

async function busy(btn, fn) {
  if (btn) { btn.disabled = true; }
  try { return await fn(); }
  catch (e) { toast(e.message, 'error'); }
  finally { if (btn) btn.disabled = false; }
}

// Exports a styled Excel (.xlsx) file. opts: { title, period, totals: [header names], tint(row) -> 'bad'|'warn'|null }
function downloadExcel(filename, headers, rows, opts = {}) {
  downloadXLSX(filename, headers, rows, {
    title: `${S.settings.center_name || 'Inguraidhoo Health Center'} — ${opts.title || 'Export'}`,
    subtitle: [S.settings.center_address, opts.period, `Exported ${fmtDateTime(new Date())} by ${S.user.full_name}`].filter(Boolean).join('  ·  '),
    sheet: opts.title || 'Export',
    totals: opts.totals,
    tint: opts.tint,
    cellTint: opts.cellTint,
  });
}
const stockStatus = (i) => (i.usable_stock <= 0 ? 'Out of stock' : i.reorder_level > 0 && i.usable_stock <= i.reorder_level ? 'Low' : 'OK');
const statusTint = (col) => (r) => (/Out|Expired|Overdue/.test(r[col]) ? 'bad' : /Low|Expiring|Due/.test(r[col]) ? 'warn' : null);

function modal(title, body, { wide = false, foot = null } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>${title}</h2><button class="x" aria-label="Close">×</button></div>
      <div class="modal-body">${body}</div>
      ${foot ? html`<div class="modal-foot">${foot}</div>` : ''}
    </div>`.s;
  document.body.appendChild(back);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  $('.x', back).onclick = close;
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  setTimeout(() => $('input, select, textarea', back)?.focus(), 30);
  return { el: back, close };
}

function confirmBox(title, message, okLabel = 'Confirm') {
  return new Promise((resolve) => {
    const m = modal(title, html`<p>${message}</p>`, {
      foot: html`<button class="btn" data-a="no">Cancel</button><button class="btn primary" data-a="yes">${okLabel}</button>`,
    });
    $('[data-a=no]', m.el).onclick = () => { m.close(); resolve(false); };
    $('[data-a=yes]', m.el).onclick = () => { m.close(); resolve(true); };
  });
}

const options = (list, selected, { blank = null, value = 'id', label = 'name' } = {}) => html`${blank !== null ? html`<option value="">${blank}</option>` : ''}${list.map((o) =>
  html`<option value="${o[value]}" ${String(o[value]) === String(selected ?? '') ? raw('selected') : ''}>${o[label]}</option>`)}`;

function stockBadge(i) {
  if (i.kind === 'equipment' && !i.reorder_level) return '';
  if (i.usable_stock <= 0) return html`<span class="badge bad">Out of stock</span>`;
  if (i.reorder_level > 0 && i.usable_stock <= i.reorder_level) return html`<span class="badge warn">Low</span>`;
  return html`<span class="badge ok">OK</span>`;
}
function expiryBadge(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return '';
  if (daysLeft < 0) return html`<span class="badge bad">Expired ${-daysLeft}d ago</span>`;
  if (daysLeft <= 30) return html`<span class="badge bad">${daysLeft}d left</span>`;
  return html`<span class="badge warn">${daysLeft}d left</span>`;
}
const daysUntil = (iso) => iso ? Math.round((new Date(iso + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 86400000) : null;

async function loadMeta(force = false) {
  if (!S.meta || force) S.meta = await GET('/meta');
  S.settings = S.meta.settings;
  return S.meta;
}

// Item search box (combobox). onPick(item) is called with the chosen item.
let itemCache = null;
async function getItems(force = false) {
  if (!itemCache || force) itemCache = (await GET('/items')).items;
  return itemCache;
}
function itemCombo(input, onPick, { placeholder = 'Search item name or code…' } = {}) {
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  const wrap = document.createElement('div');
  wrap.className = 'combo';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  let list = null, matches = [], hl = 0;
  const close = () => { list?.remove(); list = null; };
  const show = async () => {
    const items = await getItems();
    const term = input.value.trim().toLowerCase();
    matches = items.filter((i) => !term || `${i.code} ${i.name} ${i.strength || ''}`.toLowerCase().includes(term)).slice(0, 40);
    hl = 0;
    close();
    list = document.createElement('div');
    list.className = 'combo-list';
    list.innerHTML = matches.length ? matches.map((i, n) => html`<div data-n="${n}" class="${n === 0 ? 'hl' : ''}">
        <strong>${i.name}</strong> ${i.strength ? html`<span class="muted">${i.strength}</span>` : ''}
        <div class="meta">${i.code} · ${i.category} · in stock: ${fmtNum(i.usable_stock)} ${i.unit}${i.expired_stock ? html` · <span style="color:var(--bad)">${fmtNum(i.expired_stock)} expired</span>` : ''}</div>
      </div>`.s).join('') : '<div class="muted">No matching items</div>';
    wrap.appendChild(list);
    $$('[data-n]', list).forEach((d) => d.addEventListener('mousedown', (e) => { e.preventDefault(); pick(+d.dataset.n); }));
  };
  const pick = (n) => {
    const it = matches[n];
    if (!it) return;
    input.value = `${it.name}${it.strength ? ' ' + it.strength : ''} (${it.code})`;
    input.dataset.itemId = it.id;
    close();
    onPick(it);
  };
  input.addEventListener('focus', show);
  input.addEventListener('input', () => { delete input.dataset.itemId; show(); });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (!list) return;
    const rows = $$('[data-n]', list);
    if (e.key === 'ArrowDown') { hl = Math.min(hl + 1, rows.length - 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hl = Math.max(hl - 1, 0); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(hl); return; }
    else if (e.key === 'Escape') { close(); return; }
    else return;
    rows.forEach((r, i) => r.classList.toggle('hl', i === hl));
    rows[hl]?.scrollIntoView({ block: 'nearest' });
  });
}

// ---------------------------------------------------------------------------
// Auth screens
// ---------------------------------------------------------------------------
async function renderAuth() {
  const root = $('#root');
  let setup = { needed: false };
  try { setup = await GET('/setup'); } catch (e) {
    root.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
      <h1>Cannot reach the server</h1><p class="muted">${e.message}</p><button class="btn primary" data-reload>Try again</button></div></div>`.s;
    return;
  }
  const center = setup.center || 'Inguraidhoo Health Center';
  if (setup.needed) {
    root.innerHTML = html`<div class="auth-wrap"><div class="auth-card">
      <div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
      <h1>Welcome — first-time setup</h1>
      <p class="muted">${center} inventory. Create the first administrator account. You can add other staff afterwards.</p>
      <form id="f">
        <div><label>Full name</label><input name="full_name" required></div>
        <div><label>Designation</label><input name="designation" placeholder="e.g. Medical Officer in charge"></div>
        <div><label>Username</label><input name="username" required autocomplete="username" pattern="[A-Za-z0-9._\\-]{3,50}"></div>
        <div><label>Password</label><input name="password" type="password" required minlength="8" autocomplete="new-password"><div class="field-hint">At least 8 characters</div></div>
        <div><label>Confirm password</label><input name="password2" type="password" required minlength="8" autocomplete="new-password"></div>
        <div id="err" class="err hidden"></div>
        <button class="btn primary">Create admin account</button>
      </form></div></div>`.s;
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const err = $('#err');
      if (d.password !== d.password2) { err.textContent = 'Passwords do not match'; err.classList.remove('hidden'); return; }
      try {
        const r = await POST('/setup', d);
        setToken(r.token);
        render();
      } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
    };
    return;
  }
  root.innerHTML = html`<div class="auth-wrap"><div class="auth-card">
    <div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
    <h1>${center}</h1>
    <p class="muted">Inventory management · Sign in to continue</p>
    <form id="f">
      <div><label>Username</label><input name="username" required autocomplete="username" autocapitalize="none"></div>
      <div><label>Password</label><input name="password" type="password" required autocomplete="current-password"></div>
      <div id="err" class="err hidden"></div>
      <button class="btn primary">Sign in</button>
      <p class="small muted">Forgot your password? Ask the administrator to reset it.</p>
    </form></div></div>`.s;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    btn.disabled = true;
    try {
      const r = await POST('/login', formData(e.target));
      setToken(r.token);
      render();
    } catch (ex) { $('#err').textContent = ex.message; $('#err').classList.remove('hidden'); btn.disabled = false; }
  };
}

function renderForcePassword() {
  $('#root').innerHTML = html`<div class="auth-wrap"><div class="auth-card">
    <div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
    <h1>Set a new password</h1>
    <p class="muted">Hello ${S.user.full_name}. Your account uses a temporary password. Please choose your own.</p>
    <form id="f">
      <div><label>Temporary / current password</label><input name="current_password" type="password" required autocomplete="current-password"></div>
      <div><label>New password</label><input name="new_password" type="password" required minlength="8" autocomplete="new-password"></div>
      <div><label>Confirm new password</label><input name="new_password2" type="password" required minlength="8" autocomplete="new-password"></div>
      <div id="err" class="err hidden"></div>
      <button class="btn primary">Save password</button>
      <a href="#" id="lo" class="small">Sign out</a>
    </form></div></div>`.s;
  $('#lo').onclick = (e) => { e.preventDefault(); logout(); };
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.new_password !== d.new_password2) { $('#err').textContent = 'Passwords do not match'; $('#err').classList.remove('hidden'); return; }
    try {
      await POST('/me/password', d);
      S.user.must_change_password = false;
      toast('Password updated', 'ok');
      render();
    } catch (ex) { $('#err').textContent = ex.message; $('#err').classList.remove('hidden'); }
  };
}

async function logout() {
  try { await POST('/logout'); } catch {}
  setToken(null); S.user = null; S.meta = null; itemCache = null;
  location.hash = '';
  render();
}

// ---------------------------------------------------------------------------
// Shell & router
// ---------------------------------------------------------------------------
const NAV = [
  { group: null, items: [
    ['dashboard', '▦', 'Dashboard', null],
    ['items', '◫', 'Stock items', 'stock_view'],
    ['receive', '⤓', 'Receive stock', 'stock_manage'],
    ['issue', '⤒', 'Issue stock', 'stock_issue'],
    ['movements', '≡', 'Transactions', 'stock_view'],
  ] },
  { group: 'Equipment', items: [['assets', '⚙', 'Equipment register', 'equipment_view']] },
  { group: 'Duty roster', items: [
    ['roster/hca', '◷', 'Health Care Attendants & Drivers', 'roster:hca'],
    ['roster/nurses', '◷', 'Nurses', 'roster:nurses'],
    ['roster/doctors', '◷', 'CSO', 'roster:doctors'],
    ['leave', '✈', 'Leave balance', 'leave_view'],
  ] },
  { group: 'Reports', items: [['reports', '▤', 'Reports', 'reports']] },
  { group: 'Manage', items: [
    ['suppliers', '⌂', 'Suppliers', 'stock_view'],
    ['settings', '⚑', 'Settings & users', 'settings'],
    ['account', '☺', 'My account', null],
  ] },
];

const navAllowed = (n) => (String(n[3]).startsWith('roster:') ? canRoster(n[3].slice(7)) : can(n[3]));
function renderShell() {
  const center = S.settings.center_name || 'Inguraidhoo Health Center';
  $('#root').innerHTML = html`<div class="app">
    <aside class="sidebar" id="sb">
      <div class="brand"><div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div><div><div class="brand-name">${center}</div><div class="brand-sub">Inventory &amp; duty roster</div></div></div>
      <nav class="nav">${NAV.filter((g) => g.items.some(navAllowed)).map((g) => html`${g.group ? html`<div class="nav-label">${g.group}</div>` : ''}${g.items.filter(navAllowed).map((n) =>
        html`<a href="#/${n[0]}" data-nav="${n[0]}"><span class="ico">${n[1]}</span>${n[2]}${n[0] === 'dashboard' ? raw('<span class="badge bad hidden" id="alertCount"></span>') : ''}</a>`)}`)}</nav>
      <div class="sidebar-foot"><div class="who">${S.user.full_name}</div><div class="small" style="opacity:.75">${S.user.is_admin ? 'Administrator' : (S.user.designation || 'Staff')}</div>
        <a href="#" id="logout" class="small">Sign out</a></div>
    </aside>
    <div class="main">
      <div class="topbar"><button id="menu" aria-label="Menu">☰</button><strong>${center}</strong></div>
      <div class="content" id="view"></div>
    </div>
  </div>`.s;
  $('#logout').onclick = (e) => { e.preventDefault(); logout(); };
  $('#menu').onclick = () => $('#sb').classList.toggle('open');
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  return { page: parts[0] || 'dashboard', id: parts[1], query: new URLSearchParams(qs || '') };
}

const PAGES = {};
async function route() {
  if (!S.user) return;
  const { page, id, query } = parseHash();
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page || a.dataset.nav === `${page}/${id || 'hca'}`));
  $('#sb')?.classList.remove('open');
  const view = $('#view');
  if (!view) return;
  view.innerHTML = '<div class="muted">Loading…</div>';
  const fn = PAGES[page] || PAGES.dashboard;
  const navItem = NAV.flatMap((g) => g.items).find((n) => n[0] === (page === 'roster' ? `roster/${id || 'hca'}` : page));
  if (navItem && !navAllowed(navItem)) {
    view.innerHTML = html`<div class="panel panel-body"><div class="err">You do not have access to this page. Ask an administrator if you need it.</div></div>`.s;
    return;
  }
  try {
    await fn(view, { id, query });
  } catch (e) {
    view.innerHTML = html`<div class="panel panel-body"><div class="err">${e.message}</div></div>`.s;
  }
  window.scrollTo(0, 0);
}

async function render() {
  if (!S.token) return renderAuth();
  try {
    const me = await GET('/me');
    S.user = me.user; S.settings = me.settings;
  } catch { return renderAuth(); }
  if (S.user.must_change_password) return renderForcePassword();
  await loadMeta();
  renderShell();
  route();
  refreshAlertCount();
}
async function refreshAlertCount() {
  try {
    const d = await GET('/dashboard');
    const n = d.totals.alerts;
    const el = $('#alertCount');
    if (el) { el.textContent = n; el.classList.toggle('hidden', !n); }
  } catch {}
}
window.addEventListener('hashchange', route);
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-print]')) window.print();
  if (e.target.closest('[data-reload]')) location.reload();
});
document.addEventListener('submit', (e) => { if (e.target.classList.contains('filters')) e.preventDefault(); });

function printHeader(title, sub = '') {
  return html`<div class="print-head"><div style="font-size:14pt;font-weight:700">${S.settings.center_name}</div>
    <div>${S.settings.center_address || ''}</div>
    <div style="margin-top:6px;font-size:12pt;font-weight:700">${title}</div>
    <div class="small">${sub}${sub ? ' · ' : ''}Printed ${fmtDateTime(new Date())} by ${S.user.full_name}</div></div>`;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
// Duty roster leave for one day, by leave type (opened from the dashboard box)
async function leaveModal(date) {
  const m = modal('Staff on leave or off', html`<div class="leave-nav"><button class="btn small" data-day="-1">‹ Previous day</button>
      <input type="date" id="lvDate" value="${date}"><button class="btn small" data-day="1">Next day ›</button><button class="btn small" data-day="0">Today</button></div>
    <div id="lvBody"><div class="muted">Loading…</div></div>`, { wide: true });
  const load = async (day) => {
    $('#lvDate', m.el).value = day;
    const body = $('#lvBody', m.el);
    try {
      const r = await GET(`/roster-leave?date=${day}`);
      const order = Object.keys(r.types).filter((c) => r.counts[c]);
      body.innerHTML = html`<p><strong>${r.total}</strong> ${r.total === 1 ? 'person is' : 'people are'} on leave or off on ${fmtDate(day)}.</p>
        <div class="leave-types">${Object.keys(r.types).map((c) => html`<div class="leave-type ${r.counts[c] ? 'has' : ''}"><div class="lt-code">${c}</div><div class="lt-name">${r.types[c]}</div><div class="lt-n">${r.counts[c] || 0}</div></div>`)}</div>
        ${order.length ? html`<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Leave / off</th><th>Name</th><th>Designation</th><th>Roster</th></tr></thead><tbody>
          ${order.flatMap((c) => r.people.filter((p) => p.code === c).map((p) => html`<tr class="clickable" data-href="${ROSTERS[p.section] ? `#/roster/${p.section}?week=${day}` : '#/leave'}"><td><strong>${c}</strong> <span class="muted small">${r.types[c]}</span></td><td>${p.name}</td><td>${p.designation || ''}</td><td>${p.roster}</td></tr>`))}
          </tbody></table></div>` : html`<div class="empty">Nobody is on leave or off on this day.</div>`}`.s;
      $$('[data-href]', body).forEach((tr) => tr.onclick = () => { m.close(); location.hash = tr.dataset.href; });
    } catch (e) { body.innerHTML = html`<div class="err">${e.message}</div>`.s; }
  };
  $$('[data-day]', m.el).forEach((b) => b.onclick = () => load(+b.dataset.day ? addDays($('#lvDate', m.el).value || today(), +b.dataset.day) : today()));
  $('#lvDate', m.el).onchange = (e) => e.target.value && load(e.target.value);
  load(date);
}
// Small line icons for the dashboard (drawn here, no outside files)
const ICON = {
  staff: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
  duty: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m9 16 2 2 4-4"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  tool: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  roster: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01"/>',
  boxes: '<path d="M7 11 3 13v5l4 2 4-2v-5z"/><path d="m17 11-4 2v5l4 2 4-2v-5z"/><path d="m12 2-4 2v5l4 2 4-2V4z"/>',
  monitor: '<rect x="2" y="3" width="15" height="12" rx="2"/><path d="M6 21h7M9.5 15v6"/><circle cx="19" cy="6" r="2.5"/>',
  leave: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
};
const icon = (k) => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`);

PAGES.dashboard = async (view) => {
  const seeStock = can('stock_view'), seeEquip = can('equipment_view'), seeRoster = canAnyRoster(), rosterHref = `#/roster/${firstRoster() || 'hca'}`;
  const [d, lv] = await Promise.all([GET('/dashboard'), seeRoster ? GET('/roster-leave').catch(() => null) : null]);
  const t = d.totals;
  const expired = d.expiring.filter((e) => e.days_left < 0);
  const soon = d.expiring.filter((e) => e.days_left >= 0);
  const longDay = new Date(today() + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const dutySub = lv && lv.on_duty ? ['M', 'E', 'N', 'F'].filter((c) => lv.duty_counts[c]).map((c) => `${c} ${lv.duty_counts[c]}`).concat(
    Object.keys(lv.duty_counts).filter((c) => !['M', 'E', 'N', 'F'].includes(c)).map((c) => `${c} ${lv.duty_counts[c]}`)).join(' · ') : '';
  // Important notifications, most urgent first
  const notes = [];
  const note = (level, ic, text, href, id) => notes.push({ level, ic, text, href, id });
  if (seeStock && t.out_of_stock) note('bad', 'box', `${t.out_of_stock} item${t.out_of_stock === 1 ? ' is' : 's are'} out of stock`, '#/items?status=out');
  if (seeStock && t.expired_batches) note('bad', 'alert', `${t.expired_batches} expired batch${t.expired_batches === 1 ? '' : 'es'} still in stock`, '#/reports?tab=expiry');
  if (seeStock && t.low_stock) note('warn', 'box', `${t.low_stock} item${t.low_stock === 1 ? ' is' : 's are'} at or below the reorder level`, '#/items?status=low');
  if (seeStock && t.expiring_batches) note('warn', 'alert', `${t.expiring_batches} batch${t.expiring_batches === 1 ? '' : 'es'} expiring in the next ${d.warn_days} days`, '#/reports?tab=expiry');
  if (seeEquip && d.assets.needs_attention) note('warn', 'tool', `${d.assets.needs_attention} equipment under repair or out of order`, '#/assets?status=under_repair');
  if (seeEquip && d.assets.service_due) note('warn', 'tool', `${d.assets.service_due} equipment due for service in 30 days`, '#/assets?service_due=1');
  if (lv && lv.total) note('info', 'leave', `${lv.total} staff on leave or off today — ${Object.entries(lv.counts).map(([c, n]) => `${c} ${n}`).join(' · ')}`, null, 'leaveNote');
  view.innerHTML = html`
    <div class="page-head"><div><h1>Overview Dashboard</h1><div class="muted">${longDay} · ${S.settings.center_name}</div></div>
      <div class="spacer"></div>
      <div class="btn-row">${can('stock_manage') ? html`<a class="btn" href="#/receive">⤓ Receive stock</a>` : ''}${can('stock_issue') ? html`<a class="btn primary" href="#/issue">⤒ Issue stock</a>` : ''}</div></div>
    <div class="dash-stats">
      ${seeRoster ? html`<a class="dstat teal" href="${rosterHref}"><span class="dicon">${icon('staff')}</span><div class="dnum">${lv ? lv.staff_total : '–'}</div><div class="dlabel">Total Staff</div><div class="dsub">On the duty rosters</div></a>
      <a class="dstat blue" href="${rosterHref}"><span class="dicon">${icon('duty')}</span><div class="dnum">${lv ? lv.on_duty : '–'}</div><div class="dlabel">On Duty Today</div><div class="dsub">${dutySub || 'No shifts entered for today'}</div></a>` : ''}
      ${seeStock ? html`<a class="dstat amber" href="#/items?status=low"><span class="dicon">${icon('box')}</span><div class="dnum">${t.low_stock}</div><div class="dlabel">Low Stock Items</div><div class="dsub">${t.out_of_stock ? `${t.out_of_stock} out of stock` : `${fmtNum(t.items)} active item${t.items === 1 ? '' : 's'}`}</div></a>` : ''}
      ${seeEquip ? html`<a class="dstat violet" href="#/assets"><span class="dicon">${icon('tool')}</span><div class="dnum">${d.assets.total}</div><div class="dlabel">Registered Equipment</div><div class="dsub">${d.assets.needs_attention ? `${d.assets.needs_attention} need attention` : 'All working'}</div></a>` : ''}
      ${lv ? html`<button type="button" class="dstat rose" id="leaveKpi"><span class="dicon">${icon('leave')}</span><div class="dnum">${lv.total}</div><div class="dlabel">On Leave / Off Today</div><div class="dsub">${lv.total ? Object.entries(lv.counts).map(([c, n]) => `${c} ${n}`).join(' · ') : 'Nobody on leave or off'}</div></button>` : ''}
    </div>
    <h2 class="dash-h">Main Modules</h2>
    <div class="dash-mods">
      ${seeRoster ? html`<a class="dmod" href="${rosterHref}"><span class="dmicon teal">${icon('roster')}</span><strong>Roster</strong><span>Weekly duty</span></a>` : ''}
      ${seeStock ? html`<a class="dmod" href="#/items"><span class="dmicon amber">${icon('boxes')}</span><strong>Inventory</strong><span>Stock control</span></a>` : ''}
      ${seeEquip ? html`<a class="dmod" href="#/assets"><span class="dmicon violet">${icon('monitor')}</span><strong>Equipment</strong><span>Asset register</span></a>` : ''}
    </div>
    <h2 class="dash-h">Important Notifications</h2>
    <div class="panel dash-notes">${notes.length ? notes.map((n) => html`<${raw(n.href ? 'a' : 'button type="button"')} class="dnote ${n.level}" ${n.href ? raw(`href="${n.href}"`) : ''} ${n.id ? raw(`id="${n.id}"`) : ''}><span class="dnicon">${icon(n.ic)}</span><span>${n.text}</span><span class="dngo">›</span></${raw(n.href ? 'a' : 'button')}>`)
      : html`<div class="dnote ok"><span class="dnicon">${icon('ok')}</span><span>All clear — nothing needs attention.</span></div>`}</div>
    ${seeStock ? html`<div class="grid grid-2" style="margin-top:18px">
      <div class="panel">
        <div class="panel-head"><h2>Reorder needed</h2><span class="spacer"></span><a href="#/reports?tab=reorder" class="small">Reorder list →</a></div>
        ${d.low_stock.length ? html`<div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">In stock</th><th class="num">Reorder at</th><th></th></tr></thead><tbody>
          ${d.low_stock.map((i) => html`<tr class="clickable" data-href="#/items/${i.id}"><td>${i.name} <span class="muted small">${i.strength || ''}</span><div class="small muted">${i.code}</div></td>
            <td class="num">${fmtNum(i.usable_stock)} ${i.unit}</td><td class="num">${fmtNum(i.reorder_level)}</td><td>${stockBadge(i)}</td></tr>`)}
          </tbody></table></div>` : html`<div class="empty">All items are above their reorder level.</div>`}
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Expiry alerts</h2><span class="spacer"></span><a href="#/reports?tab=expiry" class="small">Expiry report →</a></div>
        ${d.expiring.length ? html`<div class="table-wrap"><table><thead><tr><th>Item</th><th>Batch</th><th>Expiry</th><th class="num">Qty</th></tr></thead><tbody>
          ${[...expired, ...soon].slice(0, 15).map((e) => html`<tr class="clickable" data-href="#/items/${e.item_id}"><td>${e.name}<div class="small muted">${e.code}</div></td><td>${e.batch_no || '—'}</td>
            <td class="nowrap">${fmtDate(e.expiry_date)}<br>${expiryBadge(e.days_left)}</td><td class="num">${fmtNum(e.qty)} ${e.unit}</td></tr>`)}
          </tbody></table></div>` : html`<div class="empty">Nothing expiring in the next ${d.warn_days} days.</div>`}
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Recent activity</h2><span class="spacer"></span><a href="#/movements" class="small">All transactions →</a></div>
        ${d.recent.length ? html`<div class="table-wrap"><table><tbody>
          ${d.recent.map((m) => html`<tr><td><span class="badge ${TYPE_BADGE[m.type]}">${TYPE_LABEL[m.type]}</span></td>
            <td>${m.item}<div class="small muted">${m.department || m.supplier || m.reference || ''}</div></td>
            <td class="num">${m.qty > 0 ? '+' : ''}${fmtNum(m.qty)} ${m.unit}</td>
            <td class="small muted">${fmtDateTime(m.created_at)}<br>${m.by_user || ''}</td></tr>`)}
          </tbody></table></div>` : html`<div class="empty">No transactions yet. Start by adding items and receiving stock.</div>`}
      </div>
      <div class="panel">
        <div class="panel-head"><h2>This month</h2></div>
        <div class="panel-body dash-month">
          <a href="#/movements?type=receive&from=${today().slice(0, 8)}01"><span>Received</span><strong>${fmtNum(t.receipts)}</strong></a>
          <a href="#/movements?type=issue&from=${today().slice(0, 8)}01"><span>Issued</span><strong>${fmtNum(t.issues)}</strong></a>
          <div><span>Stock value</span><strong>${fmtMoney(t.stock_value)}</strong></div>
          <a href="#/items"><span>Active items</span><strong>${fmtNum(t.items)}</strong></a>
        </div>
      </div>
    </div>` : ''}`.s;
  $$('[data-href]', view).forEach((tr) => tr.onclick = () => { location.hash = tr.dataset.href; });
  if ($('#leaveKpi', view)) $('#leaveKpi', view).onclick = () => leaveModal(today());
  if ($('#leaveNote', view)) $('#leaveNote', view).onclick = () => leaveModal(today());
};

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------
PAGES.items = async (view, { id, query }) => {
  if (id) return itemDetail(view, id);
  const st = { kind: query.get('kind') || '', status: query.get('status') || '', q: '', category_id: '', inactive: false };
  const meta = await loadMeta();
  view.innerHTML = html`
    <div class="page-head"><h1>Stock items</h1><div class="spacer"></div>
      <div class="btn-row"><button class="btn" id="csv">Export Excel</button>${can('stock_manage') ? html`<button class="btn primary" id="add">+ Add item</button>` : ''}</div></div>
    <div class="panel">
      <div class="panel-head" style="display:block">
        <div class="tabs" id="kinds"><button data-k="">All</button>${Object.entries(KINDS).map(([k, l]) => html`<button data-k="${k}">${l}</button>`)}</div>
        <div class="filters" style="margin-top:12px">
          <div class="grow"><label>Search</label><input id="q" placeholder="Name, code or strength"></div>
          <div><label>Category</label><select id="cat"></select></div>
          <div><label>Status</label><select id="status">
            <option value="">All</option><option value="low">Low / reorder</option><option value="out">Out of stock</option><option value="expiring">Expired or expiring</option></select></div>
          <div><label class="check" style="margin-top:22px"><input type="checkbox" id="inactive"> Show inactive</label></div>
        </div>
      </div>
      <div class="table-wrap" id="tbl"><div class="empty">Loading…</div></div>
    </div>`.s;
  const catSel = $('#cat');
  const fillCats = () => { catSel.innerHTML = options(meta.categories.filter((c) => !st.kind || c.kind === st.kind), st.category_id, { blank: 'All categories' }).s; };
  fillCats();
  $('#status').value = st.status;
  let rows = [];
  const load = async () => {
    const p = new URLSearchParams();
    if (st.kind) p.set('kind', st.kind);
    if (st.status) p.set('status', st.status);
    if (st.q) p.set('q', st.q);
    if (st.category_id) p.set('category_id', st.category_id);
    if (st.inactive) p.set('active', 'all');
    rows = (await GET('/items?' + p)).items;
    $('#tbl').innerHTML = (rows.length ? html`<table><thead><tr><th>Code</th><th>Item</th><th>Category</th><th class="num">In stock</th><th class="num">Reorder at</th><th>Next expiry</th><th>Status</th></tr></thead><tbody>
      ${rows.map((i) => html`<tr class="clickable" data-id="${i.id}">
        <td class="nowrap">${i.code}</td>
        <td><strong>${i.name}</strong> ${i.strength ? html`<span class="muted">${i.strength}</span>` : ''} ${i.dosage_form ? html`<span class="muted small">· ${i.dosage_form}</span>` : ''}${!i.active ? html` <span class="badge">Inactive</span>` : ''}
          ${i.storage_location ? html`<div class="small muted">📍 ${i.storage_location}</div>` : ''}</td>
        <td class="small">${i.category}</td>
        <td class="num"><strong>${fmtNum(i.usable_stock)}</strong> ${i.unit}${i.expired_stock ? html`<div class="small" style="color:var(--bad)">+${fmtNum(i.expired_stock)} expired</div>` : ''}</td>
        <td class="num">${i.reorder_level ? fmtNum(i.reorder_level) : '—'}</td>
        <td class="nowrap">${i.next_expiry ? html`${fmtDate(i.next_expiry)}${daysUntil(i.next_expiry) <= Number(S.settings.expiry_warning_days || 90) ? html`<br>${expiryBadge(daysUntil(i.next_expiry))}` : ''}` : html`<span class="muted">—</span>`}</td>
        <td>${stockBadge(i)}</td></tr>`)}
      </tbody></table>` : html`<div class="empty">No items found.${can('stock_manage') && !st.q && !st.status ? ' Click “Add item” to create your first stock item.' : ''}</div>`).s;
    $$('[data-id]', view).forEach((tr) => tr.onclick = () => { location.hash = '#/items/' + tr.dataset.id; });
  };
  const setKind = (k) => { st.kind = k; st.category_id = ''; fillCats(); $$('#kinds button').forEach((b) => b.classList.toggle('active', b.dataset.k === k)); load(); };
  $$('#kinds button').forEach((b) => b.onclick = () => setKind(b.dataset.k));
  let tmr;
  $('#q').oninput = (e) => { clearTimeout(tmr); tmr = setTimeout(() => { st.q = e.target.value.trim(); load(); }, 250); };
  catSel.onchange = (e) => { st.category_id = e.target.value; load(); };
  $('#status').onchange = (e) => { st.status = e.target.value; load(); };
  $('#inactive').onchange = (e) => { st.inactive = e.target.checked; load(); };
  $('#add')?.addEventListener('click', () => itemForm(null, (r) => { location.hash = '#/items/' + r.id; }));
  $('#csv').onclick = () => downloadExcel(`ihc-stock-items-${today()}.xlsx`,
    ['Code', 'Name', 'Strength', 'Form', 'Category', 'Type', 'Unit', 'Usable stock', 'Expired stock', 'Reorder level', 'Next expiry', 'Location', 'Stock value (MVR)', 'Status'],
    rows.map((i) => [i.code, i.name, i.strength, i.dosage_form, i.category, KINDS[i.kind], i.unit, i.usable_stock, i.expired_stock, i.reorder_level, i.next_expiry, i.storage_location, Number(i.stock_value.toFixed(2)), stockStatus(i)]),
    { title: 'Stock items', period: `As of ${fmtDate(today())}`, totals: ['Stock value (MVR)'], tint: statusTint(13) });
  setKind(st.kind);
};

function itemForm(item, onSaved) {
  const meta = S.meta;
  const isNew = !item;
  const it = item || { unit: 'pcs', reorder_level: 0, track_expiry: true, active: true };
  const catOpts = html`${Object.entries(KINDS).map(([k, l]) => html`<optgroup label="${l}">${meta.categories.filter((c) => c.kind === k).map((c) =>
    html`<option value="${c.id}" data-kind="${c.kind}" ${c.id === it.category_id ? raw('selected') : ''}>${c.name}</option>`)}</optgroup>`)}`;
  const m = modal(isNew ? 'Add stock item' : 'Edit item', html`<form id="itemf" class="form-grid">
      <div class="full"><label>Item name *</label><input name="name" required value="${it.name || ''}" placeholder="e.g. Paracetamol, Surgical gloves (medium), CBC reagent"></div>
      <div><label>Category *</label><select name="category_id" required><option value="">Choose…</option>${catOpts}</select></div>
      <div><label>Item code</label><input name="code" value="${it.code || ''}" ${isNew ? raw('placeholder="Auto (e.g. MED-0001)"') : raw('required')}></div>
      <div><label>Unit of issue *</label><input name="unit" list="units" required value="${it.unit || 'pcs'}"><datalist id="units">${UNITS.map((u) => html`<option value="${u}">`)}</datalist></div>
      <div class="med"><label>Dosage form</label><input name="dosage_form" list="forms" value="${it.dosage_form || ''}"><datalist id="forms">${FORMS.map((u) => html`<option value="${u}">`)}</datalist></div>
      <div class="med"><label>Strength / size</label><input name="strength" value="${it.strength || ''}" placeholder="e.g. 500 mg, 5 ml, 10 cm"></div>
      <div><label>Reorder level</label><input name="reorder_level" type="number" min="0" step="any" value="${it.reorder_level ?? 0}"><div class="field-hint">Alert when usable stock reaches this</div></div>
      <div><label>Storage location</label><input name="storage_location" value="${it.storage_location || ''}" placeholder="e.g. Pharmacy shelf B2, Fridge"></div>
      <div class="full"><label class="check"><input type="checkbox" name="track_expiry" ${it.track_expiry ? raw('checked') : ''}> Track batch numbers &amp; expiry dates</label></div>
      <div class="full"><label>Notes</label><textarea name="notes">${it.notes || ''}</textarea></div>
      ${!isNew ? html`<div class="full"><label class="check"><input type="checkbox" name="active" ${it.active ? raw('checked') : ''}> Active (uncheck to hide discontinued items)</label></div>` : ''}
      ${isNew ? html`<div class="full" style="border-top:1px solid var(--line);padding-top:12px"><h3>Opening stock <span class="muted small">(optional — quantity already on the shelf)</span></h3></div>
        <div><label>Quantity</label><input name="opening_qty" type="number" min="0" step="any"></div>
        <div class="exp"><label>Batch no.</label><input name="opening_batch_no"></div>
        <div class="exp"><label>Expiry date</label><input name="opening_expiry" type="date"></div>
        <div><label>Unit cost (MVR)</label><input name="opening_unit_cost" type="number" min="0" step="any"></div>` : ''}
    </form>`, { foot: html`<button class="btn" data-a="cancel">Cancel</button><button class="btn primary" data-a="save">${isNew ? 'Add item' : 'Save changes'}</button>`, wide: true });
  const f = $('#itemf', m.el);
  const sync = () => {
    const opt = f.category_id.selectedOptions[0];
    const kind = opt?.dataset.kind;
    $$('.med', f).forEach((el) => el.style.display = !kind || kind === 'medicine' || kind === 'lab' ? '' : 'none');
    $$('.exp', f).forEach((el) => el.style.display = f.track_expiry.checked ? '' : 'none');
  };
  f.category_id.onchange = () => {
    const kind = f.category_id.selectedOptions[0]?.dataset.kind;
    if (isNew) f.track_expiry.checked = kind === 'medicine' || kind === 'lab';
    sync();
  };
  f.track_expiry.onchange = sync;
  sync();
  $('[data-a=cancel]', m.el).onclick = m.close;
  $('[data-a=save]', m.el).onclick = (e) => busy(e.target, async () => {
    if (!f.reportValidity()) return;
    const d = formData(f);
    if (isNew && Number(d.opening_qty) > 0 && d.track_expiry && !d.opening_expiry) throw new Error('Enter the expiry date for the opening stock');
    const r = isNew ? await POST('/items', d) : await PUT('/items/' + item.id, d);
    itemCache = null;
    m.close();
    toast(isNew ? `Item added (${r.code})` : 'Item updated', 'ok');
    onSaved?.(r.id ? r : { id: item.id });
  });
}

async function itemDetail(view, id) {
  const d = await GET('/items/' + id);
  const i = d.item;
  view.innerHTML = html`
    <div class="page-head"><div><div class="small"><a href="#/items">← Stock items</a></div>
      <h1>${i.name} ${i.strength ? html`<span class="muted" style="font-weight:400">${i.strength}</span>` : ''}</h1>
      <div class="muted small">${i.code} · ${i.category} · ${KINDS[i.kind]} ${!i.active ? html`<span class="badge">Inactive</span>` : ''}</div></div>
      <div class="spacer"></div>
      <div class="btn-row">
        ${can('stock_manage') ? html`<a class="btn" href="#/receive?item=${i.id}">⤓ Receive</a>` : ''}
        ${can('stock_issue') ? html`<a class="btn primary" href="#/issue?item=${i.id}">⤒ Issue</a>` : ''}
        ${can('stock_manage') ? html`<button class="btn" id="edit">Edit</button>` : ''}
        ${can('admin') ? html`<button class="btn danger" id="del">Delete</button>` : ''}
      </div></div>
    <div class="kpis">
      <div class="kpi ${i.usable_stock <= 0 ? 'bad' : i.reorder_level && i.usable_stock <= i.reorder_level ? 'warn' : 'ok'}"><div class="label">Usable stock</div><div class="value">${fmtNum(i.usable_stock)} <span class="small muted">${i.unit}</span></div></div>
      <div class="kpi"><div class="label">Reorder level</div><div class="value">${fmtNum(i.reorder_level)}</div></div>
      <div class="kpi ${i.expired_stock ? 'bad' : ''}"><div class="label">Expired (to dispose)</div><div class="value">${fmtNum(i.expired_stock)}</div></div>
      <div class="kpi"><div class="label">Next expiry</div><div class="value" style="font-size:1.15rem">${i.next_expiry ? fmtDate(i.next_expiry) : '—'}</div></div>
      <div class="kpi"><div class="label">Stock value</div><div class="value" style="font-size:1.15rem">${fmtMoney(i.stock_value)}</div></div>
    </div>
    <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
      <div class="panel"><div class="panel-head"><h2>Batches in stock</h2><span class="muted small">Issued first-expiry-first-out</span></div>
        ${d.batches.length ? html`<div class="table-wrap"><table><thead><tr><th>Batch</th><th>Expiry</th><th class="num">Qty</th><th class="num">Unit cost</th><th>Supplier</th><th></th></tr></thead><tbody>
          ${d.batches.map((b) => html`<tr><td>${b.batch_no || html`<span class="muted">—</span>`}</td>
            <td class="nowrap">${b.expiry_date ? html`${fmtDate(b.expiry_date)} ${b.days_left <= Number(S.settings.expiry_warning_days || 90) ? expiryBadge(b.days_left) : ''}` : html`<span class="muted">No expiry</span>`}</td>
            <td class="num"><strong>${fmtNum(b.qty)}</strong></td><td class="num">${b.unit_cost != null ? fmtNum(b.unit_cost) : ''}</td>
            <td class="small">${b.supplier || ''}<div class="muted">${fmtDate(String(b.received_at).slice(0, 10))}</div></td>
            <td class="nowrap">${can('stock_manage') ? html`<button class="btn small" data-adj="${b.id}">Count</button> <button class="btn small danger" data-disp="${b.id}">Dispose</button>` : ''}
              ${can('stock_issue') ? html` <button class="btn small" data-ret="${b.id}">Return</button>` : ''}</td></tr>`)}
          </tbody></table></div>` : html`<div class="empty">No stock on hand.</div>`}
      </div>
      <div class="panel"><div class="panel-head"><h2>Details</h2></div><div class="panel-body">
        <dl class="detail-list">
          <dt>Unit</dt><dd>${i.unit}</dd>
          ${i.dosage_form ? html`<dt>Form</dt><dd>${i.dosage_form}</dd>` : ''}
          <dt>Location</dt><dd>${i.storage_location || '—'}</dd>
          <dt>Expiry tracking</dt><dd>${i.track_expiry ? 'Yes' : 'No'}</dd>
          ${i.notes ? html`<dt>Notes</dt><dd style="white-space:pre-wrap">${i.notes}</dd>` : ''}
        </dl></div></div>
    </div>
    <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Stock card (history)</h2><span class="spacer"></span><button class="btn small" id="csv">Export Excel</button></div>
      ${movementTable(d.movements, { showItem: false })}</div>`.s;
  $('#edit')?.addEventListener('click', () => itemForm(i, () => route()));
  $('#del')?.addEventListener('click', async () => {
    const n = d.movements.length;
    if (!(await confirmBox('Delete item permanently', `Delete ${i.name} permanently?${n ? ` Its ${n} transaction${n === 1 ? '' : 's'} and stock will also be deleted and will no longer show in Transactions or reports.` : ''} This cannot be undone.`, 'Delete permanently'))) return;
    await busy(null, async () => {
      const r = await api('DELETE', '/items/' + i.id);
      itemCache = null;
      toast(r.transactions_removed ? `Item and ${r.transactions_removed} transaction${r.transactions_removed === 1 ? '' : 's'} deleted` : 'Item deleted', 'ok');
      location.hash = '#/items';
    });
  });
  const batch = (bid) => d.batches.find((b) => String(b.id) === String(bid));
  $$('[data-adj]', view).forEach((b) => b.onclick = () => batchAction('adjust', i, batch(b.dataset.adj)));
  $$('[data-disp]', view).forEach((b) => b.onclick = () => batchAction('dispose', i, batch(b.dataset.disp)));
  $$('[data-ret]', view).forEach((b) => b.onclick = () => batchAction('return', i, batch(b.dataset.ret)));
  $('#csv').onclick = () => exportMovements(d.movements, `ihc-stock-card-${i.code}-${today()}.xlsx`, `Stock card — ${i.name}${i.strength ? ' ' + i.strength : ''} (${i.code})`);
}

function batchAction(kind, item, b) {
  const label = `${item.name} — batch ${b.batch_no || '(none)'}${b.expiry_date ? ', exp ' + fmtDate(b.expiry_date) : ''} — ${fmtNum(b.qty)} ${item.unit} on hand`;
  const depts = S.meta.departments.filter((x) => x.active);
  const bodies = {
    adjust: ['Stock count adjustment', html`<p class="muted">${label}</p><form class="form-grid">
      <div><label>Counted quantity *</label><input name="counted_qty" type="number" min="0" step="any" required value="${b.qty}"></div>
      <div><label>Date</label><input name="movement_date" type="date" value="${today()}"></div>
      <div class="full"><label>Reason *</label><select name="reason" required><option>Physical stock count</option><option>Breakage / damage found</option><option>Data entry correction</option><option>Missing / unaccounted</option><option>Other</option></select></div>
      <div class="full"><label>Note</label><input name="note"></div></form>`],
    dispose: ['Dispose / write off', html`<p class="muted">${label}</p><form class="form-grid">
      <div><label>Quantity to dispose *</label><input name="qty" type="number" min="0" step="any" required value="${b.days_left < 0 ? b.qty : ''}"></div>
      <div><label>Date</label><input name="movement_date" type="date" value="${today()}"></div>
      <div class="full"><label>Reason *</label><select name="reason" required><option ${b.days_left < 0 ? raw('selected') : ''}>Expired</option><option>Damaged</option><option>Contaminated / spoiled</option><option>Recalled by supplier / MFDA</option><option>Other</option></select></div>
      <div><label>Reference</label><input name="reference" placeholder="e.g. disposal form no."></div>
      <div><label>Note</label><input name="note"></div></form>`],
    return: ['Return to store', html`<p class="muted">${label}</p><form class="form-grid">
      <div><label>Quantity returned *</label><input name="qty" type="number" min="0" step="any" required></div>
      <div><label>Returned from</label><select name="department_id">${options(depts, null, { blank: '—' })}</select></div>
      <div><label>Date</label><input name="movement_date" type="date" value="${today()}"></div>
      <div><label>Reason</label><input name="reason" placeholder="e.g. unused"></div></form>`],
  };
  const [title, body] = bodies[kind];
  const m = modal(title, body, { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('form', m.el);
    if (!f.reportValidity()) return;
    await POST('/stock/' + kind, { ...formData(f), batch_id: b.id });
    itemCache = null;
    m.close();
    toast('Saved', 'ok');
    route();
  });
}

// ---------------------------------------------------------------------------
// Receive & issue
// ---------------------------------------------------------------------------
PAGES.receive = async (view, { query }) => {
  if (!can('stock_manage')) throw new Error('You do not have permission to receive stock');
  const meta = await loadMeta();
  await getItems(true);
  view.innerHTML = html`
    <div class="page-head"><div><h1>Receive stock</h1><div class="muted small">Goods received from a supplier, MOH / STO, donation or transfer</div></div></div>
    <div class="panel"><div class="panel-body">
      <form id="hdr" class="form-grid">
        <div><label>Date received *</label><input type="date" name="movement_date" value="${today()}" required></div>
        <div><label>Supplier / source</label><div style="display:flex;gap:6px"><select name="supplier_id" id="sup">${options(meta.suppliers.filter((s) => s.active), null, { blank: '— none —' })}</select><button type="button" class="btn" id="newsup" title="Add supplier">+</button></div></div>
        <div><label>Invoice / delivery note no.</label><input name="reference"></div>
        <div><label>Type</label><select name="reason"><option>Purchase</option><option>Supply from MOH / HPA</option><option>Supply from atoll hospital</option><option>Donation</option><option>Transfer in</option><option>Opening stock</option></select></div>
        <div class="full"><label>Note</label><input name="note"></div>
      </form></div>
      <div class="table-wrap"><table class="lines"><thead><tr><th style="min-width:260px">Item</th><th>Batch no.</th><th>Expiry date</th><th class="num">Quantity</th><th class="num">Unit cost (MVR)</th><th class="num">Line total</th><th></th></tr></thead>
        <tbody id="lines"></tbody>
        <tfoot><tr><td colspan="5"><button type="button" class="btn small" id="addline">+ Add line</button></td><td class="num" id="total"></td><td></td></tr></tfoot></table></div>
      <div class="panel-body btn-row" style="justify-content:flex-end;border-top:1px solid var(--line)">
        <a class="btn" href="#/items">Cancel</a><button class="btn primary" id="save">Save receipt</button></div>
    </div>`.s;
  const tbody = $('#lines');
  const total = () => {
    let t = 0;
    $$('tr', tbody).forEach((tr) => {
      const v = (Number($('[name=qty]', tr).value) || 0) * (Number($('[name=unit_cost]', tr).value) || 0);
      $('.lt', tr).textContent = v ? fmtNum(v) : '';
      t += v;
    });
    $('#total').textContent = t ? fmtMoney(t) : '';
  };
  const addLine = (preset) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input name="item"></td><td><input name="batch_no" style="width:110px"></td><td><input type="date" name="expiry_date" style="width:150px"></td>
      <td><input type="number" name="qty" min="0" step="any" style="width:100px;text-align:right"><div class="small muted unit"></div></td>
      <td><input type="number" name="unit_cost" min="0" step="any" style="width:100px;text-align:right"></td><td class="num lt"></td>
      <td><button type="button" class="del" title="Remove">×</button></td>`;
    tbody.appendChild(tr);
    const inp = $('[name=item]', tr);
    const pick = (it) => {
      $('.unit', tr).textContent = it.unit;
      $('[name=expiry_date]', tr).required = it.track_expiry;
      $('[name=batch_no]', tr).placeholder = it.track_expiry ? 'required' : 'optional';
      $('[name=qty]', tr).focus();
    };
    itemCombo(inp, pick);
    if (preset) {
      inp.value = `${preset.name}${preset.strength ? ' ' + preset.strength : ''} (${preset.code})`;
      inp.dataset.itemId = preset.id;
      pick(preset);
    }
    $('.del', tr).onclick = () => { tr.remove(); total(); if (!tbody.children.length) addLine(); };
    tr.addEventListener('input', total);
    return tr;
  };
  const presetId = query.get('item');
  const preset = presetId ? itemCache.find((i) => String(i.id) === presetId) : null;
  addLine(preset);
  if (!preset) $('[name=item]', tbody).focus();
  $('#addline').onclick = () => $('[name=item]', addLine()).focus();
  $('#newsup').onclick = () => supplierForm(null, async (r) => {
    await loadMeta(true);
    $('#sup').innerHTML = options(S.meta.suppliers.filter((s) => s.active), r.id, { blank: '— none —' }).s;
  });
  $('#save').onclick = (e) => busy(e.target, async () => {
    const hdr = $('#hdr');
    if (!hdr.reportValidity()) return;
    const lines = [];
    for (const tr of $$('tr', tbody)) {
      const itemId = $('[name=item]', tr).dataset.itemId;
      const qty = $('[name=qty]', tr).value;
      if (!itemId && !qty) continue;
      if (!itemId) throw new Error('Choose an item from the list on every line');
      const it = itemCache.find((x) => String(x.id) === itemId);
      if (!(Number(qty) > 0)) throw new Error(`Enter a quantity for ${it.name}`);
      if (it.track_expiry && !$('[name=expiry_date]', tr).value) throw new Error(`Enter the expiry date for ${it.name}`);
      lines.push({ item_id: +itemId, qty, batch_no: $('[name=batch_no]', tr).value, expiry_date: $('[name=expiry_date]', tr).value, unit_cost: $('[name=unit_cost]', tr).value });
    }
    if (!lines.length) throw new Error('Add at least one item');
    await POST('/stock/receive', { ...formData(hdr), lines });
    itemCache = null;
    toast(`Received ${lines.length} line${lines.length > 1 ? 's' : ''} into stock`, 'ok');
    refreshAlertCount();
    route();
  });
};

PAGES.issue = async (view, { query }) => {
  if (!can('stock_issue')) throw new Error('You do not have permission to issue stock');
  const meta = await loadMeta();
  await getItems(true);
  view.innerHTML = html`
    <div class="page-head"><div><h1>Issue stock</h1><div class="muted small">Items given out to a department / unit. Oldest expiry is issued first; expired stock is blocked.</div></div></div>
    <div class="panel"><div class="panel-body">
      <form id="hdr" class="form-grid">
        <div><label>Date issued *</label><input type="date" name="movement_date" value="${today()}" required></div>
        <div><label>Issued to (department / unit) *</label><select name="department_id" required>${options(meta.departments.filter((d) => d.active), null, { blank: 'Choose…' })}</select></div>
        <div><label>Requisition / reference no.</label><input name="reference"></div>
        <div><label>Purpose</label><select name="reason"><option>Ward / unit use</option><option>Patient dispensing</option><option>Outreach / island visit</option><option>Emergency use</option><option>Transfer out</option><option>Other</option></select></div>
        <div class="full"><label>Note</label><input name="note" placeholder="e.g. received by…"></div>
      </form></div>
      <div class="table-wrap"><table class="lines"><thead><tr><th style="min-width:260px">Item</th><th class="num">Available</th><th>Batch</th><th class="num">Quantity</th><th></th></tr></thead>
        <tbody id="lines"></tbody>
        <tfoot><tr><td colspan="5"><button type="button" class="btn small" id="addline">+ Add line</button></td></tr></tfoot></table></div>
      <div class="panel-body btn-row" style="justify-content:flex-end;border-top:1px solid var(--line)">
        <a class="btn" href="#/items">Cancel</a><button class="btn primary" id="save">Save issue</button></div>
    </div>`.s;
  const tbody = $('#lines');
  const addLine = (preset) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input name="item"></td><td class="num avail muted">—</td>
      <td><select name="batch_id" style="min-width:200px"><option value="">Auto (earliest expiry first)</option></select></td>
      <td><input type="number" name="qty" min="0" step="any" style="width:100px;text-align:right"><div class="small muted unit"></div></td>
      <td><button type="button" class="del" title="Remove">×</button></td>`;
    tbody.appendChild(tr);
    const inp = $('[name=item]', tr);
    const pick = async (it) => {
      $('.unit', tr).textContent = it.unit;
      $('.avail', tr).innerHTML = html`<strong>${fmtNum(it.usable_stock)}</strong> ${it.unit}`.s;
      const sel = $('[name=batch_id]', tr);
      sel.innerHTML = '<option value="">Auto (earliest expiry first)</option>';
      if (it.usable_stock <= 0) { $('.avail', tr).innerHTML = html`<span class="badge bad">Out of stock</span>`.s; return; }
      $('[name=qty]', tr).focus();
      const d = await GET('/items/' + it.id);
      const usable = d.batches.filter((b) => b.days_left === null || b.days_left >= 0);
      sel.innerHTML += usable.map((b) => html`<option value="${b.id}">${b.batch_no || 'No batch'}${b.expiry_date ? ' · exp ' + fmtDate(b.expiry_date) : ''} · ${fmtNum(b.qty)}</option>`.s).join('');
    };
    itemCombo(inp, pick);
    if (preset) { inp.value = `${preset.name}${preset.strength ? ' ' + preset.strength : ''} (${preset.code})`; inp.dataset.itemId = preset.id; pick(preset); }
    $('.del', tr).onclick = () => { tr.remove(); if (!tbody.children.length) addLine(); };
    return tr;
  };
  const presetId = query.get('item');
  const preset = presetId ? itemCache.find((i) => String(i.id) === presetId) : null;
  addLine(preset);
  if (!preset) $('[name=item]', tbody).focus();
  $('#addline').onclick = () => $('[name=item]', addLine()).focus();
  $('#save').onclick = (e) => busy(e.target, async () => {
    const hdr = $('#hdr');
    if (!hdr.reportValidity()) return;
    const lines = [];
    for (const tr of $$('tr', tbody)) {
      const itemId = $('[name=item]', tr).dataset.itemId;
      const qty = $('[name=qty]', tr).value;
      if (!itemId && !qty) continue;
      if (!itemId) throw new Error('Choose an item from the list on every line');
      const it = itemCache.find((x) => String(x.id) === itemId);
      if (!(Number(qty) > 0)) throw new Error(`Enter a quantity for ${it.name}`);
      lines.push({ item_id: +itemId, qty, batch_id: $('[name=batch_id]', tr).value || null });
    }
    if (!lines.length) throw new Error('Add at least one item');
    await POST('/stock/issue', { ...formData(hdr), lines });
    itemCache = null;
    toast(`Issued ${lines.length} line${lines.length > 1 ? 's' : ''}`, 'ok');
    refreshAlertCount();
    route();
  });
};

// ---------------------------------------------------------------------------
// Transactions ledger
// ---------------------------------------------------------------------------
function movementTable(rows, { showItem = true } = {}) {
  if (!rows.length) return html`<div class="empty">No transactions found.</div>`;
  return html`<div class="table-wrap"><table><thead><tr><th>Date</th><th>Type</th>${showItem ? html`<th>Item</th>` : ''}<th>Batch</th><th class="num">Qty</th><th class="num">Balance</th><th>To / from</th><th>Reference / reason</th><th>By</th></tr></thead><tbody>
    ${rows.map((m) => html`<tr>
      <td class="nowrap">${fmtDate(m.movement_date)}</td>
      <td><span class="badge ${TYPE_BADGE[m.type]}">${TYPE_LABEL[m.type]}</span></td>
      ${showItem ? html`<td><a href="#/items/${m.item_id}">${m.item}</a><div class="small muted">${m.code}</div></td>` : ''}
      <td class="small">${m.batch_no || ''}${m.expiry_date ? html`<div class="muted">exp ${fmtDate(m.expiry_date)}</div>` : ''}</td>
      <td class="num" style="color:${m.qty > 0 ? 'var(--ok)' : 'var(--ink)'}">${m.qty > 0 ? '+' : ''}${fmtNum(m.qty)} ${m.unit || ''}</td>
      <td class="num muted">${fmtNum(m.balance_after)}</td>
      <td class="small">${m.department || m.supplier || ''}</td>
      <td class="small">${m.reference || ''}${m.reason ? html`<div class="muted">${m.reason}</div>` : ''}${m.note ? html`<div class="muted">${m.note}</div>` : ''}</td>
      <td class="small muted">${m.by_user || ''}<div>${fmtDateTime(m.created_at)}</div></td></tr>`)}
    </tbody></table></div>`;
}
function exportMovements(rows, filename, title = 'Stock transactions', period = '') {
  downloadExcel(filename, ['Date', 'Type', 'Item code', 'Item', 'Batch', 'Expiry', 'Quantity', 'Unit', 'Balance after', 'Department', 'Supplier', 'Reference', 'Reason', 'Note', 'Entered by', 'Entered at'],
    rows.map((m) => [m.movement_date, TYPE_LABEL[m.type], m.code, m.item, m.batch_no, m.expiry_date, m.qty, m.unit, m.balance_after, m.department, m.supplier, m.reference, m.reason, m.note, m.by_user, fmtDateTime(m.created_at)]),
    { title, period, tint: (r) => (r[1] === 'Disposed' ? 'bad' : r[1] === 'Adjusted' ? 'warn' : null) });
}

PAGES.movements = async (view, { query }) => {
  const meta = await loadMeta();
  view.innerHTML = html`
    <div class="page-head"><h1>Transactions</h1><div class="spacer"></div><div class="btn-row"><button class="btn" id="csv">Export Excel</button><button class="btn" data-print>Print</button></div></div>
    <div class="panel"><div class="panel-head"><form class="filters" id="flt">
      <div><label>From</label><input type="date" name="from" value="${query.get('from') || addDays(today(), -30)}"></div>
      <div><label>To</label><input type="date" name="to" value="${query.get('to') || today()}"></div>
      <div><label>Type</label><select name="type"><option value="">All</option>${Object.entries(TYPE_LABEL).map(([k, l]) => html`<option value="${k}" ${query.get('type') === k ? raw('selected') : ''}>${l}</option>`)}</select></div>
      <div><label>Item type</label><select name="kind"><option value="">All</option>${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>
      <div><label>Department</label><select name="department_id">${options(meta.departments, null, { blank: 'All' })}</select></div>
    </form></div><div id="out"></div></div>`.s;
  let rows = [];
  const load = async () => {
    const p = new URLSearchParams(Object.entries(formData($('#flt'))).filter(([, v]) => v));
    rows = (await GET('/movements?' + p)).movements;
    const f = formData($('#flt'));
    $('#out').innerHTML = html`${printHeader('Stock transactions', `${fmtDate(f.from)} – ${fmtDate(f.to)}`)}<div class="panel-body small muted no-print">${rows.length} transaction${rows.length === 1 ? '' : 's'}${rows.length >= 500 ? ' (showing latest 500 — narrow the dates to see more)' : ''}</div>${movementTable(rows)}`.s;
  };
  $('#flt').onchange = load;
  $('#csv').onclick = () => { const f = formData($('#flt')); exportMovements(rows, `ihc-transactions-${f.from}-to-${f.to}.xlsx`, 'Stock transactions', `${fmtDate(f.from)} – ${fmtDate(f.to)}`); };
  await load();
};

// ---------------------------------------------------------------------------
// Equipment / assets
// ---------------------------------------------------------------------------
const assetBadge = (s) => { const [l, c] = ASSET_STATUS[s] || [s, '']; return html`<span class="badge ${c}">${l}</span>`; };

PAGES.assets = async (view, { id, query }) => {
  if (id) return assetDetail(view, id);
  const meta = await loadMeta();
  view.innerHTML = html`
    <div class="page-head"><div><h1>Equipment register</h1><div class="muted small">Medical equipment, devices and furniture with asset tags, location, service and repair history</div></div><div class="spacer"></div>
      <div class="btn-row"><button class="btn" id="csv">Export Excel</button><button class="btn" data-print>Print</button>${can('equipment_manage') ? html`<button class="btn primary" id="add">+ Register equipment</button>` : ''}</div></div>
    <div class="panel"><div class="panel-head"><form class="filters" id="flt">
      <div class="grow"><label>Search</label><input name="q" placeholder="Name, tag, serial or model"></div>
      <div><label>Status</label><select name="status"><option value="">All</option>${Object.entries(ASSET_STATUS).map(([k, [l]]) => html`<option value="${k}" ${query.get('status') === k ? raw('selected') : ''}>${l}</option>`)}</select></div>
      <div><label>Department</label><select name="department_id">${options(meta.departments, null, { blank: 'All' })}</select></div>
      <div><label class="check" style="margin-top:22px"><input type="checkbox" name="service_due" ${query.get('service_due') ? raw('checked') : ''}> Service due (30 days)</label></div>
    </form></div><div id="out"></div></div>`.s;
  let rows = [];
  const load = async () => {
    const f = formData($('#flt'));
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    if (f.status) p.set('status', f.status);
    if (f.department_id) p.set('department_id', f.department_id);
    if (f.service_due) p.set('service_due', '1');
    rows = (await GET('/assets?' + p)).assets;
    $('#out').innerHTML = html`${printHeader('Equipment register')}${rows.length ? html`<div class="table-wrap"><table><thead><tr><th>Tag</th><th>Equipment</th><th>Serial no.</th><th>Department / location</th><th>Status</th><th>Next service</th><th>Warranty</th></tr></thead><tbody>
      ${rows.map((a) => html`<tr class="clickable" data-id="${a.id}"><td class="nowrap">${a.asset_tag}</td>
        <td><strong>${a.name}</strong><div class="small muted">${[a.manufacturer, a.model].filter(Boolean).join(' ')}</div></td>
        <td class="small">${a.serial_no || ''}</td><td class="small">${a.department || ''}${a.location ? html`<div class="muted">${a.location}</div>` : ''}</td>
        <td>${assetBadge(a.status)}</td>
        <td class="nowrap small">${a.next_service_date ? html`${fmtDate(a.next_service_date)} ${a.service_days_left <= 30 && a.status !== 'condemned' ? html`<br><span class="badge ${a.service_days_left < 0 ? 'bad' : 'warn'}">${a.service_days_left < 0 ? 'Overdue' : 'Due soon'}</span>` : ''}` : '—'}</td>
        <td class="nowrap small">${a.warranty_until ? fmtDate(a.warranty_until) : '—'}</td></tr>`)}
      </tbody></table></div>` : html`<div class="empty">No equipment found.${can('equipment_manage') ? ' Click “Register equipment” to add BP machines, monitors, beds and other assets.' : ''}</div>`}`.s;
    $$('[data-id]', view).forEach((tr) => tr.onclick = () => { location.hash = '#/assets/' + tr.dataset.id; });
  };
  let tmr;
  $('#flt').oninput = (e) => { if (e.target.name === 'q') { clearTimeout(tmr); tmr = setTimeout(load, 250); } };
  $('#flt').onchange = (e) => { if (e.target.name !== 'q') load(); };
  $('#add')?.addEventListener('click', () => assetForm(null, (r) => { location.hash = '#/assets/' + r.id; }));
  $('#csv').onclick = () => downloadExcel(`ihc-equipment-${today()}.xlsx`,
    ['Asset tag', 'Name', 'Category', 'Manufacturer', 'Model', 'Serial no.', 'Department', 'Location', 'Status', 'Condition', 'Purchase date', 'Purchase cost', 'Supplier', 'Warranty until', 'Last service', 'Next service', 'Notes'],
    rows.map((a) => [a.asset_tag, a.name, a.category, a.manufacturer, a.model, a.serial_no, a.department, a.location, ASSET_STATUS[a.status]?.[0], a.condition, a.purchase_date, a.purchase_cost, a.supplier, a.warranty_until, a.last_service_date, a.next_service_date, a.notes]),
    { title: 'Equipment register', period: `As of ${fmtDate(today())}`, totals: ['Purchase cost'], tint: (r) => (/repair|Out of order/i.test(r[8]) ? 'warn' : r[8] === 'Condemned' ? 'bad' : null) });
  await load();
};

function assetForm(a, onSaved) {
  const meta = S.meta;
  const isNew = !a;
  a = a || { status: 'in_use' };
  const m = modal(isNew ? 'Register equipment' : 'Edit equipment', html`<form class="form-grid" id="af">
    <div class="full"><label>Equipment name *</label><input name="name" required value="${a.name || ''}" placeholder="e.g. Digital BP monitor, Nebulizer, Examination couch"></div>
    <div><label>Asset tag</label><input name="asset_tag" value="${a.asset_tag || ''}" ${isNew ? raw('placeholder="Auto (IHC-EQ-0001)"') : raw('required')}></div>
    <div><label>Category</label><select name="category_id">${options(meta.categories.filter((c) => c.kind === 'equipment'), a.category_id, { blank: '—' })}</select></div>
    <div><label>Manufacturer</label><input name="manufacturer" value="${a.manufacturer || ''}"></div>
    <div><label>Model</label><input name="model" value="${a.model || ''}"></div>
    <div><label>Serial no.</label><input name="serial_no" value="${a.serial_no || ''}"></div>
    <div><label>Department</label><select name="department_id">${options(meta.departments, a.department_id, { blank: '—' })}</select></div>
    <div><label>Room / location</label><input name="location" value="${a.location || ''}"></div>
    <div><label>Status</label><select name="status">${Object.entries(ASSET_STATUS).map(([k, [l]]) => html`<option value="${k}" ${a.status === k ? raw('selected') : ''}>${l}</option>`)}</select></div>
    <div><label>Condition</label><select name="condition">${['', 'New', 'Good', 'Fair', 'Poor'].map((c) => html`<option ${a.condition === c ? raw('selected') : ''}>${c}</option>`)}</select></div>
    <div><label>Purchase / received date</label><input type="date" name="purchase_date" value="${a.purchase_date || ''}"></div>
    <div><label>Cost (MVR)</label><input type="number" min="0" step="any" name="purchase_cost" value="${a.purchase_cost ?? ''}"></div>
    <div><label>Supplier</label><select name="supplier_id">${options(meta.suppliers, a.supplier_id, { blank: '—' })}</select></div>
    <div><label>Warranty until</label><input type="date" name="warranty_until" value="${a.warranty_until || ''}"></div>
    <div><label>Last service</label><input type="date" name="last_service_date" value="${a.last_service_date || ''}"></div>
    <div><label>Next service due</label><input type="date" name="next_service_date" value="${a.next_service_date || ''}"></div>
    <div class="full"><label>Notes</label><textarea name="notes">${a.notes || ''}</textarea></div>
    ${!isNew ? html`<div class="full"><label>Note for history (if status or department changed)</label><input name="change_note"></div>` : ''}
  </form>`, { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">${isNew ? 'Register' : 'Save'}</button>` });
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('#af', m.el);
    if (!f.reportValidity()) return;
    const r = isNew ? await POST('/assets', formData(f)) : await PUT('/assets/' + a.id, formData(f));
    m.close();
    toast(isNew ? `Registered as ${r.asset_tag}` : 'Saved', 'ok');
    onSaved?.(r.id ? r : { id: a.id });
  });
}

async function assetDetail(view, id) {
  const { asset: a, logs } = await GET('/assets/' + id);
  view.innerHTML = html`
    <div class="page-head"><div><div class="small"><a href="#/assets">← Equipment register</a></div><h1>${a.name}</h1>
      <div class="muted small">${a.asset_tag} ${assetBadge(a.status)}</div></div><div class="spacer"></div>
      <div class="btn-row">${can('equipment_log') ? html`<button class="btn" id="log">+ Log service / repair</button>` : ''}${can('equipment_manage') ? html`<button class="btn primary" id="edit">Edit</button>` : ''}</div></div>
    <div class="grid grid-2">
      <div class="panel"><div class="panel-head"><h2>Details</h2></div><div class="panel-body"><dl class="detail-list">
        <dt>Category</dt><dd>${a.category || '—'}</dd>
        <dt>Manufacturer / model</dt><dd>${[a.manufacturer, a.model].filter(Boolean).join(' ') || '—'}</dd>
        <dt>Serial no.</dt><dd>${a.serial_no || '—'}</dd>
        <dt>Department</dt><dd>${a.department || '—'}</dd>
        <dt>Location</dt><dd>${a.location || '—'}</dd>
        <dt>Condition</dt><dd>${a.condition || '—'}</dd>
        <dt>Purchased</dt><dd>${fmtDate(a.purchase_date) || '—'}${a.purchase_cost != null ? ' · ' + fmtMoney(a.purchase_cost) : ''}</dd>
        <dt>Supplier</dt><dd>${a.supplier || '—'}</dd>
        <dt>Warranty until</dt><dd>${fmtDate(a.warranty_until) || '—'}</dd>
        <dt>Last service</dt><dd>${fmtDate(a.last_service_date) || '—'}</dd>
        <dt>Next service</dt><dd>${fmtDate(a.next_service_date) || '—'} ${a.next_service_date && a.service_days_left <= 30 ? html`<span class="badge ${a.service_days_left < 0 ? 'bad' : 'warn'}">${a.service_days_left < 0 ? 'Overdue' : 'Due soon'}</span>` : ''}</dd>
        ${a.notes ? html`<dt>Notes</dt><dd style="white-space:pre-wrap">${a.notes}</dd>` : ''}
      </dl></div></div>
      <div class="panel"><div class="panel-head"><h2>History</h2></div>
        ${logs.length ? html`<div class="table-wrap"><table><tbody>${logs.map((l) => html`<tr><td class="small nowrap muted">${fmtDateTime(l.created_at)}</td><td><strong>${l.event}</strong>${l.note ? html`<div class="small" style="white-space:pre-wrap">${l.note}</div>` : ''}<div class="small muted">${l.by_user || ''}</div></td></tr>`)}</tbody></table></div>` : html`<div class="empty">No history</div>`}
      </div></div>`.s;
  $('#edit')?.addEventListener('click', () => assetForm(a, () => route()));
  $('#log')?.addEventListener('click', () => {
    const m = modal('Log service / repair / note', html`<form class="form-grid">
      <div class="full"><label>Event *</label><select name="event"><option>Preventive maintenance / service</option><option>Calibration</option><option>Repair</option><option>Fault reported</option><option>Inspection</option><option>Note</option></select></div>
      <div class="full"><label>Details</label><textarea name="note" placeholder="What was done, by whom, cost, parts replaced…"></textarea></div>
      <div class="full"><label class="check"><input type="checkbox" name="is_service"> This was a service — set “last service” to today</label></div>
      <div><label>Next service due</label><input type="date" name="next_service_date"></div></form>`,
    { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      await POST(`/assets/${a.id}/log`, formData($('form', m.el)));
      m.close(); toast('Logged', 'ok'); route();
    });
  });
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------
PAGES.reports = async (view, { query }) => {
  const meta = await loadMeta();
  const tabs = { stock: 'Stock on hand', consumption: 'Consumption', expiry: 'Expiry', reorder: 'Reorder list' };
  let tab = tabs[query.get('tab')] ? query.get('tab') : 'stock';
  view.innerHTML = html`
    <div class="page-head"><h1>Reports</h1><div class="spacer"></div><div class="btn-row"><button class="btn" id="csv">Export Excel</button><button class="btn" data-print>Print / save as PDF</button></div></div>
    <div class="tabs no-print" id="tabs" style="margin-bottom:14px">${Object.entries(tabs).map(([k, l]) => html`<button data-t="${k}">${l}</button>`)}</div>
    <div class="panel"><div class="panel-head" id="flt"></div><div id="out"></div></div>`.s;
  let exportFn = () => {};
  const kindSel = html`<div><label>Item type</label><select name="kind"><option value="">All</option>${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>`;
  const show = async () => {
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.t === tab));
    const flt = $('#flt');
    const out = $('#out');
    out.innerHTML = '<div class="empty">Loading…</div>';
    if (tab === 'stock' || tab === 'reorder') {
      if (!flt.dataset.t || flt.dataset.t !== tab) flt.innerHTML = html`<form class="filters">${kindSel}</form>`.s;
      const kind = $('[name=kind]', flt).value;
      let rows = (await GET('/reports/stock' + (kind ? '?kind=' + kind : ''))).items;
      if (tab === 'reorder') rows = rows.filter((i) => i.reorder_level > 0 && i.usable_stock <= i.reorder_level);
      const total = rows.reduce((a, i) => a + i.stock_value, 0);
      const title = tab === 'stock' ? 'Stock on hand' : 'Reorder list';
      out.innerHTML = html`${printHeader(title + (kind ? ' – ' + KINDS[kind] : ''), `As of ${fmtDate(today())}`)}
        ${rows.length ? html`<div class="table-wrap"><table><thead><tr><th>Code</th><th>Item</th><th>Category</th><th>Unit</th><th class="num">Usable</th><th class="num">Expired</th><th class="num">Reorder level</th>
        ${tab === 'reorder' ? html`<th class="num">Suggested order</th>` : html`<th>Next expiry</th><th class="num">Value (MVR)</th>`}</tr></thead><tbody>
        ${rows.map((i) => html`<tr><td class="nowrap">${i.code}</td><td>${i.name} ${i.strength || ''}</td><td class="small">${i.category}</td><td>${i.unit}</td>
          <td class="num">${fmtNum(i.usable_stock)}</td><td class="num">${i.expired_stock ? fmtNum(i.expired_stock) : ''}</td><td class="num">${fmtNum(i.reorder_level)}</td>
          ${tab === 'reorder' ? html`<td class="num"><strong>${fmtNum(Math.max(0, i.reorder_level * 2 - i.usable_stock))}</strong></td>` : html`<td class="nowrap">${fmtDate(i.next_expiry)}</td><td class="num">${fmtNum(i.stock_value)}</td>`}</tr>`)}
        </tbody>${tab === 'stock' ? html`<tfoot><tr><td colspan="9" class="num">Total value: ${fmtMoney(total)}</td></tr></tfoot>` : ''}</table></div>
        ${tab === 'reorder' ? html`<div class="panel-body small muted">Suggested order = 2 × reorder level − usable stock. Adjust to your supply cycle.</div>` : ''}`
        : html`<div class="empty">${tab === 'reorder' ? 'Nothing needs reordering.' : 'No items.'}</div>`}`.s;
      exportFn = () => downloadExcel(`ihc-${tab === 'stock' ? 'stock-on-hand' : 'reorder-list'}-${today()}.xlsx`,
        ['Code', 'Item', 'Strength', 'Category', 'Type', 'Unit', 'Usable stock', 'Expired stock', 'Reorder level', 'Next expiry', 'Value (MVR)', 'Status', ...(tab === 'reorder' ? ['Suggested order'] : [])],
        rows.map((i) => [i.code, i.name, i.strength, i.category, KINDS[i.kind], i.unit, i.usable_stock, i.expired_stock, i.reorder_level, i.next_expiry, Number(i.stock_value.toFixed(2)), stockStatus(i), ...(tab === 'reorder' ? [Math.max(0, i.reorder_level * 2 - i.usable_stock)] : [])]),
        { title: title + (kind ? ' – ' + KINDS[kind] : ''), period: `As of ${fmtDate(today())}`, totals: ['Value (MVR)'], tint: statusTint(11) });
    } else if (tab === 'consumption') {
      if (flt.dataset.t !== tab) flt.innerHTML = html`<form class="filters">
        <div><label>From</label><input type="date" name="from" value="${firstOfMonth()}"></div>
        <div><label>To</label><input type="date" name="to" value="${today()}"></div>${kindSel}
        <div><label>Department</label><select name="department_id">${options(meta.departments, null, { blank: 'All' })}</select></div></form>`.s;
      const f = formData($('form', flt));
      const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      const r = await GET('/reports/consumption?' + p);
      const dept = meta.departments.find((d) => String(d.id) === f.department_id);
      out.innerHTML = html`${printHeader('Consumption report' + (dept ? ' – ' + dept.name : '') + (f.kind ? ' – ' + KINDS[f.kind] : ''), `${fmtDate(r.from)} – ${fmtDate(r.to)}`)}
        <div class="panel-body"><h3>By item</h3></div>
        ${r.by_item.length ? html`<div class="table-wrap"><table><thead><tr><th>Code</th><th>Item</th><th>Category</th><th class="num">Issued</th><th class="num">Returned</th><th class="num">Net used</th><th>Unit</th><th class="num">No. of issues</th></tr></thead><tbody>
          ${r.by_item.map((i) => html`<tr><td>${i.code}</td><td>${i.name}</td><td class="small">${i.category}</td><td class="num">${fmtNum(i.issued)}</td><td class="num">${i.returned ? fmtNum(i.returned) : ''}</td><td class="num"><strong>${fmtNum(i.net)}</strong></td><td>${i.unit}</td><td class="num">${i.issue_count}</td></tr>`)}
          </tbody></table></div>` : html`<div class="empty">No issues in this period.</div>`}
        ${r.by_department.length ? html`<div class="panel-body"><h3>By department</h3></div><div class="table-wrap"><table><thead><tr><th>Department</th><th class="num">Different items</th><th class="num">Issue lines</th></tr></thead><tbody>
          ${r.by_department.map((d) => html`<tr><td>${d.department}</td><td class="num">${d.items}</td><td class="num">${d.issues}</td></tr>`)}</tbody></table></div>` : ''}`.s;
      exportFn = () => downloadExcel(`ihc-consumption-${r.from}-to-${r.to}.xlsx`, ['Code', 'Item', 'Category', 'Issued', 'Returned', 'Net used', 'Unit', 'Number of issues'],
        r.by_item.map((i) => [i.code, i.name, i.category, i.issued, i.returned, i.net, i.unit, i.issue_count]),
        { title: 'Consumption report' + (dept ? ' – ' + dept.name : '') + (f.kind ? ' – ' + KINDS[f.kind] : ''), period: `${fmtDate(r.from)} – ${fmtDate(r.to)}`, totals: ['Number of issues'] });
    } else if (tab === 'expiry') {
      if (flt.dataset.t !== tab) flt.innerHTML = html`<form class="filters"><div><label>Show batches expiring within</label><select name="days">
        ${[30, 60, 90, 180, 365].map((n) => html`<option value="${n}" ${String(n) === String(S.settings.expiry_warning_days || 90) ? raw('selected') : ''}>${n} days</option>`)}</select></div></form>`.s;
      const days = $('[name=days]', flt).value;
      const r = await GET('/reports/expiry?days=' + days);
      const value = r.batches.reduce((a, b) => a + b.value, 0);
      out.innerHTML = html`${printHeader('Expiry report', `Expired and expiring within ${days} days, as of ${fmtDate(today())}`)}
        ${r.batches.length ? html`<div class="table-wrap"><table><thead><tr><th>Code</th><th>Item</th><th>Batch</th><th>Expiry</th><th>Status</th><th class="num">Qty</th><th>Unit</th><th class="num">Value (MVR)</th><th>Supplier</th></tr></thead><tbody>
          ${r.batches.map((b) => html`<tr class="clickable" data-href="#/items/${b.item_id}"><td>${b.code}</td><td>${b.name}</td><td>${b.batch_no || '—'}</td><td class="nowrap">${fmtDate(b.expiry_date)}</td><td>${expiryBadge(b.days_left)}</td>
            <td class="num">${fmtNum(b.qty)}</td><td>${b.unit}</td><td class="num">${fmtNum(b.value)}</td><td class="small">${b.supplier || ''}</td></tr>`)}
          </tbody><tfoot><tr><td colspan="9" class="num">Value at risk: ${fmtMoney(value)}</td></tr></tfoot></table></div>`
        : html`<div class="empty">No batches expiring within ${days} days.</div>`}`.s;
      $$('[data-href]', out).forEach((tr) => tr.onclick = () => { location.hash = tr.dataset.href; });
      exportFn = () => downloadExcel(`ihc-expiry-${today()}.xlsx`, ['Code', 'Item', 'Category', 'Batch', 'Expiry', 'Days left', 'Status', 'Qty', 'Unit', 'Unit cost (MVR)', 'Value (MVR)', 'Supplier'],
        r.batches.map((b) => [b.code, b.name, b.category, b.batch_no, b.expiry_date, b.days_left, b.days_left < 0 ? 'Expired' : 'Expiring', b.qty, b.unit, b.unit_cost, Number(b.value.toFixed(2)), b.supplier]),
        { title: 'Expiry report', period: `Expired and expiring within ${days} days, as of ${fmtDate(today())}`, totals: ['Value (MVR)'], tint: statusTint(6) });
    }
    flt.dataset.t = tab;
    $('form', flt).onchange = show;
  };
  $$('#tabs button').forEach((b) => b.onclick = () => { tab = b.dataset.t; show(); });
  $('#csv').onclick = () => exportFn();
  await show();
};

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------
function supplierForm(s, onSaved) {
  const isNew = !s;
  s = s || { active: true };
  const m = modal(isNew ? 'Add supplier' : 'Edit supplier', html`<form class="form-grid">
    <div class="full"><label>Name *</label><input name="name" required value="${s.name || ''}" placeholder="e.g. STO Pharmacy, Ungoofaaru Regional Hospital, HPA"></div>
    <div><label>Contact person</label><input name="contact" value="${s.contact || ''}"></div>
    <div><label>Phone</label><input name="phone" value="${s.phone || ''}"></div>
    <div><label>Email</label><input name="email" type="email" value="${s.email || ''}"></div>
    <div class="full"><label>Notes</label><textarea name="notes">${s.notes || ''}</textarea></div>
    ${!isNew ? html`<div class="full"><label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> Active</label></div>` : ''}
  </form>`, { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('form', m.el);
    if (!f.reportValidity()) return;
    const r = isNew ? await POST('/suppliers', formData(f)) : await PUT('/suppliers/' + s.id, formData(f));
    m.close(); toast('Supplier saved', 'ok');
    onSaved?.(r.id ? r : { id: s.id });
  });
}
PAGES.suppliers = async (view) => {
  const meta = await loadMeta(true);
  view.innerHTML = html`<div class="page-head"><h1>Suppliers &amp; sources</h1><div class="spacer"></div>${can('stock_manage') ? html`<button class="btn primary" id="add">+ Add supplier</button>` : ''}</div>
    <div class="panel">${meta.suppliers.length ? html`<div class="table-wrap"><table><thead><tr><th>Name</th><th>Contact</th><th>Phone</th><th>Email</th><th>Status</th></tr></thead><tbody>
      ${meta.suppliers.map((s) => html`<tr class="${can('stock_manage') ? 'clickable' : ''}" data-id="${s.id}"><td><strong>${s.name}</strong>${s.notes ? html`<div class="small muted">${s.notes}</div>` : ''}</td><td>${s.contact || ''}</td><td>${s.phone || ''}</td><td>${s.email || ''}</td><td>${s.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Inactive</span>`}</td></tr>`)}
    </tbody></table></div>` : html`<div class="empty">No suppliers yet.</div>`}</div>`.s;
  const reload = async () => { await loadMeta(true); route(); };
  $('#add')?.addEventListener('click', () => supplierForm(null, reload));
  if (can('stock_manage')) $$('[data-id]', view).forEach((tr) => tr.onclick = () => supplierForm(meta.suppliers.find((s) => String(s.id) === tr.dataset.id), reload));
};

// ---------------------------------------------------------------------------
// Settings & users (admin)
// ---------------------------------------------------------------------------
PAGES.settings = async (view) => {
  if (!can('settings')) throw new Error('You do not have access to settings');
  const meta = await loadMeta(true);
  const ua = can('admin') ? await GET('/users') : null;
  const users = ua && ua.users;
  const st = meta.settings;
  view.innerHTML = html`<div class="page-head"><h1>Settings &amp; users</h1></div>
    <div class="grid grid-2">
      <div class="panel"><div class="panel-head"><h2>Health center</h2></div><div class="panel-body">
        <form id="sf" class="form-grid">
          <div class="full"><label>Name</label><input name="center_name" value="${st.center_name}"></div>
          <div class="full"><label>Address (shown on printed reports)</label><input name="center_address" value="${st.center_address || ''}"></div>
          <div><label>Expiry warning (days)</label><input name="expiry_warning_days" type="number" min="1" max="730" value="${st.expiry_warning_days}"></div>
          <div class="full"><button class="btn primary" type="submit">Save</button></div>
        </form></div></div>
      <div class="panel"><div class="panel-head"><h2>Access</h2></div><div class="panel-body small">
        <p>Each staff account has its own access list. Open an account to choose exactly what that person can see and change: stock, equipment, each duty roster (view or edit), leave balances, reports and settings.</p>
        <p><strong>Administrators</strong> can do everything, including managing staff accounts and deleting items.</p></div></div>
    </div>
    ${users ? html`<div class="panel" style="margin-top:16px"><div class="panel-head"><h2>Staff accounts</h2><span class="spacer"></span><button class="btn primary" id="adduser">+ Add user</button></div>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th><th>Access</th><th>Status</th><th>Last sign-in</th></tr></thead><tbody>
      ${users.map((u) => html`<tr class="clickable" data-uid="${u.id}"><td><strong>${u.full_name}</strong><div class="small muted">${u.designation || ''}</div></td><td>${u.username}</td><td class="small">${accessSummary(u, ua.sections)}</td>
        <td>${!u.active ? html`<span class="badge">Disabled</span>` : u.locked ? html`<span class="badge bad">Locked</span>` : html`<span class="badge ok">Active</span>`}</td><td class="small muted">${u.last_login_at ? fmtDateTime(u.last_login_at) : 'Never'}</td></tr>`)}
      </tbody></table></div></div>` : ''}
    <div class="grid grid-2" style="margin-top:16px">
      <div class="panel"><div class="panel-head"><h2>Departments / units</h2><span class="spacer"></span><button class="btn small" id="adddept">+ Add</button></div>
        <div class="table-wrap"><table><tbody>${meta.departments.map((d) => html`<tr class="clickable" data-did="${d.id}"><td>${d.name}</td><td>${d.active ? '' : html`<span class="badge">Inactive</span>`}</td></tr>`)}</tbody></table></div></div>
      <div class="panel"><div class="panel-head"><h2>Item categories</h2><span class="spacer"></span><button class="btn small" id="addcat">+ Add</button></div>
        <div class="table-wrap"><table><tbody>${meta.categories.map((c) => html`<tr class="clickable" data-cid="${c.id}"><td>${c.name}</td><td class="small muted">${KINDS[c.kind]}</td></tr>`)}</tbody></table></div></div>
    </div>
    <div class="panel" style="margin-top:16px" id="holPanel"></div>`.s;
  holidaysPanel($('#holPanel', view));
  $('#sf').onsubmit = (e) => { e.preventDefault(); busy($('button', e.target), async () => { await PUT('/settings', formData(e.target)); await loadMeta(true); toast('Settings saved', 'ok'); renderShell(); route(); }); };
  if (users) {
    $('#adduser').onclick = () => userForm(null, ua);
    $$('[data-uid]', view).forEach((tr) => tr.onclick = () => userForm(users.find((u) => String(u.id) === tr.dataset.uid), ua));
  }
  const simple = (kind, rec) => {
    const isDept = kind === 'departments';
    const m = modal(`${rec ? 'Edit' : 'Add'} ${isDept ? 'department' : 'category'}`, html`<form class="form-grid">
      <div class="full"><label>Name *</label><input name="name" required value="${rec?.name || ''}"></div>
      ${isDept ? (rec ? html`<div class="full"><label class="check"><input type="checkbox" name="active" ${rec.active ? raw('checked') : ''}> Active</label></div>` : '')
        : html`<div class="full"><label>Type *</label><select name="kind">${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}" ${rec?.kind === k ? raw('selected') : ''}>${l}</option>`)}</select></div>`}
    </form>`, { foot: html`${rec ? html`<button class="btn danger" data-a="del" style="margin-right:auto">Delete</button>` : ''}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    if (rec) $('[data-a=del]', m.el).onclick = async () => {
      if (!(await confirmBox(`Delete ${isDept ? 'unit' : 'category'}`, `Delete “${rec.name}”? This cannot be undone.`, 'Delete'))) return;
      try { await api('DELETE', `/${kind}/${rec.id}`); await loadMeta(true); m.close(); toast(`${rec.name} deleted`, 'ok'); route(); }
      catch (e) { toast(e.message, 'error'); }
    };
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('form', m.el);
      if (!f.reportValidity()) return;
      rec ? await PUT(`/${kind}/${rec.id}`, formData(f)) : await POST(`/${kind}`, formData(f));
      m.close(); toast('Saved', 'ok'); route();
    });
  };
  $('#adddept').onclick = () => simple('departments');
  $('#addcat').onclick = () => simple('categories');
  $$('[data-did]', view).forEach((tr) => tr.onclick = () => simple('departments', meta.departments.find((d) => String(d.id) === tr.dataset.did)));
  $$('[data-cid]', view).forEach((tr) => tr.onclick = () => simple('categories', meta.categories.find((d) => String(d.id) === tr.dataset.cid)));
};

// Settings → Maldives government public holidays (shown in pink on the duty rosters)
async function holidaysPanel(box) {
  const { holidays } = await GET('/holidays');
  const years = [...new Set(holidays.map((h) => h.date.slice(0, 4)))];
  let year = years.includes(today().slice(0, 4)) ? today().slice(0, 4) : years[years.length - 1] || today().slice(0, 4);
  const save = async (list) => { await PUT('/holidays', { holidays: list }); toast('Public holidays saved', 'ok'); holidaysPanel(box); };
  const draw = () => {
    const list = holidays.filter((h) => h.date.startsWith(year));
    box.innerHTML = html`<div class="panel-head"><h2>Public holidays</h2><span class="spacer"></span>
        <select id="holYear" aria-label="Year">${[...new Set([...years, today().slice(0, 4), String(+today().slice(0, 4) + 1)])].sort().map((y) => html`<option ${y === year ? raw('selected') : ''}>${y}</option>`)}</select></div>
      <div class="panel-body">
        <p class="small muted">Maldives government holidays, shown in pink on the duty rosters and in the roster PDF / Excel. Islamic holidays depend on the moon — correct the dates when the government announces them, and add any extra government holidays.</p>
        <form id="holAdd" class="hol-add"><input type="date" name="date" required aria-label="Date"><input name="name" required maxlength="80" placeholder="Holiday name, e.g. Eid-ul Fithr"><button class="btn primary">+ Add</button></form>
        <div class="table-wrap"><table><thead><tr><th>Date</th><th>Day</th><th>Holiday</th><th></th></tr></thead><tbody>
        ${list.length ? list.map((h) => html`<tr><td class="nowrap">${fmtDate(h.date)}</td><td>${DOW[dayIndex(h.date)]}</td><td>${h.name}</td><td><button class="btn small" data-hdel="${h.date}" aria-label="Remove ${h.name}">Remove</button></td></tr>`)
          : html`<tr><td colspan="4" class="empty">No holidays entered for ${year}.</td></tr>`}
        </tbody></table></div></div>`.s;
    $('#holYear', box).onchange = (e) => { year = e.target.value; draw(); };
    $('#holAdd', box).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy($('button', f), async () => {
      if (holidays.some((h) => h.date === f.date.value) && !(await confirmBox('Replace holiday', `${fmtDate(f.date.value)} already has a holiday. Replace it?`, 'Replace'))) return;
      await save([...holidays.filter((h) => h.date !== f.date.value), { date: f.date.value, name: f.name.value.trim() }]);
    }); };
    $$('[data-hdel]', box).forEach((b) => b.onclick = () => busy(b, () => save(holidays.filter((h) => h.date !== b.dataset.hdel))));
  };
  draw();
}

// One line describing an account's access, for the staff accounts table
function accessSummary(u, sections) {
  if (u.is_admin) return html`<strong>Administrator</strong><div class="muted">Full access</div>`;
  const p = new Set(u.perms || []);
  const parts = [];
  for (const k of ['stock_manage', 'stock_issue', 'stock_view']) if (p.has(k)) { parts.push(PERM_SHORT[k]); break; }
  for (const k of ['equipment_manage', 'equipment_log', 'equipment_view']) if (p.has(k)) { parts.push(PERM_SHORT[k]); break; }
  const ro = Object.keys(sections).filter((k) => p.has('roster_view_' + k) || p.has('roster_edit_' + k));
  if (ro.length) parts.push('Roster: ' + ro.map((k) => (sections[k] === 'Health Care Attendants & Drivers' ? 'HCA & Drivers' : sections[k]) + (p.has('roster_edit_' + k) ? ' (edit)' : '')).join(', '));
  for (const k of ['leave_edit', 'leave_view']) if (p.has(k)) { parts.push(PERM_SHORT[k]); break; }
  for (const k of ['reports', 'settings']) if (p.has(k)) parts.push(PERM_SHORT[k]);
  return parts.length ? parts.join(' · ') : html`<span class="muted">No access yet</span>`;
}

// Access suggested for a designation: the roster it belongs to, plus everyday stock and equipment use
function suggestedPerms(sections) {
  return ['stock_view', 'stock_issue', 'equipment_view', 'equipment_log', 'leave_view', ...sections.map((s) => 'roster_view_' + s)];
}

function userForm(u, ctx) {
  const isNew = !u;
  u = u || { active: true, perms: [], is_admin: false };
  const desigs = ctx.designations || [];
  const sections = ctx.sections || {};
  const has = new Set(u.perms || []);
  const ck = (k) => (has.has(k) ? raw('checked') : '');
  const m = modal(isNew ? 'Add staff account' : 'Edit staff account', html`<form class="form-grid">
    <div><label>Full name *</label><input name="full_name" required value="${u.full_name || ''}"></div>
    <div><label>Designation</label><input name="designation" value="${u.designation || ''}" placeholder="e.g. Staff Nurse, Administration Officer" maxlength="120"></div>
    <div><label>Username *</label><input name="username" required ${!isNew ? raw('disabled') : ''} value="${u.username || ''}" autocapitalize="none" pattern="[A-Za-z0-9._\\-]{3,50}"></div>
    <div><label>${isNew ? 'Temporary password *' : 'Reset password'}</label><input name="${isNew ? 'password' : 'new_password'}" type="text" minlength="8" ${isNew ? raw('required') : ''} autocomplete="off" placeholder="${isNew ? 'min. 8 characters' : 'leave blank to keep'}">
      <div class="field-hint">They will be asked to change it on first sign-in.</div></div>
    ${!isNew ? html`<div class="full"><label class="check"><input type="checkbox" name="active" ${u.active ? raw('checked') : ''}> Account active</label>
      ${u.locked ? html`<label class="check"><input type="checkbox" name="unlock" checked> Unlock (too many failed sign-ins)</label>` : ''}</div>` : ''}
    <div class="full access-box">
      <div class="access-head"><strong>Access</strong><span class="spacer"></span>
        <button type="button" class="btn small" data-q="all">Select all</button><button type="button" class="btn small" data-q="view">View only</button><button type="button" class="btn small" data-q="none">Clear</button></div>
      <label class="check access-admin"><input type="checkbox" name="is_admin" ${u.is_admin ? raw('checked') : ''}> <span><strong>Administrator</strong> — full access to everything, including staff accounts and deleting items</span></label>
      <div class="access-grid" id="permGrid">
        ${PERM_GROUPS.map((g) => html`<fieldset><legend>${g.name}</legend>
          ${g.roster ? html`<table class="access-roster"><thead><tr><th></th><th>View</th><th>Edit</th></tr></thead><tbody>
            ${Object.entries(sections).map(([k, n]) => html`<tr><td>${n}</td><td><input type="checkbox" data-perm="roster_view_${k}" aria-label="View ${n} roster" ${ck('roster_view_' + k)}></td><td><input type="checkbox" data-perm="roster_edit_${k}" aria-label="Edit ${n} roster" ${ck('roster_edit_' + k)}></td></tr>`)}
          </tbody></table>`
          : g.perms.map(([k, l]) => html`<label class="check"><input type="checkbox" data-perm="${k}" ${ck(k)}> ${l}</label>`)}
        </fieldset>`)}
      </div>
      <div class="field-hint" id="permHint">${isNew ? 'Tick what this person can see and change.' : ''}</div>
    </div>
  </form>`, { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
  const f = $('form', m.el);
  const boxes = $$('[data-perm]', f);
  const box = (k) => boxes.find((b) => b.dataset.perm === k);
  const adminBox = f.elements.is_admin;
  const syncAdmin = () => { $('#permGrid', m.el).classList.toggle('disabled', adminBox.checked); boxes.forEach((b) => { b.disabled = adminBox.checked; }); };
  adminBox.onchange = syncAdmin; syncAdmin();
  // Editing or managing something needs viewing it; un-ticking "view" also un-ticks what depends on it
  const NEEDS = { stock_issue: 'stock_view', stock_manage: 'stock_view', equipment_log: 'equipment_view', equipment_manage: 'equipment_view', leave_edit: 'leave_view',
    ...Object.fromEntries(Object.keys(sections).map((k) => ['roster_edit_' + k, 'roster_view_' + k])) };
  boxes.forEach((b) => b.addEventListener('change', () => {
    const k = b.dataset.perm;
    if (b.checked && NEEDS[k]) box(NEEDS[k]).checked = true;
    if (!b.checked) Object.entries(NEEDS).forEach(([dep, base]) => { if (base === k) box(dep).checked = false; });
  }));
  $$('[data-q]', m.el).forEach((btn) => btn.onclick = () => {
    const q = btn.dataset.q;
    adminBox.checked = false; syncAdmin();
    boxes.forEach((b) => { b.checked = q === 'all' || (q === 'view' && (/_view(_|$)/.test(b.dataset.perm) || b.dataset.perm === 'reports')); });
  });
  // New account whose designation matches one on a duty roster: tick suggested access (only while nothing is ticked yet)
  const dz = f.elements.designation;
  dz.onchange = () => {
    const v = dz.value.trim().toLowerCase();
    const secs = desigs.filter((d) => d.designation.toLowerCase() === v).map((d) => d.section);
    if (!isNew || !secs.length || adminBox.checked || boxes.some((b) => b.checked)) return;
    const want = new Set(suggestedPerms(secs));
    boxes.forEach((b) => { b.checked = want.has(b.dataset.perm); });
    $('#permHint', m.el).textContent = 'Suggested access filled in from the duty roster — change anything you like before saving.';
  };
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    if (!f.reportValidity()) return;
    const body = formData(f);
    body.designation = body.designation.trim();
    body.permissions = boxes.filter((b) => b.checked).map((b) => b.dataset.perm);
    if (!body.is_admin && !body.permissions.length && !(await confirmBox('No access', 'This account has no access ticked, so the person will only see the dashboard and their own account. Save anyway?', 'Save'))) return;
    isNew ? await POST('/users', body) : await PUT('/users/' + u.id, body);
    m.close(); toast('Account saved', 'ok'); route();
  });
}

// ---------------------------------------------------------------------------
// Duty roster
// ---------------------------------------------------------------------------
const ROSTERS = { hca: 'Health Care Attendants & Drivers', nurses: 'Nurses', doctors: 'CSO' };
const ROSTER_CODES = ['M', 'E', 'N', 'F', 'OFF', 'AL', 'SL', 'ONCALL', 'M*', 'E*', 'N*', 'OFF*', 'OFF©', 'OFF®', 'PH'];
const LEAVE_NAMES = { AL: 'ANNUAL LEAVE', SL: 'SICK LEAVE', 'SL*': 'SICK LEAVE (NO MC)', ML: 'MATERNITY LEAVE', PL: 'PATERNITY LEAVE', FRL: 'FAMILY RESPONSIBILITY LEAVE', SPL: 'SPECIAL LEAVE', NPL: 'NO PAY LEAVE' };
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const longDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${ordinal(d)} ${MONTHS_LONG[m - 1]} ${y}`; };
const rosterHeadDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}-${MONTHS[+m - 1]}-${y.slice(2)}`; };
const dayIndex = (iso) => new Date(iso + 'T00:00:00Z').getUTCDay();
const rosterClass = (v) => {
  const s = String(v || '').trim().toUpperCase();
  if (!s) return '';
  if (s.startsWith('OFF')) return 'r-off';
  if (LEAVE_NAMES[s.replace(/[^A-Z]/g, '')]) return 'r-leave';
  if (s.startsWith('ONCALL') || s.startsWith('ON CALL')) return 'r-oncall';
  return '';
};
const isLeave = (v) => !!LEAVE_NAMES[String(v || '').trim().toUpperCase()];

// Rows in display order: groups of staff by designation, extra rows placed after their group.
function rosterRows(d) {
  const staff = d.staff.filter((s) => s.on_week);
  const groups = [];
  for (const s of staff) {
    let g = groups.find((x) => x.designation === s.designation);
    if (!g) groups.push(g = { designation: s.designation, people: [] });
    g.people.push(s);
  }
  const rows = [];
  const extrasAfter = (des) => d.config.extras.filter((x) => (x.after || '') === des);
  for (const g of groups) {
    g.people.forEach((p, i) => rows.push({ kind: 'staff', key: 's' + p.id, name: p.name, designation: g.designation, groupStart: i === 0, groupSize: g.people.length, inactive: !p.active }));
    extrasAfter(g.designation).forEach((x) => rows.push({ kind: 'extra', key: x.key, label: x.label, after: x.after || '' }));
  }
  const placed = new Set(groups.map((g) => g.designation));
  d.config.extras.filter((x) => !placed.has(x.after || '')).forEach((x) => rows.push({ kind: 'extra', key: x.key, label: x.label, after: '' }));
  // label spans: an extra row with an empty label joins the one above
  let block = '';
  rows.forEach((r, i) => {
    if (r.kind !== 'extra') return;
    block = r.label || (rows[i - 1]?.kind === 'extra' ? block : '');
    r.oncall = /on\s*-?\s*call/i.test(block);
    r.block = block;
    if (r.label || i === 0 || rows[i - 1].kind !== 'extra') {
      let n = 1;
      while (rows[i + n]?.kind === 'extra' && !rows[i + n].label) n++;
      r.labelSpan = n;
    }
  });
  return rows;
}

function rosterCellsView(d, r) {
  const vals = d.days.map((day) => d.cells[r.key]?.[day] || '');
  const out = [];
  for (let i = 0; i < 7;) {
    const v = vals[i];
    if (r.kind === 'staff' && isLeave(v)) {
      let n = 1;
      while (i + n < 7 && String(vals[i + n]).trim().toUpperCase() === String(v).trim().toUpperCase()) n++;
      if (n >= 3) {
        out.push(html`<td colspan="${n}" class="r-leave r-span">${LEAVE_NAMES[v.trim().toUpperCase()]}</td>`);
        i += n; continue;
      }
    }
    out.push(html`<td class="${rosterClass(v)} ${dayIndex(d.days[i]) === 5 ? 'r-fri' : ''}" data-rk="${r.key}" data-rd="${d.days[i]}">${v}</td>`);
    i++;
  }
  return out;
}

// Daily duty count: for each working shift (M, M*, E, N, ONCALL…), how many staff have it on each day.
const COUNT_ORDER = ['M', 'E', 'N', 'F', 'ONCALL'];
// Shift times come from the roster's shift list (Roster settings), lines like "M - 08:00 - 16:00" or "E - Evening (16:00 - 00:00)".
function shiftTimes(d) {
  const t = new Map();
  for (const b of d.config.legend || []) for (const l of b.lines || []) {
    const m = String(l).match(/^\s*([^\s-]+)\s*-\s*.*?(\d{1,2}[:.]\d{2})\s*[-–]\s*(\d{1,2}[:.]\d{2})/);
    if (m && !t.has(m[1].toUpperCase())) t.set(m[1].toUpperCase(), `${m[2]} – ${m[3]}`);
  }
  return t;
}
// Which rows the Duty Count shows. Saved rows (Roster settings → count_rows) win; otherwise one row per shift used this week.
function countRowDefs(d) {
  if (Array.isArray(d.config.count_rows)) return d.config.count_rows;
  const times = shiftTimes(d);
  const codes = new Set();
  for (const s of d.staff) for (const day of d.days) { const v = (d.cells['s' + s.id]?.[day] || '').trim(); if (isWorkShift(v)) codes.add(v); }
  const rank = (v) => { const i = COUNT_ORDER.indexOf(shiftBase(v)); return i >= 0 ? i : 40; };
  return [...codes].sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b))
    .map((c) => ({ code: c, label: times.has(c.toUpperCase()) ? `${c}  (${times.get(c.toUpperCase())})` : c }));
}
// A row counts one shift, or several separated by commas ("M, M*").
const countCodes = (def) => String(def.code || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
function dailyCounts(d) {
  const count = (pred) => d.days.map((day) => d.staff.filter((s) => pred((d.cells['s' + s.id]?.[day] || '').trim())).length);
  const rows = countRowDefs(d).map((def, i) => ({ label: def.label || def.code, counts: count((v) => countCodes(def).includes(v.toUpperCase())), idx: i }));
  if (rows.length || Array.isArray(d.config.count_rows)) rows.push({ label: 'Total on duty', counts: count(isWorkShift), total: true });
  return rows;
}
const countRowsHtml = (d, edit = false) => { const rows = dailyCounts(d); return rows.map((r, i) => html`<tr class="r-count ${r.total ? 'r-total' : ''}">
  ${i === 0 ? html`<td rowspan="${rows.length}" class="r-clabel">DUTY COUNT${edit ? html`<button class="r-cadd no-print" data-cadd title="Add a row">+ Add row</button>` : ''}</td>` : ''}<td class="r-ccode">${edit && !r.total ? html`<button class="r-cedit" data-crow="${r.idx}" title="Change or delete this row">${r.label} <span class="r-pen no-print">✎</span></button>` : r.label}</td>
  ${r.counts.map((n) => html`<td>${n || ''}</td>`)}</tr>`); };

// Edit / add / delete one Duty Count row. idx = null to add.
function countRowModal(section, d, idx) {
  const defs = countRowDefs(d).map((x) => ({ ...x }));
  const cur = idx == null ? { code: '', label: '' } : defs[idx];
  const used = new Set(ROSTER_CODES);
  for (const k in d.cells) for (const v of Object.values(d.cells[k])) if (isWorkShift(v)) used.add(v);
  const m = modal(idx == null ? 'Add a Duty Count row' : 'Change Duty Count row', html`<form class="form-grid">
    <div style="grid-column:1/-1"><label>Shift to count *</label><input name="code" list="ccodes" value="${cur.code}" required maxlength="40" placeholder="e.g. M*">
      <datalist id="ccodes">${[...used].filter(isWorkShift).map((c) => html`<option value="${c}">`)}</datalist>
      <div class="field-hint">To count several shifts together, separate them with commas, e.g. <strong>M, M*</strong>.</div></div>
    <div style="grid-column:1/-1"><label>Name shown</label><input name="label" value="${cur.label}" maxlength="80" placeholder="e.g. M* (08:00 – 20:00)">
      <div class="field-hint">Leave empty to show the shift letters.</div></div>
  </form>`, { foot: html`${idx != null ? html`<button class="btn" data-a="del" style="margin-right:auto;color:var(--bad)">Delete row</button>` : ''}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
  const save = async (next) => { await PUT(`/roster/${section}/config`, { ...d.config, count_rows: next }); m.close(); toast('Duty Count updated', 'ok'); route(); };
  $('form', m.el).addEventListener('submit', (e) => e.preventDefault());
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('form', m.el);
    if (!f.reportValidity()) return;
    const row = { code: f.elements.code.value.trim(), label: f.elements.label.value.trim() };
    if (idx == null) defs.push(row); else defs[idx] = row;
    await save(defs);
  });
  if (idx != null) $('[data-a=del]', m.el).onclick = (e) => busy(e.target, async () => { defs.splice(idx, 1); await save(defs); });
}

// Public holiday on this day (from Settings → Public holidays), or null
const holidayOf = (d, day) => (d.holidays || []).find((h) => h.date === day) || null;

function rosterSheet(d, edit) {
  const rows = rosterRows(d);
  const c = d.config;
  return html`<div class="roster-sheet">
    <div class="roster-top">
      <div class="roster-org">${(S.settings.center_name || '').toUpperCase()}<br>${(S.settings.center_address || '').toUpperCase()}</div>
      <div class="roster-title">${c.title}</div>
      <div class="roster-logo"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"><img src="/img/emblem.jpg" alt="Emblem of the Maldives"></div>
    </div>
    <div class="roster-period">Period: ${longDate(d.days[0])} to ${longDate(d.days[6])}</div>
    <div class="table-wrap"><table class="roster ${edit ? 'editing' : ''}">
      <thead><tr><th rowspan="2" class="r-des">Designation</th><th rowspan="2" class="r-name">Name</th>
        ${d.days.map((day) => html`<th class="${dayIndex(day) === 5 ? 'r-fri-h' : ''} ${holidayOf(d, day) ? 'r-hol-h' : ''}" title="${holidayOf(d, day)?.name || ''}">${rosterHeadDate(day)}</th>`)}</tr>
        <tr>${d.days.map((day) => html`<th class="${dayIndex(day) === 5 ? 'r-fri-h' : ''} ${holidayOf(d, day) ? 'r-hol-h' : ''}" title="${holidayOf(d, day)?.name || ''}">${DOW[dayIndex(day)]}</th>`)}</tr></thead>
      <tbody>${rows.length ? rows.map((r) => html`<tr class="${r.kind === 'extra' ? 'r-extra' : ''} ${r.oncall ? 'r-ocrow' : ''}">
        ${r.kind === 'staff'
          ? html`${r.groupStart ? html`<td rowspan="${r.groupSize}" class="r-des">${r.designation}</td>` : ''}
                 <td class="r-name">${r.name}${r.inactive ? html` <span class="small muted">(left)</span>` : ''}${edit ? html`<button class="r-fill no-print" data-fill="${r.key}" title="Fill the whole week">⋯</button>` : ''}</td>`
          : r.labelSpan ? html`<td colspan="2" rowspan="${r.labelSpan}" class="r-xlabel">${r.label}${edit ? html`<button class="r-fill no-print" data-fill="${r.key}" title="Fill the whole week">⋯</button>` : ''}</td>` : ''}
        ${edit
          ? d.days.map((day) => { const v = d.cells[r.key]?.[day] || ''; return html`<td class="r-in ${rosterClass(v)} ${dayIndex(day) === 5 ? 'r-fri' : ''}" data-rk="${r.key}" data-rd="${day}">${r.kind === 'staff' || r.kind === 'extra'
            ? html`<button type="button" class="r-cell" data-k="${r.key}" data-d="${day}" data-des="${r.designation || ''}" ${r.kind === 'extra' ? raw(`data-pick="${r.oncall ? 'oncall' : 'release'}" data-after="${esc(r.after)}"`) : ''} aria-label="${r.name || r.label || 'On call'} ${day}: ${v || 'empty'}">${v || '\u00a0'}</button>`
            : html`<input data-k="${r.key}" data-d="${day}" value="${v}" list="rcodes" maxlength="40" autocomplete="off" aria-label="${r.label || 'Row'} ${day}">`}</td>`; })
          : rosterCellsView(d, r)}
      </tr>`) : html`<tr><td colspan="9" class="empty">No staff on this roster yet.${edit ? ' Use “Staff list” to add people.' : ''}</td></tr>`}</tbody>
      <tbody id="dutyCount">${countRowsHtml(d, edit)}</tbody>
    </table></div>
    <datalist id="rcodes">${ROSTER_CODES.map((x) => html`<option value="${x}">`)}</datalist>
    ${(d.holidays || []).length ? html`<div class="roster-hol"><span class="r-hol-key"></span> Public holiday${d.holidays.length === 1 ? '' : 's'}: ${d.holidays.map((h) => `${DOW[dayIndex(h.date)]} ${fmtDate(h.date)} – ${h.name}`).join(' · ')}</div>` : ''}
    ${c.note ? html`<div class="roster-note">${c.note}</div>` : ''}
    <div class="roster-sigs">${c.signatures.map((g) => html`<div>${g.image ? html`<img class="sig-img" src="${g.image}" alt="Signature of ${g.name || g.label}">` : html`<div class="sig-space"></div>`}<div class="sig-line"></div><strong>${g.label}${g.label ? ':' : ''}</strong><div>${g.name}</div><div class="small">${g.title}</div></div>`)}</div>
  </div>`;
}

// The roster table as merged cells, used by the PDF and Excel downloads (same layout as on screen).
function rosterModel(d) {
  const rows = rosterRows(d);
  const cells = [];
  const add = (r, c, text, k, rs = 1, cs = 1) => cells.push({ r, c, rs, cs, text: String(text ?? ''), k });
  add(0, 0, 'Designation', 'h', 2); add(0, 1, 'Name', 'h', 2);
  d.days.forEach((day, i) => {
    const k = holidayOf(d, day) ? 'hh' : dayIndex(day) === 5 ? 'hf' : 'h';
    add(0, 2 + i, rosterHeadDate(day), k); add(1, 2 + i, DOW[dayIndex(day)], k);
  });
  rows.forEach((r, ri) => {
    const R = ri + 2;
    if (r.kind === 'staff') {
      if (r.groupStart) add(R, 0, r.designation, 'des', r.groupSize);
      add(R, 1, r.name + (r.inactive ? ' (left)' : ''), 'name');
    } else if (r.labelSpan) add(R, 0, r.label, 'xl', r.labelSpan, 2);
    const vals = d.days.map((day) => d.cells[r.key]?.[day] || '');
    for (let i = 0; i < 7;) {
      const v = vals[i];
      if (r.kind === 'staff' && isLeave(v)) {
        let n = 1;
        while (i + n < 7 && vals[i + n].trim().toUpperCase() === v.trim().toUpperCase()) n++;
        if (n >= 3) { add(R, 2 + i, LEAVE_NAMES[v.trim().toUpperCase()], 'leave', 1, n); i += n; continue; }
      }
      const cls = rosterClass(v);
      const k = r.kind === 'extra'
        ? (r.oncall || cls === 'r-oncall' ? 'xoc' : cls === 'r-off' ? 'off' : 'x')
        : cls === 'r-off' ? 'off' : cls === 'r-leave' ? 'leave' : cls === 'r-oncall' ? 'oc' : dayIndex(d.days[i]) === 5 ? 'cf' : 'c';
      add(R, 2 + i, v, k);
      i++;
    }
  });
  const counts = dailyCounts(d);
  counts.forEach((r, i) => {
    const R = rows.length + 2 + i;
    if (i === 0) add(R, 0, 'DUTY COUNT', 'cl', counts.length);
    add(R, 1, r.label, r.total ? 'ct' : 'cc');
    r.counts.forEach((n, j) => add(R, 2 + j, n ? String(n) : '', r.total ? 'ct' : 'cn'));
  });
  return {
    org: [(S.settings.center_name || '').toUpperCase(), (S.settings.center_address || '').toUpperCase()],
    title: d.config.title, period: `Period: ${longDate(d.days[0])} to ${longDate(d.days[6])}`,
    nrows: rows.length + 2 + counts.length, cells, legend: [],
    note: [(d.holidays || []).length ? 'Public holiday' + (d.holidays.length === 1 ? '' : 's') + ': ' + d.holidays.map((h) => `${DOW[dayIndex(h.date)]} ${fmtDate(h.date)} – ${h.name}`).join(' · ') : '', d.config.note].filter(Boolean).join('   |   '),
    sigs: d.config.signatures,
  };
}
const rosterFile = (d, ext) => `ihc-roster-${d.section === 'doctors' ? 'cso' : d.section}-${d.week_start}.${ext}`;
function exportRoster(d) { downloadRosterXlsx(rosterModel(d), rosterFile(d, 'xlsx'), `Roster ${d.week_start}`); }
function exportRosterPdf(d) { downloadRosterPdf(rosterModel(d), rosterFile(d, 'pdf')); }

// ----- Smart roster: night rule and auto-fill -----
// Short name: first name, or the second name when the first is a very common one (Aminath Zidna → Zidna).
const COMMON_FIRST = /^(aminath|fathimath|fathmath|aishath|mohamed|mohammed|muhammad|ahmed)$/i;
const GENERIC = /^(ali|abdul|abdulla|abdullah|ibrahim|hassan|hussain|mohamed|ahmed|adam|easa)$/i;
const shortOf = (n) => { const w = n.trim().split(/\s+/); if (/^dr\.?$/i.test(w[0]) && w[1]) return 'Dr.' + w[1]; return w.length > 1 && COMMON_FIRST.test(w[0]) && !GENERIC.test(w[1]) ? w[1] : w[0]; };
const namesOf = (people) => people.map((x) => (people.filter((y) => shortOf(y.name) === shortOf(x.name)).length > 1 ? x.name : shortOf(x.name)));
const shiftBase = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
const isWorkShift = (v) => { const b = shiftBase(v); return !!b && b !== 'OFF' && !LEAVE_NAMES[b]; };
// The day off is BEFORE night duty, not after: any shift may be chosen the day after a Night.
// (Shifts listed here would be blocked the day after a Night; empty = no block.)
const AFTER_NIGHT_BLOCKED = new Set();
const breaksNightRule = (before, v) => shiftBase(before) === 'N' && AFTER_NIGHT_BLOCKED.has(shiftBase(v));
const SHIFT_WORD = { M: 'Morning', E: 'Evening', F: 'Friday shift' };
const dayBefore = (d, k, day) => {
  const i = d.days.indexOf(day);
  return i > 0 ? d.cells[k]?.[d.days[i - 1]] || '' : d.prev_cells?.[k]?.[d.prev_days?.[6]] || '';
};
function rosterRuleIssues(d) {
  const out = new Map(); // 'rowkey|day' -> message
  if (!ROSTER_RULES_ENABLED) return out;
  for (const s of d.staff) {
    const k = 's' + s.id;
    const rule = ruleFor(d.section, s.designation);
    for (const day of d.days) {
      const v = d.cells[k]?.[day] || '';
      if (rule?.restAfterNight !== false && breaksNightRule(dayBefore(d, k, day), v)) out.set(`${k}|${day}`, `${s.name}: ${SHIFT_WORD[shiftBase(v)]} on ${fmtDate(day)} straight after a Night shift`);
      else if (shiftBase(v) === 'M' && shiftBase(dayBefore(d, k, day)) === 'E' && rule?.noMAfterE) out.set(`${k}|${day}`, `${s.name}: Morning on ${fmtDate(day)} straight after an Evening shift`);
    }
  }
  // Break release and 00:00 – 08:00 on-call: the person named must be on the right shift that day (not on leave or off)
  for (const c of ruleExtraChecks(d)) if (c.problem) out.set(`${c.key}|${c.day}`, c.problem);
  return out;
}

// Fill the empty boxes of this week using last week as the guide (used for groups without their own rules):
//  - each group (designation) needs the same shifts each day as on the same weekday last week
//  - everyone keeps about the same number of days off as last week; leave already entered is kept
//  - shifts rotate (nobody gets exactly last week's pattern if it can be avoided), nights are shared out
//  - never M/E/F the day after N, at most 2 nights in a row, and avoid Evening → Morning
function genericFillGroup(d, g, ps, fills, gaps, notes, weekNo) {
  const days = d.days, pdays = d.prev_days || [];
    const key = (p) => 's' + p.id;
    const prev = (p, i) => d.prev_cells?.[key(p)]?.[pdays[i]] || '';
    const cur = (p, i) => d.cells[key(p)]?.[days[i]] || '';
    if (!ps.some((p) => pdays.some((_, i) => prev(p, i)))) { notes.push(`${g}: last week is empty, so there was nothing to copy from.`); return; }
    if (ps.every((p) => days.every((_, i) => cur(p, i)))) return; // already complete
    const need = pdays.map((_, i) => {
      const m = new Map();
      ps.forEach((p) => { const v = prev(p, i); if (isWorkShift(v)) m.set(v, (m.get(v) || 0) + 1); });
      return m;
    });
    const offsOf = (p) => pdays.filter((_, i) => shiftBase(prev(p, i)) === 'OFF').length;
    const onLeave = (p) => pdays.filter((_, i) => isLeave(prev(p, i))).length >= 3;
    const regular = ps.filter((p) => !onLeave(p));
    const avgOff = regular.length ? Math.round(regular.reduce((a, p) => a + offsOf(p), 0) / regular.length) : 1;
    const st = new Map(ps.map((p, idx) => {
      let run = 0;
      for (let i = 6; i >= 0 && shiftBase(prev(p, i)) === 'N'; i--) run++;
      const fixedOff = days.filter((_, i) => cur(p, i) && !isWorkShift(cur(p, i))).length;
      const offTarget = p.foreign_worker ? 1 : Math.max(1, onLeave(p) ? avgOff : offsOf(p)); // foreign workers: 1 day off a week
      return [p.id, {
        last: prev(p, 6), nightRun: run, worked: 0, nights: 0,
        prevNights: pdays.filter((_, i) => shiftBase(prev(p, i)) === 'N').length,
        workTarget: Math.max(0, 7 - Math.max(offTarget, fixedOff)), order: (idx + weekNo) % ps.length, today: null,
      }];
    }));
    const RANK = (c) => ({ N: 0, E: 1, F: 2, M: 9 }[shiftBase(c)] ?? 5); // hardest shifts first
    days.forEach((day, i) => {
      const left = new Map(need[i]);
      const free = [];
      for (const p of ps) {
        const v = cur(p, i), s = st.get(p.id);
        s.today = v || null;
        if (v) { if (left.has(v)) left.set(v, left.get(v) - 1); } else free.push(p);
      }
      const workAhead = (p) => days.slice(i + 1).filter((_, j) => isWorkShift(cur(p, i + 1 + j))).length;
      const freeAhead = (p) => days.slice(i).filter((_, j) => !cur(p, i + j)).length;
      const stillNeeds = (p) => { const s = st.get(p.id); return s.workTarget - s.worked - workAhead(p); };
      const slots = [...left.entries()].filter(([, n]) => n > 0).sort((a, b) => RANK(a[0]) - RANK(b[0]));
      for (const [code, n] of slots) {
        for (let k = 0; k < n; k++) {
          let best = null, bestScore = Infinity;
          for (const p of free) {
            const s = st.get(p.id), b = shiftBase(code);
            if (s.today || breaksNightRule(s.last, code) || (b === 'N' && s.nightRun >= 2)) continue;
            const needs = stillNeeds(p);
            let score = needs <= 0 ? 50 : -20 * needs / Math.max(1, freeAhead(p));
            if (b === 'N') score += 6 * s.nights + 2 * s.prevNights - (shiftBase(s.last) === 'N' ? 15 : 0);
            if (code === prev(p, i)) score += 3;
            if (b === 'M' && shiftBase(s.last) === 'E') score += 4;
            score += s.order * 0.01;
            if (score < bestScore) { best = p; bestScore = score; }
          }
          if (!best) { gaps.push(`${g}: ${DOW[dayIndex(day)]} ${fmtDate(day)} needs one more ${code}`); continue; }
          st.get(best.id).today = code;
          fills.push({ row_key: key(best), date: day, value: code });
        }
      }
      // people not needed for a shift: day off, unless they must work to reach their usual number of work days
      for (const p of free) {
        const s = st.get(p.id);
        if (s.today) continue;
        const needs = stillNeeds(p);
        const extra = needs > 0 && needs / Math.max(1, freeAhead(p)) >= 0.75
          ? ['M', 'E', 'N'].find((c) => !breaksNightRule(s.last, c) && !(c === 'N' && s.nightRun >= 2)) : null;
        s.today = extra || 'OFF';
        fills.push({ row_key: key(p), date: day, value: s.today });
      }
      for (const p of ps) {
        const s = st.get(p.id);
        if (isWorkShift(s.today)) s.worked++;
        if (shiftBase(s.today) === 'N') { s.nights++; s.nightRun++; } else s.nightRun = 0;
        s.last = s.today;
      }
    });
}

// ----- Roster rules (from the health centre's rostering rules) -----
// Per roster, per group of staff (matched on the designation):
//   offs: days off each week (the same for everyone in the group)
//   nights: 'pairs' = 2 nights in a row each, taking turns in the night order, with a day off just before
//   restAfterNight: false = no day off after the nights; Morning or Evening is allowed the next day
//   (foreign workers get 1 day off a week instead of `offs`)
//   minM / minE: at least this many on Morning / Evening every day
//   noMAfterE: nobody works Morning the day after an Evening
//   releases: break release rows — who releases whose break, e.g. { shift: 'N', by: 'E' } = an Evening staff releases the Night break
//   oncall: the 00:00 – 08:00 on-call row under the group is the person on this shift that day
// Roster rules are switched off: the rosters are made by hand (no Auto-fill, no rule warnings).
// Set to true to bring back Auto-fill, Night order and the rule checks below.
const ROSTER_RULES_ENABLED = false;
const DEFAULT_NIGHT_ORDER = 'Jazuly, Nazfa, Shahudha, Mariyam, Zidna, Amaal';
const ROSTER_RULES = {
  hca: [
    { match: /attendant/i, offs: 2, nights: 'pairs', restAfterNight: false, minM: 1, minE: 1, noMAfterE: true,
      releases: [{ shift: 'N', by: 'E' }, { shift: 'E', by: 'M' }, { shift: 'M', by: 'E' }] },
    { match: /driver/i, oncall: 'M' },
  ],
  doctors: [
    { match: /administration/i, offs: 1, minM: 2, minE: 2, noMAfterE: true,
      releases: [{ shift: 'E', by: 'M' }, { shift: 'M', by: 'E' }], oncall: 'E' },
    { match: /medical officer/i, oncall: 'E' },
  ],
};
const ruleFor = (section, designation) => (ROSTER_RULES[section] || []).find((r) => r.match.test(designation || '')) || null;
const isNightOnCallRow = (r) => r.kind === 'extra' && r.oncall && /00[:.]?00\s*(-|–|to)\s*08[:.]?00/i.test(r.block || r.label || '');
// Rows of a group: break release rows and the 00:00 – 08:00 on-call row(s) placed under it
const releaseRowsOf = (d, des) => rosterRows(d).filter((r) => r.kind === 'extra' && !r.oncall && r.after === des);
const nightOnCallRowsOf = (d, des) => rosterRows(d).filter((r) => isNightOnCallRow(r) && r.after === des);
// Break release rows still missing for the rules (e.g. Attendants need 3: Night, Evening and Morning)
function missingReleaseRows(d, section) {
  const out = [];
  for (const des of [...new Set(d.staff.filter((s) => s.active).map((s) => s.designation))]) {
    const r = ruleFor(section, des);
    if (r?.releases) { const n = r.releases.length - releaseRowsOf(d, des).length; if (n > 0) out.push({ des, n }); }
  }
  return out;
}
// The night order: names typed in Roster settings (or the default), matched to the group; anyone not named goes last
function nightOrderOf(d, ps) {
  const names = String(d.config.night_order || DEFAULT_NIGHT_ORDER).split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const words = (p) => p.name.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const hit = (p, t) => p.name.toLowerCase() === t || words(p).some((w) => w === t || (t.length >= 4 && w.startsWith(t.slice(0, 4))));
  const out = [];
  for (const t of names) { const p = ps.find((x) => !out.includes(x) && hit(x, t)); if (p) out.push(p); }
  return [...out, ...ps.filter((p) => !out.includes(p))];
}

// Who is named in a break release / on-call box ("Zidna - N" or "Zidna"), checked against the shifts that day
function ruleExtraChecks(d, val = (k, day) => d.cells[k]?.[day] || '') {
  const out = [];
  const people = d.staff.filter((s) => s.active);
  for (const g of [...new Set(people.map((p) => p.designation))]) {
    const rule = ruleFor(d.section, g);
    if (!rule) continue;
    const ps = people.filter((p) => p.designation === g);
    const names = namesOf(ps);
    const who = (txt) => { const n = String(txt).split(' - ')[0].trim().toLowerCase(); const i = names.findIndex((x) => x.toLowerCase() === n); return i >= 0 ? ps[i] : null; };
    const shiftOf = (p, day) => shiftBase(val('s' + p.id, day));
    const check = (r, need, j) => d.days.forEach((day) => {
      const v = d.cells[r.key]?.[day] || '';
      if (!v) { out.push({ key: r.key, day, group: g, need, index: j, empty: true }); return; }
      const p = who(v);
      if (!p) { out.push({ key: r.key, day, group: g, need, index: j }); return; }
      const s = val('s' + p.id, day);
      const ok = shiftOf(p, day) === need;
      out.push({ key: r.key, day, group: g, need, index: j, ok,
        problem: ok ? null : `${p.name} is in ${r.label || 'the box below'} on ${fmtDate(day)} but is ${isLeave(s) ? 'on leave' : !s ? 'not on a shift' : shiftBase(s) === 'OFF' ? 'off' : `on ${SHIFT_NAME[shiftBase(s)] || s}`} — needs someone on ${SHIFT_NAME[need]}` });
    });
    if (rule.releases) releaseRowsOf(d, g).forEach((r, j) => { if (rule.releases[j]) check(r, rule.releases[j].by, j); });
    if (rule.oncall) nightOnCallRowsOf(d, g).forEach((r) => check(r, rule.oncall, -1));
  }
  return out;
}

function ruleFillGroup(d, g, ps, rule, fills, gaps, weekNo) {
  const days = d.days, pdays = d.prev_days || [];
  const key = (p) => 's' + p.id;
  const prevV = (p, i) => d.prev_cells?.[key(p)]?.[pdays[i]] || '';
  const plan = new Map(ps.map((p) => [p.id, days.map((day) => d.cells[key(p)]?.[day] || '')]));
  const at = (p, i) => (i < 0 ? prevV(p, 7 + i) : i > 6 ? '' : plan.get(p.id)[i]);
  const empty = (p, i) => i >= 0 && i <= 6 && !plan.get(p.id)[i];
  const put = (p, i, v) => { if (empty(p, i)) plan.get(p.id)[i] = v; };
  const base = (v) => shiftBase(v);
  const free = (p, i) => i < 0 || i > 6 || empty(p, i) || base(at(p, i)) === 'OFF';
  const rot = (p) => (ps.indexOf(p) + weekNo) % ps.length;

  // 1. Nights in pairs, following the night order; a day off before the first night and after the second
  if (rule.nights === 'pairs') {
    const order = nightOrderOf(d, ps);
    let cur = null, left = 0;
    // carry on from last week: who did the last night, and was it their first or second?
    for (let i = 6; i >= 0; i--) {
      const x = order.find((p) => base(prevV(p, i)) === 'N');
      if (!x) continue;
      const run = i > 0 && base(prevV(x, i - 1)) === 'N' ? 2 : 1;
      if (i === 6 && run === 1) { cur = x; left = 1; } else cur = order[(order.indexOf(x) + 1) % order.length];
      break;
    }
    if (!cur) { cur = order[weekNo % order.length]; left = 0; }
    let started = left > 0; // a pair carried over from last week has already started
    for (let i = 0; i < 7; i++) {
      const already = order.find((p) => base(at(p, i)) === 'N');
      if (already) { // a night entered by hand counts as this person's turn
        if (already !== cur) { cur = already; left = base(at(already, i - 1)) === 'N' ? 0 : 1; } else left = Math.max(0, left - 1);
        started = true;
        if (left === 0) { if (rule.restAfterNight !== false) put(cur, i + 1, 'OFF'); cur = order[(order.indexOf(cur) + 1) % order.length]; started = false; }
        continue;
      }
      if (left === 0 || !cur || !empty(cur, i)) {
        // next person in the order who is free for a pair (skip anyone on leave or already given that day)
        let pick = null;
        for (const strict of [true, false]) {
          for (let k = 0; k < order.length && !pick; k++) {
            const p = order[(order.indexOf(cur || order[0]) + k) % order.length];
            if (empty(p, i) && (!strict || (free(p, i - 1) && (i === 6 || empty(p, i + 1)))) && !['E', 'N'].includes(base(at(p, i - 1)))) pick = p;
          }
          if (pick) break;
        }
        if (!pick) { gaps.push(`${g}: ${DOW[dayIndex(days[i])]} ${fmtDate(days[i])} has nobody free for the Night shift`); continue; }
        cur = pick; left = 2; started = false;
      }
      if (!started) {
        // the day off before the nights; for a Sunday start it was last Saturday
        if (i === 0 && !['OFF', 'N'].includes(base(prevV(cur, 6))) && !isLeave(prevV(cur, 6)))
          gaps.push(`${g}: ${cur.name} starts nights on Sunday ${fmtDate(days[0])}, but last Saturday was not a day off`);
        put(cur, i - 1, 'OFF');
      }
      put(cur, i, 'N'); left--; started = true;
      if (left === 0) { if (rule.restAfterNight !== false) put(cur, i + 1, 'OFF'); cur = order[(order.indexOf(cur) + 1) % order.length]; started = false; }
    }
    // Next week's nights start on Sunday: that person's day off before them is this Saturday
    if (left === 0 && cur && empty(cur, 6)) put(cur, 6, 'OFF');
  }
  // Nobody works Morning or Evening after a Night: that day is off (unless this group works the day after nights)
  if (rule.restAfterNight !== false) for (const p of ps) for (let i = 0; i < 7; i++) if (base(at(p, i - 1)) === 'N' && base(at(p, i)) !== 'N') put(p, i, 'OFF');

  // 2. Days off: the same number for everyone, on the days with the most people available
  const need = (rule.nights ? 1 : 0) + (rule.minM || 1) + (rule.minE || 0);
  const avail = (i) => ps.filter((p) => empty(p, i) || isWorkShift(at(p, i))).length;
  const offs = (p) => plan.get(p.id).filter((v) => base(v) === 'OFF').length;
  const people = [...ps].sort((a, b) => rot(a) - rot(b));
  const offTarget = (p) => (p.foreign_worker ? Math.min(1, rule.offs || 1) : rule.offs || 0);
  for (let round = 0; round < (rule.offs || 0); round++) {
    for (const p of people) {
      if (offs(p) >= offTarget(p)) continue;
      let best = -1, bestScore = -Infinity;
      for (let i = 0; i < 7; i++) {
        if (!empty(p, i)) continue;
        if (empty(p, i + 1) === false && base(at(p, i + 1)) === 'N') continue; // keeps the night start as planned
        let score = avail(i) * 10 - (avail(i) - 1 < need ? 1000 : 0);
        if (base(at(p, i - 1)) === 'OFF' || base(at(p, i + 1)) === 'OFF') score += 3; // two days off together where possible
        score -= ((i + rot(p) * 3) % 7) * 0.1; // rotate which days people get off, week to week
        if (score > bestScore) { best = i; bestScore = score; }
      }
      if (best >= 0) put(p, best, 'OFF');
    }
  }

  // 3. Morning and Evening for everyone else, never Morning right after Evening
  const eCount = new Map(ps.map((p) => [p.id, pdays.filter((_, i) => base(prevV(p, i)) === 'E').length]));
  for (let i = 0; i < 7; i++) {
    const open = ps.filter((p) => empty(p, i));
    const fixedM = ps.filter((p) => !empty(p, i) && ['M'].includes(base(at(p, i)))).length;
    const fixedE = ps.filter((p) => !empty(p, i) && base(at(p, i)) === 'E').length;
    const w = open.length + fixedM + fixedE;
    let wantE = Math.max(rule.minE || 0, Math.floor(w / 2));
    if (w - wantE < (rule.minM || 0)) wantE = Math.max(0, w - (rule.minM || 0));
    wantE = Math.max(0, wantE - fixedE);
    const mustE = rule.noMAfterE ? open.filter((p) => base(at(p, i - 1)) === 'E') : [];
    const rest = open.filter((p) => !mustE.includes(p))
      // to rotate: people who were on Morning yesterday and have had the fewest Evenings go to Evening first
      .sort((a, b) => (base(at(b, i - 1)) === 'M') - (base(at(a, i - 1)) === 'M') || eCount.get(a.id) - eCount.get(b.id) || rot(a) - rot(b));
    const eve = [...mustE, ...rest.slice(0, Math.max(0, wantE - mustE.length))];
    for (const p of open) { const v = eve.includes(p) ? 'E' : 'M'; put(p, i, v); if (v === 'E') eCount.set(p.id, eCount.get(p.id) + 1); }
    const m = ps.filter((p) => base(at(p, i)) === 'M').length, e = ps.filter((p) => base(at(p, i)) === 'E').length;
    const day = `${DOW[dayIndex(days[i])]} ${fmtDate(days[i])}`;
    if (rule.minM && m < rule.minM) gaps.push(`${g}: ${day} has only ${m} on Morning (needs ${rule.minM})`);
    if (rule.minE && e < rule.minE) gaps.push(`${g}: ${day} has only ${e} on Evening (needs ${rule.minE})`);
  }
  for (const p of ps) days.forEach((day, i) => { if (!d.cells[key(p)]?.[day] && plan.get(p.id)[i]) fills.push({ row_key: key(p), date: day, value: plan.get(p.id)[i] }); });
}

// Auto-fill: groups with rules (Attendants, CSO admin staff) follow them; other groups follow last week.
// Then break release and 00:00 – 08:00 on-call rows are filled from the shifts.
function autoFillWeek(d) {
  const days = d.days, pdays = d.prev_days || [];
  const fills = [], gaps = [], notes = [];
  const people = d.staff.filter((s) => s.active);
  const weekNo = Math.floor(Date.parse(d.week_start + 'T00:00:00Z') / 6048e5);
  const groups = [...new Set(people.map((p) => p.designation))];
  for (const g of groups) {
    const ps = people.filter((p) => p.designation === g);
    const rule = ruleFor(d.section, g);
    if (rule && rule.offs) ruleFillGroup(d, g, ps, rule, fills, gaps, weekNo);
    else genericFillGroup(d, g, ps, fills, gaps, notes, weekNo);
  }
  // the week as it will be after these fills
  const val = (k, day) => fills.find((f) => f.row_key === k && f.date === day)?.value ?? d.cells[k]?.[day] ?? '';
  const handled = new Set();
  // boxes naming someone who will not be on the right shift (e.g. on leave) are filled again
  const stale = new Set(ruleExtraChecks(d, val).filter((c) => c.problem).map((c) => `${c.key}|${c.day}`));
  for (const g of groups) {
    const rule = ruleFor(d.section, g);
    if (!rule) continue;
    const ps = people.filter((p) => p.designation === g);
    const names = new Map(namesOf(ps).map((n, i) => [ps[i].id, n]));
    const on = (i, code) => ps.filter((p) => shiftBase(val('s' + p.id, days[i])) === code);
    const used = new Map();
    const pickLeast = (list, avoid, i) => [...list].sort((a, b) => avoid.has(a.id) - avoid.has(b.id) || (used.get(a.id) || 0) - (used.get(b.id) || 0) || (ps.indexOf(a) + i) % ps.length - (ps.indexOf(b) + i) % ps.length)[0];
    if (rule.releases) {
      const rows = releaseRowsOf(d, g);
      rows.forEach((r) => handled.add(r.key));
      days.forEach((day, i) => {
        const today = new Set();
        rule.releases.forEach((rel, j) => {
          const r = rows[j];
          if (!r) return;
          const curV = d.cells[r.key]?.[day];
          if (curV && !stale.has(`${r.key}|${day}`)) return;
          const who = pickLeast(on(i, rel.by), today, i);
          if (!who) { gaps.push(`${g}: ${DOW[dayIndex(day)]} ${fmtDate(day)} — nobody on ${SHIFT_NAME[rel.by]} to release the ${SHIFT_NAME[rel.shift]} break`); return; }
          today.add(who.id); used.set(who.id, (used.get(who.id) || 0) + 1);
          fills.push({ row_key: r.key, date: day, value: `${names.get(who.id)} - ${rel.shift}`, ...(curV ? { replace: true } : {}) });
        });
      });
    }
    if (rule.oncall) {
      const ocUsed = new Map();
      for (const r of nightOnCallRowsOf(d, g)) {
        handled.add(r.key);
        days.forEach((day, i) => {
          const curV = d.cells[r.key]?.[day];
          if (curV && !stale.has(`${r.key}|${day}`)) return;
          const list = on(i, rule.oncall);
          const who = [...list].sort((a, b) => (ocUsed.get(a.id) || 0) - (ocUsed.get(b.id) || 0) || (ps.indexOf(a) + i) % ps.length - (ps.indexOf(b) + i) % ps.length)[0];
          if (!who) { gaps.push(`${g}: ${DOW[dayIndex(day)]} ${fmtDate(day)} — nobody on ${SHIFT_NAME[rule.oncall]} for the 00:00 – 08:00 on-call`); return; }
          ocUsed.set(who.id, (ocUsed.get(who.id) || 0) + 1);
          fills.push({ row_key: r.key, date: day, value: names.get(who.id), ...(curV ? { replace: true } : {}) });
        });
      }
    }
  }
  // Other on-call rows: same person as on the same weekday last week
  for (const r of rosterRows(d).filter((x) => x.kind === 'extra' && x.oncall && !handled.has(x.key))) {
    days.forEach((day, i) => {
      const before = d.prev_cells?.[r.key]?.[pdays[i]];
      if (before && !d.cells[r.key]?.[day]) fills.push({ row_key: r.key, date: day, value: before });
    });
  }
  return { fills, gaps, notes };
}
const SHIFT_NAME = { M: 'Morning', E: 'Evening', N: 'Night', F: 'Friday shift' };
// The rules in plain words, for the auto-fill message and Roster settings
function rosterRulesText(section, d) {
  const out = [];
  for (const g of [...new Set(d.staff.filter((s) => s.active).map((s) => s.designation))]) {
    const r = ruleFor(section, g);
    if (!r) continue;
    const t = [];
    if (r.offs) t.push(`${r.offs} day${r.offs === 1 ? '' : 's'} off each per week`);
    if (r.nights === 'pairs') t.push(`2 nights in a row each, taking turns (${String(d.config.night_order || DEFAULT_NIGHT_ORDER)}), with a day off the day before the nights (the Saturday before when nights start on a Sunday)${r.restAfterNight === false ? ' and no day off after them' : ''}`);
    if (r.offs > 1) t.push('foreign workers 1 day off a week');
    if (r.minM && r.minM > 1) t.push(`at least ${r.minM} on Morning and ${r.minE} on Evening every day`);
    if (r.noMAfterE) t.push('no Morning after Evening');
    if (r.releases) t.push(r.releases.map((x) => `${SHIFT_NAME[x.shift]} break released by ${SHIFT_NAME[x.by]} staff`).join(', ') + ' (never someone on leave or off)');
    if (r.oncall) t.push(`${SHIFT_NAME[r.oncall]} staff on call 00:00 – 08:00`);
    out.push(`${g}: ${t.join('; ')}.`);
  }
  return out;
}
let lastAutoFill = null; // { section, week, cells } — for "Undo auto-fill"

PAGES.roster = async (view, { id, query }) => {
  const section = ROSTERS[id] ? id : 'hca';
  const edit = query.get('edit') === '1';
  const d = await GET(`/roster/${section}?week=${encodeURIComponent(query.get('week') || '')}`);
  const canEdit = d.can_edit;
  const editing = edit && canEdit;
  const link = (o = {}) => {
    const p = new URLSearchParams({ week: o.week ?? d.week_start });
    if (o.edit ?? editing) p.set('edit', '1');
    return `#/roster/${o.section || section}?${p}`;
  };
  view.innerHTML = html`
    <div class="page-head no-print"><div><h1>Duty roster</h1><div class="muted small">${d.name}</div></div><div class="spacer"></div>
      <div class="btn-row">
        ${canEdit ? (editing ? html`<a class="btn primary" href="${link({ edit: false })}">✓ Done editing</a>` : html`<a class="btn primary" href="${link({ edit: true })}">✎ Edit roster</a>`) : ''}
        <button class="btn" id="pdf">Download PDF</button><button class="btn" id="xls">Export Excel</button><button class="btn" data-print>Print</button>
      </div></div>
    <div class="panel no-print" style="margin-bottom:14px"><div class="panel-head">
      <div class="tabs">${Object.entries(ROSTERS).map(([k, l]) => html`<button data-sec="${k}" class="${k === section ? 'active' : ''}">${l}</button>`)}</div>
      <div class="spacer" style="flex:1"></div>
      <div class="btn-row week-nav">
        <a class="btn small" href="${link({ week: addDays(d.week_start, -7) })}">‹ Prev</a>
        <input type="date" id="wk" value="${d.week_start}" aria-label="Week">
        <a class="btn small" href="${link({ week: addDays(d.week_start, 7) })}">Next ›</a>
        <a class="btn small" href="${link({ week: today() })}">This week</a>
      </div>
    </div>
    ${editing ? html`<div class="panel-body roster-tools">
      <span class="small muted">Click a box and pick the shift — it saves by itself. Use <strong>Copy last week</strong> to start from last week, or <strong>Clear week</strong> to start again. Public holidays are shown in pink.</span>
      <div class="spacer" style="flex:1"></div>
      ${ROSTER_RULES_ENABLED ? html`<button class="btn small primary" id="autoFill">✨ Auto-fill week</button>` : ''}
      ${ROSTER_RULES_ENABLED && lastAutoFill && lastAutoFill.section === section && lastAutoFill.week === d.week_start ? html`<button class="btn small" id="undoFill">↶ Undo auto-fill</button>` : ''}
      <button class="btn small" id="copyPrev">Copy last week</button>
      <button class="btn small danger" id="clearWk">🗑 Clear week</button>
      <button class="btn small" id="staffBtn">Staff list</button>
      ${ROSTER_RULES_ENABLED && (ROSTER_RULES[section] || []).some((r) => r.nights === 'pairs') ? html`<button class="btn small" id="nightBtn">☾ Night order</button>` : ''}
      <button class="btn small" id="cfgBtn">Roster settings</button>
    </div>` : ''}</div>
    <div id="ruleBox" class="no-print"></div>
    <div class="panel"><div class="panel-body">${rosterSheet(d, editing)}</div></div>`.s;

  // Night-rule check: mark broken boxes in red and list them
  const refreshRules = () => {
    const issues = rosterRuleIssues(d);
    $$('[data-rk]', view).forEach((td) => {
      const msg = issues.get(`${td.dataset.rk}|${td.dataset.rd}`);
      td.classList.toggle('r-bad', !!msg);
      if (msg) td.title = msg; else td.removeAttribute('title');
    });
    const box = $('#ruleBox', view);
    box.innerHTML = issues.size ? html`<div class="rule-warn"><strong>⚠ ${issues.size} rule problem${issues.size === 1 ? '' : 's'}</strong> — no Morning the day after an Evening, and break release / on-call must be someone on the right shift:
      <ul>${[...issues.values()].slice(0, 8).map((m) => html`<li>${m}</li>`)}</ul>${issues.size > 8 ? html`<div class="small">…and ${issues.size - 8} more (marked in red).</div>` : ''}</div>`.s : '';
    // keep the daily duty count up to date while editing
    const dc = $('#dutyCount', view);
    if (dc) dc.innerHTML = html`${countRowsHtml(d, editing)}`.s;
  };
  refreshRules();

  $$('[data-sec]', view).forEach((b) => b.onclick = () => { location.hash = link({ section: b.dataset.sec }); });
  $('#wk', view).onchange = (e) => { if (e.target.value) location.hash = link({ week: e.target.value }); };
  $('#xls', view).onclick = () => exportRoster(d);
  $('#pdf', view).onclick = () => exportRosterPdf(d);
  if (!editing) return;

  // ----- editing -----
  const cells = $$('[data-k]', view); // 7 per row, in row order
  // Extra rows pick a person. On-call rows: the drivers (or everyone, if the roster has no drivers).
  // Break release rows: the group the row sits under (or everyone), then the shift, e.g. "Zidna - N".
  const pool = d.staff.filter((x) => x.active);
  const drivers = pool.filter((x) => /driver/i.test(x.designation));
  // On-call rows offer the group they sit under (e.g. Drivers, Medical Officers); otherwise the drivers, or everyone.
  const onCallNames = (after) => { const g = pool.filter((x) => x.designation === after); return namesOf(g.length ? g : drivers.length ? drivers : pool); };
  const releaseNames = (after) => { const g = pool.filter((x) => x.designation === after); return namesOf(g.length ? g : pool.filter((x) => !/driver/i.test(x.designation))); };
  const RELEASE_SHIFTS = ['M', 'E', 'N'];
  const tdClass = (v, day) => `r-in ${rosterClass(v)} ${dayIndex(day) === 5 ? 'r-fri' : ''}`;
  const saveCell = async (el, value) => {
    const td = el.parentElement;
    const k = el.dataset.k, day = el.dataset.d;
    value = String(value || '').trim();
    const before = d.cells[k]?.[day] || '';
    if (value === before) { if (el.tagName === 'BUTTON') el.textContent = before || '\u00a0'; return; }
    if (el.tagName === 'BUTTON') el.textContent = value || '\u00a0';
    td.className = tdClass(value, day);
    td.classList.add('r-saving');
    try {
      const r = await PUT(`/roster/${section}/cell`, { row_key: k, date: day, value });
      (d.cells[k] ||= {})[day] = r.value;
      if (el.tagName === 'BUTTON') { el.textContent = r.value || '\u00a0'; el.setAttribute('aria-label', `${day}: ${r.value || 'empty'}`); } else el.value = r.value;
      td.className = tdClass(r.value, day);
      refreshRules();
      if (k.startsWith('s')) {
        leaveToast(k.slice(1), day, r.value);
        const bad = !ROSTER_RULES_ENABLED ? [] : ruleExtraChecks(d).filter((c) => c.day === day && c.problem && c.problem.startsWith((d.staff.find((s) => 's' + s.id === k) || {}).name + ' '));
        if (bad.length && (isLeave(r.value) || shiftBase(r.value) === 'OFF')) {
          for (const c of bad) { await PUT(`/roster/${section}/cell`, { row_key: c.key, date: day, value: '' }); (d.cells[c.key] ||= {})[day] = ''; }
          toast(`${(d.staff.find((s) => 's' + s.id === k) || {}).name} taken out of ${bad.length} break release / on-call box${bad.length === 1 ? '' : 'es'} that day`, 'ok');
          route();
        }
      }
    } catch (e) {
      if (el.tagName === 'BUTTON') el.textContent = before || '\u00a0'; else el.value = before;
      td.className = tdClass(before, day) + ' r-err';
      toast(e.message, 'error');
    }
  };
  const moveFrom = (el, step) => { const next = cells[cells.indexOf(el) + step]; if (next) { next.focus(); next.select?.(); } };
  cells.forEach((el) => {
    if (el.tagName === 'BUTTON') {
      const list = el.dataset.pick === 'oncall' ? onCallNames(el.dataset.after) : el.dataset.pick === 'release' ? releaseNames(el.dataset.after) : null;
      const then = el.dataset.pick === 'release' ? RELEASE_SHIFTS : null;
      const open = (typed) => {
        el.dataset.afterNight = el.dataset.pick ? '' : shiftBase(dayBefore(d, el.dataset.k, el.dataset.d)) === 'N' ? '1' : '';
        openShiftPicker(el, section, (v) => saveCell(el, v), typed, list, then);
      };
      el.onclick = () => open('');
      el.addEventListener('keydown', (e) => {
        const step = { ArrowDown: 7, ArrowUp: -7, ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step) { e.preventDefault(); moveFrom(el, step); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); saveCell(el, ''); return; }
        if (/^[a-z]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); open(e.key); }
      });
      return;
    }
    el.addEventListener('input', () => { el.parentElement.className = tdClass(el.value, el.dataset.d); });
    el.addEventListener('change', () => saveCell(el, el.value));
    el.addEventListener('focus', () => el.select());
    el.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowDown' || e.key === 'Enter' ? 7 : e.key === 'ArrowUp' ? -7 : 0;
      if (step) { e.preventDefault(); moveFrom(el, step); }
    });
  });
  $$('[data-fill]', view).forEach((b) => b.onclick = () => {
    const key = b.dataset.fill;
    const m = modal('Fill the whole week', html`<p class="small muted">Sets every day of this week (${fmtDate(d.days[0])} – ${fmtDate(d.days[6])}) for this row.</p>
      <div class="tabs" style="margin-bottom:10px">${['AL', 'SL', 'OFF', 'M', 'E', 'N', 'ONCALL'].map((x) => html`<button data-v="${x}">${x}</button>`)}</div>
      <label>Or type a value</label><input id="fv" list="rcodes" maxlength="40">`, {
      foot: html`<button class="btn" data-a="clear">Clear row</button><button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Fill week</button>`,
    });
    const go = async (value) => { await PUT(`/roster/${section}/row`, { row_key: key, week: d.week_start, value }); m.close(); route(); };
    $$('[data-v]', m.el).forEach((x) => x.onclick = (e) => busy(e.target, () => go(x.dataset.v)));
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=clear]', m.el).onclick = (e) => busy(e.target, () => go(''));
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, () => go($('#fv', m.el).value));
  });
  // Duty Count: change / add / delete rows (the numbers stay automatic)
  $('.roster-sheet', view).addEventListener('click', (e) => {
    const row = e.target.closest('[data-crow]');
    if (row) return countRowModal(section, d, Number(row.dataset.crow));
    if (e.target.closest('[data-cadd]')) countRowModal(section, d, null);
  });
  if ($('#autoFill', view)) $('#autoFill', view).onclick = async (e) => {
    const rules = rosterRulesText(section, d);
    if (!(await confirmBox('Auto-fill this week',
      (rules.length ? `Fills the empty boxes of this week by these rules: ${rules.join(' ')} ` : '')
      + 'Other staff follow last week as a guide. Leave and anything you have already entered stay as they are. You can change any box afterwards.',
      'Auto-fill'))) return;
    busy(e.target, async () => {
      // Rules that need another break release line (e.g. Attendants: Night, Evening and Morning) get one added
      const missing = missingReleaseRows(d, section);
      if (missing.length) {
        const extras = d.config.extras.map((x) => ({ ...x }));
        for (const { des, n } of missing) {
          const last = extras.map((x) => x.after).lastIndexOf(des);
          const add = Array.from({ length: n }, () => ({ label: last >= 0 ? '' : 'BREAK RELEASE', after: des }));
          extras.splice(last >= 0 ? last + 1 : extras.length, 0, ...add);
        }
        await PUT(`/roster/${section}/config`, { title: d.config.title, note: d.config.note, legend: d.config.legend, extras, signatures: d.config.signatures });
        Object.assign(d, await GET(`/roster/${section}?week=${d.week_start}`));
      }
      const { fills, gaps, notes } = autoFillWeek(d);
      if (!fills.length) { modal('Auto-fill', html`<p>Nothing to fill.</p>${notes.map((n) => html`<p class="small muted">${n}</p>`)}`); return; }
      const r = await PUT(`/roster/${section}/bulk`, { cells: fills, only_empty: true });
      lastAutoFill = { section, week: d.week_start, cells: fills.map((c) => ({ ...c, before: c.replace ? d.cells[c.row_key]?.[c.date] || '' : '' })) };
      await route();
      if (gaps.length || notes.length) {
        modal('Auto-fill done — please check', html`<p>${r.saved} boxes filled.</p>
          ${gaps.length ? html`<p><strong>Please check these</strong> (someone is on leave, or a rule could not be kept):</p><ul>${gaps.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
          ${notes.map((n) => html`<p class="small muted">${n}</p>`)}`);
      } else toast(`${r.saved} boxes filled — check and adjust if needed`, 'ok');
    });
  };
  if ($('#undoFill', view)) $('#undoFill', view).onclick = (e) => busy(e.target, async () => {
    await PUT(`/roster/${section}/bulk`, { cells: lastAutoFill.cells.map((c) => ({ row_key: c.row_key, date: c.date, value: c.before || '' })) });
    lastAutoFill = null; toast('Auto-fill undone', 'ok'); route();
  });
  if ($('#nightBtn', view)) $('#nightBtn', view).onclick = () => nightOrderModal(section, d);
  $('#copyPrev', view).onclick = async (e) => {
    if (!(await confirmBox('Copy last week', `Copy the roster of ${fmtDate(addDays(d.week_start, -7))} – ${fmtDate(addDays(d.week_start, -1))} into this week? Anything already entered this week will be replaced.`, 'Copy'))) return;
    busy(e.target, async () => { const r = await POST(`/roster/${section}/copy`, { week: d.week_start }); toast(`${r.copied} shifts copied`, 'ok'); route(); });
  };
  $('#clearWk', view).onclick = () => {
    const m = modal('Clear this week', html`<p>Remove the entries of <strong>${fmtDate(d.days[0])} – ${fmtDate(d.days[6])}</strong> on the ${ROSTERS[section]} roster, so you can enter them again or use Auto-fill.</p>
      <p class="small muted">On-call and break release rows are cleared too. This cannot be undone.</p>`,
      { foot: html`<button class="btn" data-a="c" style="margin-right:auto">Cancel</button><button class="btn" data-a="keep">Clear shifts, keep leave</button><button class="btn danger" data-a="all">Clear everything</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    const run = (keep) => (e) => busy(e.target, async () => {
      const r = await POST(`/roster/${section}/clear`, { week: d.week_start, keep_leave: keep });
      m.close(); lastAutoFill = null; toast(`${r.removed} box${r.removed === 1 ? '' : 'es'} cleared${keep ? ' — leave kept' : ''}`, 'ok'); route();
    });
    $('[data-a=keep]', m.el).onclick = run(true);
    $('[data-a=all]', m.el).onclick = run(false);
  };
  $('#staffBtn', view).onclick = () => rosterStaffModal(section, d);
  $('#cfgBtn', view).onclick = () => rosterConfigModal(section, d);
};

// Shift codes offered in the pick-list, per roster. Colours are only for the list.
const SHIFT_COLORS = { M: '#a9d18e', E: '#9dc3e6', N: '#b4a7d6', F: '#f4b6c2', OFF: '#f4a582', AL: '#ffe699', SL: '#d5a6bd', ML: '#d5a6bd', FRL: '#ffd966', NPL: '#e6b8b7', ONCALL: '#f8cbad', PH: '#c9c9c9' };
// Every roster uses the Nurses list. Drivers also get ONCALL, and CSO keeps F (Friday 14:00 - 22:00).
const NURSES_LIST = ['M', 'E', 'N', 'M*', 'E*', 'N*', 'OFF', 'OFF©', 'OFF®', 'AL', 'SL', 'SL*', 'FRL', 'NPL'];
const SHIFT_LISTS = {
  hca: [...NURSES_LIST, 'ONCALL'],
  nurses: NURSES_LIST,
  doctors: ['M', 'E', 'F', 'N', 'M*', 'E*', 'N*', 'OFF', 'OFF©', 'OFF®', 'AL', 'SL', 'SL*', 'FRL', 'NPL'],
};
const shiftColor = (code) => SHIFT_COLORS[String(code).toUpperCase().replace(/[^A-Z]/g, '')] || '#e7e6e6';
let closePicker = null;
function openShiftPicker(anchor, section, onPick, typed = '', names = null, thenShifts = null) {
  if (closePicker) closePicker();
  const current = anchor.textContent.trim();
  // ONCALL is only offered for drivers
  const isDriver = /driver/i.test(anchor.dataset.des || '');
  const codes = names || (SHIFT_LISTS[section] || SHIFT_LISTS.hca).filter((c) => c !== 'ONCALL' || isDriver);
  const box = document.createElement('div');
  box.className = 'shift-picker';
  box.setAttribute('role', 'listbox');
  const afterNight = !names && anchor.dataset.afterNight === '1' && AFTER_NIGHT_BLOCKED.size > 0;
  const blocked = (c) => afterNight && AFTER_NIGHT_BLOCKED.has(shiftBase(c));
  box.innerHTML = html`${afterNight ? html`<div class="sp-head">After a Night: no M / E</div>` : ''}<button type="button" class="sp-opt sp-clear" data-v="" title="Clear">–</button>${codes.map((c) => html`<button type="button" class="sp-opt ${c === current ? 'sp-cur' : ''} ${blocked(c) ? 'sp-no' : ''}" data-v="${c}" ${blocked(c) ? raw('disabled title="Not allowed the day after a Night shift"') : ''} style="background:${names ? '#ddebf7' : shiftColor(c)}">${c}</button>`)}<button type="button" class="sp-opt sp-other" data-other>Other…</button>`.s;
  document.body.appendChild(box);
  const r = anchor.getBoundingClientRect();
  box.style.minWidth = Math.max(r.width, 64) + 'px';
  const h = box.offsetHeight;
  const top = window.innerHeight - r.bottom > h + 8 || r.top < h ? r.bottom + 2 : r.top - h - 2;
  box.style.top = Math.max(4, top) + 'px';
  box.style.left = Math.min(window.innerWidth - box.offsetWidth - 4, Math.max(4, r.left)) + 'px';
  let opts = $$('.sp-opt:not([disabled])', box);
  const close = (refocus = true) => {
    box.remove(); document.removeEventListener('mousedown', outside, true); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll);
    closePicker = null; if (refocus) anchor.focus();
  };
  const outside = (e) => { if (!box.contains(e.target) && e.target !== anchor) close(false); };
  const onScroll = (e) => { if (!box.contains(e.target)) close(false); };
  closePicker = () => close(false);
  document.addEventListener('mousedown', outside, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);
  const pick = (v) => { close(); onPick(v); };
  const wire = () => opts.forEach((o) => o.onclick = () => {
    if (o.dataset.other === undefined) {
      const v = o.dataset.v;
      if (!thenShifts || !v || o.dataset.final !== undefined) return pick(v);
      // second step: which shift is this person covering?
      box.innerHTML = html`<div class="sp-head">${v} —</div>${thenShifts.map((sh) => html`<button type="button" class="sp-opt" data-final data-v="${v} - ${sh}" style="background:${shiftColor(sh)}">${v} - ${sh}</button>`)}<button type="button" class="sp-opt" data-final data-v="${v}">${v} only</button>`.s;
      opts = $$('.sp-opt', box); wire(); opts[0].focus();
      return;
    }
    box.innerHTML = html`<input class="sp-input" maxlength="40" value="${current}" placeholder="Type shift"><button type="button" class="sp-opt sp-ok">OK</button>`.s;
    const inp = $('.sp-input', box);
    inp.focus(); inp.select();
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); pick(inp.value); } if (e.key === 'Escape') close(); };
    $('.sp-ok', box).onclick = () => pick(inp.value);
  });
  wire();
  box.addEventListener('keydown', (e) => {
    const i = opts.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown' && i >= 0) { e.preventDefault(); opts[Math.min(opts.length - 1, i + 1)].focus(); }
    else if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); opts[Math.max(0, i - 1)].focus(); }
    else if (e.key === 'Tab') close(false);
    else if (/^[a-z]$/i.test(e.key) && i >= 0) {
      const k = e.key.toUpperCase();
      const list = opts.filter((o) => (o.dataset.v || '').startsWith(k));
      if (list.length) { e.preventDefault(); list[(list.indexOf(document.activeElement) + 1) % list.length].focus(); }
    }
  });
  const first = typed ? opts.find((o) => (o.dataset.v || '').startsWith(typed.toUpperCase())) : null;
  (first || opts.find((o) => o.classList.contains('sp-cur')) || opts[1]).focus();
}

// ---------------------------------------------------------------------------
// Leave balance (from the duty rosters: AL, SL = sick with MC, SL* = sick without MC, FRL)
// ---------------------------------------------------------------------------
const BAL_CODES = ['AL', 'SL', 'SL*', 'FRL', 'NPL'];
const balCode = (v) => { const t = String(v || '').toUpperCase().replace(/\s+/g, ''); return /^SL\*/.test(t) ? 'SL*' : t.replace(/[^A-Z]/g, ''); };
// After a leave code is typed into a roster: say how many days are left, or that this day is no pay.
async function leaveToast(staffId, day, value) {
  const code = balCode(value);
  if (!BAL_CODES.includes(code)) return;
  try {
    const r = await GET(`/leave-balance/${staffId}?date=${day}`);
    const b = r.balance[code];
    const t = r.types.find((x) => x.code === code);
    if (!b) return;
    if (t.unpaid) toast(`${r.name}: No Pay Leave — ${b.used} day${b.used === 1 ? '' : 's'} this leave year`, 'ok');
    else if (b.no_pay) toast(`${r.name}: ${t.name} used up (${b.entitled} days). ${b.no_pay} day${b.no_pay === 1 ? '' : 's'} no pay this leave year.`, 'error');
    else toast(`${r.name}: ${t.name} — ${b.left} of ${b.entitled} days left`, 'ok');
  } catch { /* the roster is saved; the balance message is only extra */ }
}
const balYear = (y) => `${fmtDate(y.start)} – ${fmtDate(y.end)}`;
PAGES.leave = async (view, { query }) => {
  const date = query.get('date') || today();
  const section = query.get('roster') || '';
  const d = await GET(`/leave-balance?date=${date}`);
  const list = d.staff.filter((s) => !section || s.section === section);
  const missing = d.staff.filter((s) => !s.joined_date).length;
  const cell = (b, t) => (t.unpaid ? html`<td class="num bal-cell ${b.used ? 'bal-np' : ''}"><strong>${b.used}</strong><span class="muted small"> day${b.used === 1 ? '' : 's'}</span><div class="small muted">no pay</div></td>` : cell2(b));
  const cell2 = (b) => html`<td class="num bal-cell ${b.no_pay ? 'bal-np' : b.left === 0 ? 'bal-zero' : ''}"><strong>${b.left}</strong><span class="muted small"> / ${b.entitled}</span>
    <div class="small ${b.no_pay ? '' : 'muted'}">${b.used} used${b.no_pay ? html` · <b>${b.no_pay} no pay</b>` : ''}</div>${b.adjusted ? html`<div class="bal-adj" title="Set by hand on ${fmtDate(b.adjusted.as_of)}">adjusted</div>` : ''}</td>`;
  view.innerHTML = html`
    <div class="page-head"><div><h1>Leave balance</h1><div class="muted small">Leave entered in the duty rosters is deducted automatically. Staff not on a duty roster can be added here and their leave recorded by dates. Each leave year starts on the staff member's joining date.</div></div>
      <div class="spacer"></div>
      <div class="btn-row">${d.can_edit ? html`<button class="btn primary" id="addOther">+ Add staff not on a roster</button><button class="btn" id="ent">Leave days per year</button>` : ''}<button class="btn" id="xls">Export Excel</button><button class="btn" data-print>Print</button></div></div>
    ${missing ? html`<div class="rule-warn no-print" style="margin-bottom:14px">${missing} staff ${missing === 1 ? 'has' : 'have'} no joining date yet, so their leave is counted for the calendar year (January – December). ${d.can_edit ? 'Click a name to add the joining date.' : ''}</div>` : ''}
    <div class="panel"><div class="panel-body no-print"><form class="filters" id="f">
      <div><label>Balance on</label><input type="date" name="date" value="${date}"></div>
      <div><label>Roster</label><select name="roster"><option value="">All staff</option>${Object.entries(ROSTERS).map(([k, l]) => html`<option value="${k}" ${k === section ? raw('selected') : ''}>${l}</option>`)}<option value="other" ${section === 'other' ? raw('selected') : ''}>Not on a duty roster</option></select></div>
      <div><button class="btn primary">Show</button></div></form>
      <div class="bal-legend small">${d.types.map((t) => html`<span><b>${t.code}</b> ${t.name}: ${t.unpaid ? 'no allowance, every day is no pay' : `${t.days} days a year`}</span>`)}</div></div>
    <div class="table-wrap"><table class="bal-table"><thead><tr><th>Name</th><th>Joined</th><th>Leave year</th>${d.types.map((t) => html`<th class="num">${t.code}<div class="small muted" style="text-transform:none;letter-spacing:0">${t.name}</div></th>`)}</tr></thead>
      <tbody>${list.length ? list.map((s) => html`<tr class="clickable" data-id="${s.id}"><td><strong>${s.name}</strong><div class="small muted">${s.designation}${s.foreign_worker ? html` · <span class="badge">foreign</span>` : ''}${s.section === 'other' ? html` · <span class="badge info">not on a roster</span>` : ''}</div></td>
        <td class="nowrap">${s.joined_date ? fmtDate(s.joined_date) : html`<span class="badge warn">Not set</span>`}</td>
        <td class="small nowrap">${balYear(s.year)}${s.year.calendar ? html`<div class="muted">calendar year</div>` : s.year.not_started ? html`<div class="muted">starts later</div>` : ''}</td>
        ${d.types.map((t) => cell(s.balance[t.code], t))}</tr>`) : html`<tr><td colspan="${3 + d.types.length}" class="empty">${section === 'other' ? 'No staff added yet. Click “Add staff not on a roster”.' : 'No staff found.'}</td></tr>`}</tbody></table></div></div>`.s;
  const f = $('#f', view);
  f.onsubmit = (e) => { e.preventDefault(); location.hash = `#/leave?${new URLSearchParams([...new FormData(f)].filter(([, v]) => v))}`; };
  f.elements.roster.onchange = () => f.requestSubmit();
  $$('tr[data-id]', view).forEach((tr) => tr.onclick = () => leaveDetail(+tr.dataset.id, date, d.can_edit));
  if ($('#addOther', view)) $('#addOther', view).onclick = () => otherStaffForm(null);
  $('#xls', view).onclick = () => downloadExcel(`ihc-leave-balance-${date}.xlsx`,
    ['Name', 'Designation', 'Roster', 'Joined', 'Leave year from', 'Leave year to', ...d.types.flatMap((t) => [`${t.code} entitled`, `${t.code} used`, `${t.code} left`, `${t.code} no pay`])],
    list.map((s) => [s.name, s.designation, s.roster, s.joined_date ? fmtDate(s.joined_date) : 'Not set', fmtDate(s.year.start), fmtDate(s.year.end),
      ...d.types.flatMap((t) => { const b = s.balance[t.code]; return t.unpaid ? ['', b.used, '', b.no_pay] : [b.entitled, b.used, b.left, b.no_pay]; })]),
    { title: 'Leave balance', period: `Balance on ${fmtDate(date)}` });
  if ($('#ent', view)) $('#ent', view).onclick = () => {
    const m = modal('Leave days per year', html`<p class="small muted">Days each staff member gets in every leave year. Changing these updates all balances.</p>
      <form class="form-grid">${d.types.filter((t) => !t.unpaid).map((t) => html`<div><label>${t.code} — ${t.name}</label><input type="number" min="0" max="366" step="1" name="${t.code}" value="${t.days}" required></div>`)}</form>`,
      { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const form = $('form', m.el);
      if (!form.reportValidity()) return;
      await PUT('/leave-entitlements', Object.fromEntries(d.types.filter((t) => !t.unpaid).map((t) => [t.code, +form.elements[t.code].value])));
      m.close(); toast('Saved', 'ok'); route();
    });
  };
};
async function leaveDetail(id, date, canEdit) {
  const r = await GET(`/leave-balance/${id}?date=${date}`);
  const adj = r.types.map((t) => r.balance[t.code].adjusted).filter(Boolean);
  const asOf = adj[0]?.as_of || (today() < r.year.start ? r.year.start : today() > r.year.end ? r.year.end : today());
  const m = modal(`${r.name} — leave`, html`
    <div class="bal-head"><div><div class="small muted">${r.designation} · ${r.roster}</div>
      <div>Leave year: <strong>${balYear(r.year)}</strong>${r.year.calendar ? html` <span class="badge warn">calendar year — joining date not set</span>` : ''}</div></div>
      ${canEdit ? html`<form class="bal-join" id="jf"><label>Joined on</label><input type="date" name="joined_date" value="${r.joined_date || ''}"><button class="btn small primary">Save</button></form>` : html`<div>Joined: ${r.joined_date ? fmtDate(r.joined_date) : '—'}</div>`}</div>
    <div class="leave-types" style="margin:12px 0">${r.types.map((t) => { const b = r.balance[t.code]; if (t.unpaid) return html`<div class="leave-type has ${b.used ? 'np' : ''}"><div class="lt-code">${t.code}</div><div class="lt-name">${t.name}</div>
      <div class="lt-n">${b.used} <span class="small muted">day${b.used === 1 ? '' : 's'}</span></div><div class="small">no pay this leave year</div></div>`; return html`<div class="leave-type has ${b.no_pay ? 'np' : ''}"><div class="lt-code">${t.code}</div><div class="lt-name">${t.name}</div>
      <div class="lt-n">${b.left} <span class="small muted">of ${b.entitled} left</span></div><div class="small">${b.used} used${b.no_pay ? html` · <b>${b.no_pay} no pay</b>` : ''}</div>
      ${b.adjusted ? html`<div class="small muted">Set by hand: ${b.entitled - b.adjusted.used} left on ${fmtDate(b.adjusted.as_of)}</div>` : ''}</div>`; })}</div>
    ${canEdit ? html`<div class="bal-record"><h3 class="bal-h3" style="margin-top:0">Record leave${r.other ? '' : html` <span class="small muted" style="font-weight:400">— e.g. leave longer than one roster week</span>`}</h3>
      <form id="lf" class="form-grid">
        <div><label>Type of leave *</label><select name="code" required>${r.types.map((t) => html`<option value="${t.code}">${t.code} — ${t.name}</option>`)}</select></div>
        <div><label>From *</label><input type="date" name="from" required value="${today()}"></div>
        <div><label>To</label><input type="date" name="to" value="${today()}"></div>
        <div style="align-self:end"><button class="btn primary">Record leave</button></div>
      </form><div class="field-hint">${r.other ? 'Every day from the first to the last day is counted, the same as leave on a duty roster.'
        : `Every day from the first to the last day is counted, and the leave is put on the ${r.roster} roster for those days, in every week it covers — replacing any shift already entered there.`}</div></div>` : ''}
    ${canEdit ? html`<details class="bal-adjbox" ${adj.length || r.other ? '' : raw('open')}><summary><strong>Adjust balance by hand</strong> <span class="small muted">— for leave taken before it was entered in the rosters</span></summary>
      <form id="af"><p class="small muted">Enter how many days were <b>left</b> on the date below. Leave entered in the rosters <b>after</b> that date is then deducted from these numbers; roster leave on or before it is not counted again. Leave a box empty to count only from the rosters.</p>
        <div class="form-grid">
          <div><label>Balance correct up to</label><input type="date" name="as_of" value="${asOf}" min="${r.year.start}" max="${r.year.end}" required></div>
          <div><label>Note</label><input name="note" maxlength="300" value="${adj[0]?.note || ''}" placeholder="e.g. from the leave register"></div>
          ${r.types.filter((t) => !t.unpaid).map((t) => { const a = r.balance[t.code].adjusted; return html`<div><label>${t.code} days left <span class="muted small">(of ${t.days})</span></label><input type="number" step="0.5" min="-366" max="366" name="${t.code}" value="${a ? t.days - a.used : ''}" placeholder="from rosters"></div>`; })}
        </div>
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center"><button class="btn primary">Save adjustment</button>${adj.length ? html`<span class="small muted">Last set by ${adj[0].updated_by || '—'} on ${adj[0].updated_at}</span>` : ''}</div></form></details>` : ''}
    ${r.days.length ? html`<h3 class="bal-h3">${r.other ? (adj.length ? 'Leave recorded after the adjustment' : 'Leave recorded') : adj.length ? 'Leave from the rosters after the adjustment' : 'Leave from the rosters'}</h3><div class="table-wrap"><table><thead><tr><th>Date</th><th>Leave</th><th class="num">Day no.</th><th></th>${canEdit ? html`<th></th>` : ''}</tr></thead><tbody>
      ${r.days.map((x) => html`<tr class="${x.no_pay ? 'bal-nprow' : ''}"><td>${fmtDate(x.date)} <span class="muted small">${new Date(x.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span></td>
        <td><strong>${x.code}</strong> <span class="muted small">${r.types.find((t) => t.code === x.code).name}</span></td><td class="num">${x.count}</td><td>${x.no_pay ? html`<span class="badge bad">No pay</span>` : ''}</td>${canEdit ? html`<td><button class="btn small" data-deldate="${x.date}" aria-label="Remove leave on ${fmtDate(x.date)}">Remove</button></td>` : ''}</tr>`)}
      </tbody></table></div>` : html`<div class="empty">No leave ${r.other ? 'recorded' : 'in the rosters'} ${adj.length ? 'after the adjustment' : 'in this leave year'}.</div>`}`,
  { wide: true, foot: canEdit && r.other ? html`<button class="btn" data-a="edit" style="margin-right:auto">Edit name / designation</button><button class="btn primary" data-a="close">Close</button>` : '' });
  if (canEdit) {
    if (r.other) {
      $('[data-a=close]', m.el).onclick = m.close;
      $('[data-a=edit]', m.el).onclick = () => { m.close(); otherStaffForm(r); };
    }
    $('#lf', m.el).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
      if (!f.reportValidity()) return;
      const res = await POST(`/leave-staff/${id}/leave`, { code: f.code.value, from: f.from.value, to: f.to.value || f.from.value });
      toast(`${res.days} day${res.days === 1 ? '' : 's'} of ${f.code.value} recorded`, 'ok'); m.close(); await route(); leaveDetail(id, date, canEdit);
    }); };
    $('#lf', m.el).from.onchange = (e) => { const to = $('#lf', m.el).to; if (!to.value || to.value < e.target.value) to.value = e.target.value; };
    $$('[data-deldate]', m.el).forEach((b) => b.onclick = () => busy(b, async () => {
      await api('DELETE', `/leave-staff/${id}/leave?date=${b.dataset.deldate}`);
      toast('Leave day removed', 'ok'); m.close(); await route(); leaveDetail(id, date, canEdit);
    }));
  }
  if ($('#jf', m.el)) $('#jf', m.el).onsubmit = (e) => { e.preventDefault(); busy(e.target.querySelector('button'), async () => {
    await PUT(`/roster-staff/${id}/joined`, { joined_date: e.target.joined_date.value });
    toast('Joining date saved', 'ok'); m.close(); route();
  }); };
  if ($('#af', m.el)) $('#af', m.el).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
    if (!f.reportValidity()) return;
    await PUT(`/leave-balance/${id}/adjust`, { date, as_of: f.as_of.value, note: f.note.value, left: Object.fromEntries(r.types.filter((t) => !t.unpaid).map((t) => [t.code, f.elements[t.code].value])) });
    toast('Leave balance adjusted', 'ok'); m.close(); route();
  }); };
}

// Add or change a staff member who is not on a duty roster (kept only for the leave balance)
function otherStaffForm(s) {
  const isNew = !s;
  const m = modal(isNew ? 'Add staff not on a duty roster' : `Edit ${s.name}`, html`<form class="form-grid">
    <div><label>Name *</label><input name="name" required maxlength="120" value="${s?.name || ''}"></div>
    <div><label>Designation *</label><input name="designation" required maxlength="120" value="${s?.designation || ''}" placeholder="e.g. Pharmacist, Administration Officer"></div>
    ${isNew ? html`<div><label>Joined on</label><input type="date" name="joined_date"><div class="field-hint">Their leave year starts on this date each year.</div></div>` : ''}
    <div style="align-self:end"><label class="check"><input type="checkbox" name="foreign_worker" ${s?.foreign_worker ? raw('checked') : ''}> Foreign worker</label></div>
  </form>${isNew ? html`<p class="small muted">After adding, click their name in the list to record leave or set the balance by hand.</p>` : ''}`,
  { foot: html`${isNew ? '' : html`<button class="btn danger" data-a="rm" style="margin-right:auto">Remove from leave balance</button>`}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">${isNew ? 'Add' : 'Save'}</button>` });
  const f = $('form', m.el);
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    if (!f.reportValidity()) return;
    if (isNew) await POST('/leave-staff', formData(f)); else await PUT(`/leave-staff/${s.id}`, { ...formData(f), active: true });
    m.close(); toast(isNew ? `${f.name.value} added` : 'Saved', 'ok'); route();
  });
  if (!isNew) $('[data-a=rm]', m.el).onclick = async () => {
    if (!(await confirmBox('Remove from leave balance', `Remove ${s.name} from the leave balance list? Their recorded leave is kept in case you add them back.`, 'Remove'))) return;
    try { await PUT(`/leave-staff/${s.id}`, { name: s.name, designation: s.designation, active: false }); m.close(); toast(`${s.name} removed`, 'ok'); route(); }
    catch (err) { toast(err.message, 'error'); }
  };
}

function rosterStaffModal(section, d) {
  const des = [...new Set(d.staff.map((s) => s.designation))];
  const row = (s) => html`<tr data-id="${s.id || ''}">
    <td><input name="designation" list="rdes" value="${s.designation || ''}" required></td>
    <td><input name="name" value="${s.name || ''}" required></td>
    <td><input name="sort_order" type="number" value="${s.sort_order ?? ''}" style="width:70px" placeholder="auto"></td>
    <td><label class="check"><input type="checkbox" name="foreign_worker" ${s.foreign_worker ? raw('checked') : ''}> Foreign</label></td>
    <td>${s.id ? html`<label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> On roster</label>` : ''}</td>
    <td><button class="btn small ${s.id ? '' : 'primary'}" data-save>${s.id ? 'Save' : 'Add'}</button></td></tr>`;
  const m = modal(`Staff list — ${ROSTERS[section]}`, html`
    <p class="small muted">People are grouped by designation, in the order shown (lower numbers first). Untick “On roster” when someone leaves — past rosters keep their name. Tick “Foreign” for foreign workers (1 day off a week in Auto-fill); unticked = local.</p>
    <datalist id="rdes">${des.map((x) => html`<option value="${x}">`)}${['Health Care Attendants', 'Drivers', 'Clinical Nurse', 'Registered Nurses', 'Enrolled Nurse', 'Medical Officer', 'General Practitioner'].filter((x) => !des.includes(x)).map((x) => html`<option value="${x}">`)}</datalist>
    <div class="table-wrap"><table class="staff-edit"><thead><tr><th>Designation</th><th>Name</th><th>Order</th><th>Worker</th><th></th><th></th></tr></thead>
    <tbody>${d.staff.map(row)}${row({ designation: des[des.length - 1] || '' })}</tbody></table></div>`, { wide: true, foot: html`<button class="btn primary" data-a="done">Done</button>` });
  let changed = false;
  $$('[data-save]', m.el).forEach((b) => b.onclick = (e) => busy(e.target, async () => {
    const tr = b.closest('tr');
    const o = {};
    $$('input', tr).forEach((i) => { o[i.name] = i.type === 'checkbox' ? i.checked : i.value; });
    if (!o.name.trim() || !o.designation.trim()) throw new Error('Enter designation and name');
    if (tr.dataset.id) { await PUT('/roster-staff/' + tr.dataset.id, o); toast('Saved', 'ok'); }
    else { await POST(`/roster/${section}/staff`, o); toast(`${o.name} added`, 'ok'); m.close(); route(); return; }
    changed = true;
  }));
  const done = () => { m.close(); if (changed) route(); };
  $('[data-a=done]', m.el).onclick = done;
  $('.x', m.el).onclick = done;
}

// Night duty sequence for the attendants: move people up / down; saved with the roster settings
function nightOrderModal(section, d) {
  const rule = (ROSTER_RULES[section] || []).find((r) => r.nights === 'pairs');
  const ps = d.staff.filter((s) => s.active && rule.match.test(s.designation));
  const short = new Map(namesOf(ps).map((n, i) => [ps[i].id, n]));
  const isDefault = !d.config.night_order || d.config.night_order === DEFAULT_NIGHT_ORDER;
  let order = nightOrderOf(d, ps);
  const listHtml = () => html`${order.map((p, i) => html`<li data-id="${p.id}"><span class="no-num">${i + 1}</span><span class="no-name">${p.name}</span>
      <button type="button" class="btn small" data-up ${i === 0 ? raw('disabled') : ''} aria-label="Move ${p.name} up">↑</button>
      <button type="button" class="btn small" data-down ${i === order.length - 1 ? raw('disabled') : ''} aria-label="Move ${p.name} down">↓</button></li>`)}`.s;
  const m = modal('Night duty order — attendants', html`<p class="small muted">Auto-fill gives each person 2 nights in a row, in this order, with a day off before. It carries on from where last week stopped.</p>
    <ol class="night-order" id="noList"></ol>
    <p class="small muted" id="noState">${isDefault ? 'Using the default order.' : 'Using a changed order.'} Default: ${DEFAULT_NIGHT_ORDER}.</p>`,
    { foot: html`<button class="btn" data-a="def" style="margin-right:auto">Reset to default</button><button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save order</button>` });
  const draw = () => {
    $('#noList', m.el).innerHTML = listHtml();
    $$('#noList li', m.el).forEach((li, i) => {
      const up = $('[data-up]', li), down = $('[data-down]', li);
      up.onclick = () => { [order[i - 1], order[i]] = [order[i], order[i - 1]]; draw(); };
      down.onclick = () => { [order[i + 1], order[i]] = [order[i], order[i + 1]]; draw(); };
    });
  };
  draw();
  const save = (value) => PUT(`/roster/${section}/config`, { title: d.config.title, note: d.config.note, legend: d.config.legend, extras: d.config.extras, signatures: d.config.signatures, night_order: value });
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=def]', m.el).onclick = (e) => busy(e.target, async () => { await save(''); m.close(); toast('Night order reset to the default', 'ok'); route(); });
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const value = order.map((p) => short.get(p.id)).join(', ');
    await save(value === DEFAULT_NIGHT_ORDER ? '' : value);
    m.close(); toast('Night order saved', 'ok'); route();
  });
}

// A photo or scan of a signature -> small JPEG data URL (white background, ink darkened, trimmed)
function signatureJpeg(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error('Choose a picture file (photo or scan of the signature)')); return; }
    const img = new Image();
    img.onload = () => {
      const max = 900, k = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.round(img.width * k), h = Math.round(img.height * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      // paper -> white, ink kept; find the ink to trim the edges
      const px = x.getImageData(0, 0, w, h), a = px.data;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let p = 0, n = 0; p < a.length; p += 4, n++) {
        const lum = 0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2];
        if (lum > 175) { a[p] = a[p + 1] = a[p + 2] = 255; continue; }
        const cx = n % w, cy = (n / w) | 0;
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
      }
      x.putImageData(px, 0, 0);
      if (x1 < 0) { reject(new Error('No signature found in that picture — try a clearer photo on white paper')); return; }
      const pad = 8; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
      const tw = x1 - x0 + 1, th = y1 - y0 + 1, s = Math.min(1, 360 / tw, 140 / th);
      const o = document.createElement('canvas'); o.width = Math.max(1, Math.round(tw * s)); o.height = Math.max(1, Math.round(th * s));
      const ox = o.getContext('2d'); ox.fillStyle = '#fff'; ox.fillRect(0, 0, o.width, o.height);
      ox.drawImage(c, x0, y0, tw, th, 0, 0, o.width, o.height);
      resolve(o.toDataURL('image/jpeg', 0.9));
    };
    img.onerror = () => reject(new Error('Could not open that picture'));
    const fr = new FileReader();
    fr.onload = () => { img.src = fr.result; };
    fr.onerror = () => reject(new Error('Could not read that picture'));
    fr.readAsDataURL(file);
  });
}

function rosterConfigModal(section, d) {
  const c = d.config;
  const groups = [...new Set(d.staff.map((s) => s.designation))];
  const legendText = c.legend.map((b) => [`# ${b.title}`, ...b.lines].join('\n')).join('\n\n');
  const extraRow = (x) => html`<tr data-key="${x.key || ''}"><td><input name="label" value="${x.label || ''}" placeholder="(same as row above)"></td>
    <td><select name="after"><option value="">At the bottom</option>${groups.map((g) => html`<option value="${g}" ${x.after === g ? raw('selected') : ''}>After ${g}</option>`)}</select></td>
    <td><button class="btn small" data-del>Remove</button></td></tr>`;
  const m = modal(`Roster settings — ${ROSTERS[section]}`, html`<form class="form-grid">
    <div style="grid-column:1/-1"><label>Roster title</label><input name="rtitle" value="${c.title}" maxlength="120"></div>
    ${ROSTER_RULES_ENABLED && rosterRulesText(section, d).length ? html`<div style="grid-column:1/-1"><label>Auto-fill rules</label><ul class="small rules-list">${rosterRulesText(section, d).map((t) => html`<li>${t}</li>`)}</ul></div>` : ''}

    <div style="grid-column:1/-1"><label>Extra rows (break release, on-call…)</label>
      <div class="table-wrap"><table class="staff-edit" id="xrows"><tbody>${c.extras.map(extraRow)}</tbody></table></div>
      <button class="btn small" id="addX" type="button" style="margin-top:6px">+ Add row</button>
      <div class="field-hint">Leave the name empty to join the row above (like the two Break Release lines).</div></div>
    <div style="grid-column:1/-1"><label>Shift times (shown in the Duty Count rows)</label><textarea name="rlegend" rows="8">${legendText}</textarea>
      <div class="field-hint">One line per shift, like “M - 08:00 - 16:00” or “M* - 08:00 - 20:00”. Lines starting with # are headings and are ignored.</div></div>
    <div style="grid-column:1/-1"><label>Note under the roster (optional)</label><input name="rnote" value="${c.note || ''}" maxlength="500" placeholder="e.g. * = extended duty, © = compensatory off"></div>
    ${c.signatures.map((g, i) => html`<div style="grid-column:1/-1" class="sig-edit"><label>Signature ${i + 1}</label>
      <div class="sig-fields"><input data-sig="${i}" name="label" value="${g.label}" placeholder="Prepared By"><input data-sig="${i}" name="name" value="${g.name}" placeholder="Name"><input data-sig="${i}" name="title" value="${g.title}" placeholder="Job title"></div>
      <div class="sig-upload"><input type="hidden" data-sig="${i}" name="image" value="${g.image || ''}">
        <img class="sig-prev ${g.image ? '' : 'hidden'}" data-prev="${i}" src="${g.image || ''}" alt="Signature ${i + 1}">
        <label class="btn small">${g.image ? 'Change signature' : '✍ Upload signature'}<input type="file" accept="image/*" data-sigfile="${i}" class="visually-hidden"></label>
        <button type="button" class="btn small ${g.image ? '' : 'hidden'}" data-sigdel="${i}">Remove</button>
        <span class="small muted">Shown above the line in the PDF and Excel downloads.</span></div></div>`)}
  </form>`, { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save settings</button>` });
  const wire = () => $$('[data-del]', m.el).forEach((b) => b.onclick = () => b.closest('tr').remove());
  wire();
  // Signature pictures: shrunk in the browser to a small JPEG on white
  $$('[data-sigfile]', m.el).forEach((inp) => inp.onchange = async () => {
    const i = inp.dataset.sigfile, file = inp.files[0];
    if (!file) return;
    try {
      const url = await signatureJpeg(file);
      $(`[data-sig="${i}"][name=image]`, m.el).value = url;
      const prev = $(`[data-prev="${i}"]`, m.el); prev.src = url; prev.classList.remove('hidden');
      $(`[data-sigdel="${i}"]`, m.el).classList.remove('hidden');
    } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-sigdel]', m.el).forEach((b) => b.onclick = () => {
    const i = b.dataset.sigdel;
    $(`[data-sig="${i}"][name=image]`, m.el).value = '';
    $(`[data-prev="${i}"]`, m.el).classList.add('hidden'); b.classList.add('hidden');
  });
  $('form', m.el).addEventListener('submit', (e) => e.preventDefault());
  $('#addX', m.el).onclick = () => { $('#xrows tbody', m.el).insertAdjacentHTML('beforeend', extraRow({ label: '', after: '' }).s); wire(); };
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('form', m.el);
    const legend = [];
    for (const line of f.elements.rlegend.value.split('\n').map((l) => l.trim()).filter(Boolean)) {
      if (line.startsWith('#')) legend.push({ title: line.replace(/^#+\s*/, ''), lines: [] });
      else { if (!legend.length) legend.push({ title: '', lines: [] }); legend[legend.length - 1].lines.push(line); }
    }
    const extras = $$('#xrows tbody tr', m.el).map((tr) => ({ key: tr.dataset.key || undefined, label: $('[name=label]', tr).value, after: $('[name=after]', tr).value }));
    const signatures = [0, 1, 2].map((i) => Object.fromEntries($$(`[data-sig="${i}"]`, m.el).map((x) => [x.name, x.value])));
    await PUT(`/roster/${section}/config`, { title: f.elements.rtitle.value, note: f.elements.rnote.value, legend, extras, signatures });
    m.close(); toast('Roster settings saved', 'ok'); route();
  });
}

PAGES.account = async (view) => {
  view.innerHTML = html`<div class="page-head"><h1>My account</h1></div>
    <div class="grid grid-2"><div class="panel"><div class="panel-head"><h2>Profile</h2></div><div class="panel-body"><dl class="detail-list">
      <dt>Name</dt><dd>${S.user.full_name}</dd><dt>Designation</dt><dd>${S.user.designation || '—'}</dd><dt>Username</dt><dd>${S.user.username}</dd><dt>Access</dt><dd>${S.user.is_admin ? 'Administrator (full access)' : accessSummary(S.user, ROSTERS)}</dd></dl></div></div>
    <div class="panel"><div class="panel-head"><h2>Change password</h2></div><div class="panel-body">
      <form id="pf" class="form-grid">
        <div class="full"><label>Current password</label><input name="current_password" type="password" required autocomplete="current-password"></div>
        <div><label>New password</label><input name="new_password" type="password" minlength="8" required autocomplete="new-password"></div>
        <div><label>Confirm</label><input name="new_password2" type="password" minlength="8" required autocomplete="new-password"></div>
        <div class="full"><button class="btn primary">Change password</button></div></form></div></div></div>`.s;
  $('#pf').onsubmit = (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      const d = formData(e.target);
      if (d.new_password !== d.new_password2) throw new Error('Passwords do not match');
      await POST('/me/password', d);
      e.target.reset();
      toast('Password changed', 'ok');
    });
  };
};

render();
