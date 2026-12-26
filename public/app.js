// Inguraidhoo Health Center – Inventory Management (front end)
// Plain JavaScript, no build step. Talks to /api/* (Netlify Function).
import { downloadXLSX } from './xlsx.js';
import { downloadRosterXlsx, downloadRosterPdf } from './roster-export.js';
import { svgIcon } from './icons.js';

// ---------------------------------------------------------------------------
// Theme (light / dark / follow the device) — kept in this browser only
// ---------------------------------------------------------------------------
const THEME_KEY = 'ihc_theme';
const getTheme = () => { try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; } };
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function applyTheme(t = getTheme()) {
  const dark = t === 'dark' || (t === 'auto' && darkQuery?.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0B1220' : '#064E48');
}
function setTheme(t) { try { localStorage.setItem(THEME_KEY, t); } catch {} applyTheme(t); }
applyTheme();
darkQuery?.addEventListener?.('change', () => applyTheme());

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

// Lucide icons (see icons.js). Old short names still work.
const ICON_ALIAS = { staff: 'users', duty: 'calendar-check', box: 'package', tool: 'wrench', roster: 'calendar-days', leave: 'plane', alert: 'triangle-alert', ok: 'circle-check' };
const icon = (k, cls = '') => raw(svgIcon(ICON_ALIAS[k] || k, cls));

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
// Pages in the menu whose access is not listed in PERM_GROUPS yet: shown on the access screen anyway (safety net for new modules)
function uncoveredPages() {
  const listed = new Set(PERM_GROUPS.flatMap((g) => [...(g.perms || []).map(([k]) => k), ...(g.rows || []).flatMap(([k]) => [k + '_view', k + '_edit'])]));
  const extra = NAV.flatMap((g) => g.items).filter(([, , , perm]) => perm && !perm.startsWith('roster:') && !listed.has(perm));
  return extra.length ? [{ name: 'Other pages', perms: extra.map(([, , label, perm]) => [perm, label]) }] : [];
}
const PERM_GROUPS = [
  { name: 'Inventory', perms: [['stock_view', 'View stock, transactions & suppliers'], ['stock_issue', 'Issue & return stock'], ['stock_manage', 'Add & edit items, receive stock, stock counts, disposal, suppliers']] },
  { name: 'Equipment', perms: [['equipment_view', 'View equipment register'], ['equipment_log', 'Log service / repair'], ['equipment_manage', 'Register & edit equipment']] },
  { name: 'Duty roster', roster: true },
  { name: 'Leave balance', perms: [['leave_view', 'View leave balances'], ['leave_edit', 'Adjust balances, joining dates & leave days per year']] },
  { name: 'Reports & settings', perms: [['reports', 'Reports'], ['settings', 'Settings, departments / units & item categories']] },
  { name: 'Leave plan', perms: [['leaveplan_view', 'View leave plan'], ['leaveplan_edit', 'Plan leave (add, change, delete)'], ['leaveplan_approve', 'Approve / reject plans']] },
  { name: 'Staff', perms: [['staff_view', 'View staff list'], ['staff_edit', 'Add & edit staff (permanent / contract / temporary, local / foreign, roster)']] },
  { name: 'Work anniversaries', perms: [['anniv_view', 'View anniversaries & make cards'], ['anniv_edit', 'Upload & change staff photos']] },
  { name: 'Finance', wide: true, perms: [['pv', 'Payment vouchers (fill in, download, save, GL codes)'], ['fin_report', 'Finance report (all funds)']],
    rows: [['petty', 'Petty cash'], ['budget', 'Budget'], ['stafffund', 'Staff fund']] },
];
const PERM_SHORT = { stock_view: 'Stock', stock_issue: 'Issue', stock_manage: 'Manage stock', equipment_view: 'Equipment', equipment_log: 'Log equipment', equipment_manage: 'Manage equipment',
  leave_view: 'Leave', leave_edit: 'Edit leave', reports: 'Reports', settings: 'Settings', pv: 'Vouchers',
  anniv_view: 'Anniversaries', anniv_edit: 'Staff photos', staff_view: 'Staff', staff_edit: 'Edit staff', leaveplan_view: 'Leave plan', leaveplan_edit: 'Plan leave', leaveplan_approve: 'Approve plans', petty_view: 'Petty cash', petty_edit: 'Edit petty cash', budget_view: 'Budget', budget_edit: 'Edit budget',
  stafffund_view: 'Staff fund', stafffund_edit: 'Edit staff fund', fin_report: 'Finance report' };

async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(S.token ? { authorization: 'Bearer ' + S.token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (method === 'GET') setOffline(res.headers.get('x-ihc-saved-at'));
  if (data.offline) { setOffline(S.offlineAt || 'none'); throw new Error(path === '/login' || path === '/setup' ? 'No internet connection. Signing in needs a connection.' : data.error); }
  if (res.status === 401 && path !== '/login' && path !== '/me/password') {
    setToken(null); S.user = null; clearOfflineData(); render();
    throw new Error(data.error || 'Please sign in');
  }
  if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.status = res.status; throw err; }
  return data;
}
const GET = (p) => api('GET', p);

// ---------------------------------------------------------------------------
// Read offline: the service worker (sw.js) keeps the last copy of each screen on this device.
// ---------------------------------------------------------------------------
const OFFLINE_DATA = 'ihc-data-v1';
function setOffline(savedAt) {
  S.offlineAt = savedAt || (navigator.onLine === false ? 'none' : null);
  const bar = document.getElementById('offlineBar');
  if (!bar) return;
  const at = S.offlineAt && S.offlineAt !== 'none' ? new Date(S.offlineAt) : null;
  bar.classList.toggle('hidden', !S.offlineAt);
  if (S.offlineAt) bar.innerHTML = html`${icon('wifi-off')}<span><strong>Offline</strong> — ${at ? `showing data saved ${fmtDateTime(at)}` : 'showing saved data'}. Changes can't be saved until you are back online.</span>`.s;
}
window.addEventListener('offline', () => setOffline(S.offlineAt || 'none'));
window.addEventListener('online', () => { setOffline(null); if (S.user) route(); });
async function clearOfflineData() {
  try { navigator.serviceWorker?.controller?.postMessage('clear-data'); } catch {}
  try { if (window.caches) await caches.delete(OFFLINE_DATA); } catch {}
  try { localStorage.removeItem('ihc_offline_at'); } catch {}
}
// After signing in (online), save the main screens for offline use — at most every 6 hours.
async function prepareOffline(force = false) {
  if (!('serviceWorker' in navigator) || navigator.onLine === false || !S.user) return 0;
  let last = 0; try { last = +localStorage.getItem('ihc_offline_at') || 0; } catch {}
  if (!force && Date.now() - last < 6 * 3600e3) return 0;
  await navigator.serviceWorker.ready;
  const t = today(), paths = ['/me', '/meta', '/dashboard'];
  if (canAnyRoster()) paths.push('/roster-leave', ...Object.keys(ROSTERS).filter(canRoster).map((k) => `/roster/${k}?week=`));
  if (can('stock_view')) paths.push('/items?', `/movements?from=${addDays(t, -30)}&to=${t}`);
  if (can('equipment_view')) paths.push('/assets?');
  if (can('leave_view')) paths.push(`/leave-balance?date=${t}`);
  if (can('reports')) paths.push('/reports/stock');
  let n = 0;
  for (const p of paths) {
    try { const r = await fetch('/api' + p, { headers: { authorization: 'Bearer ' + S.token } }); if (r.ok) n++; } catch {}
  }
  try { localStorage.setItem('ihc_offline_at', String(Date.now())); } catch {}
  return n;
}
const POST = (p, b) => api('POST', p, b ?? {});
const PUT = (p, b) => api('PUT', p, b ?? {});

function setToken(t) {
  S.token = t;
  try { t ? localStorage.setItem('ihc_token', t) : localStorage.removeItem('ihc_token'); } catch {}
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = svgIcon(type === 'error' ? 'circle-alert' : type === 'ok' ? 'circle-check' : 'info');
  const t = document.createElement('span'); t.textContent = msg; el.appendChild(t);
  $('#toast').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, type === 'error' ? 6000 : 3500);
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
  if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
  try { return await fn(); }
  catch (e) { toast(e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); } }
}

// Exports a styled Excel (.xlsx) file. opts: { title, period, totals: [header names], tint(row) -> 'bad'|'warn'|null }
function downloadExcel(filename, headers, rows, opts = {}) {
  downloadXLSX(filename, headers, rows, {
    title: `${S.settings.center_name || 'Inguraidhoo Health Center'} — ${opts.title || 'Export'}`,
    subtitle: [S.settings.center_address, opts.period, `Exported ${fmtDateTime(new Date())} by ${S.user.full_name}`].filter(Boolean).join('  ·  '),
    sheet: opts.title || 'Export',
    totals: opts.totals,
    text: opts.text,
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
      <div class="modal-head"><h2>${title}</h2><button class="x" aria-label="Close">${icon('x')}</button></div>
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
  const danger = /delete|remove|clear|disable|dispose/i.test(okLabel + ' ' + title);
  return new Promise((resolve) => {
    const m = modal(title, html`<div class="confirm-ico ${danger ? 'bad' : ''}">${icon(danger ? 'trash-2' : 'triangle-alert')}</div><p style="margin:0">${message}</p>`, {
      foot: html`<button class="btn" data-a="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-a="yes">${okLabel}</button>`,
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
// Sign-in screens: brand panel on the left (hidden on phones), form card on the right
function wrapAuth() {
  const w = $('.auth-wrap'), card = w && $('.auth-card', w);
  if (!card || $('.auth-main', w)) return;
  const main = document.createElement('div'); main.className = 'auth-main'; main.appendChild(card);
  w.innerHTML = html`<div class="auth-side"><div class="brand-mark"><img src="/img/ihc-logo.png" alt=""></div>
    <div><h2>Health centre management, in one place</h2><p>Stock, equipment, duty rosters and leave for ${S.settings?.center_name || 'Inguraidhoo Health Center'}.</p>
    <div class="auth-feats"><div>${icon('package')} Inventory with batch &amp; expiry tracking</div><div>${icon('stethoscope')} Equipment register &amp; service history</div><div>${icon('calendar-days')} Weekly duty rosters &amp; leave balances</div></div></div>
    <div class="small" style="color:#8CC7BF;display:flex;gap:8px;align-items:center">${icon('shield-check')} Secure sign-in for health centre staff</div></div>`.s;
  w.appendChild(main);
}
async function renderAuth() {
  const root = $('#root');
  let setup = { needed: false };
  try { setup = await GET('/setup'); } catch (e) {
    root.innerHTML = html`<div class="auth-wrap"><div class="auth-card"><div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
      <h1>Cannot reach the server</h1><p class="muted">${e.message}</p><button class="btn primary" data-reload>Try again</button></div></div>`.s; wrapAuth();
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
      </form></div></div>`.s; wrapAuth();
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const err = $('#err');
      if (d.password !== d.password2) { err.textContent = 'Passwords do not match'; err.classList.remove('hidden'); return; }
      try {
        const r = await POST('/setup', d);
        await clearOfflineData();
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
    </form></div></div>`.s; wrapAuth();
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', e.target);
    btn.disabled = true;
    try {
      const r = await POST('/login', formData(e.target));
      await clearOfflineData();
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
    </form></div></div>`.s; wrapAuth();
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
  setToken(null); S.user = null; S.meta = null; itemCache = null; dashCache = null;
  await clearOfflineData();
  location.hash = '';
  render();
}

// ---------------------------------------------------------------------------
// Shell & router
// ---------------------------------------------------------------------------
const NAV = [
  { group: 'Overview', items: [
    ['dashboard', 'layout-dashboard', 'Dashboard', null],
    ['alerts', 'bell', 'Alerts', null],
  ] },
  { group: 'Inventory Management', items: [
    ['items', 'package', 'Stock items', 'stock_view'],
    ['receive', 'arrow-down-to-line', 'Receive stock', 'stock_manage'],
    ['issue', 'arrow-up-from-line', 'Issue stock', 'stock_issue'],
    ['movements', 'arrow-left-right', 'Transactions', 'stock_view'],
  ] },
  { group: 'Equipment Management', items: [['assets', 'stethoscope', 'Equipment register', 'equipment_view']] },
  { group: 'Duty Roster', items: [
    ['staff', 'users', 'Staff', 'staff_view'],
    ['roster/hca', 'calendar-days', 'Health Care Attendants & Drivers', 'roster:hca'],
    ['roster/nurses', 'calendar-days', 'Nurses', 'roster:nurses'],
    ['roster/doctors', 'calendar-days', 'CSO', 'roster:doctors'],
    ['leave', 'plane', 'Leave balance', 'leave_view'],
    ['leaveplan', 'calendar-range', 'Leave plan', 'leaveplan_view'],
    ['anniversaries', 'party-popper', 'Work anniversaries', 'anniv_view'],
  ] },
  { group: 'Reports', items: [['reports', 'chart-column', 'Reports & analytics', 'reports']] },
  { group: 'Finance', items: [
    ['pv', 'receipt', 'Payment vouchers', 'pv'],
    ['petty', 'wallet', 'Petty cash', 'petty_view'],
    ['budget', 'landmark', 'Budget', 'budget_view'],
    ['stafffund', 'piggy-bank', 'Staff fund', 'stafffund_view'],
    ['finreport', 'file-bar-chart', 'Finance report', 'fin_report'],
  ] },
  { group: 'Administration', items: [
    ['suppliers', 'truck', 'Suppliers', 'stock_view'],
    ['settings', 'settings', 'Settings & users', 'settings'],
  ] },
];
const NAV_EXTRA = [['account', 'user-round', 'My account', null]];

const navAllowed = (n) => (String(n[3]).startsWith('roster:') ? canRoster(n[3].slice(7)) : can(n[3]));
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const roleName = () => (S.user.is_admin ? 'Administrator' : (S.user.designation || 'Staff'));
const LONG_DATE = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const mvTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Maldives', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());

function renderShell() {
  const center = S.settings.center_name || 'Inguraidhoo Health Center';
  const closedGroups = lsGet('ihc_nav_closed', []);
  const rosterHref = `#/roster/${firstRoster() || 'hca'}`;
  const inv = can('stock_view') ? '#/items' : can('equipment_view') ? '#/assets' : null;
  $('#root').innerHTML = html`<div class="app ${lsGet('ihc_sb_collapsed', false) ? 'collapsed' : ''}" id="app">
    <aside class="sidebar" id="sb" aria-label="Main menu">
      <div class="brand"><div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
        <div class="brand-text"><div class="brand-name">${center}</div><div class="brand-sub">Inventory &amp; duty roster</div></div></div>
      <nav class="nav">${NAV.filter((g) => g.items.some(navAllowed)).map((g) => html`<div class="nav-group ${closedGroups.includes(g.group) ? 'closed' : ''}" data-group="${g.group}">
        <button type="button" class="nav-label" aria-expanded="${closedGroups.includes(g.group) ? 'false' : 'true'}"><span>${g.group}</span>${icon('chevron-down')}</button>
        <div class="nav-items"><div>${g.items.filter(navAllowed).map((n) => html`<a href="#/${n[0]}" data-nav="${n[0]}" title="${n[2]}">${icon(n[1])}<span class="nav-text">${n[2]}</span>${n[0] === 'alerts' ? raw('<span class="count hidden" data-count></span><span class="dot" data-dot></span>') : ''}</a>`)}</div></div></div>`)}</nav>
      <div class="sidebar-foot">
        <a class="me" href="#/account" data-nav="account" title="My account"><span class="avatar">${initials(S.user.full_name)}</span><div><div class="who">${S.user.full_name}</div><div class="role">${roleName()}</div></div></a>
        <div class="foot-actions">
          ${can('settings') ? html`<a href="#/settings" class="fa" title="Settings" aria-label="Settings">${icon('settings')}</a>` : ''}
          <button type="button" class="fa" id="sbTheme" title="Light / dark mode" aria-label="Light / dark mode">${icon('sun')}</button>
          <button type="button" class="fa" id="logout" title="Sign out" aria-label="Sign out">${icon('log-out')}</button>
          <button type="button" class="fa collapse-btn" id="collapse" title="Collapse menu" aria-label="Collapse menu">${icon('chevrons-left')}</button>
        </div>
      </div>
    </aside>
    <div class="scrim" id="scrim"></div>
    <div class="main">
      <header class="topbar">
        <button class="icon-btn tb-menu-btn" id="menu" aria-label="Open menu">${icon('menu')}</button>
        <div class="tb-title"><strong id="tbTitle">Dashboard</strong><span id="tbSub">${center}</span></div>
        <div class="spacer"></div>
        <div class="tb-clock" title="Maldives time">${icon('clock')}<span class="tb-date">${fmtDate(today())} ·</span><strong id="clock">${mvTime()}</strong></div>
        <button class="icon-btn" id="themeBtn" aria-label="Switch light / dark mode" title="Light / dark mode">${icon('moon')}</button>
        <button class="icon-btn" id="bell" aria-label="Notifications" title="Notifications">${icon('bell')}<span class="bubble hidden" data-count></span></button>
        <button class="tb-profile" id="prof" aria-label="Account menu"><span class="avatar">${initials(S.user.full_name)}</span><span class="pname">${S.user.full_name}</span>${icon('chevron-down')}</button>
      </header>
      <div class="offline-bar hidden" id="offlineBar" role="status"></div>
      <main class="content" id="view"></main>
    </div>
    <nav class="bottom-nav" aria-label="Quick menu">
      <a href="#/dashboard" data-bn="dashboard">${icon('house')}<span>Home</span></a>
      ${inv ? html`<a href="${inv}" data-bn="inventory">${icon('package')}<span>Inventory</span></a>` : html`<a href="#/account" data-bn="account">${icon('user-round')}<span>Account</span></a>`}
      ${canAnyRoster() ? html`<a href="${rosterHref}" data-bn="roster">${icon('calendar-days')}<span>Roster</span></a>` : html`<a href="#/reports" data-bn="reports">${icon('chart-column')}<span>Reports</span></a>`}
      <a href="#/alerts" data-bn="alerts">${icon('bell')}<span>Alerts</span><span class="bubble hidden" data-count></span></a>
      <button type="button" id="more">${icon('ellipsis')}<span>More</span></button>
    </nav>
  </div>`.s;
  const sb = $('#sb'), scrim = $('#scrim');
  const openMenu = (on) => { sb.classList.toggle('open', on); scrim.classList.toggle('on', on); };
  $('#menu').onclick = () => openMenu(true);
  $('#more').onclick = () => openMenu(true);
  scrim.onclick = () => openMenu(false);
  $('#logout').onclick = () => logout();
  $('#collapse').onclick = () => { const c = !$('#app').classList.contains('collapsed'); $('#app').classList.toggle('collapsed', c); lsSet('ihc_sb_collapsed', c); $('#collapse').innerHTML = svgIcon(c ? 'chevrons-right' : 'chevrons-left'); };
  if ($('#app').classList.contains('collapsed')) $('#collapse').innerHTML = svgIcon('chevrons-right');
  $$('.nav-label').forEach((b) => b.onclick = () => {
    const g = b.parentElement; g.classList.toggle('closed'); b.setAttribute('aria-expanded', String(!g.classList.contains('closed')));
    lsSet('ihc_nav_closed', $$('.nav-group.closed').map((x) => x.dataset.group));
  });
  sb.addEventListener('click', (e) => { if (e.target.closest('a')) openMenu(false); });
  const themeIcon = () => { const ic = svgIcon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'); $('#themeBtn').innerHTML = ic; $('#sbTheme').innerHTML = ic; };
  themeIcon();
  $('#themeBtn').onclick = $('#sbTheme').onclick = () => { setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); themeIcon(); };
  S.themeIcon = themeIcon;
  $('#bell').onclick = (e) => { e.stopPropagation(); togglePopover('bell'); };
  $('#prof').onclick = (e) => { e.stopPropagation(); togglePopover('prof'); };
  clearInterval(S.clockTimer);
  S.clockTimer = setInterval(() => { const c = $('#clock'); if (c) c.textContent = mvTime(); else clearInterval(S.clockTimer); }, 15000);
}

// Small drop-down panels under the top bar (notifications, account)
function togglePopover(kind) {
  const old = $('.popover');
  if (old) { const same = old.dataset.kind === kind; old.remove(); if (same) return; }
  const p = document.createElement('div');
  p.className = 'popover'; p.dataset.kind = kind;
  if (kind === 'prof') {
    p.innerHTML = html`<div class="pop-head"><span class="avatar">${initials(S.user.full_name)}</span><div><strong>${S.user.full_name}</strong><div class="small muted">${roleName()} · ${S.user.username}</div></div></div>
      <div class="menu"><a href="#/account">${icon('user-round')} My account &amp; password</a>${can('settings') ? html`<a href="#/settings">${icon('settings')} Settings</a>` : ''}
      <button type="button" data-theme-toggle>${icon('palette')} ${document.documentElement.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>
      <button type="button" data-logout>${icon('log-out')} Sign out</button></div>`.s;
  } else {
    p.innerHTML = html`<div class="pop-head"><strong>Notifications</strong><span class="spacer" style="flex:1"></span><span class="small muted" id="popN"></span></div>
      <div class="dash-notes" id="popBody"><div class="skel-rows"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div></div>
      <div class="pop-foot"><a href="#/alerts">View all alerts</a></div>`.s;
    getDash().then((d) => {
      const notes = buildNotes(d, null);
      $('#popN', p).textContent = notes.length ? `${notes.length} active` : '';
      $('#popBody', p).innerHTML = notesHtml(notes.slice(0, 6)).s;
    }).catch((e) => { $('#popBody', p).innerHTML = html`<div class="err" style="margin:10px">${e.message}</div>`.s; });
  }
  document.body.appendChild(p);
  p.addEventListener('click', (e) => {
    if (e.target.closest('[data-logout]')) logout();
    if (e.target.closest('[data-theme-toggle]')) { setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); S.themeIcon?.(); }
    if (e.target.closest('a, button')) p.remove();
  });
}
document.addEventListener('click', (e) => { const p = $('.popover'); if (p && !p.contains(e.target)) p.remove(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('.popover')?.remove(); $('#sb')?.classList.remove('open'); $('#scrim')?.classList.remove('on'); } });

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  return { page: parts[0] || 'dashboard', id: parts[1], query: new URLSearchParams(qs || '') };
}

// Placeholder shown while a page loads
const skeleton = () => `<div class="skel-page"><div><div class="skel skel-head"></div></div><div class="skel skel-sub"></div>
  <div class="skel-stats"><div class="skel"></div><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>
  <div class="panel"><div class="skel-rows">${'<div class="skel"></div>'.repeat(7)}</div></div></div>`;

// On phones, ordinary tables are shown as cards: each cell gets its column name as a label.
const NO_CARDS = 'table.roster, table.staff-edit, table.access-roster, .roster-legend table, .no-cards';
function cardify(root) {
  for (const t of $$('table', root)) {
    if (t.matches(NO_CARDS) || t.closest('.roster-legend, .no-cards')) continue;
    const heads = $$('thead th', t).map((th) => (th.firstChild?.nodeType === 3 ? th.firstChild.textContent : th.textContent).trim());
    for (const tr of $$('tbody tr, tfoot tr', t)) {
      let col = 0;
      const foot = tr.parentElement.tagName === 'TFOOT';
      for (const td of tr.children) {
        if (!td.hasAttribute('data-label')) td.setAttribute('data-label', foot ? '' : heads[col] || '');
        if (td.querySelector('input:not([type=checkbox]):not([type=radio]), select, textarea')) td.classList.add('stack');
        col += td.colSpan || 1;
      }
    }
    t.classList.add('cardify');
  }
}
let cardTimer;
const viewObserver = new MutationObserver(() => { cancelAnimationFrame(cardTimer); cardTimer = requestAnimationFrame(() => { const v = $('#view'); if (v) cardify(v); }); });

const PAGES = {};
async function route() {
  if (!S.user) return;
  const { page, id, query } = parseHash();
  const key = page === 'roster' ? `roster/${id || 'hca'}` : page;
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
  const bn = { dashboard: 'dashboard', items: 'inventory', receive: 'inventory', issue: 'inventory', movements: 'inventory', assets: 'inventory', roster: 'roster', leave: 'roster', leaveplan: 'roster', staff: 'roster', alerts: 'alerts', reports: 'reports', account: 'account' }[page];
  $$('[data-bn]').forEach((a) => a.classList.toggle('active', a.dataset.bn === bn));
  $('#sb')?.classList.remove('open'); $('#scrim')?.classList.remove('on');
  $('.popover')?.remove();
  const view = $('#view');
  if (!view) return;
  const navItem = [...NAV.flatMap((g) => g.items), ...NAV_EXTRA].find((n) => n[0] === key);
  const grp = NAV.find((g) => g.items.some((n) => n[0] === key));
  $('#tbTitle').textContent = navItem ? navItem[2] : 'Dashboard';
  $('#tbSub').textContent = grp && grp.group !== 'Overview' ? grp.group : (S.settings.center_name || 'Inguraidhoo Health Center');
  document.title = `${navItem ? navItem[2] : 'Dashboard'} · IHC`;
  view.innerHTML = skeleton();
  view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
  const fn = PAGES[page] || PAGES.dashboard;
  if (navItem && !navAllowed(navItem)) {
    view.innerHTML = html`<div class="panel"><div class="empty"><strong>You do not have access to this page</strong>Ask an administrator if you need it.</div></div>`.s;
    return;
  }
  try {
    await fn(view, { id, query });
  } catch (e) {
    view.innerHTML = html`<div class="panel panel-body"><div class="err">${e.message}</div></div>`.s;
  }
  const ph = $('.page-head', view);
  if (ph && navItem && !$('.ph-ico', ph)) ph.insertAdjacentHTML('afterbegin', `<span class="ph-ico">${svgIcon(navItem[1])}</span>`);
  cardify(view);
  viewObserver.disconnect();
  viewObserver.observe(view, { childList: true, subtree: true });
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
  setOffline(S.offlineAt);
  route();
  refreshAlertCount();
  setTimeout(() => prepareOffline(), 4000);
}

// Dashboard figures, shared by the dashboard, alerts page and the bell (kept for 30 s to save database work)
let dashCache = null;
async function getDash(force = false) {
  if (!force && dashCache && Date.now() - dashCache.at < 30000) return dashCache.data;
  const data = await GET('/dashboard');
  dashCache = { at: Date.now(), data };
  return data;
}
async function refreshAlertCount() {
  try {
    const n = buildNotes(await getDash(true), null).filter((x) => x.level !== 'info').length;
    $$('[data-count]').forEach((el) => { el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hidden', !n); });
    $$('[data-dot]').forEach((el) => el.classList.toggle('on', !!n));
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
  const m = modal('Staff on leave or off', html`<div class="leave-nav"><button class="btn small" data-day="-1">${icon('chevron-left')} Previous day</button>
      <input type="date" id="lvDate" value="${date}"><button class="btn small" data-day="1">Next day ${icon('chevron-right')}</button><button class="btn small" data-day="0">Today</button></div>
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

// Important notifications, most urgent first. d = /dashboard data, lv = /roster-leave data (optional)
// "Last backup ..." line for Settings → Data management
function lastBackup(st) { try { return JSON.parse(st?.backup_last || 'null'); } catch { return null; } }
function backupLine(st) {
  const b = lastBackup(st);
  if (!b) return html`<div id="bkLine" class="rule-warn" style="margin-bottom:12px">No backup has been downloaded yet.</div>`;
  const days = Math.floor((Date.now() - Date.parse(b.at)) / 86400000);
  const when = new Date(b.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Maldives' });
  return html`<div id="bkLine" class="${days >= 7 ? 'rule-warn' : 'small muted'}" style="margin-bottom:12px">Last backup: <b>${when}</b> by ${b.by}${days >= 7 ? ` — ${days} days ago, please make a new one.` : days ? ` (${days} day${days === 1 ? '' : 's'} ago)` : ' (today)'}</div>`;
}
function buildNotes(d, lv) {
  const t = d.totals, notes = [];
  const seeStock = can('stock_view'), seeEquip = can('equipment_view');
  const note = (level, ic, text, href, id) => notes.push({ level, ic, text, href, id });
  if (seeStock && t.out_of_stock) note('bad', 'package', `${t.out_of_stock} item${t.out_of_stock === 1 ? ' is' : 's are'} out of stock`, '#/items?status=out');
  if (seeStock && t.expired_batches) note('bad', 'triangle-alert', `${t.expired_batches} expired batch${t.expired_batches === 1 ? '' : 'es'} still in stock`, '#/reports?tab=expiry');
  if (seeStock && t.low_stock) note('warn', 'package', `${t.low_stock} item${t.low_stock === 1 ? ' is' : 's are'} at or below the reorder level`, '#/items?status=low');
  if (seeStock && t.expiring_batches) note('warn', 'hourglass', `${t.expiring_batches} batch${t.expiring_batches === 1 ? '' : 'es'} expiring in the next ${d.warn_days} days`, '#/reports?tab=expiry');
  if (seeEquip && d.assets.needs_attention) note('warn', 'wrench', `${d.assets.needs_attention} equipment under repair or out of order`, '#/assets?status=under_repair');
  if (seeEquip && d.assets.service_due) note('warn', 'wrench', `${d.assets.service_due} equipment due for service in 30 days`, '#/assets?service_due=1');
  if (can('admin')) { const b = lastBackup(S.settings); const days = b ? Math.floor((Date.now() - Date.parse(b.at)) / 86400000) : null;
    if (days === null || days >= 7) note('warn', 'hard-drive-download', days === null ? 'No full backup has been downloaded yet' : `Last full backup was ${days} days ago`, '#/settings?tab=data'); }
  if (d.contracts?.ended) note('warn', 'file-clock', `${d.contracts.ended} staff contract${d.contracts.ended === 1 ? ' has' : 's have'} ended`, '#/staff?emp=contract');
  if (d.contracts?.ending) note('warn', 'file-clock', `${d.contracts.ending} staff contract${d.contracts.ending === 1 ? '' : 's'} ending in the next 30 days`, '#/staff?emp=contract');
  if (lv && lv.total) note('info', 'plane', `${lv.total} staff on leave or off today — ${Object.entries(lv.counts).map(([c, n]) => `${c} ${n}`).join(' · ')}`, null, 'leaveNote');
  return notes;
}
const LEVEL_WORD = { bad: 'Critical', warn: 'Warning', info: 'Information' };
const notesHtml = (notes) => (notes.length ? html`${notes.map((n) => html`<${raw(n.href ? 'a' : 'button type="button"')} class="dnote ${n.level}" ${n.href ? raw(`href="${n.href}"`) : ''} ${n.id ? raw(`data-note="${n.id}"`) : ''}><span class="dnicon">${icon(n.ic)}</span><span><span class="lvl">${LEVEL_WORD[n.level]}</span>${n.text}</span><span class="dngo">${icon('chevron-right')}</span></${raw(n.href ? 'a' : 'button')}>`)}`
  : html`<div class="dnote ok"><span class="dnicon">${icon('circle-check')}</span><span><strong>All clear</strong><br><span class="small muted">Nothing needs attention right now.</span></span></div>`);

const greeting = () => { const h = +new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Maldives', hour: 'numeric', hour12: false }).format(new Date()); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const SHIFT_LABEL = { M: 'Morning', E: 'Evening', N: 'Night', F: 'Friday' };
const TYPE_ICON = { receive: 'arrow-down-to-line', issue: 'arrow-up-from-line', adjust: 'sliders-horizontal', dispose: 'trash-2', return: 'undo-2' };

PAGES.dashboard = async (view) => {
  const seeStock = can('stock_view'), seeEquip = can('equipment_view'), seeRoster = canAnyRoster(), rosterHref = `#/roster/${firstRoster() || 'hca'}`;
  const [d, lv] = await Promise.all([getDash(true), seeRoster ? GET('/roster-leave').catch(() => null) : null]);
  refreshAlertCount();
  const t = d.totals;
  const notes = buildNotes(d, lv);
  const first = String(S.user.full_name || '').split(/\s+/)[0];
  // Summary figures in the header card
  const figs = seeStock ? [
    ['#/items', 'package', 'Stock items', fmtNum(t.items), 'active items'],
    [null, 'wallet', 'Inventory value', fmtMoney(t.stock_value).replace('MVR ', ''), 'MVR, usable stock'],
    ['#/items?status=low', 'trending-down', 'Low stock', fmtNum(t.low_stock), 'at or below reorder level'],
    ['#/items?status=out', 'circle-x', 'Out of stock', fmtNum(t.out_of_stock), 'need restocking'],
  ] : [
    seeRoster ? [rosterHref, 'users', 'Total staff', lv ? lv.staff_total : '–', 'on the duty rosters'] : null,
    seeRoster ? [rosterHref, 'calendar-check', 'On duty today', lv ? lv.on_duty : '–', 'working a shift'] : null,
    seeRoster ? [null, 'plane', 'On leave / off', lv ? lv.total : '–', 'today'] : null,
    seeEquip ? ['#/assets', 'stethoscope', 'Equipment', d.assets.total, 'registered'] : null,
  ].filter(Boolean);
  const quick = [
    ['receive', '#/receive', 'arrow-down-to-line', 'Receive stock', can('stock_manage')],
    ['issue', '#/issue', 'arrow-up-from-line', 'Issue stock', can('stock_issue')],
    ['items', '#/items', 'package', 'Stock items', seeStock],
    ['assets', '#/assets', 'stethoscope', 'Equipment register', seeEquip],
    ['roster', rosterHref, 'calendar-days', 'Duty roster', seeRoster],
    ['reports', '#/reports', 'chart-column', 'Reports', can('reports')],
  ].filter((q) => q[4]);
  const stats = [
    seeStock ? ['tone-warn', 'hourglass', 'Expiring soon', t.expiring_batches, `batches · next ${d.warn_days} days`, '#/reports?tab=expiry'] : null,
    seeStock ? ['tone-bad', 'triangle-alert', 'Expired in stock', t.expired_batches, 'batches to dispose', '#/reports?tab=expiry'] : null,
    seeEquip ? ['tone-teal', 'stethoscope', 'Registered equipment', d.assets.total, d.assets.needs_attention ? `${d.assets.needs_attention} need attention` : 'All working', '#/assets'] : null,
    seeRoster && seeStock ? ['tone-info', 'users', 'Total staff', lv ? lv.staff_total : '–', 'on the duty rosters', rosterHref] : null,
    seeRoster && seeStock ? ['tone-ok', 'calendar-check', 'On duty today', lv ? lv.on_duty : '–', 'working a shift', rosterHref] : null,
    seeRoster ? ['tone-teal', 'plane', 'On leave / off', lv ? lv.total : '–', lv && lv.total ? Object.entries(lv.counts).map(([c, n]) => `${c} ${n}`).join(' · ') : 'Nobody today', 'leave'] : null,
    seeEquip ? ['tone-warn', 'wrench', 'Service due', d.assets.service_due, 'in the next 30 days', '#/assets?service_due=1'] : null,
  ].filter(Boolean).slice(0, 6);
  // Monthly activity (last 6 months)
  const months = []; for (let i = 5; i >= 0; i--) { const x = new Date(today().slice(0, 7) + '-01T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() - i); months.push(x.toISOString().slice(0, 7)); }
  const mm = Object.fromEntries((d.monthly || []).map((r) => [r.month, r]));
  const peak = Math.max(1, ...months.map((k) => Math.max(mm[k]?.receipts || 0, mm[k]?.issues || 0)));
  // Roster coverage by shift
  const dc = lv ? lv.duty_counts : {};
  const shiftKeys = ['M', 'E', 'N', 'F'].filter((c) => dc[c]).concat(Object.keys(dc).filter((c) => !['M', 'E', 'N', 'F'].includes(c)));
  const onDuty = lv ? lv.on_duty : 0;
  const lowList = d.low_stock.slice(0, 5);
  const expList = [...d.expiring.filter((e) => e.days_left < 0), ...d.expiring.filter((e) => e.days_left >= 0)].slice(0, 5);

  view.innerHTML = html`
    <section class="dash-hero">
      <div class="hero-top">
        <div class="brand-mark"><img src="/img/ihc-logo.png" alt="Inguraidhoo Health Center logo"></div>
        <div class="hero-hello"><div class="eyebrow">${S.settings.center_name}</div><h1>${greeting()}, ${first}</h1><p>${LONG_DATE(today())} · ${roleName()}</p></div>
        <div class="hero-actions">${can('stock_manage') ? html`<a class="btn" href="#/receive">${icon('arrow-down-to-line')} Receive</a>` : ''}${can('stock_issue') ? html`<a class="btn primary" href="#/issue">${icon('arrow-up-from-line')} Issue stock</a>` : ''}</div>
      </div>
      ${figs.length ? html`<div class="hero-figs" style="--hf:${Math.min(figs.length, 4)}">${figs.map(([href, ic, label, v, sub]) => html`<${raw(href ? `a href="${href}"` : 'div')}><div class="hf-label">${icon(ic)} ${label}</div><div class="hf-val">${v}</div><div class="hf-sub">${sub}</div></${raw(href ? 'a' : 'div')}>`)}</div>` : ''}
    </section>
    ${quick.length ? html`<nav class="quick" aria-label="Quick actions">${quick.map(([, href, ic, label]) => html`<a href="${href}"><span class="qi">${icon(ic)}</span>${label}</a>`)}</nav>` : ''}
    ${stats.length ? html`<div class="stat-grid">${stats.map(([tone, ic, label, v, sub, href]) => html`<${raw(href === 'leave' ? 'button type="button" data-leave' : `a href="${href}"`)} class="stat ${tone}">
      <div class="st-top"><span class="st-label">${label}</span><span class="st-ico">${icon(ic)}</span></div><div class="st-val">${v}</div><div class="st-sub" title="${sub}">${sub}</div></${raw(href === 'leave' ? 'button' : 'a')}>`)}</div>` : ''}

    <div class="dash-grid ${seeStock && seeRoster ? '' : 'even'}">
      ${seeStock ? html`<div class="panel"><div class="panel-head"><h2>${icon('chart-column')} Monthly inventory activity</h2><span class="spacer"></span>
          <div class="legend"><span><i style="background:var(--secondary)"></i>Receipts</span><span><i style="background:#0EA5E9"></i>Issues</span></div></div>
        <div class="panel-body"><div class="chart" style="--n:6">${months.map((k) => html`<div class="col"><div class="bar rcv" style="height:${((mm[k]?.receipts || 0) / peak) * 100}%" data-v="${mm[k]?.receipts || 0} received"></div><div class="bar iss" style="height:${((mm[k]?.issues || 0) / peak) * 100}%" data-v="${mm[k]?.issues || 0} issued"></div></div>`)}</div>
          <div class="chart-x" style="--n:6">${months.map((k) => html`<span class="${k === today().slice(0, 7) ? 'cur' : ''}">${MONTHS[+k.slice(5) - 1]}</span>`)}</div>
          <div class="cover-meta" style="margin-top:14px"><span>This month: <strong>${fmtNum(t.receipts)}</strong> received · <strong>${fmtNum(t.issues)}</strong> issued</span><a href="#/movements">Transactions</a></div></div></div>` : ''}
      ${seeRoster ? html`<div class="panel"><div class="panel-head"><h2>${icon('calendar-check')} Today's duty roster</h2><span class="spacer"></span><a class="small" href="${rosterHref}">Open roster ${icon('chevron-right')}</a></div>
        <div class="panel-body">${lv ? html`
          <div class="cover-meta"><span><strong>${onDuty}</strong> on duty of <strong>${lv.staff_total}</strong> staff</span><span><strong>${lv.total}</strong> on leave / off</span></div>
          <div class="cover-bar">${shiftKeys.map((c) => html`<span class="sh-${SHIFT_LABEL[c] ? c : 'X'}" style="width:${lv.staff_total ? (dc[c] / lv.staff_total) * 100 : 0}%" title="${SHIFT_LABEL[c] || c}: ${dc[c]}"></span>`)}</div>
          ${shiftKeys.length ? html`<div class="cover">${shiftKeys.map((c) => html`<div><div class="cv-code"><i class="sh-dot sh-${SHIFT_LABEL[c] ? c : 'X'}"></i>${c}</div><div class="cv-n">${dc[c]}</div><div class="cv-name">${SHIFT_LABEL[c] || 'Other shift'}</div></div>`)}</div>`
            : html`<div class="empty" style="padding:20px">No shifts entered for today yet.</div>`}
          <button type="button" class="btn small" data-leave style="margin-top:14px;width:100%">${icon('plane')} Who is on leave or off today</button>` : html`<div class="empty">Roster summary is not available.</div>`}</div></div>` : ''}
    </div>

    <div class="dash-grid ${seeStock ? '' : 'even'}">
      <div class="panel"><div class="panel-head"><h2>${icon('bell-ring')} Important notifications</h2><span class="spacer"></span><a class="small" href="#/alerts">All alerts ${icon('chevron-right')}</a></div>
        <div class="dash-notes">${notesHtml(notes.slice(0, 5))}</div></div>
      ${seeStock ? html`<div class="panel"><div class="panel-head"><h2>${icon('history')} Recent transactions</h2></div>
        ${d.recent.length ? html`<div class="list">${d.recent.slice(0, 5).map((m) => html`<div class="list-row"><span class="lr-ico ${m.type}">${icon(TYPE_ICON[m.type] || 'arrow-left-right')}</span>
          <div class="lr-main"><strong>${m.item}</strong><span>${TYPE_LABEL[m.type]} · ${m.department || m.supplier || m.reference || m.by_user || ''}</span></div>
          <div class="lr-end">${m.qty > 0 ? '+' : ''}${fmtNum(m.qty)} ${m.unit}<span>${fmtDateTime(m.created_at)}</span></div></div>`)}</div>
          <a class="view-all" href="#/movements">View all transactions ${icon('chevron-right')}</a>` : html`<div class="empty">No transactions yet. Start by adding items and receiving stock.</div>`}</div>` : ''}
    </div>

    ${seeStock ? html`<div class="dash-grid even">
      <div class="panel"><div class="panel-head"><h2>${icon('trending-down')} Reorder needed</h2><span class="spacer"></span><span class="badge ${t.low_stock ? 'warn' : 'ok'}">${t.low_stock} item${t.low_stock === 1 ? '' : 's'}</span></div>
        ${lowList.length ? html`<div class="list">${lowList.map((i) => html`<a class="list-row" href="#/items/${i.id}"><span class="lr-ico ${i.usable_stock <= 0 ? 'dispose' : 'adjust'}">${icon('package')}</span>
          <div class="lr-main"><strong>${i.name} ${i.strength || ''}</strong><span>${i.code} · reorder at ${fmtNum(i.reorder_level)}</span></div>
          <div class="lr-end">${fmtNum(i.usable_stock)} ${i.unit}<span>${stockBadge(i)}</span></div></a>`)}</div>
          <a class="view-all" href="#/reports?tab=reorder">View all ${icon('chevron-right')}</a>` : html`<div class="empty">All items are above their reorder level.</div>`}</div>
      <div class="panel"><div class="panel-head"><h2>${icon('hourglass')} Expiry alerts</h2><span class="spacer"></span><span class="badge ${t.expired_batches ? 'bad' : t.expiring_batches ? 'warn' : 'ok'}">${d.expiring.length} batch${d.expiring.length === 1 ? '' : 'es'}</span></div>
        ${expList.length ? html`<div class="list">${expList.map((e) => html`<a class="list-row" href="#/items/${e.item_id}"><span class="lr-ico ${e.days_left < 0 ? 'dispose' : 'adjust'}">${icon('hourglass')}</span>
          <div class="lr-main"><strong>${e.name}</strong><span>Batch ${e.batch_no || '—'} · ${fmtDate(e.expiry_date)}</span></div>
          <div class="lr-end">${fmtNum(e.qty)} ${e.unit}<span>${expiryBadge(e.days_left)}</span></div></a>`)}</div>
          <a class="view-all" href="#/reports?tab=expiry">View all ${icon('chevron-right')}</a>` : html`<div class="empty">Nothing expiring in the next ${d.warn_days} days.</div>`}</div>
    </div>` : ''}`.s;
  $$('[data-leave], [data-note="leaveNote"]', view).forEach((b) => b.onclick = () => leaveModal(today()));
};

// Alerts: every active notification in one place
PAGES.alerts = async (view) => {
  const seeRoster = canAnyRoster();
  const [d, lv] = await Promise.all([getDash(true), seeRoster ? GET('/roster-leave').catch(() => null) : null]);
  refreshAlertCount();
  const notes = buildNotes(d, lv);
  const by = (l) => notes.filter((n) => n.level === l);
  view.innerHTML = html`<div class="page-head"><div><h1>Alerts</h1><div class="muted small">Stock, expiry, equipment and duty roster notices that need attention. Updated from the live records each time you open this page.</div></div></div>
    <div class="stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
      <div class="stat tone-bad"><div class="st-top"><span class="st-label">Critical</span><span class="st-ico">${icon('circle-alert')}</span></div><div class="st-val">${by('bad').length}</div></div>
      <div class="stat tone-warn"><div class="st-top"><span class="st-label">Warnings</span><span class="st-ico">${icon('triangle-alert')}</span></div><div class="st-val">${by('warn').length}</div></div>
      <div class="stat tone-info"><div class="st-top"><span class="st-label">Information</span><span class="st-ico">${icon('info')}</span></div><div class="st-val">${by('info').length}</div></div>
    </div>
    <div class="panel"><div class="dash-notes">${notesHtml(notes)}</div></div>`.s;
  $$('[data-note="leaveNote"]', view).forEach((b) => b.onclick = () => leaveModal(today()));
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
      <div class="btn-row"><button class="btn" id="csv">${icon('file-spreadsheet')} Export Excel</button>${can('stock_manage') ? html`<button class="btn primary" id="add">${icon('plus')} Add item</button>` : ''}</div></div>
    <div class="panel">
      <div class="panel-head" style="display:block">
        <div class="tabs" id="kinds"><button data-k="">All</button>${Object.entries(KINDS).map(([k, l]) => html`<button data-k="${k}">${l}</button>`)}</div>
        <div class="filters" style="margin-top:12px">
          <div class="grow search"><label for="q">Search</label>${icon('search')}<input id="q" type="search" placeholder="Name, code or strength"></div>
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
          ${i.storage_location ? html`<div class="small muted" style="display:flex;gap:4px;align-items:center">${icon('map-pin', 'xs')} ${i.storage_location}</div>` : ''}</td>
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
    <div class="page-head"><div><div class="crumb"><a href="#/items">${icon('chevron-left')} Stock items</a></div>
      <h1>${i.name} ${i.strength ? html`<span class="muted" style="font-weight:400">${i.strength}</span>` : ''}</h1>
      <div class="muted small">${i.code} · ${i.category} · ${KINDS[i.kind]} ${!i.active ? html`<span class="badge">Inactive</span>` : ''}</div></div>
      <div class="spacer"></div>
      <div class="btn-row">
        ${can('stock_manage') ? html`<a class="btn" href="#/receive?item=${i.id}">${icon('arrow-down-to-line')} Receive</a>` : ''}
        ${can('stock_issue') ? html`<a class="btn primary" href="#/issue?item=${i.id}">${icon('arrow-up-from-line')} Issue</a>` : ''}
        ${can('stock_manage') ? html`<button class="btn" id="edit">${icon('pencil')} Edit</button>` : ''}
        ${can('admin') ? html`<button class="btn danger" id="del">${icon('trash-2')} Delete</button>` : ''}
      </div></div>
    <div class="kpis">
      <div class="kpi ${i.usable_stock <= 0 ? 'bad' : i.reorder_level && i.usable_stock <= i.reorder_level ? 'warn' : 'ok'}"><div class="label">Usable stock</div><div class="value">${fmtNum(i.usable_stock)} <span class="small muted">${i.unit}</span></div></div>
      <div class="kpi"><div class="label">Reorder level</div><div class="value">${fmtNum(i.reorder_level)}</div></div>
      <div class="kpi ${i.expired_stock ? 'bad' : ''}"><div class="label">Expired (to dispose)</div><div class="value">${fmtNum(i.expired_stock)}</div></div>
      <div class="kpi"><div class="label">Next expiry</div><div class="value" style="font-size:1.15rem">${i.next_expiry ? fmtDate(i.next_expiry) : '—'}</div></div>
      <div class="kpi"><div class="label">Stock value</div><div class="value" style="font-size:1.15rem">${fmtMoney(i.stock_value)}</div></div>
    </div>
    <div class="grid detail-grid">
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
    <div class="panel" style="margin-top:16px"><div class="panel-head"><h2>${icon('history')} Stock card (history)</h2><span class="spacer"></span><button class="btn small" id="csv">${icon('file-spreadsheet')} Export Excel</button></div>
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
        <div><label>Supplier / source</label><div style="display:flex;gap:6px"><select name="supplier_id" id="sup">${options(meta.suppliers.filter((s) => s.active), null, { blank: '— none —' })}</select><button type="button" class="btn" id="newsup" title="Add supplier" aria-label="Add supplier">${icon('plus')}</button></div></div>
        <div><label>Invoice / delivery note no.</label><input name="reference"></div>
        <div><label>Type</label><select name="reason"><option>Purchase</option><option>Supply from MOH / HPA</option><option>Supply from atoll hospital</option><option>Donation</option><option>Transfer in</option><option>Opening stock</option></select></div>
        <div class="full"><label>Note</label><input name="note"></div>
      </form></div>
      <div class="table-wrap"><table class="lines"><thead><tr><th style="min-width:260px">Item</th><th>Batch no.</th><th>Expiry date</th><th class="num">Quantity</th><th class="num">Unit cost (MVR)</th><th class="num">Line total</th><th></th></tr></thead>
        <tbody id="lines"></tbody>
        <tfoot><tr><td colspan="5"><button type="button" class="btn small" id="addline">${icon('plus')} Add line</button></td><td class="num" id="total"></td><td></td></tr></tfoot></table></div>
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
      <td><button type="button" class="del" title="Remove" aria-label="Remove line">${icon('trash-2')}</button></td>`;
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
        <tfoot><tr><td colspan="5"><button type="button" class="btn small" id="addline">${icon('plus')} Add line</button></td></tr></tfoot></table></div>
      <div class="panel-body btn-row" style="justify-content:flex-end;border-top:1px solid var(--line)">
        <a class="btn" href="#/items">Cancel</a><button class="btn primary" id="save">Save issue</button></div>
    </div>`.s;
  const tbody = $('#lines');
  const addLine = (preset) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input name="item"></td><td class="num avail muted">—</td>
      <td><select name="batch_id" style="min-width:200px"><option value="">Auto (earliest expiry first)</option></select></td>
      <td><input type="number" name="qty" min="0" step="any" style="width:100px;text-align:right"><div class="small muted unit"></div></td>
      <td><button type="button" class="del" title="Remove" aria-label="Remove line">${icon('trash-2')}</button></td>`;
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
    <div class="page-head"><h1>Transactions</h1><div class="spacer"></div><div class="btn-row"><button class="btn" id="csv">${icon('file-spreadsheet')} Export Excel</button><button class="btn" data-print>${icon('printer')} Print</button></div></div>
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
      <div class="btn-row"><button class="btn" id="csv">${icon('file-spreadsheet')} Export Excel</button><button class="btn" data-print>${icon('printer')} Print</button>${can('equipment_manage') ? html`<button class="btn primary" id="add">${icon('plus')} Register equipment</button>` : ''}</div></div>
    <div class="panel"><div class="panel-head"><form class="filters" id="flt">
      <div class="grow search"><label>Search</label>${icon('search')}<input name="q" type="search" placeholder="Name, tag, serial or model"></div>
      <div><label>Status</label><select name="status"><option value="">All</option>${Object.entries(ASSET_STATUS).map(([k, [l]]) => html`<option value="${k}" ${query.get('status') === k ? raw('selected') : ''}>${l}</option>`)}</select></div>
      <div><label>Category</label><select name="category_id">${options(meta.categories.filter((c) => c.kind === 'equipment'), query.get('category_id'), { blank: 'All' })}</select></div>
      <div><label class="check" style="margin-top:22px"><input type="checkbox" name="service_due" ${query.get('service_due') ? raw('checked') : ''}> Service due (30 days)</label></div>
    </form></div><div id="out"></div></div>`.s;
  let rows = [];
  const load = async () => {
    const f = formData($('#flt'));
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q);
    if (f.status) p.set('status', f.status);
    if (f.category_id) p.set('category_id', f.category_id);
    if (f.service_due) p.set('service_due', '1');
    rows = (await GET('/assets?' + p)).assets;
    let lastCat = null;
    const catRow = (a) => { const c = a.category || 'No category'; if (c === lastCat) return ''; lastCat = c; return html`<tr class="eq-cat"><td colspan="7">${c} <span class="muted small">· ${rows.filter((x) => (x.category || 'No category') === c).length}</span></td></tr>`; };
    $('#out').innerHTML = html`${printHeader('Equipment register')}${rows.length ? html`<div class="table-wrap"><table><thead><tr><th>Tag</th><th>Equipment</th><th>Serial no.</th><th>Department / location</th><th>Status</th><th>Next service</th><th>Warranty</th></tr></thead><tbody>
      ${rows.map((a) => html`${catRow(a)}<tr class="clickable" data-id="${a.id}"><td class="nowrap">${a.asset_tag}</td>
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
    ['Category', 'Asset tag', 'Name', 'Manufacturer', 'Model', 'Serial no.', 'Department', 'Location', 'Status', 'Condition', 'Purchase date', 'Purchase cost', 'Supplier', 'Warranty until', 'Last service', 'Next service', 'Notes'],
    rows.map((a) => [a.category || 'No category', a.asset_tag, a.name, a.manufacturer, a.model, a.serial_no, a.department, a.location, ASSET_STATUS[a.status]?.[0], a.condition, a.purchase_date, a.purchase_cost, a.supplier, a.warranty_until, a.last_service_date, a.next_service_date, a.notes]),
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
    <div><label>Category</label><select name="category_id">${options(meta.categories.filter((c) => c.kind === 'equipment'), a.category_id, { blank: '—' })}${can('settings') ? html`<option value="__addcat">+ Add new category…</option>` : ''}</select></div>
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
  // "+ Add new category…" in the category list: add an equipment category and select it
  const catSel = $('select[name=category_id]', m.el);
  let catLast = catSel.value;
  catSel.addEventListener('change', () => {
    if (catSel.value !== '__addcat') { catLast = catSel.value; return; }
    catSel.value = catLast;
    const c = modal('Add equipment category', html`<form class="form-grid"><div class="full"><label>Name *</label><input name="name" required maxlength="120" placeholder="e.g. Monitors, Beds & furniture"></div></form>`,
      { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Add</button>` });
    $('[data-a=c]', c.el).onclick = c.close;
    $('form', c.el).onsubmit = (e) => { e.preventDefault(); $('[data-a=s]', c.el).click(); };
    $('[data-a=s]', c.el).onclick = (e) => busy(e.target, async () => {
      const f = $('form', c.el); if (!f.reportValidity()) return;
      const r = await POST('/categories', { name: f.name.value, kind: 'equipment' });
      await loadMeta(true);
      const o = document.createElement('option'); o.value = r.id; o.textContent = f.name.value;
      catSel.insertBefore(o, catSel.querySelector('option[value="__addcat"]'));
      catSel.value = catLast = String(r.id); c.close(); toast(`${f.name.value} added`, 'ok');
    });
  });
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
    <div class="page-head"><div><div class="crumb"><a href="#/assets">${icon('chevron-left')} Equipment register</a></div><h1>${a.name}</h1>
      <div class="muted small">${a.asset_tag} ${assetBadge(a.status)}</div></div><div class="spacer"></div>
      <div class="btn-row">${can('equipment_log') ? html`<button class="btn" id="log">${icon('wrench')} Log service / repair</button>` : ''}${can('equipment_manage') ? html`<button class="btn primary" id="edit">${icon('pencil')} Edit</button>` : ''}</div></div>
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
// Summary figures at the top of a report: [tone, label, value]
const repKpis = (list) => html`<div class="kpis" style="margin:0">${list.map(([tone, label, v]) => html`<div class="kpi ${tone}"><div class="label">${label}</div><div class="value" style="${String(v).length > 12 ? 'font-size:1.05rem' : ''}">${v}</div></div>`)}</div>`;

PAGES.reports = async (view, { query }) => {
  const meta = await loadMeta();
  const tabs = { stock: 'Stock on hand', consumption: 'Consumption', expiry: 'Expiry', reorder: 'Reorder list' };
  let tab = tabs[query.get('tab')] ? query.get('tab') : 'stock';
  view.innerHTML = html`
    <div class="page-head"><h1>Reports</h1><div class="spacer"></div><div class="btn-row"><button class="btn" id="csv">${icon('file-spreadsheet')} Export Excel</button><button class="btn" data-print>${icon('printer')} Print / save as PDF</button></div></div>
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
      const nLow = rows.filter((i) => i.reorder_level > 0 && i.usable_stock <= i.reorder_level && i.usable_stock > 0).length, nOut = rows.filter((i) => i.usable_stock <= 0).length;
      out.innerHTML = html`${printHeader(title + (kind ? ' – ' + KINDS[kind] : ''), `As of ${fmtDate(today())}`)}
        <div class="panel-body no-print">${repKpis(tab === 'stock' ? [['', 'Items', fmtNum(rows.length)], ['ok', 'Stock value', fmtMoney(total)], ['warn', 'Low stock', nLow], ['bad', 'Out of stock', nOut], ['bad', 'With expired stock', rows.filter((i) => i.expired_stock > 0).length]]
          : [['warn', 'Items to reorder', rows.length], ['bad', 'Out of stock', nOut], ['', 'Suggested order lines', rows.filter((i) => i.reorder_level * 2 - i.usable_stock > 0).length]])}</div>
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
        <div><label>To</label><input type="date" name="to" value="${today()}"></div>
        <div><label>Quick range</label><select name="preset" data-skip><option value="">Custom dates</option><option value="month">This month</option><option value="last">Last month</option><option value="quarter">Last 3 months</option><option value="year">This year</option><option value="lastyear">Last year</option></select></div>${kindSel}
        <div><label>Department</label><select name="department_id">${options(meta.departments, null, { blank: 'All' })}</select></div></form>`.s;
      const pre = $('[name=preset]', flt);
      if (pre.value) {
        const y = +today().slice(0, 4), m = +today().slice(5, 7), pad = (n) => String(n).padStart(2, '0');
        const lastDay = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
        const lm = m === 1 ? [y - 1, 12] : [y, m - 1];
        const q3 = new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10);
        const [from, to] = { month: [firstOfMonth(), today()], last: [`${lm[0]}-${pad(lm[1])}-01`, lastDay(lm[0], lm[1])], quarter: [q3, today()], year: [`${y}-01-01`, today()], lastyear: [`${y - 1}-01-01`, `${y - 1}-12-31`] }[pre.value];
        $('[name=from]', flt).value = from; $('[name=to]', flt).value = to;
      }
      const f = formData($('form', flt)); delete f.preset;
      const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      const r = await GET('/reports/consumption?' + p);
      const dept = meta.departments.find((d) => String(d.id) === f.department_id);
      const top = [...r.by_item].sort((a, b) => b.issue_count - a.issue_count).slice(0, 8), topMax = Math.max(1, ...top.map((i) => i.issue_count));
      out.innerHTML = html`${printHeader('Consumption report' + (dept ? ' – ' + dept.name : '') + (f.kind ? ' – ' + KINDS[f.kind] : ''), `${fmtDate(r.from)} – ${fmtDate(r.to)}`)}
        <div class="panel-body no-print">${repKpis([['', 'Items issued', r.by_item.length], ['', 'Issue lines', fmtNum(r.by_item.reduce((a, i) => a + i.issue_count, 0))], ['', 'Departments', r.by_department.length], ['', 'Period', `${fmtDate(r.from)} – ${fmtDate(r.to)}`]])}
          ${top.length ? html`<h3 style="margin:18px 0 10px">Most issued items <span class="small muted" style="font-weight:400">by number of issues</span></h3>
            <div class="hbars">${top.map((i) => html`<div class="hbar"><span class="hb-name" title="${i.name}">${i.name}</span><span class="hb-track"><span style="width:${(i.issue_count / topMax) * 100}%"></span></span><span class="hb-val">${i.issue_count} · ${fmtNum(i.net)} ${i.unit}</span></div>`)}</div>` : ''}</div>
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
        <div class="panel-body no-print">${repKpis([['bad', 'Expired batches', r.batches.filter((b) => b.days_left < 0).length], ['warn', `Expiring in ${days} days`, r.batches.filter((b) => b.days_left >= 0).length], ['bad', 'Value at risk', fmtMoney(value)]])}</div>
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
    $('form', flt).onchange = (e) => { if ((e.target.name === 'from' || e.target.name === 'to') && $('[name=preset]', flt)) $('[name=preset]', flt).value = ''; show(); };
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
  view.innerHTML = html`<div class="page-head"><h1>Suppliers &amp; sources</h1><div class="spacer"></div>${can('stock_manage') ? html`<button class="btn primary" id="add">${icon('plus')} Add supplier</button>` : ''}</div>
    <div class="panel">${meta.suppliers.length ? html`<div class="table-wrap"><table><thead><tr><th>Name</th><th>Contact</th><th>Phone</th><th>Email</th><th>Status</th></tr></thead><tbody>
      ${meta.suppliers.map((s) => html`<tr class="${can('stock_manage') ? 'clickable' : ''}" data-id="${s.id}"><td><strong>${s.name}</strong>${s.notes ? html`<div class="small muted">${s.notes}</div>` : ''}</td><td>${s.contact || ''}</td><td>${s.phone || ''}</td><td>${s.email || ''}</td><td>${s.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Inactive</span>`}</td></tr>`)}
    </tbody></table></div>` : html`<div class="empty">No suppliers yet.</div>`}</div>`.s;
  const reload = async () => { await loadMeta(true); route(); };
  $('#add')?.addEventListener('click', () => supplierForm(null, reload));
  if (can('stock_manage')) $$('[data-id]', view).forEach((tr) => tr.onclick = () => supplierForm(meta.suppliers.find((s) => String(s.id) === tr.dataset.id), reload));
};

// ---------------------------------------------------------------------------
// Finance: petty cash, budget, staff fund and the finance report.
// Payment vouchers take their amount from the fund matching their Type (saved on the server).
// ---------------------------------------------------------------------------
const FUND_NAME = { petty: 'Petty cash', budget: 'Budget', staff: 'Staff fund' };
const thisYear = () => +today().slice(0, 4);
const monthLabel = (ym) => new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const glList = async () => (await GET('/pv/config')).gl_codes || [];
const glOptions = (list, sel, blank = 'No GL code', add = false) => html`<option value="">${blank}</option>${list.map((g) => (typeof g === 'string' ? { code: g, name: '' } : g)).map((g) => html`<option value="${g.code}" ${g.code === sel ? raw('selected') : ''}>${g.code}${g.name ? ' — ' + g.name : ''}</option>`)}${add ? html`<option value="__add">+ Add new GL code…</option>` : ''}`;
// Add a GL code to the payment voucher list (the same list the voucher uses)
const addGlCode = () => new Promise((resolve) => {
  const m = modal('Add GL code', html`<form class="form-grid"><div class="full"><label>New GL code</label><input name="gl" inputmode="numeric" pattern="[0-9]{3,12}" required placeholder="e.g. 222010"><div class="muted small" style="margin-top:4px">Numbers only. It will also show in the payment voucher GL code list.</div></div></form>`,
    { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Add</button>` });
  $('[data-a=c]', m.el).onclick = () => { m.close(); resolve(null); };
  $('form', m.el).onsubmit = (e) => { e.preventDefault(); $('[data-a=s]', m.el).click(); };
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    const f = $('form', m.el); if (!f.reportValidity()) return;
    const code = f.gl.value.trim(), cfg = await GET('/pv/config');
    if (!cfg.gl_codes.includes(code)) await PUT('/pv/config', { gl_codes: [...cfg.gl_codes, code] });
    m.close(); toast(`GL code ${code} added`, 'ok'); resolve(code);
  });
});
// A GL select with "+ Add new GL code…": adds it and selects it
const wireGlAdd = (sel) => {
  if (!sel) return;
  let last = sel.value;
  sel.addEventListener('change', async () => {
    if (sel.value !== '__add') { last = sel.value; return; }
    const code = await addGlCode();
    if (!code) { sel.value = last; return; }
    if (![...sel.options].some((o) => o.value === code)) { const o = document.createElement('option'); o.value = o.textContent = code; sel.insertBefore(o, sel.querySelector('option[value="__add"]')); }
    sel.value = last = code;
  });
};
const finSetupMissing = (e) => /not set up yet/.test(e?.message || '');
const finSetupNote = () => html`<div class="panel"><div class="panel-body"><b>Finance is almost ready.</b> The finance tables still need to be added to the database (run <code>supabase/funds.sql</code> once in Supabase). Payment vouchers keep working meanwhile.</div></div>`;

// Add or change money in / money out by hand (voucher lines are changed from their voucher)
async function fundEntryForm({ fund, direction, entry = null, staff = null }, onSaved) {
  const e = entry || { date: today(), amount: '', description: '', gl_code: '', staff_id: '', period: today().slice(0, 7) };
  const gls = await glList();
  const dir = entry ? entry.direction : direction;
  const title = `${entry ? 'Change' : dir === 'in' ? 'Money in' : 'Money out'} — ${FUND_NAME[fund]}`;
  const m = modal(title, html`<form class="form-grid">
    <div><label>Date *</label><input name="date" type="date" required value="${e.date}"></div>
    <div><label>Amount (MVR) *</label><input name="amount" type="number" step="0.01" min="0.01" required value="${e.amount}"></div>
    ${dir === 'out' || fund === 'petty' ? html`<div class="full"><label>GL code <span class="muted small">(optional)</span></label><select name="gl_code">${glOptions(gls, e.gl_code, dir === 'in' ? 'General — no GL code' : 'No GL code', true)}</select>
      ${dir === 'in' ? html`<div class="muted small" style="margin-top:4px">Leave as “General” for money received for petty cash in general, or choose the GL code it is for.</div>` : ''}</div>` : ''}
    <div class="full"><label>${dir === 'in' && fund === 'petty' ? 'Note' : 'Description'}</label><input name="description" maxlength="300" value="${e.description || ''}" placeholder="${dir === 'in' ? (fund === 'petty' ? 'e.g. Petty cash received from MOH' : 'e.g. Donation, fundraising') : fund === 'budget' ? 'e.g. Payment made outside a voucher' : 'e.g. Tea and refreshments for staff meeting'}"></div>
    ${fund === 'staff' && dir === 'in' && staff ? html`<div><label>From staff member</label><select name="staff_id"><option value="">— Not a staff contribution —</option>${staff.map((x) => html`<option value="${x.id}" ${String(x.id) === String(e.staff_id) ? raw('selected') : ''}>${x.name}</option>`)}</select></div>
      <div><label>For month</label><input name="period" type="month" value="${e.period || today().slice(0, 7)}"></div>` : ''}
  </form>`, { foot: html`${entry ? html`<button class="btn danger" data-a="del" style="margin-right:auto">${icon('trash-2')} Delete</button>` : ''}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
  $('[data-a=c]', m.el).onclick = m.close;
  wireGlAdd($('select[name=gl_code]', m.el));
  $('[data-a=s]', m.el).onclick = (ev) => busy(ev.target, async () => {
    const f = $('form', m.el); if (!f.reportValidity()) return;
    const body = { ...formData(f), fund, direction: dir };
    if (!body.staff_id) delete body.period;
    if (entry) await PUT('/funds/entries/' + entry.id, body); else await POST('/funds/entries', body);
    m.close(); toast('Saved', 'ok'); onSaved?.();
  });
  $('[data-a=del]', m.el)?.addEventListener('click', async () => {
    if (!(await confirmBox('Delete entry', `Delete this ${fmtMoney(entry.amount)} entry from ${FUND_NAME[fund]}? This cannot be undone.`, 'Delete'))) return;
    try { await api('DELETE', '/funds/entries/' + entry.id); m.close(); toast('Deleted', 'ok'); onSaved?.(); } catch (err) { toast(err.message, 'error'); }
  });
}

// Move money from one GL code to another (Petty cash or Budget). The fund's total does not change.
async function transferForm(fund, onSaved, defDate = today()) {
  const gls = await glList();
  const m = modal(`Transfer between GL codes — ${FUND_NAME[fund]}`, html`<form class="form-grid">
    <div><label>From GL code *</label><select name="from_gl">${glOptions(gls, '', fund === 'budget' ? 'General budget — no GL code' : 'General — no GL code', true)}</select></div>
    <div><label>To GL code *</label><select name="to_gl">${glOptions(gls, '', fund === 'budget' ? 'General budget — no GL code' : 'General — no GL code', true)}</select></div>
    <div><label>Date *</label><input name="date" type="date" required value="${defDate}"></div>
    <div><label>Amount (MVR) *</label><input name="amount" type="number" step="0.01" min="0.01" required></div>
    <div class="full"><label>Note</label><input name="note" maxlength="200" placeholder="e.g. Approved re-allocation"></div>
    <div class="full muted small">${fund === 'budget' ? 'The amount is taken off the first GL code\'s budget and added to the second. The total budget stays the same.' : 'The amount moves from the first GL code to the second. The petty cash balance stays the same.'}</div>
  </form>`, { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Transfer</button>` });
  $('[data-a=c]', m.el).onclick = m.close;
  $$('select', m.el).forEach(wireGlAdd);
  $('[data-a=s]', m.el).onclick = (ev) => busy(ev.target, async () => {
    const f = $('form', m.el); if (!f.reportValidity()) return;
    const b = formData(f);
    if (b.from_gl === b.to_gl) { toast('Choose two different GL codes', 'error'); return; }
    await POST('/funds/transfers', { ...b, fund }); m.close(); toast(`Transferred ${fmtMoney(b.amount)}`, 'ok'); onSaved?.();
  });
}
const glLabel = (code, name, fund) => (code ? `${code}${name ? ' — ' + name : ''}` : fund === 'budget' ? 'General budget' : 'General');
const transfersHtml = (list, { fundCol = false } = {}) => list.length ? html`<div class="table-wrap"><table class="fin-tr"><thead><tr><th>Date</th>${fundCol ? html`<th>Fund</th>` : ''}<th>From GL code</th><th>To GL code</th><th>Note</th><th class="num">Amount</th><th></th></tr></thead><tbody>
  ${list.map((t) => html`<tr><td>${fmtDate(t.date)}</td>${fundCol ? html`<td>${FUND_NAME[t.fund]}</td>` : ''}<td>${glLabel(t.from_gl, t.from_name, t.fund)}</td><td>${glLabel(t.to_gl, t.to_name, t.fund)}</td><td>${t.note || ''}${t.by ? html`<div class="muted small">by ${t.by}</div>` : ''}</td><td class="num"><b>${fmtNum(t.amount)}</b></td>
    <td class="fin-acts">${fundCol ? '' : html`<button class="btn small" data-tr-del="${t.id}" title="Delete transfer">${icon('trash-2')}</button>`}</td></tr>`)}
  </tbody><tfoot><tr><td colspan="${fundCol ? 5 : 4}"><b>Total moved</b></td><td class="num"><b>${fmtNum(money2(list.reduce((a, t) => a + t.amount, 0)))}</b></td><td></td></tr></tfoot></table></div>`
  : html`<div class="panel-body muted">No transfers for these dates.</div>`;
function wireTransferDel(view, list, reload) {
  $$('[data-tr-del]', view).forEach((b) => b.onclick = async () => {
    const t = list.find((x) => x.id === +b.dataset.trDel);
    if (!(await confirmBox('Delete transfer', `Delete the transfer of ${fmtMoney(t.amount)} from ${glLabel(t.from_gl, '', t.fund)} to ${glLabel(t.to_gl, '', t.fund)}? The money goes back to ${glLabel(t.from_gl, '', t.fund)}.`, 'Delete'))) return;
    try { await api('DELETE', '/funds/transfers/' + t.id); toast('Transfer deleted', 'ok'); reload(); } catch (e) { toast(e.message, 'error'); }
  });
}

// The entries table used on each fund page and in the report
const ledgerHtml = (d, { fundCol = false, balance = true } = {}) => d.entries.length ? html`<div class="table-wrap"><table class="fin-ledger"><thead><tr>
    <th>Date</th>${fundCol ? html`<th>Fund</th>` : ''}<th>Details</th><th>GL code</th><th>Voucher</th><th class="num">Money in</th><th class="num">Money out</th>${balance ? html`<th class="num">Balance</th>` : ''}</tr></thead><tbody>
    ${balance && d.opening ? html`<tr class="fin-open"><td>${fmtDate(d.from)}</td>${fundCol ? html`<td></td>` : ''}<td colspan="4"><i>Balance brought forward</i></td><td></td><td class="num"><b>${fmtNum(d.opening)}</b></td></tr>` : ''}
    ${d.entries.map((r) => html`<tr class="${r.pv_no ? '' : 'clickable'}" data-entry="${r.id}">
      <td>${fmtDate(r.date)}</td>${fundCol ? html`<td>${FUND_NAME[r.fund]}</td>` : ''}
      <td>${r.description || (r.pv_no ? '' : '—')}${r.staff_name ? html`<div class="muted small">${r.staff_name}${r.period ? ' · ' + monthLabel(r.period) : ''}</div>` : ''}</td>
      <td>${r.gl_code ? html`${r.gl_code}<div class="muted small">${r.gl_name}</div>` : ''}</td>
      <td>${r.pv_no ? html`<a href="#/pv?open=${encodeURIComponent(r.pv_no)}">${r.pv_no}</a>` : html`<span class="muted small">By hand</span>`}</td>
      <td class="num fin-in">${r.direction === 'in' ? fmtNum(r.amount) : ''}</td><td class="num fin-out">${r.direction === 'out' ? fmtNum(r.amount) : ''}</td>
      ${balance ? html`<td class="num"><b class="${r.balance < 0 ? 'fin-neg' : ''}">${fmtNum(r.balance)}</b></td>` : ''}</tr>`)}
    </tbody><tfoot><tr><td colspan="${fundCol ? 5 : 4}"><b>Total</b></td><td class="num"><b>${fmtNum(d.money_in)}</b></td><td class="num"><b>${fmtNum(d.money_out)}</b></td>${balance ? html`<td class="num"><b>${fmtNum(d.closing)}</b></td>` : ''}</tr></tfoot></table></div>`
  : html`<div class="panel-body muted">No entries for these dates.</div>`;
const ledgerXlsx = (d, title, file, { fundCol = false } = {}) => downloadXLSX(file,
  ['Date', ...(fundCol ? ['Fund'] : []), 'Details', 'Staff', 'GL code', 'GL name', 'Voucher', 'Money in', 'Money out', 'Balance'],
  [...(d.opening ? [[d.from, ...(fundCol ? [''] : []), 'Balance brought forward', '', '', '', '', '', '', d.opening]] : []),
    ...d.entries.map((r) => [r.date, ...(fundCol ? [FUND_NAME[r.fund]] : []), r.description || '', r.staff_name ? `${r.staff_name}${r.period ? ' (' + monthLabel(r.period) + ')' : ''}` : '', r.gl_code || '', r.gl_name || '', r.pv_no || 'By hand',
      r.direction === 'in' ? r.amount : '', r.direction === 'out' ? r.amount : '', r.balance])],
  { title, subtitle: `${fmtDate(d.from)} to ${fmtDate(d.to)} · Money in ${fmtMoney(d.money_in)} · Money out ${fmtMoney(d.money_out)} · Balance ${fmtMoney(d.closing)}`, sheet: 'Entries', totals: ['Money in', 'Money out'], text: ['GL code', 'Voucher'] });

// Money in and out for each GL code, from a list of entries
function glInOut(entries, transfers = []) {
  const by = new Map();
  for (const t of transfers) for (const [k, side, nm] of [[t.from_gl || '', 'tOut', t.from_name], [t.to_gl || '', 'tIn', t.to_name]]) {
    const o = by.get(k) || { gl: k, name: nm || '', in: 0, out: 0, tIn: 0, tOut: 0 };
    o[side] = money2((o[side] || 0) + t.amount); by.set(k, o);
  }
  for (const r of entries) {
    const k = r.gl_code || '';
    const o = by.get(k) || { gl: k, name: r.gl_name || '', in: 0, out: 0, tIn: 0, tOut: 0 };
    o[r.direction === 'in' ? 'in' : 'out'] = money2(o[r.direction === 'in' ? 'in' : 'out'] + r.amount);
    if (!o.name && r.gl_name) o.name = r.gl_name;
    by.set(k, o);
  }
  return [...by.values()].sort((a, b) => (a.gl === '' ? -1 : b.gl === '' ? 1 : a.gl.localeCompare(b.gl)));
}
const money2 = (n) => Math.round(n * 100) / 100;
const GLREP_LABELS = ['Petty cash in', 'Petty cash out', 'Budget in', 'Budget out', 'Staff fund in', 'Staff fund out'];
const glInOutPanel = (rows, title, id, blank = 'General — no GL code') => html`<div class="panel"><div class="panel-head"><h2>${icon('landmark')} ${title}</h2><span class="spacer"></span><button class="btn small" id="${id}">${icon('file-spreadsheet')} Excel</button></div>
  ${rows.length ? html`<div class="table-wrap"><table class="fin-glio"><thead><tr><th>GL code</th><th class="num">Money in</th><th class="num">Money out</th><th class="num">Transferred</th><th class="num">Balance</th></tr></thead><tbody>
  ${rows.map((g) => { const tr = money2((g.tIn || 0) - (g.tOut || 0)), bal = money2(g.in - g.out + tr); return html`<tr><td><b>${g.gl || blank}</b>${g.gl && g.name ? html`<div class="muted small">${g.name}</div>` : ''}</td><td class="num fin-in">${g.in ? fmtNum(g.in) : ''}</td><td class="num fin-out">${g.out ? fmtNum(g.out) : ''}</td><td class="num">${tr ? (tr > 0 ? '+' : '') + fmtNum(tr) : ''}</td><td class="num"><b class="${bal < 0 ? 'fin-neg' : ''}">${fmtNum(bal)}</b></td></tr>`; })}
  </tbody><tfoot><tr><td><b>Total</b></td><td class="num"><b>${fmtNum(money2(rows.reduce((a, g) => a + g.in, 0)))}</b></td><td class="num"><b>${fmtNum(money2(rows.reduce((a, g) => a + g.out, 0)))}</b></td><td class="num"></td><td class="num"><b>${fmtNum(money2(rows.reduce((a, g) => a + g.in - g.out, 0)))}</b></td></tr></tfoot></table></div>`
  : html`<div class="panel-body muted">No entries for these dates.</div>`}</div>`;
const glInOutXlsx = (rows, title, sub, file, blank = 'General — no GL code') => downloadXLSX(file, ['GL code', 'GL name', 'Money in', 'Money out', 'Transferred in', 'Transferred out', 'Balance'],
  rows.map((g) => [g.gl || blank, g.name || '', g.in, g.out, g.tIn || 0, g.tOut || 0, money2(g.in - g.out + (g.tIn || 0) - (g.tOut || 0))]), { title, subtitle: sub, sheet: 'By GL code', totals: ['Money in', 'Money out', 'Transferred in', 'Transferred out', 'Balance'], text: ['GL code'] });

// Count vouchers saved before the funds existed (only when the person asks)
const uncountedNote = (list) => list?.length ? html`<div class="panel fin-note"><div class="panel-body">${icon('info')} <span><b>${list.length} saved voucher${list.length === 1 ? ' is' : 's are'} not counted in the funds yet</b> (saved before the funds were added): ${list.slice(0, 6).map((x) => x.pv_no).join(', ')}${list.length > 6 ? '…' : ''}.</span><button class="btn small" id="finCount">Choose which to count</button></div></div>` : '';
function wireUncounted(view, list, reload) {
  $('#finCount', view)?.addEventListener('click', () => {
    const m = modal('Count earlier vouchers', html`<p class="small muted">Tick the vouchers whose amount should be taken from their fund now. Leave out any that were already paid before you entered the opening balance.</p>
      <div class="table-wrap"><table><thead><tr><th></th><th>PV number</th><th>Date</th><th>Type</th><th>Vendor</th><th class="num">Amount</th></tr></thead><tbody>
      ${list.map((x) => html`<tr><td><input type="checkbox" data-pv="${x.pv_no}" checked></td><td>${x.pv_no}</td><td>${x.date ? fmtDate(x.date) : ''}</td><td>${x.type}</td><td>${x.vendor}</td><td class="num">${fmtNum(x.total)}</td></tr>`)}</tbody></table></div>`,
      { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Count ticked vouchers</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const pv_nos = $$('[data-pv]', m.el).filter((c) => c.checked).map((c) => c.dataset.pv);
      const r = await POST('/funds/uncounted', { pv_nos }); m.close(); toast(`${r.counted} voucher${r.counted === 1 ? '' : 's'} counted`, 'ok'); reload();
    });
  });
}
const yearStart = () => today().slice(0, 4) + '-01-01';
// View-only access to a fund: take away the buttons that change it (the server checks too)
function finReadOnly(view, perm) {
  if (can(perm)) return;
  $$('[data-io], #budAdd, #budTr, #pcTr, [data-tr-del], [data-gl-edit], #sfAll, #sfSave, #sfMonthly, #finLow', view).forEach((x) => x.remove());
  if (!['pv', 'petty_edit', 'budget_edit', 'stafffund_edit'].some(can)) $('#finCount', view)?.remove();
  $$('.sf-amt, #sfDate', view).forEach((x) => { x.disabled = true; });
  $$('tr[data-entry]', view).forEach((tr) => { tr.onclick = null; tr.classList.remove('clickable'); });
  $('.page-head h1', view)?.insertAdjacentHTML('beforeend', ' <span class="badge">View only</span>');
}

// One page for petty cash and the staff fund ledgers (money in / out / running balance)
async function fundPage(view, query, fund) {
  const from = query.get('from') || yearStart(), to = query.get('to') || today();
  let d, sum;
  try { [d, sum] = await Promise.all([GET(`/funds/entries?fund=${fund}&from=${from}&to=${to}`), GET('/funds/summary')]); }
  catch (e) { if (finSetupMissing(e)) { view.innerHTML = html`<div class="page-head"><h1>${FUND_NAME[fund]}</h1></div>${finSetupNote()}`.s; return null; } throw e; }
  const bal = sum[fund].balance, low = fund === 'petty' && sum.config.petty_low && bal < sum.config.petty_low;
  return { d, sum, from, to, bal, low };
}

PAGES.petty = async (view, { query }) => {
  const r = await fundPage(view, query, 'petty'); if (!r) return;
  const { d, sum, from, to, bal, low } = r;
  const trs = (await GET(`/funds/transfers?fund=petty&from=${from}&to=${to}`)).transfers;
  view.innerHTML = html`<div class="page-head"><div><h1>Petty cash</h1><div class="muted small">Money received and spent. Petty Cash payment vouchers are taken off automatically.</div></div><span class="spacer"></span>
      <button class="btn" id="pcTr">${icon('arrow-left-right')} Transfer</button><button class="btn" data-io="out">${icon('arrow-up-from-line')} Money out</button><button class="btn primary" data-io="in">${icon('arrow-down-to-line')} Money in</button></div>
    <div class="fin-cards">
      <div class="fin-card big ${bal < 0 || low ? 'warn' : ''}"><span>Balance now</span><b>${fmtMoney(bal)}</b>${low ? html`<small>${icon('triangle-alert')} Below ${fmtMoney(sum.config.petty_low)}</small>` : bal < 0 ? html`<small>Spent more than received</small>` : html`<small>Received ${fmtMoney(sum.petty.money_in)} · spent ${fmtMoney(sum.petty.money_out)} in total</small>`}</div>
      <div class="fin-card"><span>In, ${fmtDate(from)} – ${fmtDate(to)}</span><b class="fin-in">${fmtMoney(d.money_in)}</b></div>
      <div class="fin-card"><span>Out, ${fmtDate(from)} – ${fmtDate(to)}</span><b class="fin-out">${fmtMoney(d.money_out)}</b></div>
    </div>
    ${uncountedNote(sum.uncounted.filter((x) => /petty/i.test(x.type)))}
    <div class="panel"><div class="panel-head"><h2>${icon('history')} Entries</h2><span class="spacer"></span>${finDates(from, to)}
      <button class="btn small" id="finXls">${icon('file-spreadsheet')} Excel</button><button class="btn small" id="finLow" title="Warn when the balance is low">${icon('bell')} Low balance alert</button></div>
      ${ledgerHtml(d)}</div>
    ${glInOutPanel(glInOut(d.entries, trs), `By GL code, ${fmtDate(from)} – ${fmtDate(to)}`, 'pcGlXls')}
    <div class="panel"><div class="panel-head"><h2>${icon('arrow-left-right')} Transfers between GL codes</h2></div>${transfersHtml(trs)}</div>`.s;
  cardify(view);
  wireFund(view, 'petty', d, from, to, () => route());
  $('#pcTr', view).onclick = () => transferForm('petty', () => route());
  wireTransferDel(view, trs, () => route());
  $('#pcGlXls', view).onclick = () => glInOutXlsx(glInOut(d.entries, trs), 'Petty cash — money in and out by GL code', `${fmtDate(from)} to ${fmtDate(to)}`, `ihc-petty-by-gl-${from}-to-${to}.xlsx`);
  wireUncounted(view, sum.uncounted.filter((x) => /petty/i.test(x.type)), () => route());
  $('#finLow', view).onclick = async () => {
    const m = modal('Low balance alert', html`<form class="form-grid"><div class="full"><label>Warn when petty cash is below (MVR)</label><input name="petty_low" type="number" min="0" step="0.01" value="${sum.config.petty_low || ''}" placeholder="e.g. 1000"></div></form>`,
      { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => { await PUT('/funds/config', { petty_low: $('[name=petty_low]', m.el).value || 0 }); m.close(); route(); });
  };
  finReadOnly(view, 'petty_edit');
};
const finDates = (from, to) => html`<span class="fin-dates"><input type="date" id="finFrom" value="${from}"><span class="muted">to</span><input type="date" id="finTo" value="${to}"></span>`;
function wireFund(view, fund, d, from, to, reload, staff = null) {
  const go = () => { const p = new URLSearchParams(location.hash.split('?')[1] || ''); p.set('from', $('#finFrom', view).value || from); p.set('to', $('#finTo', view).value || to); location.hash = `#/${location.hash.slice(2).split('?')[0]}?${p}`; };
  $('#finFrom', view)?.addEventListener('change', go); $('#finTo', view)?.addEventListener('change', go);
  $$('[data-io]', view).forEach((b) => b.onclick = () => fundEntryForm({ fund, direction: b.dataset.io, staff }, reload));
  $$('[data-entry]', view).forEach((tr) => { const e = d.entries.find((x) => String(x.id) === tr.dataset.entry); if (e && !e.pv_no) tr.onclick = () => fundEntryForm({ fund: fund || e.fund, entry: e, staff }, reload); });
  $('#finXls', view)?.addEventListener('click', () => ledgerXlsx(d, `${FUND_NAME[fund]} — entries`, `ihc-${fund}-${from}-to-${to}.xlsx`));
}

PAGES.budget = async (view, { query }) => {
  const year = +(query.get('year') || thisYear());
  let b, gls, sum;
  let ent, trs;
  try { [b, gls, sum, ent, trs] = await Promise.all([GET('/funds/budget?year=' + year), glList(), GET('/funds/summary?year=' + year), GET(`/funds/entries?fund=budget&from=${year}-01-01&to=${year}-12-31`), GET(`/funds/transfers?fund=budget&from=${year}-01-01&to=${year}-12-31`).then((x) => x.transfers)]); }
  catch (e) { if (finSetupMissing(e)) { view.innerHTML = html`<div class="page-head"><h1>Budget</h1></div>${finSetupNote()}`.s; return; } throw e; }
  const pct = (r) => ((r.available ?? r.allocated) > 0 ? Math.round((r.spent / (r.available ?? r.allocated)) * 100) : r.spent > 0 ? 100 : 0);
  const years = [...new Set([thisYear() - 2, thisYear() - 1, thisYear(), thisYear() + 1, year])].sort();
  view.innerHTML = html`<div class="page-head"><div><h1>Budget ${year}</h1><div class="muted small">Set a general budget, a budget for each GL code, or both. Budget payment vouchers are taken off automatically.</div></div><span class="spacer"></span>
      <select id="budYear" style="width:auto">${years.map((y) => html`<option ${y === year ? raw('selected') : ''}>${y}</option>`)}</select>
      <button class="btn" id="budTr">${icon('arrow-left-right')} Transfer</button><button class="btn" data-io="out">${icon('arrow-up-from-line')} Money out</button><button class="btn primary" id="budAdd">${icon('plus')} Set budget</button></div>
    <div class="fin-cards">
      <div class="fin-card"><span>Budget ${year}</span><b>${fmtMoney(b.allocated)}</b></div>
      <div class="fin-card"><span>Spent</span><b class="fin-out">${fmtMoney(b.spent)}</b><small>${b.allocated ? Math.round((b.spent / b.allocated) * 100) + '% used' : ''}</small></div>
      <div class="fin-card big ${b.remaining < 0 ? 'warn' : ''}"><span>Remaining</span><b>${fmtMoney(b.remaining)}</b></div>
    </div>
    ${uncountedNote(sum.uncounted.filter((x) => /budget/i.test(x.type)))}
    <div class="panel"><div class="panel-head"><h2>${icon('landmark')} By GL code</h2><span class="spacer"></span><button class="btn small" id="budXls">${icon('file-spreadsheet')} Excel</button></div>
      ${b.rows.length ? html`<div class="table-wrap"><table class="fin-budget"><thead><tr><th>GL code</th><th class="num">Budget (money in)</th><th class="num">Transferred</th><th class="num">Spent (money out)</th><th class="num">Remaining</th><th style="width:20%">Used</th><th></th></tr></thead><tbody>
      ${b.rows.map((r) => html`<tr class="${r.under_general ? 'fin-sub' : ''}"><td><b>${r.gl_code || 'General'}</b><div class="muted small">${r.name}${r.note ? ' · ' + r.note : ''}</div></td>
        <td class="num">${r.has_budget && r.allocated ? fmtNum(r.allocated) : '—'}</td><td class="num">${r.transfer ? (r.transfer > 0 ? '+' : '') + fmtNum(r.transfer) : ''}</td><td class="num">${fmtNum(r.spent)}${r.vouchers ? html`<div class="muted small">${r.vouchers} PV${r.vouchers === 1 ? '' : 's'}</div>` : ''}${r.gl_code === '' && r.own_spent !== undefined && r.spent !== r.own_spent ? html`<div class="muted small">incl. GL codes without own budget</div>` : ''}</td>
        <td class="num">${r.under_general ? html`<span class="muted">—</span>` : html`<b class="${r.remaining < 0 ? 'fin-neg' : ''}">${fmtNum(r.remaining)}</b>`}</td>
        <td>${r.under_general ? html`<span class="small muted">Paid from general budget</span>` : html`<div class="fin-bar ${pct(r) >= 100 ? 'over' : pct(r) >= 80 ? 'near' : ''}"><i style="width:${Math.min(100, pct(r))}%"></i></div><span class="small muted">${(r.available ?? r.allocated) > 0 ? pct(r) + '%' : r.spent ? 'No budget set' : ''}</span>`}</td>
        <td class="fin-acts"><button class="btn small" data-gl-edit="${r.gl_code}" title="${r.has_budget ? 'Change budget' : 'Set budget'}">${icon('pencil')}</button><button class="btn small" data-gl-view="${r.gl_code}" title="Vouchers">${icon('eye')}</button></td></tr>`)}
      </tbody><tfoot><tr><td><b>Total</b></td><td class="num"><b>${fmtNum(b.allocated)}</b></td><td></td><td class="num"><b>${fmtNum(b.spent)}</b></td><td class="num"><b>${fmtNum(b.remaining)}</b></td><td colspan="2"></td></tr></tfoot></table></div>`
      : html`<div class="panel-body muted">No budget set for ${year} yet. Press <b>Set budget</b> to add a general budget or an amount for each GL code.</div>`}</div>
    <div class="panel"><div class="panel-head"><h2>${icon('arrow-left-right')} Transfers between GL codes ${year}</h2></div>${transfersHtml(trs)}</div>
    <div class="panel"><div class="panel-head"><h2>${icon('history')} Money out ${year}</h2><span class="muted small">Budget vouchers and payments entered by hand</span><span class="spacer"></span><button class="btn small" id="budEntXls">${icon('file-spreadsheet')} Excel</button></div>
      ${ledgerHtml(ent, { balance: false })}</div>`.s;
  cardify(view);
  $$('[data-io]', view).forEach((x) => x.onclick = () => fundEntryForm({ fund: 'budget', direction: 'out' }, () => route()));
  $$('[data-entry]', view).forEach((tr) => { const e = ent.entries.find((x) => String(x.id) === tr.dataset.entry); if (e && !e.pv_no) tr.onclick = () => fundEntryForm({ fund: 'budget', entry: e }, () => route()); });
  $('#budEntXls', view).onclick = () => ledgerXlsx(ent, `Budget ${year} — money out`, `ihc-budget-money-out-${year}.xlsx`);
  $('#budYear', view).onchange = (e) => { location.hash = '#/budget?year=' + e.target.value; };
  const edit = (gl) => {
    const isEdit = gl !== null, cur = isEdit ? b.rows.find((r) => r.gl_code === gl && r.has_budget) : null;
    const label = (g) => g || 'General budget';
    const m = modal(isEdit ? `Budget ${year} — ${label(gl)}` : `Set budget for ${year}`, html`<form class="form-grid">
      <div class="full"><label>GL code <span class="muted small">(optional)</span></label><select name="gl_code" ${isEdit ? raw('disabled') : ''}>${glOptions(gls, gl || '', 'General budget — no GL code', !isEdit)}</select>
        <div class="muted small" style="margin-top:4px">Leave as “General budget” for one budget for the year. It also covers GL codes that have no budget of their own.</div></div>
      <div><label>Budget for ${year} (MVR) *</label><input name="amount" type="number" min="0" step="0.01" required value="${cur ? cur.allocated : ''}"></div>
      <div><label>Note</label><input name="note" maxlength="200" value="${cur?.note || ''}" placeholder="e.g. Approved budget, supplementary"></div>
    </form>`, { foot: html`${cur && cur.allocated ? html`<button class="btn danger" data-a="del" style="margin-right:auto">${icon('trash-2')} Remove</button>` : ''}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    wireGlAdd($('select[name=gl_code]', m.el));
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('form', m.el); if (!f.reportValidity()) return;
      const fd = formData(f), code = isEdit ? gl : (fd.gl_code === '__add' ? '' : fd.gl_code || '');
      if (!isEdit && b.rows.some((r) => r.gl_code === code && r.has_budget) && !(await confirmBox('Replace budget', `${label(code)} already has a ${year} budget of ${fmtMoney(b.rows.find((r) => r.gl_code === code).allocated)}. Replace it?`, 'Replace'))) return;
      await PUT('/funds/budget', { year, gl_code: code, amount: fd.amount, note: fd.note }); m.close(); toast('Budget saved', 'ok'); route();
    });
    $('[data-a=del]', m.el)?.addEventListener('click', async () => {
      if (!(await confirmBox('Remove budget', `Remove the ${year} budget for ${label(gl)}? Vouchers already paid stay as they are.`, 'Remove'))) return;
      await api('DELETE', `/funds/budget?year=${year}&gl=${encodeURIComponent(gl)}`); m.close(); route();
    });
  };
  $('#budAdd', view).onclick = () => edit(null);
  $('#budTr', view).onclick = () => transferForm('budget', () => route(), String(year) === today().slice(0, 4) ? today() : `${year}-12-31`);
  wireTransferDel(view, trs, () => route());
  $$('[data-gl-edit]', view).forEach((x) => x.onclick = () => edit(x.dataset.glEdit));
  $$('[data-gl-view]', view).forEach((x) => x.onclick = async () => {
    const g = x.dataset.glView, r = b.rows.find((y) => y.gl_code === g);
    const d = await GET(`/funds/entries?fund=budget&from=${year}-01-01&to=${year}-12-31${g === '' && r?.own_spent !== undefined && r.spent !== r.own_spent ? '' : '&gl=' + encodeURIComponent(g || '-')}`);
    if (g === '' && r?.own_spent !== undefined) { const own = new Set(b.rows.filter((y) => y.has_budget && y.gl_code).map((y) => y.gl_code)); d.entries = d.entries.filter((e) => !own.has(e.gl_code || '')); }
    const m = modal(`${g || 'General budget'} ${g && r?.name ? '— ' + r.name : ''} · ${year}`, html`<div class="muted small" style="margin-bottom:8px">Budget ${fmtMoney(r?.allocated)} · spent ${fmtMoney(r?.spent)} · remaining ${fmtMoney(r?.remaining)}</div>${ledgerHtml(d, { balance: false })}`, { wide: true });
    cardify(m.el);
  });
  wireUncounted(view, sum.uncounted.filter((x) => /budget/i.test(x.type)), () => route());
  $('#budXls', view).onclick = () => downloadXLSX(`ihc-budget-${year}.xlsx`, ['GL code', 'GL name', 'Budget', 'Transferred', 'Spent', 'Remaining', 'Used %', 'Vouchers', 'Note'],
    b.rows.map((r) => [r.gl_code || 'General', r.name, r.has_budget ? r.allocated : '', r.transfer || '', r.spent, r.under_general ? '' : r.remaining, (r.available ?? r.allocated) > 0 ? Math.round((r.spent / (r.available ?? r.allocated)) * 1000) / 10 : '', r.vouchers, r.note]),
    { title: `Budget ${year} — by GL code`, subtitle: `Budget ${fmtMoney(b.allocated)} · spent ${fmtMoney(b.spent)} · remaining ${fmtMoney(b.remaining)}`, sheet: `Budget ${year}`, totals: ['Budget', 'Transferred', 'Spent', 'Remaining', 'Vouchers'], text: ['GL code'] });
  finReadOnly(view, 'budget_edit');
};

PAGES.stafffund = async (view, { query }) => {
  const month = query.get('month') || today().slice(0, 7), year = +month.slice(0, 4);
  const r = await fundPage(view, query, 'staff'); if (!r) return;
  const { d, sum, from, to, bal } = r;
  const st = await GET('/funds/staff?year=' + year);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const monthly = st.config.staff_monthly;
  const paidCount = st.staff.filter((s) => s.paid[month]).length;
  const collected = st.staff.reduce((a, s) => a + (s.paid[month] || 0), 0);
  view.innerHTML = html`<div class="page-head"><div><h1>Staff fund</h1><div class="muted small">Staff contributions and spending. Staff Fund payment vouchers are taken off automatically.</div></div><span class="spacer"></span>
      <button class="btn" data-io="out">${icon('arrow-up-from-line')} Money out</button><button class="btn" data-io="in">${icon('arrow-down-to-line')} Other money in</button></div>
    <div class="fin-cards">
      <div class="fin-card big ${bal < 0 ? 'warn' : ''}"><span>Balance now</span><b>${fmtMoney(bal)}</b><small>Received ${fmtMoney(sum.staff.money_in)} · spent ${fmtMoney(sum.staff.money_out)} in total</small></div>
      <div class="fin-card"><span>${monthLabel(month)}</span><b class="fin-in">${fmtMoney(collected)}</b><small>${paidCount} of ${st.staff.length} paid</small></div>
      <div class="fin-card"><span>Monthly contribution</span><b>${monthly ? fmtMoney(monthly) : '—'}</b><small><a href="#" id="sfMonthly">Change</a></small></div>
    </div>
    ${uncountedNote(sum.uncounted.filter((x) => /staff/i.test(x.type)))}
    <div class="panel"><div class="panel-head"><h2>${icon('users')} Contributions — ${monthLabel(month)}</h2><span class="spacer"></span>
        <input type="month" id="sfMonth" value="${month}" style="width:auto"><button class="btn small" id="sfAll">${icon('check')} Everyone paid ${monthly ? fmtMoney(monthly) : ''}</button></div>
      <div class="table-wrap"><table class="fin-contrib"><thead><tr><th>Staff</th><th class="num">Paid for ${monthLabel(month)} (MVR)</th><th>Status</th></tr></thead><tbody>
      ${st.staff.map((s) => html`<tr><td><b>${s.name}</b><div class="muted small">${s.designation}</div></td>
        <td class="num"><input type="number" min="0" step="0.01" class="sf-amt" data-staff="${s.id}" value="${s.paid[month] || ''}" placeholder="${monthly || '0.00'}"></td>
        <td>${s.paid[month] ? html`<span class="badge ok">Paid</span>` : html`<span class="badge">Not paid</span>`}</td></tr>`)}
      </tbody></table></div>
      <div class="panel-body fin-save"><label class="small">Date received <input type="date" id="sfDate" value="${today()}" style="width:auto"></label><button class="btn primary" id="sfSave">${icon('save')} Save contributions</button></div></div>
    <div class="panel"><div class="panel-head"><h2>${icon('calendar-range')} Who has paid — ${year}</h2><span class="spacer"></span><button class="btn small" id="sfYearXls">${icon('file-spreadsheet')} Excel</button></div>
      <div class="table-wrap"><table class="fin-year"><thead><tr><th>Staff</th>${months.map((m) => html`<th class="num">${new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</th>`)}<th class="num">Total</th></tr></thead><tbody>
      ${st.staff.map((s) => html`<tr><td>${s.name}</td>${months.map((m) => html`<td class="num ${s.paid[m] ? 'fin-paid' : ''}">${s.paid[m] ? fmtNum(s.paid[m], 0) : ''}</td>`)}<td class="num"><b>${fmtNum(Object.values(s.paid).reduce((a, x) => a + x, 0))}</b></td></tr>`)}
      </tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h2>${icon('history')} Entries</h2><span class="spacer"></span>${finDates(from, to)}<button class="btn small" id="finXls">${icon('file-spreadsheet')} Excel</button></div>${ledgerHtml(d)}</div>`.s;
  cardify(view);
  wireFund(view, 'staff', d, from, to, () => route(), st.staff);
  wireUncounted(view, sum.uncounted.filter((x) => /staff/i.test(x.type)), () => route());
  $('#sfMonth', view).onchange = (e) => { const p = new URLSearchParams(location.hash.split('?')[1] || ''); p.set('month', e.target.value); location.hash = '#/stafffund?' + p; };
  $('#sfAll', view).onclick = () => { if (!monthly) { toast('Set the monthly contribution first', 'error'); return; } $$('.sf-amt', view).forEach((i) => { if (!i.value) i.value = monthly; }); };
  $('#sfSave', view).onclick = (e) => busy(e.currentTarget, async () => {
    const items = $$('.sf-amt', view).map((i) => ({ staff_id: +i.dataset.staff, amount: i.value || 0 }))
      .filter((it) => Number(it.amount || 0) !== Number(st.staff.find((s) => s.id === it.staff_id).paid[month] || 0));
    if (!items.length) { toast('Nothing changed', 'ok'); return; }
    await POST('/funds/staff', { period: month, date: $('#sfDate', view).value, items }); toast(`${monthLabel(month)} contributions saved`, 'ok'); route();
  });
  $('#sfMonthly', view).onclick = (e) => {
    e.preventDefault();
    const m = modal('Monthly contribution', html`<form class="form-grid"><div class="full"><label>Each staff member pays (MVR a month)</label><input name="staff_monthly" type="number" min="0" step="0.01" value="${monthly || ''}"></div></form>`,
      { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>` });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (ev) => busy(ev.target, async () => { await PUT('/funds/config', { staff_monthly: $('[name=staff_monthly]', m.el).value || 0 }); m.close(); route(); });
  };
  $('#sfYearXls', view).onclick = () => downloadXLSX(`ihc-staff-fund-contributions-${year}.xlsx`, ['Staff', 'Designation', ...months.map(monthLabel), 'Total'],
    st.staff.map((s) => [s.name, s.designation, ...months.map((m) => s.paid[m] || ''), Object.values(s.paid).reduce((a, x) => a + x, 0)]),
    { title: `Staff fund contributions — ${year}`, subtitle: monthly ? `Monthly contribution ${fmtMoney(monthly)}` : '', sheet: `Contributions ${year}`, totals: [...months.map(monthLabel), 'Total'] });
  finReadOnly(view, 'stafffund_edit');
};

PAGES.finreport = async (view, { query }) => {
  const from = query.get('from') || yearStart(), to = query.get('to') || today();
  let all, sp, st, bud, trs;
  try {
    [all, sp, st, bud, trs] = await Promise.all([GET(`/funds/entries?from=${from}&to=${to}`), GET(`/funds/entries?fund=petty&from=${from}&to=${to}`),
      GET(`/funds/entries?fund=staff&from=${from}&to=${to}`), GET('/funds/budget?year=' + to.slice(0, 4)), GET(`/funds/transfers?from=${from}&to=${to}`).then((x) => x.transfers)]);
  } catch (e) { if (finSetupMissing(e)) { view.innerHTML = html`<div class="page-head"><h1>Finance report</h1></div>${finSetupNote()}`.s; return; } throw e; }
  const budOut = all.entries.filter((r) => r.fund === 'budget' && r.direction === 'out').reduce((a, r) => a + r.amount, 0);
  // money in and out by GL code across the funds (budget money in = the budget set for the year)
  const byGl = new Map();
  const glRow = (k, name) => byGl.get(k) || byGl.set(k, { gl: k, name: name || '', pIn: 0, pOut: 0, bIn: 0, bOut: 0, sIn: 0, sOut: 0, tr: 0 }).get(k);
  for (const t of trs) { const a = glRow(t.from_gl || '', t.from_name), z = glRow(t.to_gl || '', t.to_name); a.tr = money2(a.tr - t.amount); z.tr = money2(z.tr + t.amount); }
  for (const r of all.entries) {
    const o = glRow(r.gl_code || '', r.gl_name);
    if (!o.name && r.gl_name) o.name = r.gl_name;
    const key = { petty: 'p', budget: 'b', staff: 's' }[r.fund] + (r.direction === 'in' ? 'In' : 'Out');
    o[key] = money2(o[key] + r.amount);
  }
  for (const r of bud.rows.filter((x) => x.has_budget)) { const o = glRow(r.gl_code || '', r.gl_code ? r.name : ''); o.bIn = money2(o.bIn + r.allocated); }
  const gl = [...byGl.values()].sort((a, b) => (a.gl === '' ? -1 : b.gl === '' ? 1 : a.gl.localeCompare(b.gl)));
  const glIn = (g) => money2(g.pIn + g.bIn + g.sIn), glOut = (g) => money2(g.pOut + g.bOut + g.sOut);
  const sumOf = (k) => money2(gl.reduce((a, g) => a + (typeof k === 'function' ? k(g) : g[k]), 0));
  // vouchers in the period
  const pvMap = new Map();
  for (const r of all.entries.filter((x) => x.pv_no)) { const o = pvMap.get(r.pv_no) || { pv_no: r.pv_no, date: r.date, fund: r.fund, details: r.description || '', gls: [], amount: 0 }; o.amount += r.amount; if (r.gl_code) o.gls.push(r.gl_code); pvMap.set(r.pv_no, o); }
  const pvs = [...pvMap.values()].sort((a, b) => a.pv_no.localeCompare(b.pv_no, undefined, { numeric: true }));
  const row = (name, d) => html`<tr><td><b>${name}</b></td><td class="num">${fmtNum(d.opening)}</td><td class="num fin-in">${fmtNum(d.money_in)}</td><td class="num fin-out">${fmtNum(d.money_out)}</td><td class="num"><b>${fmtNum(d.closing)}</b></td></tr>`;
  view.innerHTML = html`<div class="page-head"><div><h1>Finance report</h1><div class="muted small">Petty cash, budget and staff fund for the dates you choose</div></div><span class="spacer"></span>${finDates(from, to)}
      <span class="btn-row"><button class="btn small" data-x="sum">${icon('file-spreadsheet')} Summary</button><button class="btn small" data-x="gl">${icon('file-spreadsheet')} By GL code</button><button class="btn small" data-x="all">${icon('file-spreadsheet')} All entries</button></span></div>
    <div class="panel"><div class="panel-head"><h2>${icon('wallet')} Summary</h2></div><div class="table-wrap"><table><thead><tr><th>Fund</th><th class="num">Opening</th><th class="num">Money in</th><th class="num">Money out</th><th class="num">Closing</th></tr></thead><tbody>
      ${row('Petty cash', sp)}${row('Staff fund', st)}
      <tr><td><b>Budget ${to.slice(0, 4)}</b><div class="muted small">Budget ${fmtMoney(bud.allocated)} for the year</div></td><td class="num">—</td><td class="num">—</td><td class="num fin-out">${fmtNum(budOut)}</td><td class="num"><b>${fmtNum(bud.remaining)}</b><div class="muted small">remaining for the year</div></td></tr>
    </tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h2>${icon('chart-column')} Money in and out by GL code</h2><span class="muted small">Budget money in is the budget set for ${to.slice(0, 4)}</span></div>${gl.length ? html`<div class="table-wrap"><table class="fin-glrep"><thead>
      <tr><th rowspan="2">GL code</th><th colspan="2" class="c">Petty cash</th><th colspan="2" class="c">Budget</th><th colspan="2" class="c">Staff fund</th><th rowspan="2" class="num">Transferred</th><th colspan="2" class="c">Total</th></tr>
      <tr><th class="num">In</th><th class="num">Out</th><th class="num">In</th><th class="num">Out</th><th class="num">In</th><th class="num">Out</th><th class="num">In</th><th class="num">Out</th></tr></thead><tbody>
      ${gl.map((g) => html`<tr><td><b>${g.gl || 'General — no GL code'}</b>${g.gl && g.name ? html`<div class="muted small">${g.name}</div>` : ''}</td>
        ${[g.pIn, g.pOut, g.bIn, g.bOut, g.sIn, g.sOut].map((v, i) => html`<td class="num ${i % 2 ? 'fin-out' : 'fin-in'}" data-label="${GLREP_LABELS[i]}">${v ? fmtNum(v) : ''}</td>`)}
        <td class="num" data-label="Transferred">${g.tr ? (g.tr > 0 ? '+' : '') + fmtNum(g.tr) : ''}</td>
        <td class="num" data-label="Total in"><b>${fmtNum(glIn(g))}</b></td><td class="num" data-label="Total out"><b>${fmtNum(glOut(g))}</b></td></tr>`)}
      </tbody><tfoot><tr><td data-label=""><b>Total</b></td>${['pIn', 'pOut', 'bIn', 'bOut', 'sIn', 'sOut', 'tr', glIn, glOut].map((k, i) => html`<td class="num" data-label="${[...GLREP_LABELS, 'Transferred', 'Total in', 'Total out'][i]}"><b>${k === 'tr' ? '' : fmtNum(sumOf(k))}</b></td>`)}</tr></tfoot></table></div>` : html`<div class="panel-body muted">No entries in these dates.</div>`}</div>
    <div class="panel"><div class="panel-head"><h2>${icon('arrow-left-right')} Transfers between GL codes (${trs.length})</h2></div>${transfersHtml(trs, { fundCol: true })}</div>
    <div class="panel"><div class="panel-head"><h2>${icon('receipt')} Payment vouchers (${pvs.length})</h2></div>${pvs.length ? html`<div class="table-wrap"><table><thead><tr><th>PV number</th><th>Date</th><th>Fund</th><th>Details</th><th>GL code</th><th class="num">Amount (MVR)</th></tr></thead><tbody>
      ${pvs.map((p) => html`<tr><td><a href="#/pv?open=${encodeURIComponent(p.pv_no)}">${p.pv_no}</a></td><td>${fmtDate(p.date)}</td><td>${FUND_NAME[p.fund]}</td><td>${p.details}</td><td>${p.gls.join(', ')}</td><td class="num">${fmtNum(p.amount)}</td></tr>`)}
      </tbody><tfoot><tr><td colspan="5"><b>Total</b></td><td class="num"><b>${fmtNum(pvs.reduce((a, p) => a + p.amount, 0))}</b></td></tr></tfoot></table></div>` : html`<div class="panel-body muted">No payment vouchers in these dates.</div>`}</div>
    <div class="panel"><div class="panel-head"><h2>${icon('history')} All entries</h2></div>${ledgerHtml(all, { fundCol: true, balance: false })}</div>`.s;
  cardify(view);
  wireFund(view, null, all, from, to, () => route());
  const sub = `${fmtDate(from)} to ${fmtDate(to)}`;
  $('[data-x=sum]', view).onclick = () => downloadXLSX(`ihc-finance-summary-${from}-to-${to}.xlsx`, ['Fund', 'Opening', 'Money in', 'Money out', 'Closing'],
    [['Petty cash', sp.opening, sp.money_in, sp.money_out, sp.closing], ['Staff fund', st.opening, st.money_in, st.money_out, st.closing], [`Budget ${to.slice(0, 4)} (closing = remaining for the year)`, '', '', budOut, bud.remaining]],
    { title: 'Finance report — summary', subtitle: sub, sheet: 'Summary' });
  $('[data-x=gl]', view).onclick = () => downloadXLSX(`ihc-finance-by-gl-${from}-to-${to}.xlsx`, ['GL code', 'GL name', 'Petty cash in', 'Petty cash out', `Budget in (set for ${to.slice(0, 4)})`, 'Budget out', 'Staff fund in', 'Staff fund out', 'Transferred', 'Total in', 'Total out'],
    gl.map((g) => [g.gl || 'General — no GL code', g.name, g.pIn, g.pOut, g.bIn, g.bOut, g.sIn, g.sOut, g.tr, glIn(g), glOut(g)]),
    { title: 'Money in and out by GL code', subtitle: sub, sheet: 'By GL code', totals: ['Petty cash in', 'Petty cash out', `Budget in (set for ${to.slice(0, 4)})`, 'Budget out', 'Staff fund in', 'Staff fund out', 'Total in', 'Total out'], text: ['GL code'] });
  $('[data-x=all]', view).onclick = () => ledgerXlsx(all, 'Finance — all entries', `ihc-finance-entries-${from}-to-${to}.xlsx`, { fundCol: true });
};

// ---------------------------------------------------------------------------
// Work anniversaries — from each staff member's joined date (set in the roster's Staff list)
// ---------------------------------------------------------------------------
// A small banner on the dashboard on anyone's work anniversary
{
  const dash = PAGES.dashboard;
  PAGES.dashboard = async (view, ctx) => {
    await dash(view, ctx);
    if (!can('anniv_view')) return;
    try {
      const [lib, data] = await Promise.all([loadAnniv(), GET('/anniversaries')]);
      const t = today();
      const list = data.staff.filter((s) => s.joined_date).map((s) => ({ ...s, info: lib.serviceInfo(s.joined_date, t) })).filter((s) => s.info.isToday);
      const hero = $('.dash-hero', view);
      if (!list.length || !hero || $('.anv-banner', view)) return;
      hero.insertAdjacentHTML('afterend', html`<a class="anv-banner" href="#/anniversaries">${icon('party-popper')}<span><b>Happy Work Anniversary!</b> ${list.map((s) => `${s.name} (${s.info.nextYears} ${s.info.nextYears === 1 ? 'year' : 'years'})`).join(', ')}</span>${icon('chevron-right')}</a>`.s);
    } catch { /* the dashboard works without it */ }
  };
}

PAGES.anniversaries = async (view) => {
  const [lib, data, photos0] = await Promise.all([loadAnniv(), GET('/anniversaries'), GET('/staff-photos').catch(() => ({}))]);
  const photos = { ...photos0 };
  const t = today();
  let q = '';
  const withDate = data.staff.filter((s) => s.joined_date).map((s) => ({ ...s, info: lib.serviceInfo(s.joined_date, t) }));
  const noDate = data.staff.filter((s) => !s.joined_date);
  const todays = withDate.filter((s) => s.info.isToday);
  const soon = withDate.filter((s) => !s.info.isToday && s.info.daysTo <= 30 && s.info.nextYears > 0).sort((a, b) => a.info.daysTo - b.info.daysTo);
  const face = (s, cls = 'anv-face') => photos[s.id]
    ? html`<img class="${cls}" src="${photos[s.id]}" alt="">`
    : html`<span class="${cls} anv-initials">${s.name.replace(/^(dr\.?|mr\.?|ms\.?|mrs\.?)\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>`;
  const longDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const when = (n) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`);
  const draw = () => {
    const term = q.trim().toLowerCase();
    const list = withDate.filter((s) => !term || [s.name, s.designation, s.roster].join(' ').toLowerCase().includes(term))
      .sort((a, b) => a.info.daysTo - b.info.daysTo || a.name.localeCompare(b.name));
    view.innerHTML = html`<div class="page-head"><div><h1>Work anniversaries</h1><div class="muted small">Celebrating the years our team has given to Inguraidhoo Health Center</div></div></div>
      ${todays.length ? html`<div class="anv-today">${todays.map((s) => html`<div class="anv-hero">
          <div class="anv-confetti" aria-hidden="true"></div>
          <div class="anv-photo">${face(s, 'anv-face big')}<span class="anv-years"><b>${s.info.nextYears}</b>${s.info.nextYears === 1 ? 'year' : 'years'}</span></div>
          <div class="anv-hero-text"><div class="anv-kicker">${icon('party-popper')} Happy Work Anniversary</div>
            <h2>${s.name}</h2><div class="anv-role">${s.designation}</div>
            <p class="anv-words">“${lib.greeting(s.info.nextYears, s.id)}”</p>
            <div class="muted small">With us since ${longDate(s.joined_date)} · ${lib.ordinal(s.info.nextYears)} work anniversary</div>
            <div class="btn-row" style="margin-top:12px"><button class="btn primary" data-card="${s.id}">${icon('sparkles')} Greeting card</button>${data.can_edit_photos ? html`<button class="btn" data-photo="${s.id}">${icon('camera')} Photo</button>` : ''}</div></div>
        </div>`)}</div>`
        : html`<div class="panel anv-none"><div class="panel-body">${icon('party-popper')} <span>No work anniversaries today.${soon[0] ? html` Next: <b>${soon[0].name}</b> — ${lib.ordinal(soon[0].info.nextYears)} anniversary on ${fmtDate(soon[0].info.next)}.` : ''}</span></div></div>`}
      <div class="panel"><div class="panel-head"><h2>${icon('calendar-days')} Coming up — next 30 days</h2></div>
        ${soon.length ? html`<div class="anv-soon">${soon.map((s) => html`<button class="anv-soon-item" data-card="${s.id}">${face(s)}<span class="anv-soon-text"><b>${s.name}</b><span class="muted small">${s.designation}</span></span>
            <span class="anv-soon-when"><b>${lib.ordinal(s.info.nextYears)}</b><span class="small">${fmtDate(s.info.next)} · ${when(s.info.daysTo)}</span></span></button>`)}</div>`
        : html`<div class="panel-body muted">No work anniversaries in the next 30 days.</div>`}</div>
      <div class="panel"><div class="panel-head"><h2>${icon('award')} Years of service</h2><span class="spacer"></span><input type="search" id="anvQ" value="${q}" placeholder="Search name or role…" style="max-width:240px;height:36px"></div>
        <div class="table-wrap"><table class="anv-table"><thead><tr><th></th><th>Name</th><th>Joined</th><th>Service</th><th>Next anniversary</th><th></th></tr></thead><tbody>
        ${list.map((s) => html`<tr><td>${face(s, 'anv-face sm')}</td><td><b>${s.name}</b><div class="muted small">${s.designation} · ${s.roster}</div></td>
          <td>${fmtDate(s.joined_date)}</td><td>${lib.serviceText(s.info)}</td>
          <td>${s.info.nextYears > 0 ? html`${fmtDate(s.info.next)} <span class="badge${s.info.daysTo <= 30 ? ' ok' : ''}">${lib.ordinal(s.info.nextYears)}</span><div class="muted small">${when(s.info.daysTo)}</div>` : '—'}</td>
          <td class="anv-acts">${s.info.nextYears > 0 ? html`<button class="btn small" data-card="${s.id}" title="Greeting card">${icon('sparkles')}</button>` : ''}${data.can_edit_photos ? html`<button class="btn small" data-photo="${s.id}" title="Photo">${icon('camera')}</button>` : ''}</td></tr>`)}
        </tbody></table></div></div>
      ${noDate.length ? html`<div class="panel"><div class="panel-head"><h2>${icon('circle-alert')} Joined date missing (${noDate.length})</h2></div><div class="panel-body small">
        ${noDate.map((s) => s.name).join(', ')}.<div class="muted" style="margin-top:6px">Add the joined date in <b>Staff list</b> on the roster page (or in Leave balance) and they will appear here.</div></div></div>` : ''}`.s;
    cardify(view);
    const qi = $('#anvQ', view);
    qi.oninput = () => { q = qi.value; const pos = qi.selectionStart; draw(); const q2 = $('#anvQ', view); q2.focus(); q2.setSelectionRange(pos, pos); };
    $$('[data-card]', view).forEach((b) => b.onclick = () => openCard(withDate.find((s) => String(s.id) === b.dataset.card)));
    $$('[data-photo]', view).forEach((b) => b.onclick = () => photoDialog(data.staff.find((s) => String(s.id) === b.dataset.photo)));
  };
  const cardBlob = (cv) => new Promise((res) => cv.toBlob(res, 'image/png'));
  // The greeting card, with options to make it your own: colours, size, words, photo
  const openCard = async (s) => {
    const years = s.info.nextYears;
    const words = lib.greetingsFor(years);
    const saved = lsGet('ihc_card_style', {}) || {};
    const fresh = () => ({ theme: saved.theme || 'teal', size: saved.size || 'portrait', heading: 'Happy Work Anniversary',
      message: lib.greeting(years, s.id), footer: '', showPhoto: true, showYears: true, confetti: saved.confetti !== false, photo: photos[s.id] || null });
    let o = fresh(), wi = words.indexOf(o.message), cv = null, timer;
    const file = () => `Work-anniversary_${s.name.replace(/[^\w-]+/g, '-')}_${years}-years.png`;
    const m = modal(`${s.name} — ${lib.ordinal(years)} work anniversary`, html`<div class="anv-editor">
        <div class="anv-opts">
          <label class="field"><span>Colour</span><div class="anv-swatches">${Object.entries(lib.CARD_THEMES).map(([k, t]) => html`<button type="button" class="anv-sw" data-theme="${k}" title="${t.label}" style="background:linear-gradient(135deg, ${t.bg[0]}, ${t.bg[2]})"></button>`)}</div></label>
          <label class="field"><span>Size</span><select data-o="size">${Object.entries(lib.CARD_SIZES).map(([k, z]) => html`<option value="${k}">${z.label}</option>`)}</select></label>
          <label class="field"><span>Heading</span><input data-o="heading" maxlength="40"></label>
          <label class="field"><span>Message</span><textarea data-o="message" rows="5" maxlength="400"></textarea></label>
          <button type="button" class="btn small" data-a="words">${icon('refresh-cw')} Other wording</button>
          <label class="field"><span>Bottom line</span><input data-o="footer" maxlength="90" placeholder="${lib.defaultFooter(s.joined_date)}"></label>
          <div class="anv-checks">
            <label><input type="checkbox" data-o="showPhoto"> Photo</label>
            <label><input type="checkbox" data-o="showYears"> Years badge</label>
            <label><input type="checkbox" data-o="confetti"> Confetti</label>
          </div>
          <div class="btn-row"><button type="button" class="btn small" data-a="photo">${icon('camera')} Another photo for this card</button><button type="button" class="btn small" data-a="reset">${icon('undo-2')} Reset</button></div>
          <input type="file" accept="image/*" data-a="file" hidden>
          <div class="muted small">Changes here are only for this card. The staff photo saved on the page stays the same.</div>
        </div>
        <div class="anv-preview"></div>
      </div>
      <p class="muted small" style="margin-top:8px">${s.info.isToday ? 'Today!' : `${fmtDate(s.info.next)} · ${when(s.info.daysTo)}.`} Share it on WhatsApp or Viber, or download it to print.</p>`, {
      wide: true,
      foot: html`<button class="btn" data-a="dl">${icon('download')} Download</button>${navigator.share ? html`<button class="btn primary" data-a="share">${icon('share-2')} Share</button>` : ''}` });
    const el = m.el, prev = $('.anv-preview', el);
    const fill = () => {
      $$('[data-o]', el).forEach((f) => { const v = o[f.dataset.o]; if (f.type === 'checkbox') f.checked = !!v; else f.value = v ?? ''; });
      $$('.anv-sw', el).forEach((b) => b.classList.toggle('on', b.dataset.theme === o.theme));
    };
    const render = async () => {
      const c = await lib.annivCard({ name: s.name, designation: s.designation, joined: s.joined_date, years, ...o });
      c.className = 'anv-canvas'; prev.replaceChildren(c); cv = c;
      lsSet('ihc_card_style', { theme: o.theme, size: o.size, confetti: o.confetti });
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(render, 200); };
    $$('[data-o]', el).forEach((f) => f.addEventListener(f.type === 'checkbox' || f.tagName === 'SELECT' ? 'change' : 'input', () => {
      o[f.dataset.o] = f.type === 'checkbox' ? f.checked : f.value; later();
    }));
    $$('.anv-sw', el).forEach((b) => b.onclick = () => { o.theme = b.dataset.theme; fill(); render(); });
    $('[data-a=words]', el).onclick = () => { wi = (wi + 1) % words.length; o.message = words[wi]; fill(); render(); };
    $('[data-a=reset]', el).onclick = () => { o = { ...fresh(), theme: o.theme, size: o.size }; wi = words.indexOf(o.message); fill(); render(); };
    const fin = $('[data-a=file]', el);
    $('[data-a=photo]', el).onclick = () => fin.click();
    fin.onchange = async () => { try { o.photo = await lib.photoFromFile(fin.files[0]); o.showPhoto = true; fill(); render(); } catch (e) { toast(e.message, 'error'); } };
    $('[data-a=dl]', el).onclick = async () => saveBlob(await cardBlob(cv), file());
    $('[data-a=share]', el)?.addEventListener('click', async () => {
      const f = new File([await cardBlob(cv)], file(), { type: 'image/png' });
      try {
        if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: o.heading || 'Happy Work Anniversary', text: `${o.heading || 'Happy Work Anniversary'}, ${s.name}! ${o.message}` });
        else saveBlob(f, file());
      } catch (e) { if (e?.name !== 'AbortError') saveBlob(f, file()); }
    });
    fill(); await render();
  };
  const photoDialog = (s) => {
    const m = modal(`Photo — ${s.name}`, html`<div class="anv-photo-edit">${face(s, 'anv-face big')}</div>
      <p class="muted small">Choose a clear photo of the face. It is cropped to a square and made small before saving.</p>
      <input type="file" accept="image/*" id="anvFile" hidden>`, {
      foot: html`${photos[s.id] ? html`<button class="btn danger" data-a="del" style="margin-right:auto">${icon('trash-2')} Remove photo</button>` : ''}<button class="btn primary" data-a="pick">${icon('camera')} Choose photo</button>` });
    const inp = $('#anvFile', m.el);
    $('[data-a=pick]', m.el).onclick = () => inp.click();
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try {
        const photo = await lib.photoFromFile(f);
        await api('PUT', `/staff-photo/${s.id}`, { photo });
        photos[s.id] = photo; m.close(); toast(`Photo saved for ${s.name}`, 'ok'); draw();
      } catch (e) { toast(e.message, 'error'); }
    };
    $('[data-a=del]', m.el)?.addEventListener('click', async () => {
      if (!(await confirmBox('Remove photo', `Remove ${s.name}'s photo?`, 'Remove'))) return;
      try { await api('DELETE', `/staff-photo/${s.id}`); delete photos[s.id]; m.close(); toast('Photo removed', 'ok'); draw(); } catch (e) { toast(e.message, 'error'); }
    });
  };
  draw();
};

// ---------------------------------------------------------------------------
// Settings & users (admin)
// ---------------------------------------------------------------------------
PAGES.settings = async (view, { query }) => {
  if (!can('settings')) throw new Error('You do not have access to settings');
  const meta = await loadMeta(true);
  const ua = can('admin') ? await GET('/users') : null;
  const users = ua && ua.users;
  const st = meta.settings;
  const SECTIONS = [
    ['general', 'sliders-horizontal', 'General settings'],
    ['center', 'building-2', 'Health centre information'],
    ['account', 'user-round', 'User account'],
    ['appearance', 'palette', 'Appearance'],
    ['notifications', 'bell', 'Notifications'],
    ['security', 'shield-check', 'Security & staff accounts'],
    ['data', 'database', 'Data management'],
    ['about', 'info', 'About application'],
  ];
  let tab = SECTIONS.some((x) => x[0] === query.get('tab')) ? query.get('tab') : 'general';
  const theme = getTheme();
  view.innerHTML = html`<div class="page-head"><div><h1>Settings</h1><div class="muted small">Manage the health centre details, staff accounts, lists and how the app looks.</div></div></div>
    <div class="set-layout">
      <nav class="panel set-nav" aria-label="Settings sections">${SECTIONS.map(([k, ic, l]) => html`<button type="button" data-sec="${k}">${icon(ic)} ${l}</button>`)}</nav>
      <div>
        <section class="set-sec" data-s="general">
          <div class="grid grid-2">
            <div class="panel"><div class="panel-head"><h2>${icon('building-2')} Departments / units</h2><span class="spacer"></span><button class="btn small" id="adddept">${icon('plus')} Add</button></div>
              <div class="table-wrap"><table class="no-cards"><tbody>${meta.departments.map((d) => html`<tr class="clickable" data-did="${d.id}"><td>${d.name}</td><td class="num">${d.active ? html`<span class="badge ok">Active</span>` : html`<span class="badge">Inactive</span>`}</td></tr>`)}</tbody></table></div></div>
            <div class="panel"><div class="panel-head"><h2>${icon('tag')} Item categories</h2><span class="spacer"></span><button class="btn small" id="addcat">${icon('plus')} Add</button></div>
              <div class="table-wrap"><table class="no-cards"><tbody>${meta.categories.filter((c) => c.kind !== 'equipment').map((c) => html`<tr class="clickable" data-cid="${c.id}"><td>${c.name}</td><td class="small muted num">${KINDS[c.kind]}</td></tr>`)}</tbody></table></div></div>
            <div class="panel"><div class="panel-head"><h2>${icon('stethoscope')} Equipment categories</h2><span class="spacer"></span><button class="btn small" id="addeqcat">${icon('plus')} Add</button></div>
              <div class="panel-body small muted" style="padding-bottom:0">Used to group the Equipment register (and equipment stock items).</div>
              <div class="table-wrap"><table class="no-cards"><tbody>${meta.categories.filter((c) => c.kind === 'equipment').map((c) => html`<tr class="clickable" data-cid="${c.id}"><td>${c.name}</td><td class="small muted num">${meta.asset_counts?.[c.id] ?? ''}</td></tr>`)}</tbody></table></div></div>
          </div>
          <div class="panel" id="holPanel"></div>
        </section>
        <section class="set-sec" data-s="center">
          <div class="panel"><div class="panel-head"><h2>${icon('building-2')} Health centre information</h2></div><div class="panel-body">
            <form id="sf" class="form-grid">
              <div class="full"><label>Name</label><input name="center_name" value="${st.center_name}"></div>
              <div class="full"><label>Address (shown on printed reports and exports)</label><input name="center_address" value="${st.center_address || ''}"></div>
              <div class="full"><button class="btn primary" type="submit">${icon('check')} Save</button></div>
            </form></div></div>
        </section>
        <section class="set-sec" data-s="account">
          <div class="panel"><div class="panel-head"><h2>${icon('user-round')} Your account</h2></div><div class="panel-body">
            <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><span class="avatar" style="width:52px;height:52px;font-size:1rem">${initials(S.user.full_name)}</span>
              <div style="flex:1;min-width:180px"><strong>${S.user.full_name}</strong><div class="small muted">${roleName()} · ${S.user.username}</div></div>
              <a class="btn" href="#/account">${icon('key-round')} Profile &amp; password</a></div></div></div>
        </section>
        <section class="set-sec" data-s="appearance">
          <div class="panel"><div class="panel-head"><h2>${icon('palette')} Appearance</h2></div><div class="panel-body">
            <p class="small muted" style="margin-top:0">Choose how the app looks on this device. This is saved in this browser only.</p>
            <div class="theme-pick">${[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Same as device']].map(([k, l]) => html`<button type="button" data-theme-pick="${k}" class="${theme === k ? 'active' : ''}"><span class="sw ${k}"></span>${l}</button>`)}</div>
          </div></div>
        </section>
        <section class="set-sec" data-s="notifications">
          <div class="panel"><div class="panel-head"><h2>${icon('bell')} Notifications</h2></div><div class="panel-body">
            <form id="nf" class="form-grid">
              <div><label>Expiry warning (days)</label><input name="expiry_warning_days" type="number" min="1" max="730" value="${st.expiry_warning_days}">
                <div class="field-hint">Batches expiring within this many days are shown as alerts on the dashboard, in Alerts and in stock lists.</div></div>
              <div class="full"><button class="btn primary" type="submit">${icon('check')} Save</button></div>
            </form>
            <div class="info-box" style="margin-top:16px">Alerts are also raised for out-of-stock items, items at or below their reorder level, expired batches, and equipment that is under repair or due for service within 30 days.</div>
          </div></div>
        </section>
        <section class="set-sec" data-s="security">
          <div class="panel"><div class="panel-head"><h2>${icon('shield-check')} Access</h2></div><div class="panel-body small">
            <p style="margin-top:0">Each staff account has its own access list. Open an account to choose exactly what that person can see and change: stock, equipment, each duty roster (view or edit), leave balances, reports and settings.</p>
            <p style="margin-bottom:0"><strong>Administrators</strong> can do everything, including managing staff accounts and deleting items. Accounts are locked after repeated wrong passwords; an administrator can unlock them here.</p></div></div>
          ${users ? html`<div class="panel"><div class="panel-head"><h2>${icon('users')} Staff accounts</h2><span class="spacer"></span><button class="btn primary" id="adduser">${icon('plus')} Add user</button></div>
            <div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th><th>Access</th><th>Status</th><th>Last sign-in</th></tr></thead><tbody>
            ${users.map((u) => html`<tr class="clickable" data-uid="${u.id}"><td><div style="display:flex;gap:10px;align-items:center"><span class="avatar" style="width:32px;height:32px;font-size:.72rem">${initials(u.full_name)}</span><div><strong>${u.full_name}</strong><div class="small muted">${u.designation || ''}</div></div></div></td><td>${u.username}</td><td class="small">${accessSummary(u, ua.sections)}</td>
              <td>${!u.active ? html`<span class="badge">Disabled</span>` : u.locked ? html`<span class="badge bad">Locked</span>` : html`<span class="badge ok">Active</span>`}</td><td class="small muted">${u.last_login_at ? fmtDateTime(u.last_login_at) : 'Never'}</td></tr>`)}
            </tbody></table></div></div>` : html`<div class="panel"><div class="empty">Only administrators can manage staff accounts.</div></div>`}
        </section>
        <section class="set-sec" data-s="data">
          ${can('admin') ? html`<div class="panel" id="bkPanel"><div class="panel-head"><h2>${icon('hard-drive-download')} Full backup</h2></div><div class="panel-body">
            <p class="small muted" style="margin-top:0">Downloads <b>everything</b> in the app as one file: stock, batches and transactions, equipment, staff, rosters, leave and leave plans, payment vouchers, petty cash, budget, staff fund, settings and staff accounts (without passwords). Keep it somewhere safe outside the app — the centre's computer, a USB drive or Google Drive. Make one at least once a week.</p>
            ${backupLine(st)}
            <div class="btn-row"><button class="btn primary" id="bkGo">${icon('download')} Download full backup</button></div>
            <p class="small muted" style="margin-bottom:0">The file (.json) is for restoring the data if something goes wrong; it is not meant to be opened in Excel. For reading, use the Excel downloads below.</p>
          </div></div>` : ''}
          <div class="panel"><div class="panel-head"><h2>${icon('database')} Data management</h2></div><div class="panel-body">
            <p class="small muted" style="margin-top:0">All records are kept in the health centre's secure database. Download Excel copies from these pages:</p>
            <div class="list" style="border:1px solid var(--line);border-radius:12px;overflow:hidden">
              ${[[can('stock_view'), '#/items', 'package', 'Stock items', 'Every item with stock, reorder level and expiry'],
                [can('stock_view'), '#/movements', 'arrow-left-right', 'Transactions', 'Receipts, issues, adjustments and disposals by date'],
                [can('equipment_view'), '#/assets', 'stethoscope', 'Equipment register', 'All registered equipment'],
                [can('reports'), '#/reports', 'chart-column', 'Reports', 'Stock on hand, consumption, expiry and reorder list'],
                [canAnyRoster(), `#/roster/${firstRoster() || 'hca'}`, 'calendar-days', 'Duty rosters', 'Weekly roster as Excel or PDF'],
                [can('leave_view'), '#/leave', 'plane', 'Leave balance', 'Leave taken and left for every staff member']].filter((x) => x[0]).map(([, href, ic, l, sub]) => html`<a class="list-row" href="${href}"><span class="lr-ico">${icon(ic)}</span><div class="lr-main"><strong>${l}</strong><span>${sub}</span></div>${icon('chevron-right')}</a>`)}
            </div></div></div>
          <div class="panel"><div class="panel-head"><h2>${icon('wifi-off')} Offline viewing on this device</h2></div><div class="panel-body">
            <p class="small muted" style="margin-top:0">Screens you open while online are saved on this device, so they can still be read without internet (stock, transactions, equipment, rosters, leave and reports). Changes need a connection. Saved data is deleted when you sign out.</p>
            <div class="btn-row"><button class="btn" id="offPrep">${icon('download')} Save main screens now</button><button class="btn danger" id="offClear">${icon('trash-2')} Remove saved data from this device</button></div>
          </div></div>
        </section>
        <section class="set-sec" data-s="about">
          <div class="panel"><div class="panel-head"><h2>${icon('info')} About this application</h2></div><div class="panel-body">
            <div style="display:flex;gap:14px;align-items:center;margin-bottom:16px"><div class="brand-mark" style="width:56px;height:56px;border:1px solid var(--line)"><img src="/img/ihc-logo.png" alt=""></div>
              <div><strong>${st.center_name}</strong><div class="small muted">Inventory, equipment, duty roster &amp; leave management</div></div></div>
            <dl class="about-grid"><dt>Address</dt><dd>${st.center_address || '—'}</dd><dt>Signed in as</dt><dd>${S.user.full_name} (${S.user.username})</dd>
              <dt>Departments / units</dt><dd>${meta.departments.length}</dd><dt>Item categories</dt><dd>${meta.categories.length}</dd><dt>Suppliers</dt><dd>${meta.suppliers.length}</dd>
              <dt>Time zone</dt><dd>Maldives (UTC+05:00)</dd></dl>
          </div></div>
        </section>
      </div>
    </div>`.s;
  const show = (k) => {
    tab = k;
    $$('[data-sec]', view).forEach((b) => b.classList.toggle('active', b.dataset.sec === k));
    $$('.set-sec', view).forEach((s) => s.classList.toggle('hidden', s.dataset.s !== k));
    history.replaceState(null, '', `#/settings?tab=${k}`);
  };
  $$('[data-sec]', view).forEach((b) => b.onclick = () => show(b.dataset.sec));
  show(tab);
  holidaysPanel($('#holPanel', view));
  $$('[data-theme-pick]', view).forEach((b) => b.onclick = () => { setTheme(b.dataset.themePick); S.themeIcon?.(); $$('[data-theme-pick]', view).forEach((x) => x.classList.toggle('active', x === b)); toast('Appearance updated', 'ok'); });
  const saveSettings = (e) => { e.preventDefault(); busy($('button', e.target), async () => { await PUT('/settings', formData(e.target)); await loadMeta(true); toast('Settings saved', 'ok'); dashCache = null; renderShell(); route(); }); };
  $('#sf').onsubmit = saveSettings;
  $('#bkGo')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const d = await GET('/backup');
    const rows = Object.values(d.tables).reduce((a, t) => a + t.count, 0);
    saveBlob(new Blob([JSON.stringify(d)], { type: 'application/json' }), `ihc-backup-${today()}.json`);
    S.settings.backup_last = JSON.stringify({ at: d.created_at, by: d.created_by });
    const line = $('#bkLine'); if (line) line.outerHTML = backupLine(S.settings).s;
    toast(`Backup downloaded: ${Object.keys(d.tables).length} tables, ${rows.toLocaleString()} records`, 'ok');
    refreshAlertCount?.();
  }));
  $('#offPrep').onclick = (e) => busy(e.currentTarget, async () => { const n = await prepareOffline(true); toast(n ? `${n} screens saved for offline use` : 'Could not save — check the internet connection', n ? 'ok' : 'error'); });
  $('#offClear').onclick = async () => { if (await confirmBox('Remove saved data', 'Remove the offline copies of screens from this device? Your records in the system are not affected.', 'Remove')) { await clearOfflineData(); toast('Saved offline data removed from this device', 'ok'); } };
  $('#nf').onsubmit = saveSettings;
  if (users) {
    $('#adduser').onclick = () => userForm(null, ua);
    $$('[data-uid]', view).forEach((tr) => tr.onclick = () => userForm(users.find((u) => String(u.id) === tr.dataset.uid), ua));
  }
  const simple = (kind, rec, fixedKind) => {
    const isDept = kind === 'departments';
    const eq = fixedKind === 'equipment' || rec?.kind === 'equipment';
    const m = modal(`${rec ? 'Edit' : 'Add'} ${isDept ? 'department' : eq ? 'equipment category' : 'category'}`, html`<form class="form-grid">
      <div class="full"><label>Name *</label><input name="name" required value="${rec?.name || ''}"></div>
      ${isDept ? (rec ? html`<div class="full"><label class="check"><input type="checkbox" name="active" ${rec.active ? raw('checked') : ''}> Active</label></div>` : '')
        : eq ? html`<input type="hidden" name="kind" value="equipment">`
        : html`<div class="full"><label>Type *</label><select name="kind">${Object.entries(KINDS).filter(([k]) => k !== 'equipment' || rec).map(([k, l]) => html`<option value="${k}" ${rec?.kind === k ? raw('selected') : ''}>${l}</option>`)}</select></div>`}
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
      await loadMeta(true); m.close(); toast('Saved', 'ok'); route();
    });
  };
  $('#adddept').onclick = () => simple('departments');
  $('#addcat').onclick = () => simple('categories');
  $('#addeqcat').onclick = () => simple('categories', null, 'equipment');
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
        <p class="small muted">Annual leave on a public holiday is not deducted for local staff. For <b>foreign staff</b> it is not deducted only on Fridays and the holidays ticked under “Foreign staff”; Saturdays and every other holiday are deducted.</p>
        <form id="holAdd" class="hol-add"><input type="date" name="date" required aria-label="Date"><input name="name" required maxlength="80" placeholder="Holiday name, e.g. Eid-ul Fithr"><button class="btn primary">${icon('plus')} Add</button></form>
        <div class="table-wrap"><table><thead><tr><th>Date</th><th>Day</th><th>Holiday</th><th>Foreign staff</th><th></th></tr></thead><tbody>
        ${list.length ? list.map((h) => html`<tr><td class="nowrap">${fmtDate(h.date)}</td><td>${DOW[dayIndex(h.date)]}</td><td>${h.name}</td>
          <td><label class="check small" title="Ticked: annual leave on this day is not deducted for foreign staff"><input type="checkbox" data-hff="${h.date}" ${h.foreign_free ? raw('checked') : ''}> ${h.foreign_free ? 'Not deducted' : 'Deducted'}</label></td><td><button class="btn small" data-hdel="${h.date}" aria-label="Remove ${h.name}">Remove</button></td></tr>`)
          : html`<tr><td colspan="5" class="empty">No holidays entered for ${year}.</td></tr>`}
        </tbody></table></div></div>`.s;
    $('#holYear', box).onchange = (e) => { year = e.target.value; draw(); };
    $('#holAdd', box).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy($('button', f), async () => {
      if (holidays.some((h) => h.date === f.date.value) && !(await confirmBox('Replace holiday', `${fmtDate(f.date.value)} already has a holiday. Replace it?`, 'Replace'))) return;
      await save([...holidays.filter((h) => h.date !== f.date.value), { date: f.date.value, name: f.name.value.trim() }]);
    }); };
    $$('[data-hdel]', box).forEach((b) => b.onclick = () => busy(b, () => save(holidays.filter((h) => h.date !== b.dataset.hdel))));
    $$('[data-hff]', box).forEach((c) => c.onchange = () => save(holidays.map((h) => (h.date === c.dataset.hff ? { ...h, foreign_free: c.checked, foreign_set: true } : h))));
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
  for (const k of ['staff_edit', 'staff_view']) if (p.has(k)) { parts.push(PERM_SHORT[k]); break; }
  if (p.has('leaveplan_view')) parts.push('Leave plan' + (p.has('leaveplan_approve') ? ' (approve)' : p.has('leaveplan_edit') ? ' (plan)' : ''));
  for (const k of ['anniv_edit', 'anniv_view']) if (p.has(k)) { parts.push(PERM_SHORT[k]); break; }
  const fin = [p.has('pv') && 'Vouchers', ...['petty', 'budget', 'stafffund'].filter((k) => p.has(k + '_view')).map((k) => PERM_SHORT[k + '_view'] + (p.has(k + '_edit') ? ' (edit)' : '')), p.has('fin_report') && 'Report'].filter(Boolean);
  if (fin.length) parts.push('Finance: ' + fin.join(', '));
  return parts.length ? parts.join(' · ') : html`<span class="muted">No access yet</span>`;
}

// Access suggested for a designation: the roster it belongs to, plus everyday stock and equipment use
function suggestedPerms(sections) {
  return ['stock_view', 'stock_issue', 'equipment_view', 'equipment_log', 'leave_view', 'leaveplan_view', 'anniv_view', 'staff_view', ...sections.map((s) => 'roster_view_' + s)];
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
        ${[...PERM_GROUPS, ...uncoveredPages()].map((g) => html`<fieldset class="${g.wide ? 'access-wide' : ''}"><legend>${g.name}</legend>
          ${g.roster ? html`<table class="access-roster"><thead><tr><th></th><th>View</th><th>Edit</th></tr></thead><tbody>
            ${Object.entries(sections).map(([k, n]) => html`<tr><td>${n}</td><td><input type="checkbox" data-perm="roster_view_${k}" aria-label="View ${n} roster" ${ck('roster_view_' + k)}></td><td><input type="checkbox" data-perm="roster_edit_${k}" aria-label="Edit ${n} roster" ${ck('roster_edit_' + k)}></td></tr>`)}
          </tbody></table>`
          : g.rows ? html`<div class="access-fin"><table class="access-roster"><thead><tr><th></th><th>View</th><th>Edit</th></tr></thead><tbody>
            ${g.rows.map(([k, n]) => html`<tr><td>${n}</td><td><input type="checkbox" data-perm="${k}_view" aria-label="View ${n}" ${ck(k + '_view')}></td><td><input type="checkbox" data-perm="${k}_edit" aria-label="Edit ${n}" ${ck(k + '_edit')}></td></tr>`)}
          </tbody></table><div>${g.perms.map(([k, l]) => html`<label class="check"><input type="checkbox" data-perm="${k}" ${ck(k)}> ${l}</label>`)}</div></div>`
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
    anniv_edit: 'anniv_view', staff_edit: 'staff_view', leaveplan_edit: 'leaveplan_view', leaveplan_approve: 'leaveplan_view', petty_edit: 'petty_view', budget_edit: 'budget_view', stafffund_edit: 'stafffund_view',
    ...Object.fromEntries(Object.keys(sections).map((k) => ['roster_edit_' + k, 'roster_view_' + k])) };
  boxes.forEach((b) => b.addEventListener('change', () => {
    const k = b.dataset.perm;
    if (b.checked && NEEDS[k]) box(NEEDS[k]).checked = true;
    if (!b.checked) Object.entries(NEEDS).forEach(([dep, base]) => { if (base === k) box(dep).checked = false; });
  }));
  $$('[data-q]', m.el).forEach((btn) => btn.onclick = () => {
    const q = btn.dataset.q;
    adminBox.checked = false; syncAdmin();
    boxes.forEach((b) => { b.checked = q === 'all' || (q === 'view' && (/_view(_|$)/.test(b.dataset.perm) || ['reports', 'fin_report'].includes(b.dataset.perm))); });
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
// Staff not on a duty roster are shown in two groups (chosen on the Staff page)
const STAFF_GROUPS = { admin: 'Administrative', ph: 'Public health' };
const noRoster = (sec) => !!STAFF_GROUPS[sec] || sec === 'other';
const groupOptions = (sel) => Object.entries(STAFF_GROUPS).map(([k, l]) => html`<option value="${k}" ${k === sel ? raw('selected') : ''}>${l}</option>`);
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
    g.people.forEach((p, i) => rows.push({ kind: 'staff', key: 's' + p.id, name: p.name, designation: g.designation, groupStart: i === 0, groupSize: g.people.length, inactive: !p.active, joined: p.joined_date || '' }));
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
    if (preJoin(d, r, d.days[i])) { out.push(html`<td class="r-nj" title="${joinedTitle(r)}"></td>`); i++; continue; }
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
// A staff box before the person's joined date: shown greyed out and cannot be filled (unless something is already in it).
const preJoin = (d, r, day) => r.kind === 'staff' && r.joined && day < r.joined && !(d.cells[r.key]?.[day]);
const joinedTitle = (r) => `Joined on ${fmtDate(r.joined)}`;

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
        ${d.days.map((day) => html`<th class="${dayIndex(day) === 5 ? 'r-fri-h' : ''} ${holidayOf(d, day) ? 'r-hol-h' : ''} ${day === today() ? 'r-today-h' : ''}" title="${holidayOf(d, day)?.name || ''}">${rosterHeadDate(day)}</th>`)}</tr>
        <tr>${d.days.map((day) => html`<th class="${dayIndex(day) === 5 ? 'r-fri-h' : ''} ${holidayOf(d, day) ? 'r-hol-h' : ''} ${day === today() ? 'r-today-h' : ''}" title="${holidayOf(d, day)?.name || ''}">${DOW[dayIndex(day)]}</th>`)}</tr></thead>
      <tbody>${rows.length ? rows.map((r, ri) => html`<tr class="${r.kind === 'extra' ? 'r-extra' : ''} ${r.oncall ? 'r-ocrow' : ''} ${ri && (r.groupStart || r.labelSpan) ? 'r-gstart' : ''}">
        ${r.kind === 'staff'
          ? html`${r.groupStart ? html`<td rowspan="${r.groupSize}" class="r-des">${r.designation}</td>` : ''}
                 <td class="r-name">${r.name}${r.inactive ? html` <span class="small muted">(left)</span>` : ''}${edit ? html`<button class="r-fill no-print" data-fill="${r.key}" title="Fill the whole week">⋯</button>` : ''}</td>`
          : r.labelSpan ? html`<td colspan="2" rowspan="${r.labelSpan}" class="r-xlabel">${r.label}${edit ? html`<button class="r-fill no-print" data-fill="${r.key}" title="Fill the whole week">⋯</button>` : ''}</td>` : ''}
        ${edit
          ? d.days.map((day) => { const v = d.cells[r.key]?.[day] || ''; if (preJoin(d, r, day)) return html`<td class="r-in r-nj" title="${joinedTitle(r)}"><button type="button" class="r-cell" data-k="${r.key}" data-d="${day}" disabled aria-label="${r.name} ${day}: before joining">\u00a0</button></td>`; return html`<td class="r-in ${rosterClass(v)} ${dayIndex(day) === 5 ? 'r-fri' : ''}" data-rk="${r.key}" data-rd="${day}">${r.kind === 'staff' || r.kind === 'extra'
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
    if (!rule) continue; // groups without rules are made by hand
    for (const day of d.days) {
      const v = d.cells[k]?.[day] || '';
      if (rule.nights && rule.restAfterNight !== false && breaksNightRule(dayBefore(d, k, day), v)) out.set(`${k}|${day}`, `${s.name}: ${SHIFT_WORD[shiftBase(v)]} on ${fmtDate(day)} straight after a Night shift`);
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

// Follow last week by swapping rows: each person gets the week another person in the group worked last week
// (so shifts and days off rotate). The swap that avoids Morning straight after Evening/Night is chosen.
// Only empty boxes are filled; leave entered this week is kept and the missing cover is listed.
function rotateFillGroup(d, g, ps, fills, gaps, notes) {
  const days = d.days, pdays = d.prev_days || [];
  const key = (p) => 's' + p.id;
  const prev = (p, i) => d.prev_cells?.[key(p)]?.[pdays[i]] || '';
  if (!ps.some((p) => pdays.some((_, i) => prev(p, i)))) { notes.push(`${g}: last week is empty — enter one week by hand and Auto-fill will follow it.`); return; }
  const n = ps.length;
  const clash = (shift) => (sat, v) => shiftBase(v) === 'M' && ['E', 'N'].includes(shiftBase(sat));
  let bestK = 1 % n, bestBad = Infinity;
  for (let t = 1; t <= n; t++) {
    const k = t % n; // try a real swap first, keeping the same rows last
    const bad = ps.reduce((a, p, j) => a + (clash()(prev(p, 6), prev(ps[(j + k) % n], 0)) ? 1 : 0), 0);
    if (bad < bestBad) { bestBad = bad; bestK = k; }
  }
  ps.forEach((p, j) => {
    const src = ps[(j + bestK) % n];
    days.forEach((day, i) => {
      const cur = d.cells[key(p)]?.[day] || '';
      const v = prev(src, i);
      if (cur) { if (isLeave(cur) && isWorkShift(v)) gaps.push(`${g}: ${DOW[dayIndex(day)]} ${fmtDate(day)} — ${p.name} is on leave; someone needs to cover ${v}`); return; }
      if (v && !isLeave(v)) fills.push({ row_key: key(p), date: day, value: v });
      else if (v) fills.push({ row_key: key(p), date: day, value: 'OFF' }); // last week's leave becomes a day off
    });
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
// Auto-fill and the rule checks apply ONLY to the groups listed below. Every other group (Attendants, Nurses,
// and anyone not listed) is made by hand: Auto-fill leaves their boxes alone and shows no rule warnings for them.
const ROSTER_RULES_ENABLED = true;
const DEFAULT_NIGHT_ORDER = 'Jazuly, Nazfa, Shahudha, Mariyam, Zidna, Amaal';
const ROSTER_RULES = {
  hca: [
    // Health Care Attendants: 2 days off a week, the same for everyone (one of them the day before their nights);
    // 2 nights in a row each, taking turns in the night order; no Morning after Evening; never more than 6 days
    // in a row without a day off; Night and Morning breaks released by Evening staff, Evening break by Morning staff
    { match: /attendant/i, offs: 2, equalOffs: true, splitOffs: true, workBetweenOffs: 5, nights: 2, restAfterNight: false, minM: 1, minE: 1, noMAfterE: true, maxRun: 6,
      releases: [{ shift: 'N', by: 'E' }, { shift: 'M', by: 'E' }, { shift: 'E', by: 'M' }] },
    // Drivers: shifts follow last week (rotated); the Morning staff is on call 00:00 – 08:00
    { match: /driver/i, oncall: 'M', followLastWeek: true },
  ],
  doctors: [
    // S. Health Care Administration Officer / Assistant: 1 day off a week; at least 2 on Morning and 2 on Evening;
    // no Morning after Evening; Morning break released by Evening staff, Evening break by Morning staff;
    // Evening staff on call 00:00 – 08:00
    { match: /administration/i, offs: 1, minM: 2, minE: 2, noMAfterE: true,
      releases: [{ shift: 'M', by: 'E' }, { shift: 'E', by: 'M' }], oncall: 'E' },
    // Medical Officers: shifts follow last week (swapped between the doctors); the Evening doctor is on call 00:00 – 08:00
    { match: /medical officer/i, oncall: 'E', followLastWeek: true },
    // Lab Technologist (and anyone else on this roster): shifts follow last week
    { match: /./, followLastWeek: true },
  ],
  // Nurses: each group's shifts follow last week, swapped between the nurses of that group
  nurses: [
    { match: /./, followLastWeek: true },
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

// Which break each release row is for: the shift written in its boxes this week or last week ("Name - M"),
// otherwise the order of the rule
const relShift = (v) => { const m = /\s-\s*([A-Z])\*?\s*$/i.exec(String(v || '')); return m ? m[1].toUpperCase() : null; };
function releasePlan(d, rows, rule) {
  const out = rows.map(() => null), taken = new Set();
  rows.forEach((r, j) => {
    const seen = [...d.days.map((day) => d.cells[r.key]?.[day]), ...(d.prev_days || []).map((day) => d.prev_cells?.[r.key]?.[day])].map(relShift).filter(Boolean);
    const top = seen.sort((a, b) => seen.filter((x) => x === b).length - seen.filter((x) => x === a).length)[0];
    const rel = rule.releases.find((x) => x.shift === top && !taken.has(x));
    if (rel) { out[j] = rel; taken.add(rel); }
  });
  rows.forEach((r, j) => { if (!out[j]) { const rel = rule.releases.find((x) => !taken.has(x)); if (rel) { out[j] = rel; taken.add(rel); } } });
  return out;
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
    const check = (r, need, j, only) => d.days.filter((day) => !only || day === only).forEach((day) => {
      const v = d.cells[r.key]?.[day] || '';
      if (!v) { out.push({ key: r.key, day, group: g, need, index: j, empty: true }); return; }
      const p = who(v);
      if (!p) { out.push({ key: r.key, day, group: g, need, index: j }); return; }
      const s = val('s' + p.id, day);
      const ok = shiftOf(p, day) === need;
      out.push({ key: r.key, day, group: g, need, index: j, ok,
        problem: ok ? null : `${p.name} is in ${r.label || 'the box below'} on ${fmtDate(day)} but is ${isLeave(s) ? 'on leave' : !s ? 'not on a shift' : shiftBase(s) === 'OFF' ? 'off' : `on ${SHIFT_NAME[shiftBase(s)] || s}`} — needs someone on ${SHIFT_NAME[need]}` });
    });
    if (rule.releases) {
      const rows = releaseRowsOf(d, g), plan = releasePlan(d, rows, rule);
      rows.forEach((r, j) => d.days.forEach((day) => {
        // the shift written in the box says whose break it is; otherwise the row's usual break
        const sh = relShift(d.cells[r.key]?.[day]); const rel = rule.releases.find((x) => x.shift === sh) || plan[j];
        if (rel) check(r, rel.by, j, day);
      }));
    }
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
  // 1. Nights: L nights in a row each, following the night order, carrying on from last week; a day off before them
  let nextPreOff = null; // { id, idx } the day off before nights that start early next week (idx 7 = next Sunday)
  if (rule.nights) {
    const L = rule.nights;
    const order = nightOrderOf(d, ps);
    let cur = null, left = 0;
    // carry on from last week: who did the last night, and how many of their nights were left?
    for (let i = 6; i >= 0; i--) {
      const x = order.find((p) => base(prevV(p, i)) === 'N');
      if (!x) continue;
      let run = 1; while (i - run >= 0 && base(prevV(x, i - run)) === 'N') run++;
      if (i === 6 && run < L) { cur = x; left = L - run; } else cur = order[(order.indexOf(x) + 1) % order.length];
      break;
    }
    if (!cur) { cur = order[weekNo % order.length]; left = 0; }
    let started = left > 0; // nights carried over from last week have already started
    const nextOf = (p) => order[(order.indexOf(p) + 1) % order.length];
    for (let i = 0; i < 7; i++) {
      const already = order.find((p) => base(at(p, i)) === 'N');
      if (already) { // a night entered by hand counts as this person's turn
        if (already !== cur || !started) { let run = 1; while (base(at(already, i - run)) === 'N') run++; cur = already; left = Math.max(0, L - run); }
        else left = Math.max(0, left - 1);
        started = true;
        if (left === 0) { if (rule.restAfterNight !== false) put(cur, i + 1, 'OFF'); cur = nextOf(cur); started = false; }
        continue;
      }
      if (left === 0 || !cur || !empty(cur, i)) {
        // next person in the order who is free for their nights (skip anyone on leave or already given that day)
        let pick = null;
        for (const strict of [true, false]) {
          for (let k = 0; k < order.length && !pick; k++) {
            const p = order[(order.indexOf(cur || order[0]) + k) % order.length];
            const runFree = Array.from({ length: Math.min(L, 7 - i) }, (_, j) => empty(p, i + j)).every(Boolean);
            if (empty(p, i) && (!strict || (free(p, i - 1) && runFree)) && !['E', 'N'].includes(base(at(p, i - 1)))) pick = p;
          }
          if (pick) break;
        }
        if (!pick) { gaps.push(`${g}: ${DOW[dayIndex(days[i])]} ${fmtDate(days[i])} has nobody free for the Night shift`); continue; }
        cur = pick; left = L; started = false;
      }
      if (!started) {
        // the day off before the nights; for a Sunday start it was last Saturday
        if (i === 0 && !['OFF', 'N'].includes(base(prevV(cur, 6))) && !isLeave(prevV(cur, 6)))
          gaps.push(`${g}: ${cur.name} starts nights on Sunday ${fmtDate(days[0])}, but last Saturday was not a day off`);
        put(cur, i - 1, 'OFF');
      }
      put(cur, i, 'N'); left--; started = true;
      if (left === 0) { if (rule.restAfterNight !== false) put(cur, i + 1, 'OFF'); cur = nextOf(cur); started = false; }
    }
    // Next week's nights start on Sunday: that person's day off before them is this Saturday
    if (left === 0 && cur && empty(cur, 6)) put(cur, 6, 'OFF');
    // Nights that start later next week: remember that person's day off before them, so this week does not end with a day off next to it
    if (left > 0 && cur) { const nx = nextOf(cur); if (nx !== cur) nextPreOff = { id: nx.id, idx: 7 + left - 1 }; }
  }
  // Nobody works Morning or Evening after a Night: that day is off (unless this group works the day after nights)
  if (rule.restAfterNight !== false) for (const p of ps) for (let i = 0; i < 7; i++) if (base(at(p, i - 1)) === 'N' && base(at(p, i)) !== 'N') put(p, i, 'OFF');

  // 2. Days off: the same number for everyone, on the days with the most people available
  const need = (rule.nights ? 1 : 0) + (rule.minM || 1) + (rule.minE || 0);
  const avail = (i) => ps.filter((p) => empty(p, i) || isWorkShift(at(p, i))).length;
  const offs = (p) => plan.get(p.id).filter((v) => base(v) === 'OFF').length;
  const people = [...ps].sort((a, b) => rot(a) - rot(b));
  // Leave counts as time off: someone on leave part of the week gets fewer days off (2 a week → 1 with 3–5 days of leave)
  const leaveDays = (p) => plan.get(p.id).filter((v) => isLeave(v)).length;
  const offTarget = (p) => {
    const full = p.foreign_worker && !rule.equalOffs ? Math.min(1, rule.offs || 1) : rule.offs || 0;
    return rule.equalOffs ? Math.round((full * (7 - leaveDays(p))) / 7) : full;
  };
  // Working days in a row: leave and days off end a run; last week counts too
  const isWork = (v) => isWorkShift(v) || (!!v && !isLeave(v) && base(v) !== 'OFF');
  const longestRun = (p, extraOff = -1) => {
    let run = 0, worst = 0;
    for (let i = -7; i < 7; i++) {
      const v = i === extraOff ? 'OFF' : at(p, i);
      // an empty box this week will be a shift unless it becomes a day off
      if (i >= 0 ? (!v || isWork(v)) : isWork(v)) { run++; worst = Math.max(worst, run); } else run = 0;
    }
    return worst;
  };
  if (rule.workBetweenOffs) {
    // Days off are placed to keep every day staffed, never two days off together, never more than maxRun days in a row,
    // and about `workBetweenOffs` work days between days off (counting last week; the day off before nights is fixed).
    // Start from an even spread, then keep moving single days off while the roster gets better.
    const T = rule.workBetweenOffs;
    const rows = new Map(ps.map((p) => [p.id, plan.get(p.id)]));
    const isOffV = (v) => base(v) === 'OFF';
    const mine = new Map(ps.map((p) => [p.id, []])); // days off placed here (movable)
    for (const p of ps) {
      let k = offTarget(p) - offs(p);
      const open = [0, 1, 2, 3, 4, 5, 6].filter((i) => empty(p, i));
      for (let n = 0; n < k && open.length; n++) {
        const want = Math.round(((n + 1) * 7) / (k + 1)) - 1;
        const ok = open.filter((i) => !isOffV(at(p, i - 1)) && !isOffV(at(p, i + 1)));
        const list = ok.length ? ok : open;
        const i = list.reduce((x, y) => (Math.abs(y - want) < Math.abs(x - want) ? y : x));
        rows.get(p.id)[i] = 'OFF'; mine.get(p.id).push(i); open.splice(open.indexOf(i), 1);
      }
    }
    const costOf = () => {
      let c = 0;
      for (let i = 0; i < 7; i++) {
        const working = ps.filter((p) => { const v = at(p, i); return !v || isWork(v); }).length;
        if (working < need) c += 1000 * (need - working);
        const offsToday = ps.filter((p) => isOffV(at(p, i))).length;
        c += offsToday * offsToday * 3; // spread days off over the week
      }
      for (const p of ps) {
        const pre = nextPreOff?.id === p.id ? nextPreOff.idx : null;
        let r = 0, started = false;
        for (let i = -7; i <= 6; i++) {
          const v = at(p, i);
          const work = i >= 0 ? (!v || isWork(v)) : isWork(v);
          if (work) { r++; continue; }
          if (i >= 0) {
            if (isOffV(v) && isOffV(at(p, i - 1))) c += 600; // two days off together
            if (r && (started || i > 0)) c += (r - T) * (r - T) * 10;
            if (rule.maxRun && r > rule.maxRun) c += 500 * (r - rule.maxRun);
          }
          if (i >= 0) started = true;
          r = 0;
        }
        // the run that carries into next week
        if (pre !== null) { const total = r + (pre - 7); c += (total - T) * (total - T) * 10; if (pre === 7 && isOffV(at(p, 6))) c += 600; if (rule.maxRun && total > rule.maxRun) c += 500 * (total - rule.maxRun); }
        else { if (r > T) c += (r - T) * (r - T) * 10; if (rule.maxRun && r > rule.maxRun) c += 500 * (r - rule.maxRun); }
      }
      return c;
    };
    let best = costOf();
    for (let pass = 0; pass < 40; pass++) {
      let better = false;
      for (const p of ps) {
        const row = rows.get(p.id), mineP = mine.get(p.id);
        for (let k = 0; k < mineP.length; k++) {
          for (let j = 0; j < 7; j++) {
            const from = mineP[k];
            if (j === from || row[j]) continue;
            row[from] = ''; row[j] = 'OFF';
            const c = costOf();
            if (c < best) { best = c; mineP[k] = j; better = true; } else { row[j] = ''; row[from] = 'OFF'; }
          }
        }
      }
      if (!better) break;
    }
  }
  for (let round = 0; round < (rule.workBetweenOffs ? 0 : rule.offs || 0); round++) {
    for (const p of people) {
      if (offs(p) >= offTarget(p)) continue;
      let best = -1, bestScore = -Infinity;
      for (let i = 0; i < 7; i++) {
        if (!empty(p, i)) continue;
        // keep within the most days in a row (e.g. 6): a day off that leaves a longer run counts for much less
        if (rule.maxRun && longestRun(p, i) > rule.maxRun) { const sc = -5000 - longestRun(p, i); if (sc > bestScore) { best = i; bestScore = sc; } continue; }
        if (empty(p, i + 1) === false && base(at(p, i + 1)) === 'N') continue; // keeps the night start as planned
        let score = avail(i) * (rule.workBetweenOffs ? 2 : 10) - (avail(i) - 1 < need ? 1000 : 0);
        const nextToOff = base(at(p, i - 1)) === 'OFF' || base(at(p, i + 1)) === 'OFF' || (nextPreOff?.id === p.id && nextPreOff.idx === i + 1);
        // splitOffs: never two days off in a row — the second day off comes after some duty days
        if (rule.splitOffs) { if (nextToOff) score -= 600; }
        // workBetweenOffs: the other day off comes after about this many work days (counting last week)
        if (rule.workBetweenOffs) {
          let before = 0; for (let j = i - 1; j >= -7; j--) { const v = at(p, j); if (j >= 0 ? (!v || isWork(v)) : isWork(v)) before++; else break; }
          let after = 0; for (let j = i + 1; j < 7; j++) { const v = at(p, j); if (!v || isWork(v)) after++; else break; }
          const reachesNext = i + after + 1 < 7; // a day off already planned later this week
          score -= Math.abs(before - rule.workBetweenOffs) * 25 + (reachesNext && after < 3 ? (3 - after) * 25 : 0);
        }
        else if (nextToOff) score += 3; // two days off together where possible
        score -= ((i + rot(p) * 3) % 7) * 0.1; // rotate which days people get off, week to week
        if (score > bestScore) { best = i; bestScore = score; }
      }
      if (best >= 0) put(p, best, 'OFF');
    }
  }

  if (rule.maxRun) for (const p of ps) if (longestRun(p) > rule.maxRun) gaps.push(`${g}: ${p.name} would work more than ${rule.maxRun} days in a row — please give a day off`);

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
// Auto-fill that leaves out days before someone joined: those days count as "away" so others cover them,
// and nobody who joins after this week is used.
function autoFillJoined(d) {
  const end = d.days[6];
  // Administrative / Public health staff also put on this roster are filled by hand, not by Auto-fill
  const staff = d.staff.filter((s) => !(s.joined_date > end) && !s.guest);
  const cells = { ...d.cells };
  const pre = new Set();
  for (const s of staff) {
    if (!s.joined_date) continue;
    for (const day of d.days) if (day < s.joined_date && !d.cells['s' + s.id]?.[day]) { cells['s' + s.id] = { ...(cells['s' + s.id] || {}), [day]: 'NPL' }; pre.add(`s${s.id}|${day}`); }
  }
  if (!pre.size && staff.length === d.staff.length) return autoFillWeek(d);
  const r = autoFillWeek({ ...d, staff, cells });
  const preText = [...pre].map((x) => { const [k, day] = x.split('|'); const p = staff.find((s) => 's' + s.id === k); return `${fmtDate(day)} — ${p.name} is on leave`; });
  return { ...r, fills: r.fills.filter((f) => !pre.has(`${f.row_key}|${f.date}`)), gaps: r.gaps.filter((g) => !preText.some((t) => g.includes(t))) };
}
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
    else if (rule?.followLastWeek) rotateFillGroup(d, g, ps, fills, gaps, notes);
    // groups without shift rules keep what was entered by hand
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
      const rows = releaseRowsOf(d, g), plan = releasePlan(d, rows, rule);
      rows.forEach((r) => handled.add(r.key));
      days.forEach((day, i) => {
        const today = new Set();
        rows.forEach((r, j) => {
          const rel = plan[j];
          if (!rel) return;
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
    if (r.offs && r.equalOffs) t.push('the same number of days off for everyone (fewer in a week with leave)');
    if (r.splitOffs) t.push(`never 2 days off in a row${r.workBetweenOffs ? ` — one day off right before the nights, the other after about ${r.workBetweenOffs} work days` : ''}`);
    if (r.maxRun) t.push(`never more than ${r.maxRun} days in a row without a day off (counting last week)`);
    if (r.nights) t.push(`${r.nights} nights in a row each, taking turns (${String(d.config.night_order || DEFAULT_NIGHT_ORDER)}), with a day off the day before the nights (the Saturday before when nights start on a Sunday)${r.restAfterNight === false ? ' and no day off after them' : ''}`);
    if (r.offs > 1 && !r.equalOffs) t.push('foreign workers 1 day off a week');
    if (r.minM && r.minM > 1) t.push(`at least ${r.minM} on Morning and ${r.minE} on Evening every day`);
    if (r.noMAfterE) t.push('no Morning after Evening');
    if (r.releases) t.push(r.releases.map((x) => `${SHIFT_NAME[x.shift]} break released by ${SHIFT_NAME[x.by]} staff`).join(', ') + ' (never someone on leave or off)');
    if (r.followLastWeek) t.push("shifts follow last week, swapped between them (each gets the other's week)");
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
        ${canEdit ? (editing ? html`<a class="btn primary" href="${link({ edit: false })}">${icon('check')} Done editing</a>` : html`<a class="btn primary" href="${link({ edit: true })}">${icon('pencil')} Edit roster</a>`) : ''}
        <button class="btn" id="pdf">${icon('file-down')} Download PDF</button><button class="btn" id="xls">${icon('file-spreadsheet')} Export Excel</button><button class="btn" data-print>${icon('printer')} Print</button>
      </div></div>
    <div class="panel no-print" style="margin-bottom:14px"><div class="panel-head">
      <div class="tabs">${Object.entries(ROSTERS).map(([k, l]) => html`<button data-sec="${k}" class="${k === section ? 'active' : ''}">${l}</button>`)}</div>
      <div class="spacer" style="flex:1"></div>
      <div class="btn-row week-nav">
        <a class="btn small" href="${link({ week: addDays(d.week_start, -7) })}" aria-label="Previous week">${icon('chevron-left')} Prev</a>
        <input type="date" id="wk" value="${d.week_start}" aria-label="Week">
        <a class="btn small" href="${link({ week: addDays(d.week_start, 7) })}" aria-label="Next week">Next ${icon('chevron-right')}</a>
        <a class="btn small" href="${link({ week: today() })}">This week</a>
      </div>
    </div>
    ${editing ? html`<div class="panel-body roster-tools">
      <span class="small muted">Click a box and pick the shift — it saves by itself. Use <strong>Copy last week</strong> to start from last week, or <strong>Clear week</strong> to start again. Public holidays are shown in pink.</span>
      <div class="spacer" style="flex:1"></div>
      ${ROSTER_RULES_ENABLED && ROSTER_RULES[section] ? html`<button class="btn small primary" id="autoFill">${icon('sparkles')} Auto-fill week</button>` : ''}
      ${ROSTER_RULES_ENABLED && lastAutoFill && lastAutoFill.section === section && lastAutoFill.week === d.week_start ? html`<button class="btn small" id="undoFill">${icon('undo-2')} Undo auto-fill</button>` : ''}
      <button class="btn small" id="copyPrev">${icon('copy')} Copy last week</button>
      <button class="btn small danger" id="clearWk">${icon('eraser')} Clear week</button>
      <button class="btn small" id="staffBtn">${icon('users')} Staff list</button>
      ${ROSTER_RULES_ENABLED && (ROSTER_RULES[section] || []).some((r) => r.nights) ? html`<button class="btn small" id="nightBtn">${icon('moon-star')} Night order</button>` : ''}
      <button class="btn small" id="cfgBtn">${icon('settings')} Roster settings</button>
    </div>` : ''}</div>
    <div id="ruleBox" class="no-print"></div>
    <div class="panel roster-panel"><div class="panel-body">${rosterSheet(d, editing)}</div></div>
    <style>@media screen { table.roster td[data-rd="${today()}"] { box-shadow: inset 3px 0 0 #14B8A6, inset -3px 0 0 #14B8A6; } }</style>`.s;

  // Night-rule check: mark broken boxes in red and list them
  const refreshRules = () => {
    const issues = rosterRuleIssues(d);
    $$('[data-rk]', view).forEach((td) => {
      const msg = issues.get(`${td.dataset.rk}|${td.dataset.rd}`);
      td.classList.toggle('r-bad', !!msg);
      if (msg) td.title = msg; else td.removeAttribute('title');
    });
    const box = $('#ruleBox', view);
    box.innerHTML = issues.size ? html`<div class="rule-warn"><strong>${icon('triangle-alert')} ${issues.size} rule problem${issues.size === 1 ? '' : 's'}</strong> — no Morning the day after an Evening, and break release / on-call must be someone on the right shift:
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
  const pool = d.staff.filter((x) => x.active && !(x.joined_date > d.days[6]));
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
      + 'Other staff are not changed. Leave and anything you have already entered stay as they are. You can change any box afterwards.',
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
      const { fills, gaps, notes } = autoFillJoined(d);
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
  const place = () => {
    const r = anchor.getBoundingClientRect();
    box.style.minWidth = Math.max(r.width, 64) + 'px';
    const h = box.offsetHeight;
    const top = window.innerHeight - r.bottom > h + 8 || r.top < h ? r.bottom + 2 : r.top - h - 2;
    box.style.top = Math.max(4, top) + 'px';
    box.style.left = Math.min(window.innerWidth - box.offsetWidth - 4, Math.max(4, r.left)) + 'px';
  };
  place();
  const opened = Date.now();
  let opts = $$('.sp-opt:not([disabled])', box);
  const close = (refocus = true) => {
    box.remove(); document.removeEventListener('mousedown', outside, true); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll);
    closePicker = null; if (refocus) anchor.focus();
  };
  const outside = (e) => { if (!box.contains(e.target) && e.target !== anchor) close(false); };
  // Phones scroll the roster a little when a box is tapped, and the keyboard resizes the window:
  // follow the box for a moment instead of closing, and never close while typing in "Other…".
  const onScroll = (e) => {
    if (e && box.contains(e.target)) return;
    if (Date.now() - opened < 700 || box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { place(); return; }
    close(false);
  };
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
    <div class="page-head"><div><h1>Leave balance</h1><div class="muted small">Everyone on the Staff page is listed here automatically, except temporary staff without “Leave balance applies” ticked on the Staff page. Leave entered in the duty rosters is deducted automatically; for staff not on a roster, click their name to record leave by dates. Each leave year starts on the joining date (contract staff: the contract period).</div></div>
      <div class="spacer"></div>
      <div class="btn-row">${can('staff_view') ? html`<a class="btn" href="#/staff">${icon('users')} Staff list</a>` : ''}${d.can_edit ? html`<button class="btn" id="ent">${icon('calendar-range')} Leave days per year</button>` : ''}<button class="btn" id="xls">${icon('file-spreadsheet')} Export Excel</button><button class="btn" data-print>${icon('printer')} Print</button></div></div>
    ${missing ? html`<div class="rule-warn no-print" style="margin-bottom:14px">${missing} staff ${missing === 1 ? 'has' : 'have'} no joining date yet, so their leave is counted for the calendar year (January – December). ${d.can_edit ? 'Click a name to add the joining date.' : ''}</div>` : ''}
    <div class="panel"><div class="panel-body no-print"><form class="filters" id="f">
      <div class="grow search"><label>Search</label>${icon('search')}<input type="search" name="q" id="balQ" value="${query.get('q') || ''}" placeholder="Name or designation" autocomplete="off"></div>
      <div><label>Balance on</label><input type="date" name="date" value="${date}"></div>
      <div><label>Roster</label><select name="roster"><option value="">All staff</option>${Object.entries(ROSTERS).map(([k, l]) => html`<option value="${k}" ${k === section ? raw('selected') : ''}>${l}</option>`)}${groupOptions(section)}</select></div>
      <div><button class="btn primary">Show</button></div></form>
      <div class="bal-legend small">${d.types.map((t) => html`<span><b>${t.code}</b> ${t.name}: ${t.unpaid ? 'no allowance, every day is no pay' : `${t.days} days a year`}</span>`)}</div></div>
    <div class="table-wrap"><table class="bal-table"><thead><tr><th>Name</th><th>Joined</th><th>Leave year</th>${d.types.map((t) => html`<th class="num">${t.code}<div class="small muted" style="text-transform:none;letter-spacing:0">${t.name}</div></th>`)}</tr></thead>
      <tbody>${list.length ? list.map((s) => html`<tr class="clickable" data-id="${s.id}" data-find="${[s.name, s.designation, s.roster].join(' ').toLowerCase()}"><td><strong>${s.name}</strong><div class="small muted">${s.designation}${s.foreign_worker ? html` · <span class="badge">foreign</span>` : ''}${s.no_roster ? html` · <span class="badge info">${STAFF_GROUPS[s.section] || 'not on a roster'}</span>` : ''}</div></td>
        <td class="nowrap">${s.joined_date ? fmtDate(s.joined_date) : html`<span class="badge warn">Not set</span>`}</td>
        <td class="small nowrap">${balYear(s.year)}${s.year.contract ? html`<div class="muted">contract period${s.year.ended ? ' · ended' : s.year.not_started ? ' · not started' : ''}</div>` : s.year.calendar ? html`<div class="muted">calendar year</div>` : s.year.not_started ? html`<div class="muted">starts later</div>` : ''}</td>
        ${d.types.map((t) => cell(s.balance[t.code], t))}</tr>`) : html`<tr><td colspan="${3 + d.types.length}" class="empty">${noRoster(section) ? 'No staff here yet. Add them on the Staff page.' : 'No staff found.'}</td></tr>`}</tbody></table></div></div>`.s;
  const f = $('#f', view);
  f.onsubmit = (e) => { e.preventDefault(); location.hash = `#/leave?${new URLSearchParams([...new FormData(f)].filter(([, v]) => v))}`; };
  f.elements.roster.onchange = () => f.requestSubmit();
  $$('tr[data-id]', view).forEach((tr) => tr.onclick = () => leaveDetail(+tr.dataset.id, date, d.can_edit));
  // search: narrows the list as you type (kept in the address so it stays after "Show" or going back)
  const tbody = $('table.bal-table tbody', view);
  const noMatch = document.createElement('tr'); noMatch.innerHTML = `<td colspan="${3 + d.types.length}" class="empty">No staff match your search.</td>`;
  const applySearch = () => {
    const words = f.elements.q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    $$('tr[data-id]', tbody).forEach((tr) => { const ok = words.every((w) => tr.dataset.find.includes(w)); tr.hidden = !ok; if (ok) shown++; });
    if (!shown && list.length) tbody.append(noMatch); else noMatch.remove();
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    if (f.elements.q.value.trim()) qs.set('q', f.elements.q.value.trim()); else qs.delete('q');
    history.replaceState(null, '', '#/leave' + (qs.toString() ? '?' + qs : ''));
  };
  f.elements.q.addEventListener('input', applySearch);
  if (f.elements.q.value) applySearch();
  const shownList = () => list.filter((s) => !$(`tr[data-id="${s.id}"]`, tbody)?.hidden);
  $('#xls', view).onclick = () => downloadExcel(`ihc-leave-balance-${date}.xlsx`,
    ['Name', 'Designation', 'Roster', 'Joined', 'Leave year from', 'Leave year to', ...d.types.flatMap((t) => [`${t.code} entitled`, `${t.code} used`, `${t.code} left`, `${t.code} no pay`])],
    shownList().map((s) => [s.name, s.designation, s.roster, s.joined_date ? fmtDate(s.joined_date) : 'Not set', fmtDate(s.year.start), fmtDate(s.year.end),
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
      <div>${r.year.contract ? 'Contract period' : 'Leave year'}: <strong>${balYear(r.year)}</strong>${r.year.contract ? html` <span class="badge info">contract — leave days pro-rated to ${r.year.contract_days} days</span>${r.year.ended ? html` <span class="badge warn">contract ended</span>` : ''}` : r.year.calendar ? html` <span class="badge warn">calendar year — joining date not set</span>` : ''}</div></div>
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
      </form><div class="field-hint">${r.other ? 'Every day from the first to the last day is recorded, the same as leave on a duty roster.'
        : `Every day from the first to the last day is put on the ${r.roster} roster, in every week it covers — replacing any shift already entered there.`}
        ${r.foreign_worker ? 'Foreign staff: annual leave (AL) on Fridays and the holidays ticked for foreign staff in Settings is shown as AL but not deducted; Saturdays and other holidays are deducted.'
          : 'Annual leave (AL) on Fridays, Saturdays and public holidays is shown as AL but not deducted from the balance.'}</div></div>` : ''}
    ${canEdit ? html`<details class="bal-adjbox" ${adj.length || r.other ? '' : raw('open')}><summary><strong>Adjust balance by hand</strong> <span class="small muted">— for leave taken before it was entered in the rosters</span></summary>
      <form id="af"><p class="small muted">Enter how many days were <b>left</b> on the date below. Leave entered in the rosters <b>after</b> that date is then deducted from these numbers; roster leave on or before it is not counted again. Leave a box empty to count only from the rosters.</p>
        <div class="form-grid">
          <div><label>Balance correct up to</label><input type="date" name="as_of" value="${asOf}" min="${r.year.start}" max="${r.year.end}" required></div>
          <div><label>Note</label><input name="note" maxlength="300" value="${adj[0]?.note || ''}" placeholder="e.g. from the leave register"></div>
          ${r.types.filter((t) => !t.unpaid).map((t) => { const a = r.balance[t.code].adjusted; return html`<div><label>${t.code} days left <span class="muted small">(of ${t.days})</span></label><input type="number" step="0.5" min="-366" max="366" name="${t.code}" value="${a ? t.days - a.used : ''}" placeholder="from rosters"></div>`; })}
        </div>
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center"><button class="btn primary">Save adjustment</button>${adj.length ? html`<span class="small muted">Last set by ${adj[0].updated_by || '—'} on ${adj[0].updated_at}</span>` : ''}</div></form></details>` : ''}
    ${r.days.length ? html`<div class="bal-h3row"><h3 class="bal-h3">${r.other ? (adj.length ? 'Leave recorded after the adjustment' : 'Leave recorded') : adj.length ? 'Leave from the rosters after the adjustment' : 'Leave from the rosters'} <span class="muted small">· ${r.days.length} day${r.days.length === 1 ? '' : 's'}</span></h3>
      ${canEdit ? html`<button class="btn small danger" id="balDelAll">${icon('trash-2')} Remove all</button>` : ''}</div><div class="table-wrap"><table class="bal-days"><thead><tr><th>Date</th><th>Leave</th><th class="num">Day no.</th><th></th>${canEdit ? html`<th></th>` : ''}</tr></thead><tbody>
      ${r.days.map((x) => html`<tr class="${x.no_pay ? 'bal-nprow' : ''}"><td class="bd-date"><span class="nowrap">${fmtDate(x.date)}</span> <span class="muted small">${new Date(x.date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span></td>
        <td class="bd-code"><strong>${x.code}</strong> <span class="muted small">${r.types.find((t) => t.code === x.code).name}</span></td><td class="num bd-no">${x.not_counted ? '—' : x.count}</td><td class="bd-note">${x.no_pay ? html`<span class="badge bad">No pay</span>` : x.not_counted ? html`<span class="badge">Not deducted · ${x.not_counted}</span>` : ''}</td>${canEdit ? html`<td class="bd-del"><button class="btn small" data-deldate="${x.date}" aria-label="Remove leave on ${fmtDate(x.date)}">Remove</button></td>` : ''}</tr>`)}
      </tbody></table></div>` : html`<div class="empty">No leave ${r.other ? 'recorded' : 'in the rosters'} ${adj.length ? 'after the adjustment' : 'in this leave year'}.</div>`}`,
  { wide: true, foot: canEdit && r.other && can('staff_edit') ? html`<a class="btn" href="#/staff" data-a="edit" style="margin-right:auto">Edit on the Staff page</a><button class="btn primary" data-a="close">Close</button>` : '' });
  if (canEdit) {
    if (r.other) {
      $('[data-a=close]', m.el).onclick = m.close;
      $('[data-a=edit]', m.el)?.addEventListener('click', () => m.close());
    }
    $('#lf', m.el).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
      if (!f.reportValidity()) return;
      const res = await POST(`/leave-staff/${id}/leave`, { code: f.code.value, from: f.from.value, to: f.to.value || f.from.value });
      toast(`${res.days} day${res.days === 1 ? '' : 's'} of ${f.code.value} recorded`, 'ok'); m.close(); await route(); leaveDetail(id, date, canEdit);
    }); };
    $('#lf', m.el).from.onchange = (e) => { const to = $('#lf', m.el).to; if (!to.value || to.value < e.target.value) to.value = e.target.value; };
    $('#balDelAll', m.el)?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const ds = r.days.map((x) => x.date);
      if (!(await confirmBox('Remove all leave', `Remove all ${ds.length} leave day${ds.length === 1 ? '' : 's'} of ${r.name} shown here (${fmtDate(ds[0])} – ${fmtDate(ds[ds.length - 1])})? ${r.other ? '' : 'The leave boxes on the duty roster become empty; shifts are not touched. '}This cannot be undone.`, 'Remove all'))) return;
      const res = await POST(`/leave-staff/${id}/leave-remove`, { dates: ds });
      toast(`${res.removed} leave day${res.removed === 1 ? '' : 's'} removed`, 'ok'); m.close(); await route(); leaveDetail(id, date, canEdit);
    }));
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

// ----- Staff: one list for everyone; Permanent / Temporary and Local / Foreign -----
const EMP = { permanent: 'Permanent', contract: 'Contract', temporary: 'Temporary' };
// 'ended' | 'ending' (30 days) | '' for a contract
const contractState = (s) => (s.employment === 'contract' && s.contract_end ? (daysUntil(s.contract_end) < 0 ? 'ended' : daysUntil(s.contract_end) <= 30 ? 'ending' : '') : '');
const staffTypeBadges = (s) => html`<span class="badge ${s.employment === 'temporary' ? 'warn' : s.employment === 'contract' ? 'info' : 'ok'}">${EMP[s.employment] || 'Permanent'}${s.temp_leave ? ' · leave' : ''}</span> <span class="badge ${s.foreign_worker ? 'info' : ''}">${s.foreign_worker ? 'Foreign' : 'Local'}</span>
  ${s.employment === 'contract' && s.contract_end ? html`<div class="small ${contractState(s) ? 'st-warn' : 'muted'}">${contractState(s) === 'ended' ? `Contract ended ${fmtDate(s.contract_end)}` : `${fmtDate(s.contract_start)} – ${fmtDate(s.contract_end)}${contractState(s) === 'ending' ? ` · ends in ${daysUntil(s.contract_end)} day${daysUntil(s.contract_end) === 1 ? '' : 's'}` : ''}`}</div>` : ''}`;
const serviceYears = (joined) => {
  if (!joined) return '';
  const [y, m, d] = joined.split('-').map(Number), [ty, tm, td] = today().split('-').map(Number);
  let yrs = ty - y, mos = tm - m;
  if (td < d) mos--;
  if (mos < 0) { yrs--; mos += 12; }
  if (yrs < 0) return 'Starts ' + fmtDate(joined);
  return [yrs && `${yrs} yr${yrs === 1 ? '' : 's'}`, mos && `${mos} mo`].filter(Boolean).join(' ') || 'Under a month';
};
function staffForm(s, d, preset = {}) {
  const isNew = !s?.id;
  s = { section: 'ph', employment: 'permanent', active: true, ...preset, ...(s || {}) };
  const des = [...new Set(d.staff.map((x) => x.designation))].sort();
  const origSection = s.section;
  const m = modal(isNew ? 'Add staff member' : `Edit ${s.name}`, html`<form class="form-grid">
    <div><label>Name *</label><input name="name" required maxlength="120" value="${s.name || ''}"></div>
    <div><label>Designation *</label><input name="designation" required maxlength="120" list="stDes" value="${s.designation || ''}" placeholder="e.g. Registered Nurse"><datalist id="stDes">${des.map((x) => html`<option value="${x}">`)}</datalist></div>
    <div><label>Duty roster / group</label><select name="section"><optgroup label="On a duty roster">${Object.entries(d.sections).filter(([k]) => !noRoster(k)).map(([k, l]) => html`<option value="${k}" ${k === s.section ? raw('selected') : ''}>${l}</option>`)}</optgroup>
      <optgroup label="Not on a duty roster">${Object.entries(d.sections).filter(([k]) => noRoster(k)).map(([k, l]) => html`<option value="${k}" ${k === s.section ? raw('selected') : ''}>${l}</option>`)}</optgroup></select></div>
    <div class="full st-also" hidden><label>Also on duty roster</label><div class="seg-pick">${Object.entries(ROSTERS).map(([k, l]) => html`<label class="check"><input type="checkbox" data-also="${k}" ${(s.also_on || []).includes(k) ? raw('checked') : ''}> ${l}</label>`)}</div>
      <div class="field-hint">Tick to put them on a duty roster as well. They stay in their group; shifts on that roster are filled by hand and leave there counts in Leave balance.</div></div>
    <div class="st-move" hidden><label>Moving from</label><input type="date" name="move_from" value="${today()}"><div class="field-hint">Past weeks stay on the old roster and still count for leave.</div></div>
    <div><label>Joined on</label><input type="date" name="joined_date" value="${s.joined_date || ''}"><div class="field-hint">Used for leave years and work anniversaries.</div></div>
    <div class="full"><label>Employment</label><div class="seg-pick">${Object.entries(EMP).map(([k, l]) => html`<label class="check"><input type="radio" name="employment" value="${k}" ${s.employment === k ? raw('checked') : ''}> ${l}</label>`)}</div>
      <div class="field-hint">Contract staff get leave pro-rated to their contract. Temporary staff are in Leave balance only when ticked below. Who is in the Staff fund is ticked in the staff list.</div></div>
    <div class="full st-templeave"><label class="check"><input type="checkbox" name="temp_leave" ${s.temp_leave ? raw('checked') : ''}> Leave balance applies</label><div class="field-hint">Tick if this temporary staff member gets leave like permanent staff. They will then show in Leave balance and Leave plan.</div></div>
    <div class="st-contract"><label>Contract start *</label><input type="date" name="contract_start" value="${s.contract_start || ''}"></div>
    <div class="st-contract"><label>Contract end *</label><input type="date" name="contract_end" value="${s.contract_end || ''}"><div class="field-hint" id="stLen"></div></div>
    <div><label>Local / foreign</label><div class="seg-pick"><label class="check"><input type="radio" name="foreign_worker" value="" ${!s.foreign_worker ? raw('checked') : ''}> Local</label><label class="check"><input type="radio" name="foreign_worker" value="1" ${s.foreign_worker ? raw('checked') : ''}> Foreign</label></div>
      <div class="field-hint">Foreign workers get 1 day off a week in roster Auto-fill.</div></div>
    ${isNew ? '' : html`<div class="full"><label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> Currently working here</label><div class="field-hint">Untick when someone leaves. Their past rosters, leave and payments are kept.</div></div>`}
  </form>`, { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">${isNew ? 'Add' : 'Save'}</button>` });
  const f = $('form', m.el);
  $('[data-a=c]', m.el).onclick = m.close;
  const syncContract = () => {
    const on = f.employment.value === 'contract';
    $$('.st-contract', m.el).forEach((x) => { x.hidden = !on; $('input', x).required = on; });
    $('.st-templeave', m.el).hidden = f.employment.value !== 'temporary';
    const a = f.contract_start.value, b = f.contract_end.value;
    $('#stLen', m.el).textContent = on && a && b && b >= a ? `${Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1} days — leave days are pro-rated to this` : '';
  };
  $$('input[name=employment], input[name=contract_start], input[name=contract_end]', m.el).forEach((x) => x.addEventListener('change', syncContract));
  syncContract();
  const syncMove = () => { $('.st-move', m.el).hidden = isNew || f.section.value === origSection || noRoster(origSection) || noRoster(f.section.value); $('.st-also', m.el).hidden = !noRoster(f.section.value); };
  f.section.addEventListener('change', syncMove);
  syncMove();
  return new Promise((resolve) => {
    $('[data-a=c]', m.el).onclick = () => { m.close(); resolve(null); };
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      if (!f.reportValidity()) return;
      const body = { name: f.name.value, designation: f.designation.value, section: f.section.value, joined_date: f.joined_date.value,
        employment: f.employment.value, foreign_worker: f.foreign_worker.value === '1', active: isNew ? true : f.active.checked,
        contract_start: f.contract_start.value, contract_end: f.contract_end.value, temp_leave: f.employment.value === 'temporary' && f.temp_leave.checked,
        also_on: noRoster(f.section.value) ? $$('[data-also]', m.el).filter((x) => x.checked).map((x) => x.dataset.also) : [] };
      if (body.employment === 'contract' && body.contract_end < body.contract_start) throw new Error('The contract end must be after the start');
      if (!isNew && body.section !== origSection && !noRoster(origSection) && !noRoster(body.section)) {
        body.move_from = f.move_from.value || today();
        const ahead = await GET(`/staff/${s.id}/roster-ahead?from=${body.move_from}`);
        if (ahead.boxes) body.clear_old = await confirmBox('Boxes on the old roster',
          `${s.name} already has ${ahead.boxes} box${ahead.boxes === 1 ? '' : 'es'} filled on the ${d.sections[origSection]} roster from ${fmtDate(body.move_from)} (${fmtDate(ahead.first)} – ${fmtDate(ahead.last)}). Clear them from the old roster? Choose Cancel to keep them.`, 'Clear them');
      }
      const r = isNew ? await POST('/staff', body) : await PUT('/staff/' + s.id, body);
      m.close(); toast(isNew ? `${body.name} added` : 'Saved', 'ok'); resolve({ ...body, id: isNew ? r.id : s.id });
    });
  });
}
PAGES.staff = async (view, { query }) => {
  const d = await GET('/staff');
  let q = query.get('q') || '', roster = query.get('roster') || '', emp = query.get('emp') || '', nat = query.get('nat') || '', showOld = query.get('old') === '1';
  const cur = d.staff.filter((s) => s.active);
  const count = (fn) => cur.filter(fn).length;
  const draw = () => {
    const term = q.trim().toLowerCase();
    const list = d.staff.filter((s) => (showOld || s.active) && (!roster || s.section === roster) && (!emp || s.employment === emp)
      && (!nat || (nat === 'foreign') === !!s.foreign_worker) && (!term || [s.name, s.designation, s.roster].join(' ').toLowerCase().includes(term)));
    view.innerHTML = html`<div class="page-head"><div><h1>Staff</h1><div class="muted small">Everyone at the health centre, on a duty roster or not. Rosters, Leave balance, Staff fund and Work anniversaries use this list.</div></div>
      <div class="spacer"></div><div class="btn-row">${d.can_edit ? html`<button class="btn primary" id="stAdd">${icon('plus')} Add staff</button>` : ''}<button class="btn" id="stXls">${icon('file-spreadsheet')} Excel</button></div></div>
      ${d.ready ? '' : html`<div class="rule-warn" style="margin-bottom:14px">Permanent / Temporary is not switched on in the database yet, so everyone shows as Permanent.</div>`}
      ${(() => { const c = cur.filter((s) => contractState(s)); return c.length ? html`<div class="rule-warn" style="margin-bottom:14px">${icon('triangle-alert')} ${raw(c.map((s) => html`<b>${s.name}</b> — ${contractState(s) === 'ended' ? `contract ended ${fmtDate(s.contract_end)}` : `contract ends ${fmtDate(s.contract_end)}`}`).map((x) => x.s).join(' · '))}. Renew the contract dates or untick “Currently working here” if they have left.</div>` : ''; })()}
      <div class="fin-cards st-cards">
        <div class="fin-card"><span class="muted small">Staff working now</span><b>${cur.length}</b></div>
        <div class="fin-card"><span class="muted small">Permanent</span><b>${count((s) => s.employment === 'permanent' || !s.employment)}</b></div>
        <div class="fin-card"><span class="muted small">Contract</span><b>${count((s) => s.employment === 'contract')}</b></div>
        <div class="fin-card"><span class="muted small">Temporary</span><b>${count((s) => s.employment === 'temporary')}</b></div>
        <div class="fin-card"><span class="muted small">Local / Foreign</span><b>${count((s) => !s.foreign_worker)} / ${count((s) => s.foreign_worker)}</b></div>
      </div>
      <div class="panel"><div class="panel-body no-print"><div class="filters">
        <div><label>Search</label><input type="search" id="stQ" value="${q}" placeholder="Name or designation…"></div>
        <div><label>Roster</label><select id="stR"><option value="">All</option>${Object.entries(d.sections).map(([k, l]) => html`<option value="${k}" ${k === roster ? raw('selected') : ''}>${l}</option>`)}</select></div>
        <div><label>Employment</label><select id="stE"><option value="">All</option>${Object.entries(EMP).map(([k, l]) => html`<option value="${k}" ${k === emp ? raw('selected') : ''}>${l}</option>`)}</select></div>
        <div><label>Local / foreign</label><select id="stN"><option value="">All</option><option value="local" ${nat === 'local' ? raw('selected') : ''}>Local</option><option value="foreign" ${nat === 'foreign' ? raw('selected') : ''}>Foreign</option></select></div>
        <div style="align-self:end"><label class="check"><input type="checkbox" id="stOld" ${showOld ? raw('checked') : ''}> Show staff who left</label></div>
      </div></div>
      <div class="table-wrap"><table class="staff-list"><thead><tr><th>Name</th><th>Duty roster</th><th>Type</th><th>Joined</th><th>Service</th><th class="st-fund-h">Staff fund</th><th></th></tr></thead><tbody>
      ${list.length ? list.map((s) => html`<tr class="${d.can_edit ? 'clickable' : ''} ${s.active ? '' : 'st-left'}" data-id="${s.id}"><td><b>${s.name}</b><div class="muted small">${s.designation}</div></td>
        <td>${s.roster}${s.also_on?.length ? html`<div class="small muted">also on ${s.also_on.map((k) => ROSTERS[k]).join(', ')}</div>` : ''}</td><td>${staffTypeBadges(s)}</td><td>${s.joined_date ? fmtDate(s.joined_date) : html`<span class="muted">—</span>`}</td><td>${serviceYears(s.joined_date)}</td>
        <td class="st-fund"><label class="check" title="In the staff fund"><input type="checkbox" data-fund="${s.id}" ${s.in_fund ? raw('checked') : ''} ${d.can_fund ? '' : raw('disabled')} aria-label="${s.name} in the staff fund"></label></td>
        <td>${s.active ? '' : html`<span class="badge">Left</span>`}</td></tr>`) : html`<tr><td colspan="7" class="empty">No staff match.</td></tr>`}
      </tbody></table></div><div class="panel-foot muted small">${list.length} shown</div></div>`.s;
    const keep = () => { const qs = new URLSearchParams(); if (q) qs.set('q', q); if (roster) qs.set('roster', roster); if (emp) qs.set('emp', emp); if (nat) qs.set('nat', nat); if (showOld) qs.set('old', '1'); history.replaceState(null, '', '#/staff' + (qs.toString() ? '?' + qs : '')); };
    $('#stQ', view).oninput = (e) => { q = e.target.value; keep(); const pos = e.target.selectionStart; draw(); const i = $('#stQ', view); i.focus(); i.setSelectionRange(pos, pos); };
    $('#stR', view).onchange = (e) => { roster = e.target.value; keep(); draw(); };
    $('#stE', view).onchange = (e) => { emp = e.target.value; keep(); draw(); };
    $('#stN', view).onchange = (e) => { nat = e.target.value; keep(); draw(); };
    $('#stOld', view).onchange = (e) => { showOld = e.target.checked; keep(); draw(); };
    $('#stAdd', view)?.addEventListener('click', async () => { if (await staffForm(null, d, roster ? { section: roster } : {})) route(); });
    if (d.can_edit) $$('tr[data-id]', view).forEach((tr) => tr.onclick = async (e) => { if (e.target.closest('.st-fund')) return; if (await staffForm(d.staff.find((x) => x.id === +tr.dataset.id), d)) route(); });
    $$('[data-fund]', view).forEach((cb) => {
      cb.closest('td').addEventListener('click', (e) => e.stopPropagation());
      cb.onchange = async () => {
        const s = d.staff.find((x) => x.id === +cb.dataset.fund);
        cb.disabled = true;
        try { await PUT(`/staff/${s.id}/fund`, { in_fund: cb.checked }); s.in_fund = cb.checked; toast(`${s.name} ${cb.checked ? 'added to' : 'taken out of'} the staff fund`, 'ok'); }
        catch (e) { cb.checked = !cb.checked; toast(e.message, 'error'); }
        cb.disabled = false;
      };
    });
    $('#stXls', view).onclick = () => downloadXLSX(`ihc-staff-${today()}.xlsx`, ['Name', 'Designation', 'Duty roster', 'Employment', 'Contract start', 'Contract end', 'Local / Foreign', 'Joined', 'Service', 'Staff fund', 'Status'],
      list.map((s) => [s.name, s.designation, s.roster, EMP[s.employment] || 'Permanent', s.contract_start || '', s.contract_end || '', s.foreign_worker ? 'Foreign' : 'Local', s.joined_date || '', serviceYears(s.joined_date), s.in_fund ? 'Yes' : 'No', s.active ? 'Working' : 'Left']),
      { title: 'Staff — Inguraidhoo Health Center', subtitle: `As of ${fmtDate(today())}`, sheet: 'Staff', text: ['Joined', 'Contract start', 'Contract end'] });
  };
  draw();
};

// ----- Leave plan: everyone's planned leave for the year on one chart; Requested -> Approved / Rejected -----
const PLAN_ST = { requested: ['Requested', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'] };
const isoDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
function planForm(d, plan, preset = {}) {
  const isNew = !plan?.id;
  const p = { code: 'AL', date_from: today(), date_to: today(), status: 'requested', ...preset, ...(plan || {}) };
  const groups = {};
  for (const x of d.staff) (groups[x.roster] ||= []).push(x);
  const m = modal(isNew ? 'Plan leave' : 'Leave plan', html`<form class="form-grid">
    <div class="full"><label>Staff *</label><select name="staff_id" required ${isNew ? '' : raw('disabled')}><option value="">— Choose —</option>
      ${Object.entries(groups).map(([g, list]) => html`<optgroup label="${g}">${list.map((x) => html`<option value="${x.id}" ${x.id === p.staff_id ? raw('selected') : ''}>${x.name} — ${x.designation}</option>`)}</optgroup>`)}</select></div>
    <div><label>Leave type *</label><select name="code">${d.types.map((t) => html`<option value="${t.code}" ${t.code === p.code ? raw('selected') : ''}>${t.code} — ${t.name}</option>`)}</select></div>
    <div><label>Status</label>${d.can_approve ? html`<select name="status">${Object.entries(PLAN_ST).map(([k, [l]]) => html`<option value="${k}" ${k === p.status ? raw('selected') : ''}>${l}</option>`)}</select>`
      : html`<input type="hidden" name="status" value="${p.status}"><div class="seg-pick"><span class="badge ${PLAN_ST[p.status][1]}">${PLAN_ST[p.status][0]}</span></div>${!isNew && p.status !== 'requested' ? html`<div class="field-hint">Changing the dates or leave sends it back for approval.</div>` : ''}`}</div>
    <div><label>From *</label><input type="date" name="date_from" required value="${p.date_from}"></div>
    <div><label>To *</label><input type="date" name="date_to" required value="${p.date_to}"><div class="field-hint" id="plDays"></div></div>
    <div class="full"><label>Note</label><input name="note" maxlength="300" value="${p.note || ''}" placeholder="e.g. travelling home, exam leave"></div>
    ${isNew ? '' : html`<div class="full small muted">Added by ${p.created_by || '—'} on ${fmtDate(String(p.created_at).slice(0, 10))}${p.decided_at ? ` · ${PLAN_ST[p.status][0].toLowerCase()} by ${p.decided_by || '—'} on ${fmtDate(String(p.decided_at).slice(0, 10))}` : ''}</div>`}
  </form>`, { foot: html`${isNew || (p.status === 'approved' && !d.can_approve) ? '' : html`<button class="btn danger" data-a="del" style="margin-right:auto">Delete</button>`}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">${isNew ? 'Add plan' : 'Save'}</button>` });
  const f = $('form', m.el);
  const days = () => { const a = f.date_from.value, b = f.date_to.value; $('#plDays', m.el).textContent = a && b && b >= a ? `${isoDays(a, b)} calendar day${isoDays(a, b) === 1 ? '' : 's'}` : ''; };
  f.date_from.addEventListener('change', () => { if (!f.date_to.value || f.date_to.value < f.date_from.value) f.date_to.value = f.date_from.value; days(); });
  f.date_to.addEventListener('change', days); days();
  $('[data-a=c]', m.el).onclick = m.close;
  $('[data-a=del]', m.el)?.addEventListener('click', async () => {
    if (!(await confirmBox('Delete plan', 'Delete this leave plan? This cannot be undone. Leave already on the duty roster is not changed.', 'Delete'))) return;
    await api('DELETE', '/leave-plans/' + p.id); m.close(); toast('Plan deleted', 'ok'); route();
  });
  $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
    if (!f.reportValidity()) return;
    if (f.date_to.value < f.date_from.value) throw new Error('The last day must be on or after the first day');
    const body = { staff_id: isNew ? +f.staff_id.value : p.staff_id, code: f.code.value, status: f.status.value, date_from: f.date_from.value, date_to: f.date_to.value, note: f.note.value };
    isNew ? await POST('/leave-plans', body) : await PUT('/leave-plans/' + p.id, body);
    m.close(); toast(isNew ? 'Leave planned' : 'Saved', 'ok'); route();
  });
}
PAGES.leaveplan = async (view, { query }) => {
  const thisYear = +today().slice(0, 4);
  const year = +(query.get('year') || thisYear);
  let d;
  try { d = await GET('/leave-plans?year=' + year); }
  catch (e) { if (e.status === 503) { view.innerHTML = html`<div class="page-head"><div><h1>Leave plan</h1></div></div><div class="rule-warn">${e.message}</div>`.s; return; } throw e; }
  let roster = query.get('roster') || '', q = query.get('q') || '', st = query.get('st') || 'open', onlyPlans = query.get('only') === '1';
  const yStart = `${year}-01-01`, yLen = isoDays(yStart, `${year}-12-31`);
  const pos = (date) => Math.max(0, Math.min(yLen, isoDays(yStart, date) - 1));
  const months = Array.from({ length: 12 }, (_, i) => { const a = `${year}-${String(i + 1).padStart(2, '0')}-01`; return { a, name: new Date(a + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }), left: pos(a) / yLen * 100 }; });
  const staffById = Object.fromEntries(d.staff.map((x) => [x.id, x]));
  const keep = () => { const qs = new URLSearchParams(); if (year !== thisYear) qs.set('year', year); if (roster) qs.set('roster', roster); if (q) qs.set('q', q); if (st !== 'open') qs.set('st', st); if (onlyPlans) qs.set('only', '1'); history.replaceState(null, '', '#/leaveplan' + (qs.toString() ? '?' + qs : '')); };
  const draw = () => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const stOk = (p) => (st === 'all' ? true : st === 'open' ? p.status !== 'rejected' : p.status === st);
    const plans = d.plans.filter((p) => staffById[p.staff_id] && stOk(p));
    const staff = d.staff.filter((x) => (!roster || x.section === roster) && words.every((w) => [x.name, x.designation, x.roster].join(' ').toLowerCase().includes(w))
      && (!onlyPlans || plans.some((p) => p.staff_id === x.id)));
    const ids = new Set(staff.map((x) => x.id));
    const shown = plans.filter((p) => ids.has(p.staff_id));
    const n = (k) => d.plans.filter((p) => staffById[p.staff_id] && p.status === k).length;
    let lastGroup = null;
    const todayLeft = today().startsWith(String(year)) ? pos(today()) / yLen * 100 : null;
    view.innerHTML = html`<div class="page-head"><div><h1>Leave plan</h1><div class="muted small">Everyone's planned leave for the year. New plans start as Requested; approve or reject them here. Approved plans are a plan only — enter the leave on the duty roster when the week comes.</div></div>
      <div class="spacer"></div><div class="btn-row">${d.can_edit ? html`<button class="btn primary" id="plAdd">${icon('plus')} Plan leave</button>` : ''}<button class="btn" id="plXls">${icon('file-spreadsheet')} Excel</button><button class="btn" id="plPdf">${icon('file-text')} PDF</button><button class="btn" data-print>${icon('printer')} Print</button></div></div>
      <div class="fin-cards st-cards no-print">
        <div class="fin-card"><span class="muted small">Plans in ${year}</span><b>${n('requested') + n('approved')}</b></div>
        <div class="fin-card"><span class="muted small">Waiting for approval</span><b class="${n('requested') ? 'fin-warn' : ''}">${n('requested')}</b></div>
        <div class="fin-card"><span class="muted small">Approved</span><b>${n('approved')}</b></div>
        <div class="fin-card"><span class="muted small">Rejected</span><b>${n('rejected')}</b></div>
      </div>
      <div class="panel"><div class="panel-body no-print"><div class="filters">
        <div class="grow search"><label>Search</label>${icon('search')}<input type="search" id="plQ" value="${q}" placeholder="Name or designation" autocomplete="off"></div>
        <div><label>Year</label><select id="plY">${[thisYear - 1, thisYear, thisYear + 1, thisYear + 2].map((y) => html`<option ${y === year ? raw('selected') : ''}>${y}</option>`)}</select></div>
        <div><label>Roster</label><select id="plR"><option value="">All staff</option>${Object.entries(ROSTERS).map(([k, l]) => html`<option value="${k}" ${k === roster ? raw('selected') : ''}>${l}</option>`)}${groupOptions(roster)}</select></div>
        <div><label>Show</label><select id="plS"><option value="open" ${st === 'open' ? raw('selected') : ''}>Requested & approved</option><option value="requested" ${st === 'requested' ? raw('selected') : ''}>Waiting for approval</option><option value="approved" ${st === 'approved' ? raw('selected') : ''}>Approved</option><option value="rejected" ${st === 'rejected' ? raw('selected') : ''}>Rejected</option><option value="all" ${st === 'all' ? raw('selected') : ''}>All</option></select></div>
        <div style="align-self:end"><label class="check"><input type="checkbox" id="plO" ${onlyPlans ? raw('checked') : ''}> Only staff with plans</label></div>
      </div>
      <div class="pl-legend small"><span><i class="pl-key approved"></i> Approved</span><span><i class="pl-key requested"></i> Requested</span>${st === 'all' || st === 'rejected' ? html`<span><i class="pl-key rejected"></i> Rejected</span>` : ''}${todayLeft !== null ? html`<span><i class="pl-key today"></i> Today</span>` : ''}</div></div>
      ${printHeader(`Leave plan ${year}`)}
      <div class="pl-wrap"><div class="pl-chart">
        <div class="pl-row pl-head"><div class="pl-name">Staff</div><div class="pl-track">${months.map((mo) => html`<span class="pl-mon" style="left:${mo.left}%">${mo.name}</span>`)}</div></div>
        ${staff.length ? staff.map((x) => {
          const mine = shown.filter((p) => p.staff_id === x.id);
          const head = x.roster !== lastGroup ? html`<div class="pl-group">${(lastGroup = x.roster)}</div>` : '';
          return html`${head}<div class="pl-row"><div class="pl-name" title="${x.designation}">${x.name}<span class="muted small">${x.designation}</span></div>
            <div class="pl-track">${months.map((mo) => html`<i class="pl-grid" style="left:${mo.left}%"></i>`)}${todayLeft !== null ? html`<i class="pl-today" style="left:${todayLeft}%"></i>` : ''}
            ${mine.map((p) => { const a = p.date_from < yStart ? yStart : p.date_from, b = p.date_to > `${year}-12-31` ? `${year}-12-31` : p.date_to;
              const l = pos(a) / yLen * 100, w = Math.max(0.35, isoDays(a, b) / yLen * 100);
              return html`<button type="button" class="pl-bar ${p.status}" style="left:${l}%;width:${w}%" data-pid="${p.id}" title="${x.name} — ${p.code} ${fmtDate(p.date_from)} – ${fmtDate(p.date_to)} (${isoDays(p.date_from, p.date_to)} days) · ${PLAN_ST[p.status][0]}${p.note ? ' · ' + p.note : ''}"><span>${w > 2.2 ? p.code : ''}</span></button>`; })}</div></div>`;
        }) : html`<div class="empty">No staff match.</div>`}
      </div></div>
      <div class="panel-head"><h2>${icon('list')} Plans</h2><span class="muted small">${shown.length} shown</span></div>
      <div class="table-wrap"><table class="pl-list"><thead><tr><th>Staff</th><th>Leave</th><th>From – to</th><th class="num">Days</th><th>Status</th><th>Note</th>${d.can_edit || d.can_approve ? html`<th></th>` : ''}</tr></thead><tbody>
      ${shown.length ? shown.filter((p) => ids.has(p.staff_id)).map((p) => { const x = staffById[p.staff_id]; return html`<tr class="${d.can_edit ? 'clickable' : ''}" data-pid="${p.id}"><td><b>${x.name}</b><div class="muted small">${x.roster}</div></td>
        <td><b>${p.code}</b> <span class="muted small">${d.types.find((t) => t.code === p.code)?.name || ''}</span></td><td class="nowrap">${fmtDate(p.date_from)} – ${fmtDate(p.date_to)}</td><td class="num">${isoDays(p.date_from, p.date_to)}</td>
        <td><span class="badge ${PLAN_ST[p.status][1]}">${PLAN_ST[p.status][0]}</span></td><td class="small">${p.note || ''}</td>
        ${d.can_edit || d.can_approve ? html`<td class="nowrap pl-acts">${!d.can_approve ? '' : p.status !== 'approved' ? html`<button class="btn small" data-st="approved" data-id="${p.id}">${icon('check')} Approve</button>` : ''}${d.can_approve && p.status !== 'rejected' ? html`<button class="btn small" data-st="rejected" data-id="${p.id}">Reject</button>` : ''}</td>` : ''}</tr>`; })
        : html`<tr><td colspan="${d.can_edit || d.can_approve ? 7 : 6}" class="empty">No leave planned${st === 'open' ? '' : ' with this status'} in ${year}.</td></tr>`}
      </tbody></table></div></div>`.s;
    const go = () => { keep(); draw(); };
    $('#plQ', view).oninput = (e) => { q = e.target.value; keep(); const pos2 = e.target.selectionStart; draw(); const i = $('#plQ', view); i.focus(); i.setSelectionRange(pos2, pos2); };
    $('#plY', view).onchange = (e) => { const qs = new URLSearchParams(location.hash.split('?')[1] || ''); qs.set('year', e.target.value); location.hash = '#/leaveplan?' + qs; };
    $('#plR', view).onchange = (e) => { roster = e.target.value; go(); };
    $('#plS', view).onchange = (e) => { st = e.target.value; go(); };
    $('#plO', view).onchange = (e) => { onlyPlans = e.target.checked; go(); };
    $('#plAdd', view)?.addEventListener('click', () => planForm(d, null, { date_from: year === thisYear ? today() : `${year}-01-01`, date_to: year === thisYear ? today() : `${year}-01-01` }));
    const open = (id) => { const p = d.plans.find((x) => x.id === +id); if (p && d.can_edit) planForm(d, p); };
    $$('.pl-bar', view).forEach((b) => b.onclick = () => open(b.dataset.pid));
    $$('table.pl-list tr[data-pid]', view).forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('button')) open(tr.dataset.pid); });
    $$('[data-st]', view).forEach((b) => b.onclick = (e) => { e.stopPropagation(); busy(b, async () => {
      await PUT('/leave-plans/' + b.dataset.id, { status: b.dataset.st }); toast(b.dataset.st === 'approved' ? 'Approved' : 'Rejected', 'ok'); route(); }); });
    // Excel and PDF look like the chart: what is shown now (filters applied)
    const exportModel = () => {
      const groups = [];
      for (const x of staff) {
        let g = groups[groups.length - 1];
        if (!g || g.name !== x.roster) groups.push(g = { name: x.roster, rows: [] });
        g.rows.push({ name: x.name, designation: x.designation, plans: shown.filter((p) => p.staff_id === x.id).map((p) => ({ from: p.date_from, to: p.date_to, code: p.code, status: p.status, note: p.note })) });
      }
      const stLabel = { open: 'Requested & approved', requested: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', all: 'All plans' }[st];
      return {
        org: [(S.settings.center_name || '').toUpperCase(), (S.settings.center_address || '').toUpperCase()],
        title: `LEAVE PLAN ${year}`, period: `${stLabel}${roster ? ' · ' + (ROSTERS[roster] || STAFF_GROUPS[roster] || roster) : ''}${q.trim() ? ` · search “${q.trim()}”` : ''} · as of ${fmtDate(today())}`,
        year, today: today(), holidays: (d.holidays || []).map((h) => h.date), groups,
        list: shown.map((p) => { const x = staffById[p.staff_id]; return { staff: x.name, designation: x.designation, roster: x.roster, code: p.code, type: d.types.find((t) => t.code === p.code)?.name || '',
          from: p.date_from, to: p.date_to, days: isoDays(p.date_from, p.date_to), status: p.status, note: p.note, by: p.created_by, decided: p.decided_by }; }),
      };
    };
    $('#plXls', view).onclick = (e) => busy(e.currentTarget, async () => { const { downloadPlanXlsx } = await import('./plan-export.js'); await downloadPlanXlsx(exportModel(), `ihc-leave-plan-${year}.xlsx`); });
    $('#plPdf', view).onclick = (e) => busy(e.currentTarget, async () => { const { downloadPlanPdf } = await import('./plan-export.js'); await downloadPlanPdf(exportModel(), `ihc-leave-plan-${year}.pdf`); });
  };
  draw();
};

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

function rosterStaffModal(section, d0) {
  const d = { ...d0, staff: d0.staff.filter((s) => !s.moved && !s.guest) };
  const guests = d0.staff.filter((s) => s.guest);
  const des = [...new Set(d.staff.map((s) => s.designation))];
  const row = (s) => html`<tr data-id="${s.id || ''}">
    <td><input name="designation" list="rdes" value="${s.designation || ''}" required></td>
    <td><input name="name" value="${s.name || ''}" required></td>
    <td><input name="sort_order" type="number" value="${s.sort_order ?? ''}" style="width:70px" placeholder="auto"></td>
    <td><label class="check"><input type="checkbox" name="foreign_worker" ${s.foreign_worker ? raw('checked') : ''}> Foreign</label></td>
    <td>${s.id ? html`<label class="check"><input type="checkbox" name="active" ${s.active ? raw('checked') : ''}> On roster</label>` : ''}</td>
    <td><button class="btn small ${s.id ? '' : 'primary'}" data-save>${s.id ? 'Save' : 'Add'}</button></td></tr>`;
  const m = modal(`Staff list — ${ROSTERS[section]}`, html`
    <p class="small muted">People are grouped by designation, in the order shown (lower numbers first). Untick “On roster” when someone leaves — past rosters keep their name. Tick “Foreign” for foreign workers (1 day off a week in Auto-fill); unticked = local. Permanent / temporary and joining dates are set on the Staff page.</p>
    <datalist id="rdes">${des.map((x) => html`<option value="${x}">`)}${['Health Care Attendants', 'Drivers', 'Clinical Nurse', 'Registered Nurses', 'Enrolled Nurse', 'Medical Officer', 'General Practitioner'].filter((x) => !des.includes(x)).map((x) => html`<option value="${x}">`)}</datalist>
    <div class="table-wrap"><table class="staff-edit"><thead><tr><th>Designation</th><th>Name</th><th>Order</th><th>Worker</th><th></th><th></th></tr></thead>
    <tbody>${d.staff.map(row)}</tbody></table></div>
    ${guests.length ? html`<div class="roster-pick"><h3>${icon('users')} Also on this roster</h3><p class="small muted">Administrative / Public health staff working shifts here. They stay in their group; boxes already filled are kept if you take them off.</p>
      <table class="no-cards"><tbody>${guests.map((g) => html`<tr><td><b>${g.name}</b> <span class="muted small">${g.designation} · ${g.group}</span></td><td style="text-align:right"><button class="btn small" data-unguest="${g.id}">Take off this roster</button></td></tr>`)}</tbody></table></div>` : ''}
    <div class="roster-pick"><h3>${icon('user-plus')} Add to this roster</h3>
      ${d.pickable?.length ? html`<div class="roster-pick-row"><select id="rpPick"><option value="">— Choose from the staff list —</option>${d.pickable.map((p) => html`<option value="${p.id}">${p.name} — ${p.designation} (${p.roster})${p.foreign_worker ? ' · foreign' : ''}</option>`)}</select>
        <button class="btn primary" id="rpAdd">Add</button></div>`
        : html`<p class="small muted">Everyone on the staff list is already on a roster.</p>`}
      <p class="small muted">The list shows Administrative and Public health staff. They stay in their group and are added at the bottom of this roster. ${can('staff_edit') ? html`New person? <a href="#" id="rpNew">Add them to the staff list</a>.` : 'New people are added on the Staff page.'}</p></div>`,
  { wide: true, foot: html`<button class="btn primary" data-a="done">Done</button>` });
  $('#rpAdd', m.el)?.addEventListener('click', (e) => busy(e.target, async () => {
    const id = $('#rpPick', m.el).value; if (!id) throw new Error('Choose a staff member');
    await POST(`/roster/${section}/staff/pick`, { staff_id: +id });
    toast(`${$('#rpPick', m.el).selectedOptions[0].textContent.split(' — ')[0]} added to the roster`, 'ok'); m.close(); route();
  }));
  $$('[data-unguest]', m.el).forEach((b) => b.onclick = (e) => busy(e.target, async () => {
    const g = guests.find((x) => x.id === +b.dataset.unguest);
    if (!(await confirmBox('Take off this roster', `Take ${g.name} off the ${ROSTERS[section]} roster? Boxes already filled for them stay. They stay in ${g.group}.`, 'Take off'))) return;
    await api('DELETE', `/roster/${section}/staff/${g.id}/guest`); toast(`${g.name} taken off this roster`, 'ok'); m.close(); route();
  }));
  $('#rpNew', m.el)?.addEventListener('click', async (e) => {
    e.preventDefault();
    const sd = await GET('/staff');
    if (await staffForm(null, sd, { section })) { m.close(); route(); }
  });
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
  const rule = (ROSTER_RULES[section] || []).find((r) => r.nights);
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
      <button class="btn small" id="addX" type="button" style="margin-top:6px">${icon('plus')} Add row</button>
      <div class="field-hint">Leave the name empty to join the row above (like the two Break Release lines).</div></div>
    <div style="grid-column:1/-1"><label>Shift times (shown in the Duty Count rows)</label><textarea name="rlegend" rows="8">${legendText}</textarea>
      <div class="field-hint">One line per shift, like “M - 08:00 - 16:00” or “M* - 08:00 - 20:00”. Lines starting with # are headings and are ignored.</div></div>
    <div style="grid-column:1/-1"><label>Note under the roster (optional)</label><input name="rnote" value="${c.note || ''}" maxlength="500" placeholder="e.g. * = extended duty, © = compensatory off"></div>
    ${c.signatures.map((g, i) => html`<div style="grid-column:1/-1" class="sig-edit"><label>Signature ${i + 1}</label>
      <div class="sig-fields"><input data-sig="${i}" name="label" value="${g.label}" placeholder="Prepared By"><input data-sig="${i}" name="name" value="${g.name}" placeholder="Name"><input data-sig="${i}" name="title" value="${g.title}" placeholder="Job title"></div>
      <div class="sig-upload"><input type="hidden" data-sig="${i}" name="image" value="${g.image || ''}">
        <img class="sig-prev ${g.image ? '' : 'hidden'}" data-prev="${i}" src="${g.image || ''}" alt="Signature ${i + 1}">
        <label class="btn small">${g.image ? 'Change signature' : html`${icon('signature')} Upload signature`}<input type="file" accept="image/*" data-sigfile="${i}" class="visually-hidden"></label>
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

// ---------------------------------------------------------------------------
// Payment vouchers (Excel / PDF in the health centre's PV template)
// ---------------------------------------------------------------------------
let pvLib = null;
const loadPv = async () => (pvLib ||= await import('./pv.js'));
let annivLib = null;
const loadAnniv = async () => (annivLib ||= await import('./anniv.js'));
const PV_DRAFT = 'ihc_pv_draft';
const pvFile = (v, ext) => `PV_${String(v.pvNo || 'draft').replace(/[^\w-]+/g, '-')}${v.vendor ? '_' + v.vendor.replace(/[^\w-]+/g, '-').slice(0, 40) : ''}.${ext}`;
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

PAGES.pv = async (view, ctx = {}) => {
  if (!can('pv')) throw new Error('You do not have access to payment vouchers');
  const [lib, cfg0, hist0, sf] = await Promise.all([loadPv(), GET('/pv/config'), GET('/pv/history').catch(() => null), import('./sf-voucher.js')]);
  let cfg = cfg0;
  let hist = hist0, histQ = '', histAll = false;
  const yearOf = (iso) => +(iso || today()).slice(0, 4);
  // Budget vouchers have their own number series (B-PV/1622/2027/0001); other types use PV/1622/…
  const isBudgetPv = (t) => /^budget$/i.test(String(t || '').trim());
  // Staff fund vouchers have their own numbers (P2026/01, P2026/02 …) and their own simple form
  const isStaff = (t) => /^staff fund$/i.test(String(t || '').trim());
  const latestOf = (t) => (isBudgetPv(t) ? cfg.latest_budget : isStaff(t) ? cfg.latest_staff : cfg.latest) || '';
  const nextNo = (t, date) => (isStaff(t) && !latestOf(t) ? `P${yearOf(date)}/01` : lib.nextPvNo(latestOf(t), yearOf(date), isBudgetPv(t) ? 'B-' : ''));
  const sfFresh = () => ({ kind: 'materials', event: { name: '', date: '', place: '' }, items: [{ desc: '', qty: '', unit: '', amount: '' }],
    sigs: [{ label: 'Prepared by', name: S.user.full_name || '', designation: S.user.designation || '' }, { label: 'Approved by', name: '', designation: '' }, { label: 'Received by', name: '', designation: '' }] });
  // the staff fund form keeps one line (no GL code) with the total, so the staff fund and PV history work as before
  const sfSync = (x) => { x.sf ||= sfFresh(); x.lines = [{ gl: '', amount: sf.sfTotal(x.sf.items, x.sf.kind) || '' }]; x.invoices = []; x.rate = 1; x.currency = 'MVR'; };
  const sfModel = (x) => { const total = sf.sfTotal(x.sf.items, x.sf.kind); return { org: [S.settings.center_name || 'Inguraidhoo Health Center', S.settings.center_address || 'R. Inguraidhoo, Maldives'], no: x.pvNo, date: x.date, paidTo: x.vendor, kind: x.sf.kind, purpose: x.note,
    event: x.sf.event, items: x.sf.items, total, words: lib.amountWords(total), sigs: x.sf.sigs }; };
  const sfXlsx = (x) => { const md = sfModel(x), mat = md.kind === 'materials', ls = sf.sfLines(md.items, md.kind);
    downloadXLSX(pvFile(x, 'xlsx'), mat ? ['Item', 'Qty', 'Unit price', 'Amount (MVR)'] : ['Expense', 'Amount (MVR)'], ls.map((it) => (mat ? [it.desc, it.qty === '' ? '' : Number(it.qty), it.unit === '' ? '' : Number(it.unit), it.amount] : [it.desc, it.amount])),
      { title: `Staff fund payment voucher ${md.no}`, period: [fmtDate(md.date), `Paid to ${md.paidTo}`, sf.KIND[md.kind], md.purpose, mat ? '' : [md.event.name, md.event.date ? fmtDate(md.event.date) : '', md.event.place].filter(Boolean).join(', ')].filter(Boolean).join(' · '), sheet: 'Voucher', totals: ['Amount (MVR)'] }); };
  const fresh = () => ({ type: 'Budget', account: '', agency: S.settings.center_name ? `R. ${S.settings.center_name.replace(/^R\.\s*/, '')}` : 'R. Inguraidhoo Health Center',
    date: today(), pvNo: nextNo('Budget', today()), pvAuto: true, vendor: '', note: '', comments: '', commentsSame: true, currency: 'MVR', rate: 1,
    invoices: [{ no: '', date: today(), total: '' }], lines: [{ gl: '', amount: '' }], signatories: cfg.signatories.map((g) => ({ ...g })), sigDate: '', savedNo: '' });
  let v = lsGet(PV_DRAFT, null);
  if (!v || !Array.isArray(v.lines)) v = fresh();
  if (isStaff(v.type)) sfSync(v);
  if (v.pvAuto) v.pvNo = nextNo(v.type, v.date);
  const saveDraft = () => lsSet(PV_DRAFT, v);
  const glOptions = (sel) => html`<option value="">Choose GL code…</option>${cfg.gl_codes.map((g) => html`<option ${g === sel ? raw('selected') : ''}>${g}</option>`)}${sel && !cfg.gl_codes.includes(sel) ? html`<option selected>${sel}</option>` : ''}<option value="__add">+ Add new GL code…</option>`;
  const money = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const draw = () => {
    const tt = lib.pvTotals(v);
    view.innerHTML = html`
      <div class="page-head"><div><h1>Payment voucher</h1><div class="muted small">Fill in English. The Excel and PDF use the health centre's PV form, with Dhivehi in Faruma and English in Calibri.</div></div>
        <div class="spacer"></div>
        <div class="btn-row"><button class="btn" id="pvNew">${icon('plus')} New voucher</button><button class="btn" id="pvCfg">${icon('settings')} PV settings &amp; GL codes</button></div></div>
      <div class="pv-layout">
        ${isStaff(v.type) ? html`<div class="pv-form">
          <div class="panel"><div class="panel-head"><h2>${icon('piggy-bank')} Staff fund payment</h2><span class="spacer"></span><span class="small muted">Staff fund vouchers use their own form</span></div><div class="panel-body form-grid">
            <div><label>Type</label><select data-f="type">${lib.PV_TYPES.map((x) => html`<option ${x === v.type ? raw('selected') : ''}>${x}</option>`)}</select><div class="field-hint" id="pvFund"></div></div>
            <div><label>Voucher number</label><input data-f="pvNo" value="${v.pvNo}" maxlength="60">
              <div class="field-hint" id="pvNoHint">${v.pvAuto ? html`Next after the latest (${latestOf(v.type) || 'none yet'})` : html`Typed by hand · <a href="#" id="pvAuto">use next number</a>`}</div></div>
            <div><label>Date</label><input type="date" data-f="date" value="${v.date}"></div>
            <div class="full"><label>Paid to *</label><input data-f="vendor" value="${v.vendor}" list="pvVendors" maxlength="80" placeholder="e.g. shop or staff member">
              <datalist id="pvVendors">${(S.meta?.suppliers || []).map((x) => html`<option value="${x.name}">`)}</datalist></div>
            <div class="full"><label>Payment for</label><div class="seg-pick">${Object.entries(sf.KIND).map(([k, l]) => html`<label class="check"><input type="radio" name="sfKind" data-sf="kind" value="${k}" ${v.sf.kind === k ? raw('checked') : ''}> ${l}</label>`)}</div></div>
            <div class="full"><label>Purpose</label><input data-f="note" value="${v.note}" maxlength="200" placeholder="${v.sf.kind === 'event' ? 'e.g. Staff get-together' : 'e.g. Tea and snacks for the staff room'}"></div>
            ${v.sf.kind === 'event' ? html`<div><label>Event name *</label><input data-sfe="name" value="${v.sf.event.name}" maxlength="120" placeholder="e.g. Year-end staff party"></div>
              <div><label>Event date</label><input type="date" data-sfe="date" value="${v.sf.event.date}"></div>
              <div><label>Place</label><input data-sfe="place" value="${v.sf.event.place}" maxlength="120" placeholder="e.g. Health centre hall"></div>` : ''}
          </div></div>
          <div class="panel"><div class="panel-head"><h2>${icon('list')} ${v.sf.kind === 'event' ? 'Event expenses' : 'Materials'}</h2></div>
            <div class="table-wrap"><table class="lines sf-items"><thead><tr><th>${v.sf.kind === 'event' ? 'Expense' : 'Item'}</th>${v.sf.kind === 'materials' ? html`<th class="num">Qty</th><th class="num">Unit price</th>` : ''}<th class="num">Amount (MVR)</th><th></th></tr></thead><tbody>
              ${v.sf.items.map((it, i) => html`<tr><td><input data-sfi="${i}" data-k="desc" value="${it.desc}" maxlength="150" placeholder="${v.sf.kind === 'event' ? 'e.g. Food and drinks' : 'e.g. Sugar 1kg'}"></td>
                ${v.sf.kind === 'materials' ? html`<td><input type="number" step="any" min="0" data-sfi="${i}" data-k="qty" value="${it.qty}" style="text-align:right;max-width:90px"></td><td><input type="number" step="0.01" min="0" data-sfi="${i}" data-k="unit" value="${it.unit}" style="text-align:right;max-width:120px"></td>
                  <td class="num" data-sfamt="${i}">${money(sf.sfLines([it], 'materials')[0]?.amount || 0)}</td>`
                : html`<td><input type="number" step="0.01" min="0" data-sfi="${i}" data-k="amount" value="${it.amount}" style="text-align:right"></td>`}
                <td>${v.sf.items.length > 1 ? html`<button type="button" class="del" data-sfdel="${i}" aria-label="Remove line">${icon('trash-2')}</button>` : ''}</td></tr>`)}
            </tbody><tfoot><tr><td colspan="${v.sf.kind === 'materials' ? 5 : 3}"><button type="button" class="btn small" id="sfAdd">${icon('plus')} Add ${v.sf.kind === 'event' ? 'expense' : 'item'}</button></td></tr></tfoot></table></div>
            <div class="panel-body pv-total">
              <div><span class="muted small">Total</span><strong>MVR ${money(tt.mvr)}</strong></div>
              <div class="pv-words">${lib.amountWords(tt.mvr)}</div>
            </div></div>
          <div class="panel"><div class="panel-head"><h2>${icon('pen-line')} Signatures</h2></div><div class="panel-body">
            ${v.sf.sigs.map((g, i) => html`<div class="pv-sig"><strong>${g.label}</strong><input data-sfs="${i}" data-k="name" value="${g.name}" placeholder="Name" maxlength="80"><input data-sfs="${i}" data-k="designation" value="${g.designation}" placeholder="Designation" maxlength="100"></div>`)}
          </div></div>
        </div>` : html`<div class="pv-form">
          <div class="panel"><div class="panel-head"><h2>${icon('receipt')} Voucher</h2></div><div class="panel-body form-grid">
            <div><label>Type</label><select data-f="type">${lib.PV_TYPES.map((x) => html`<option ${x === v.type ? raw('selected') : ''}>${x}</option>`)}</select><div class="field-hint" id="pvFund"></div></div>
            <div><label>PV number</label><input data-f="pvNo" value="${v.pvNo}" maxlength="60">
              <div class="field-hint" id="pvNoHint">${v.pvAuto ? html`Next after the latest (${latestOf(v.type) || 'none yet'})` : html`Typed by hand · <a href="#" id="pvAuto">use next number</a>`}</div></div>
            <div><label>Date</label><input type="date" data-f="date" value="${v.date}"><div class="field-hint">Today by default — change if needed</div></div>
            <div><label>Account number</label><input data-f="account" value="${v.account}" maxlength="40"></div>
            <div class="full"><label>Agency</label><input data-f="agency" value="${v.agency}" maxlength="80"></div>
            <div class="full"><label>Vendor (paid to)</label><input data-f="vendor" value="${v.vendor}" list="pvVendors" maxlength="80" placeholder="e.g. Ekomiko">
              <datalist id="pvVendors">${(S.meta?.suppliers || []).map((s) => html`<option value="${s.name}">`)}</datalist></div>
            <div class="full"><label>Note</label><input data-f="note" value="${v.note}" maxlength="200" placeholder="e.g. Payment for Plastic Bags"></div>
            <div class="full"><label class="check"><input type="checkbox" data-f="commentsSame" ${v.commentsSame ? raw('checked') : ''}> Comments same as note</label>
              ${v.commentsSame ? '' : html`<input data-f="comments" value="${v.comments}" maxlength="200" style="margin-top:8px" placeholder="Comments">`}</div>
            <div class="full pv-fixed"><span>Biz. Area <b>${lib.PV_FIXED.bizArea}</b></span><span>Activity <b>${lib.PV_FIXED.activity}</b></span><span>Cost Ctr <b>${lib.PV_FIXED.costCentre}</b></span><span>Fund <b>${lib.PV_FIXED.fund}</b></span><span>Funct Area <b>${lib.PV_FIXED.functArea}</b></span></div>
          </div></div>

          <div class="panel"><div class="panel-head"><h2>${icon('file-text')} Invoices</h2><span class="spacer"></span>
            <div style="display:flex;gap:8px;align-items:center"><label style="margin:0">Rate to MVR</label><input type="number" step="any" min="0" data-f="rate" value="${v.rate}" style="width:90px;height:34px"></div></div>
            <div class="table-wrap"><table class="lines"><thead><tr><th>Invoice no.</th><th>Invoice date</th><th class="num">Total (MVR)</th><th></th></tr></thead><tbody>
              ${v.invoices.map((inv, i) => html`<tr><td><input data-inv="${i}" data-k="no" value="${inv.no}" maxlength="40" placeholder="INV-…"></td><td><input type="date" data-inv="${i}" data-k="date" value="${inv.date}"></td>
                <td><input type="number" step="0.01" min="0" data-inv="${i}" data-k="total" value="${inv.total}" style="text-align:right"></td>
                <td>${v.invoices.length > 1 ? html`<button type="button" class="del" data-delinv="${i}" aria-label="Remove invoice">${icon('trash-2')}</button>` : ''}</td></tr>`)}
            </tbody><tfoot><tr><td colspan="4"><button type="button" class="btn small" id="addInv">${icon('plus')} Add invoice</button></td></tr></tfoot></table></div></div>

          <div class="panel"><div class="panel-head"><h2>${icon('banknote')} GL lines</h2></div>
            <div class="table-wrap"><table class="lines"><thead><tr><th>GL code</th><th class="num">Amount (MVR)</th><th></th></tr></thead><tbody>
              ${v.lines.map((l, i) => html`<tr><td><select data-line="${i}" data-k="gl">${glOptions(l.gl)}</select></td>
                <td><input type="number" step="0.01" min="0" data-line="${i}" data-k="amount" value="${l.amount}" style="text-align:right"></td>
                <td>${v.lines.length > 1 ? html`<button type="button" class="del" data-delline="${i}" aria-label="Remove line">${icon('trash-2')}</button>` : ''}</td></tr>`)}
            </tbody><tfoot><tr><td colspan="3"><button type="button" class="btn small" id="addLine">${icon('plus')} Add GL line</button></td></tr></tfoot></table></div>
            <div class="panel-body pv-total">
              <div><span class="muted small">Grand total</span><strong>MVR ${money(tt.mvr)}</strong></div>
              <div class="pv-words">${lib.amountWords(tt.mvr)}</div>
              ${tt.inv && Math.abs(tt.inv * tt.rate - tt.mvr) > 0.004 ? html`<div class="rule-warn" style="margin:10px 0 0">Invoice total is MVR ${money(tt.inv * tt.rate)} but the GL lines add up to MVR ${money(tt.mvr)}.</div>` : ''}
            </div></div>

          <div class="panel"><div class="panel-head"><h2>${icon('pen-line')} Payment authorisation</h2><span class="spacer"></span><span class="small muted">Defaults are set in PV settings</span></div><div class="panel-body">
            ${v.signatories.map((g, i) => html`<div class="pv-sig"><strong>${g.label}</strong><input data-sig="${i}" data-k="name" value="${g.name}" placeholder="Name" maxlength="80"><input data-sig="${i}" data-k="designation" value="${g.designation}" placeholder="Designation" maxlength="100"></div>`)}
            <div style="max-width:220px;margin-top:10px"><label>Signature date</label><input type="date" data-f="sigDate" value="${v.sigDate || v.date}"></div>
          </div></div>
        </div>`}
        <div class="pv-side">
          <div class="panel pv-actions"><div class="panel-body">
            <div class="pv-big"><span class="muted small">${v.pvNo}</span><strong>MVR ${money(tt.mvr)}</strong><span class="small muted">${v.vendor || 'No vendor yet'}</span></div>
            ${v.savedNo && v.savedNo === v.pvNo ? html`<div class="pv-saved">${icon('circle-check')} Saved in PV history</div>` : ''}
            <div class="pv-btns" style="margin-top:12px"><button class="btn primary" id="pvSave">${icon('save')} Save</button><button class="btn" id="pvPrint">${icon('printer')} Print</button>
              <button class="btn" id="pvXls">${icon('file-spreadsheet')} Excel</button><button class="btn" id="pvPdf">${icon('file-down')} PDF</button></div>
            <div class="field-hint">Save, Print, Excel and PDF all keep this voucher in PV history under ${v.pvNo || 'its PV number'}, and the next voucher continues from that number.</div>
          </div></div>
          <div class="panel"><div class="panel-head"><h2>${icon('eye')} Preview</h2></div><div class="panel-body pv-prev" id="pvPrev"></div></div>
        </div>
      </div>
      <div class="panel" id="pvHist" style="margin-top:18px"></div>`.s;
    drawHist();
    wire();
    preview();
    fundHint();
  };
  // ----- PV history -----
  const loadHist = async () => { try { hist = await GET('/pv/history'); } catch { /* keep what we have */ } drawHist(); };
  const drawHist = () => {
    const box = $('#pvHist', view); if (!box) return;
    const term = histQ.trim().toLowerCase();
    const list = (hist || []).filter((h) => !term || [h.pv_no, h.vendor, h.note, h.type, h.date, h.saved_by, ...(h.gl || [])].join(' ').toLowerCase().includes(term));
    const shown = histAll || term ? list : list.slice(0, 15);
    box.innerHTML = html`<div class="panel-head"><h2>${icon('history')} PV history</h2><span class="muted small">${hist ? `${hist.length} saved` : ''}</span><span class="spacer"></span>
        <input type="search" id="pvHistQ" value="${histQ}" placeholder="Search PV no, vendor, GL…" style="max-width:260px;height:36px">
        ${hist && hist.length ? html`<span class="pv-exp"><select id="pvExpY" aria-label="Year to export" style="height:36px">${histYears().map((y) => html`<option ${y === new Date().getFullYear() ? 'selected' : ''}>${y}</option>`)}</select>
          <button class="btn small" id="pvExp" title="All saved vouchers for this year in one Excel sheet, in PV number order">${icon('file-spreadsheet')} Excel</button></span>` : ''}</div>
      ${hist === null ? html`<div class="panel-body muted">PV history could not be loaded. Check the connection and open this page again.</div>`
        : !list.length ? html`<div class="panel-body muted">${term ? 'No saved voucher matches your search.' : 'No vouchers saved yet. Use Save, Print, Excel or PDF and the voucher appears here.'}</div>`
        : html`<div class="table-wrap"><table class="pv-hist"><thead><tr><th>PV number</th><th>Date</th><th>Vendor</th><th>Type</th><th class="num">Amount (MVR)</th><th>Saved by</th><th></th></tr></thead><tbody>
          ${shown.map((h) => html`<tr data-open="${h.pv_no}" class="clickable"><td><b>${h.pv_no}</b></td><td>${h.date ? fmtDate(h.date) : '—'}</td><td>${h.vendor || '—'}${h.note ? html`<div class="muted small">${h.note}</div>` : ''}</td><td>${h.type}</td>
            <td class="num">${money(h.total)}</td><td>${h.saved_by}<div class="muted small">${h.saved_at ? new Date(h.saved_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}</div></td><td><button class="btn small" data-open="${h.pv_no}">${icon('eye')} View</button></td></tr>`)}
          </tbody></table></div>${list.length > shown.length ? html`<div class="panel-body"><button class="btn small" id="pvHistAll">Show all ${list.length}</button></div>` : ''}`}`.s;
    const q = $('#pvHistQ', box);
    q.oninput = () => { histQ = q.value; const pos = q.selectionStart; drawHist(); const q2 = $('#pvHistQ', view); q2.focus(); q2.setSelectionRange(pos, pos); };
    $('#pvHistAll', box)?.addEventListener('click', () => { histAll = true; drawHist(); });
    $('#pvExp', box)?.addEventListener('click', (e) => busy(e.currentTarget, () => exportYear(+$('#pvExpY', box).value)));
    $$('[data-open]', box).forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); openSaved(el.dataset.open); }));
  };
  const histYears = () => {
    const ys = new Set((hist || []).map((h) => { const m = String(h.pv_no).match(/(\d{4})\D+\d+\s*$/); return m ? +m[1] : +String(h.date).slice(0, 4); }).filter((y) => y > 2000));
    ys.add(new Date().getFullYear());
    return [...ys].sort((a, b) => b - a);
  };
  // One sheet for the year: one row per voucher, in PV number order
  const exportYear = async (year) => {
    const docs = await GET('/pv/export?year=' + year);
    if (!docs.length) { toast(`No saved vouchers for ${year}`, 'error'); return; }
    const dd = (iso) => (iso ? fmtDate(iso) : '');
    const join = (a) => a.filter((x) => x !== '' && x != null).join(', ');
    const H = ['PV No', 'PV Date', 'Type', 'Vendor', 'Note', 'Invoice No.', 'Invoice Date', 'Invoice Total', 'GL Code', 'GL Breakdown', 'Currency', 'Exchange Rate',
      'Amount (Doc Curr)', 'Amount (MVR)', 'Amount in Words', 'Comments', 'Account No.', 'Saved by', 'Saved on'];
    const rows = docs.map(({ pv_no, voucher: x, saved_by, saved_at }) => {
      const sv = { ...fresh(), ...x, invoices: x.invoices || [], lines: x.lines || [] };
      const tt = lib.pvTotals(sv);
      const inv = sv.invoices.filter((i) => i.no || i.date || Number(i.total));
      return [pv_no, sv.date || '', sv.type || '', sv.vendor || '', sv.note || '',
        join(inv.map((i) => i.no)), join(inv.map((i) => dd(i.date))), tt.inv || '',
        join([...new Set(tt.lines.map((l) => l.gl))]), tt.lines.length > 1 ? tt.lines.map((l) => `${l.gl || '—'}: ${money(Number(l.amount) || 0)}`).join('; ') : '',
        sv.currency || 'MVR', tt.rate, tt.doc, tt.mvr, lib.amountWords(tt.mvr), sv.commentsSame ? sv.note || '' : sv.comments || '', sv.account || '',
        saved_by, saved_at ? new Date(saved_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''];
    });
    downloadExcel(`ihc-payment-vouchers-${year}.xlsx`, H, rows, { title: `Payment vouchers ${year}`, period: `${docs.length} vouchers, in PV number order`,
      totals: ['Amount (MVR)'], text: ['PV No', 'GL Code', 'Account No.', 'Invoice No.'] });
  };
  const busyForm = () => v.savedNo !== v.pvNo && (v.vendor.trim() || v.lines.some((l) => Number(l.amount)));
  const openSaved = async (no) => {
    let doc;
    try { doc = await GET('/pv/doc?no=' + encodeURIComponent(no)); } catch (e) { toast(e.message, 'error'); return; }
    const sv = { ...fresh(), ...doc.voucher, pvNo: doc.pv_no, pvAuto: false, savedNo: doc.pv_no };
    const m = modal(`${doc.pv_no}`, html`<div class="pv-view-meta"><span><b>${doc.vendor || '—'}</b></span><span>MVR ${money(doc.total)}</span><span>${doc.type}</span><span>${doc.date ? fmtDate(doc.date) : ''}</span>
        <span class="muted small">Saved by ${doc.saved_by}${doc.saved_at ? ' · ' + new Date(doc.saved_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span></div>
      <div class="pv-prev pv-view" id="pvViewPrev"></div>`, { wide: true,
      foot: html`${S.user.is_admin ? html`<button class="btn danger" data-a="del" style="margin-right:auto">${icon('trash-2')} Delete</button>` : ''}
        <button class="btn" data-a="copy">${icon('copy')} Copy as new</button><button class="btn" data-a="edit">${icon('pencil')} Open to edit</button>
        <button class="btn" data-a="xls">${icon('file-spreadsheet')} Excel</button><button class="btn" data-a="pdf">${icon('file-down')} PDF</button><button class="btn primary" data-a="print">${icon('printer')} Print</button>` });
    if (isStaff(sv.type) && sv.sf) {
      $('#pvViewPrev', m.el).innerHTML = `<style>${sf.SF_CSS}</style>${sf.sfHtml(sfModel(sv))}`;
      $('[data-a=print]', m.el).onclick = () => sf.sfPrint(sfModel(sv));
      $('[data-a=pdf]', m.el).onclick = (e) => busy(e.currentTarget, async () => saveBlob(await sf.sfPdf(sfModel(sv)), pvFile(sv, 'pdf')));
      $('[data-a=xls]', m.el).onclick = () => sfXlsx(sv);
    } else {
    await lib.loadPvFonts();
    const cv = lib.pvCanvas(sv, 1.6); cv.style.width = '100%'; cv.style.height = 'auto'; $('#pvViewPrev', m.el)?.appendChild(cv);
    $('[data-a=print]', m.el).onclick = (e) => busy(e.currentTarget, () => lib.pvPrint(sv));
    $('[data-a=pdf]', m.el).onclick = (e) => busy(e.currentTarget, async () => saveBlob(await lib.pvPdf(sv), pvFile(sv, 'pdf')));
    $('[data-a=xls]', m.el).onclick = () => saveBlob(lib.pvXlsx(sv), pvFile(sv, 'xlsx'));
    }
    $('[data-a=edit]', m.el).onclick = async () => {
      if (busyForm() && !(await confirmBox('Open saved voucher', 'The form has a voucher that is not saved yet. Replace it with this saved voucher?', 'Open'))) return;
      m.close(); v = sv; saveDraft(); draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); toast(`${doc.pv_no} opened. Save keeps the changes under the same number.`, 'ok');
    };
    $('[data-a=copy]', m.el).onclick = async () => {
      if (busyForm() && !(await confirmBox('Copy as new voucher', 'The form has a voucher that is not saved yet. Replace it with a copy of this one?', 'Copy'))) return;
      m.close();
      v = { ...sv, pvAuto: true, savedNo: '', date: today(), sigDate: '', pvNo: nextNo(sv.type, today()), invoices: sv.invoices.map((i) => ({ ...i, no: '', date: today() })) };
      saveDraft(); draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); toast(`Copied as ${v.pvNo}. Check the invoice details, then save.`, 'ok');
    };
    $('[data-a=del]', m.el)?.addEventListener('click', async () => {
      if (!(await confirmBox(`Delete ${doc.pv_no}`, `${doc.pv_no} (${doc.vendor || 'no vendor'}, MVR ${money(doc.total)}) will be removed from PV history. This cannot be undone.`, 'Delete'))) return;
      try { await api('DELETE', '/pv/doc?no=' + encodeURIComponent(doc.pv_no)); } catch (e) { toast(e.message, 'error'); return; }
      m.close(); if (v.savedNo === doc.pv_no) { v.savedNo = ''; saveDraft(); draw(); } toast(`${doc.pv_no} deleted`, 'ok'); loadHist();
    });
  };
  // Save to history. Returns false when the person chose not to replace an existing PV with the same number.
  const saveHist = async () => {
    const body = { pv_no: v.pvNo.trim(), voucher: { ...v, pvNo: v.pvNo.trim() }, replace: v.savedNo === v.pvNo.trim() };
    let r;
    try { r = await POST('/pv/save', body); } catch (e) {
      if (e.status !== 409) throw e;
      const old = (hist || []).find((h) => h.pv_no === body.pv_no);
      if (!(await confirmBox(`${body.pv_no} is already saved`, `${old ? `It was saved for ${old.vendor || 'no vendor'}, MVR ${money(old.total)}. ` : ''}Replace the saved copy with this voucher? To keep both, cancel and change the PV number.`, 'Replace'))) return false;
      r = await POST('/pv/save', { ...body, replace: true });
    }
    cfg = r.config; v.pvNo = body.pv_no; v.savedNo = body.pv_no; v.pvAuto = false; saveDraft();
    hist = [r.saved, ...(hist || []).filter((h) => h.pv_no !== body.pv_no)];
    if (r.funded) { funds = null; toast(`${fmtMoney(r.funded.total)} taken from ${FUND_NAME[r.funded.fund]}`, 'ok'); }
    return true;
  };
  // Which fund pays this voucher, and how much is left there
  let funds = null;
  const fundHint = async () => {
    const el = $('#pvFund', view); if (!el) return;
    try { funds ||= await GET('/funds/summary?year=' + yearOf(v.date)); } catch { el.textContent = ''; return; }
    const type = String(v.type || '').toLowerCase();
    let msg = '';
    if (type === 'petty cash') msg = html`Paid from petty cash · balance ${fmtMoney(funds.petty.balance)}`;
    else if (type === 'staff fund') msg = html`Paid from the staff fund · balance ${fmtMoney(funds.staff.balance)}`;
    else if (type === 'budget') {
      const gls = [...new Set(v.lines.map((l) => l.gl).filter(Boolean))];
      const rows = gls.map((g) => funds.budget.rows.find((r) => r.gl_code === g) || { gl_code: g, remaining: 0, allocated: 0 });
      msg = gls.length ? html`Budget ${funds.budget.year} left: ${rows.map((r) => html`<b class="${r.remaining < 0 ? 'fin-neg' : ''}">${r.gl_code} ${fmtMoney(r.remaining)}</b>${r.allocated ? '' : ' (no budget set)'}`).map((x) => x.s).join(' · ')}` : html`Paid from the budget of each GL code`;
    }
    el.innerHTML = typeof msg === 'string' ? msg : msg.s;
  };
  let prevTimer;
  const preview = () => { clearTimeout(prevTimer); prevTimer = setTimeout(async () => {
    if (isStaff(v.type)) { const box = $('#pvPrev', view); if (box) box.innerHTML = `<style>${sf.SF_CSS}</style>${sf.sfHtml(sfModel(v))}`; return; }
    await lib.loadPvFonts(); const box = $('#pvPrev', view); if (!box) return; box.innerHTML = ''; const cv = lib.pvCanvas(v, 1.5); cv.style.width = '100%'; cv.style.height = 'auto'; box.appendChild(cv); }, 250); };
  const soft = () => { saveDraft(); preview(); fundHint(); const tt = lib.pvTotals(v); const big = $('.pv-big strong', view); if (big) big.textContent = 'MVR ' + money(tt.mvr); const tot = $('.pv-total strong', view); if (tot) tot.textContent = 'MVR ' + money(tt.mvr); const w = $('.pv-words', view); if (w) w.textContent = lib.amountWords(tt.mvr); };
  const addGl = () => new Promise((resolve) => {
    const m = modal('Add GL code', html`<form class="form-grid"><div class="full"><label>New GL code</label><input name="gl" inputmode="numeric" pattern="[0-9]{3,12}" required placeholder="e.g. 222010"></div></form>`,
      { foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Add</button>` });
    $('[data-a=c]', m.el).onclick = () => { m.close(); resolve(null); };
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('form', m.el); if (!f.reportValidity()) return;
      const code = f.gl.value.trim();
      cfg = await PUT('/pv/config', { gl_codes: [...cfg.gl_codes, code] });
      m.close(); toast(`GL code ${code} added`, 'ok'); resolve(code);
    });
  });
  const wire = () => {
    $$('[data-f]', view).forEach((el) => {
      const k = el.dataset.f;
      const ev = el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'date' ? 'change' : 'input';
      el.addEventListener(ev, () => {
        if (k === 'commentsSame') { v.commentsSame = el.checked; if (!el.checked && !v.comments) v.comments = v.note; v.comments = v.commentsSame ? v.note : v.comments; saveDraft(); draw(); return; }
        v[k] = k === 'rate' ? (el.value === '' ? 1 : Number(el.value)) : el.value;
        if (k === 'note' && v.commentsSame) v.comments = v.note;
        if (k === 'pvNo') v.pvAuto = false;
        if (k === 'type') {
          const wasStaff = !!$('.sf-items', view);
          if (v.pvAuto) v.pvNo = nextNo(v.type, v.date);
          if (isStaff(v.type) !== wasStaff) { // the staff fund has its own form: switch the whole form
            if (isStaff(v.type)) sfSync(v); else { v.lines = [{ gl: '', amount: '' }]; v.invoices = [{ no: '', date: v.date, total: '' }]; }
            saveDraft(); draw(); return;
          }
          if (v.pvAuto) { const p = $('[data-f=pvNo]', view); if (p) p.value = v.pvNo; const hnt = $('#pvNoHint', view); if (hnt) hnt.textContent = `Next after the latest (${latestOf(v.type) || 'none yet'})`; }
        }
        if (k === 'pvNo' || k === 'type') { const lab = $('.pv-big .muted.small', view); if (lab) lab.textContent = v.pvNo; }
        if (k === 'date' && v.pvAuto) { v.pvNo = nextNo(v.type, v.date); const p = $('[data-f=pvNo]', view); if (p) p.value = v.pvNo; const lab = $('.pv-big .muted.small', view); if (lab) lab.textContent = v.pvNo; }
        if (k === 'sigDate' && v.sigDate === v.date) v.sigDate = '';
        soft();
      });
    });
    $$('[data-inv]', view).forEach((el) => el.addEventListener(el.type === 'date' ? 'change' : 'input', () => { v.invoices[+el.dataset.inv][el.dataset.k] = el.value; soft(); }));
    $$('[data-line]', view).forEach((el) => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', async () => {
      const l = v.lines[+el.dataset.line];
      if (el.value === '__add') { const code = await addGl(); l.gl = code || l.gl; saveDraft(); draw(); return; }
      l[el.dataset.k] = el.value; soft();
    }));
    $$('[data-sig]', view).forEach((el) => el.addEventListener('input', () => { v.signatories[+el.dataset.sig][el.dataset.k] = el.value; soft(); }));
    $('#addInv', view)?.addEventListener('click', () => { v.invoices.push({ no: '', date: v.date, total: '' }); saveDraft(); draw(); });
    $('#addLine', view)?.addEventListener('click', () => { v.lines.push({ gl: '', amount: '' }); saveDraft(); draw(); });
    // staff fund form
    $$('[data-sf]', view).forEach((el) => el.addEventListener('change', () => { v.sf[el.dataset.sf] = el.value; sfSync(v); saveDraft(); draw(); }));
    $$('[data-sfe]', view).forEach((el) => el.addEventListener(el.type === 'date' ? 'change' : 'input', () => { v.sf.event[el.dataset.sfe] = el.value; soft(); }));
    $$('[data-sfi]', view).forEach((el) => el.addEventListener('input', () => {
      const i = +el.dataset.sfi; v.sf.items[i][el.dataset.k] = el.value; sfSync(v);
      const c = $(`[data-sfamt="${i}"]`, view); if (c) c.textContent = money(sf.sfLines([v.sf.items[i]], 'materials')[0]?.amount || 0);
      soft();
    }));
    $$('[data-sfs]', view).forEach((el) => el.addEventListener('input', () => { v.sf.sigs[+el.dataset.sfs][el.dataset.k] = el.value; soft(); }));
    $('#sfAdd', view)?.addEventListener('click', () => { v.sf.items.push({ desc: '', qty: '', unit: '', amount: '' }); saveDraft(); draw(); });
    $$('[data-sfdel]', view).forEach((b) => b.onclick = () => { v.sf.items.splice(+b.dataset.sfdel, 1); sfSync(v); saveDraft(); draw(); });
    $$('[data-delinv]', view).forEach((b) => b.onclick = () => { v.invoices.splice(+b.dataset.delinv, 1); saveDraft(); draw(); });
    $$('[data-delline]', view).forEach((b) => b.onclick = () => { v.lines.splice(+b.dataset.delline, 1); saveDraft(); draw(); });
    $('#pvAuto', view)?.addEventListener('click', (e) => { e.preventDefault(); v.pvAuto = true; v.pvNo = nextNo(v.type, v.date); saveDraft(); draw(); });
    $('#pvNew', view).onclick = async () => { if (await confirmBox('New voucher', 'Clear this form and start a new voucher with the next PV number?', 'Start new')) { v = fresh(); saveDraft(); draw(); } };
    $('#pvCfg', view).onclick = () => pvSettings();
    const check = () => {
      if (isStaff(v.type)) {
        sfSync(v);
        if (!v.pvNo.trim()) throw new Error('Enter the voucher number');
        if (!v.vendor.trim()) throw new Error('Enter who is paid');
        if (v.sf.kind === 'event' && !v.sf.event.name.trim()) throw new Error('Enter the event name');
        if (!sf.sfTotal(v.sf.items, v.sf.kind)) throw new Error(`Add at least one ${v.sf.kind === 'event' ? 'expense' : 'item'} with an amount`);
        return;
      }
      const tt = lib.pvTotals(v);
      if (!v.pvNo.trim()) throw new Error('Enter the PV number');
      if (!v.vendor.trim()) throw new Error('Enter the vendor');
      if (!tt.lines.length || !tt.mvr) throw new Error('Add at least one GL line with an amount');
      if (tt.lines.some((l) => !l.gl)) throw new Error('Choose a GL code for every line');
    };
    // Every output keeps the voucher in PV history first; if saving fails (no internet), the file is still made
    const out = (make) => async (e) => {
      const btn = e.currentTarget;
      await busy(btn, async () => {
        check();
        let saved = false;
        try { if (!(await saveHist())) return; saved = true; } catch (err) { toast(`Not saved to PV history: ${err.message}`, 'error'); }
        await make();
        if (saved) { draw(); toast(`${v.pvNo} saved in PV history`, 'ok'); }
      });
    };
    $('#pvSave', view).onclick = (e) => busy(e.currentTarget, async () => { check(); if (await saveHist()) { draw(); toast(`${v.pvNo} saved in PV history`, 'ok'); } });
    $('#pvPrint', view).onclick = out(() => (isStaff(v.type) ? sf.sfPrint(sfModel(v)) : lib.pvPrint(v)));
    $('#pvXls', view).onclick = out(async () => (isStaff(v.type) ? sfXlsx(v) : saveBlob(lib.pvXlsx(v), pvFile(v, 'xlsx'))));
    $('#pvPdf', view).onclick = out(async () => saveBlob(isStaff(v.type) ? await sf.sfPdf(sfModel(v)) : await lib.pvPdf(v), pvFile(v, 'pdf')));
  };
  const pvSettings = () => {
    let codes = [...cfg.gl_codes];
    const m = modal('PV settings & GL codes', html`<form class="form-grid" id="pvCfgF">
      <div class="full"><label>Latest PV number used</label><input name="latest" value="${cfg.latest}" maxlength="60" placeholder="e.g. PV/1622/2026/0045">
        <div class="field-hint">Type the last PV number you issued for Petty cash vouchers. New vouchers continue from the next number (for example 0045 → 0046). A new year starts again at 0001.</div></div>
      <div class="full"><label>Latest Budget PV number used</label><input name="latest_budget" value="${cfg.latest_budget || ''}" maxlength="60" placeholder="e.g. B-PV/1622/2027/0001">
        <div class="field-hint">Budget vouchers have their own numbers, starting at B-PV/1622/${new Date().getFullYear()}/0001. Leave empty to start from 0001.</div></div>
      <div class="full"><label>Latest Staff fund voucher number used</label><input name="latest_staff" value="${cfg.latest_staff || ''}" maxlength="60" placeholder="e.g. P${new Date().getFullYear()}/05">
        <div class="field-hint">Staff fund vouchers have their own numbers and form, starting at P${new Date().getFullYear()}/01. Leave empty to start from 01.</div></div>
      <div class="full"><label>GL codes</label><div class="pv-codes" id="pvCodes"></div>
        <div style="display:flex;gap:8px;margin-top:8px"><input id="pvNewCode" inputmode="numeric" placeholder="Add GL code, e.g. 222010" style="max-width:240px"><button type="button" class="btn" id="pvAddCode">${icon('plus')} Add</button></div></div>
      <div class="full"><label>Default signatures</label>${cfg.signatories.map((g, i) => html`<div class="pv-sig"><input name="label${i}" value="${g.label}" maxlength="40" style="max-width:150px"><input name="name${i}" value="${g.name}" placeholder="Name" maxlength="80"><input name="des${i}" value="${g.designation}" placeholder="Designation" maxlength="100"></div>`)}</div>
    </form>`, { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save settings</button>` });
    const drawCodes = () => { $('#pvCodes', m.el).innerHTML = html`${codes.map((c) => html`<span class="pv-code">${c}<button type="button" data-rm="${c}" aria-label="Remove ${c}">${icon('x')}</button></span>`)}`.s;
      $$('[data-rm]', m.el).forEach((b) => b.onclick = () => { codes = codes.filter((x) => x !== b.dataset.rm); drawCodes(); }); };
    drawCodes();
    const addCode = () => { const inp = $('#pvNewCode', m.el); const c = inp.value.trim(); if (!/^\d{3,12}$/.test(c)) { toast('GL code should be numbers only', 'error'); return; } if (!codes.includes(c)) codes = [...codes, c].sort(); inp.value = ''; drawCodes(); };
    $('#pvAddCode', m.el).onclick = addCode;
    $('#pvNewCode', m.el).onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCode(); } };
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('#pvCfgF', m.el);
      cfg = await PUT('/pv/config', { latest: f.latest.value, latest_budget: f.latest_budget.value, latest_staff: f.latest_staff.value, gl_codes: codes, signatories: [0, 1, 2, 3].map((i) => ({ label: f['label' + i].value, name: f['name' + i].value, designation: f['des' + i].value })) });
      if (v.pvAuto) v.pvNo = nextNo(v.type, v.date);
      m.close(); toast('PV settings saved', 'ok'); saveDraft(); draw();
    });
  };
  draw();
  const openNo = ctx.query?.get?.('open');
  if (openNo) openSaved(openNo);
};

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
// Installable app (full-screen on phones). The worker never stores data; see sw.js.
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
