// Inguraidhoo Health Center - Inventory API (shared by Netlify and Cloudflare)
// The platform adapter passes a Request and a "pool" ({ query, connect })
// to handle(); everything else here is platform-independent.
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

// ---------------------------------------------------------------------------
// Database (per-request pool provided by the platform adapter)
// ---------------------------------------------------------------------------
const als = new AsyncLocalStorage();
const db = () => als.getStore().pool;
const q = async (text, params = []) => (await db().query(text, params)).rows;
const q1 = async (text, params = []) => (await q(text, params))[0] || null;

async function tx(fn) {
  const client = await db().connect();
  try {
    await client.query('begin');
    const result = await fn({
      q: async (t, p = []) => (await client.query(t, p)).rows,
      q1: async (t, p = []) => (await client.query(t, p)).rows[0] || null,
    });
    await client.query('commit');
    return result;
  } catch (e) {
    try { await client.query('rollback'); } catch {}
    throw e;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const str = (v, max = 500) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s.slice(0, max);
};
const reqStr = (v, label, max = 500) => str(v, max) ?? fail(400, `${label} is required`);
const numOrNull = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) fail(400, `Invalid number: ${v}`);
  return n;
};
const posNum = (v, label) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) fail(400, `${label} must be greater than 0`);
  return Math.round(n * 100) / 100;
};
const intOrNull = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = parseInt(v, 10);
  if (!Number.isInteger(n)) fail(400, `Invalid id: ${v}`);
  return n;
};
const dateOrNull = (v, label = 'Date') => {
  const s = str(v, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) fail(400, `${label} must be YYYY-MM-DD`);
  return s;
};
const todayMV = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Indian/Maldives' }).format(new Date());
const bool = (v) => v === true || v === 'true' || v === 1 || v === '1';

// Password hashing: PBKDF2-SHA256 via Web Crypto (fits Cloudflare's free-plan
// CPU limit). Older scrypt hashes are still accepted and upgraded on sign-in.
const PBKDF2_ITERATIONS = 20000;
const hex = (buf) => Buffer.from(buf).toString('hex');
async function pbkdf2(pw, salt, iterations) {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${hex(salt)}$${hex(await pbkdf2(pw, salt, PBKDF2_ITERATIONS))}`;
}
const safeEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
async function verifyPassword(pw, stored) {
  const parts = String(stored).split('$');
  if (parts[0] === 'pbkdf2' && parts.length === 4) {
    const iterations = parseInt(parts[1], 10);
    if (!(iterations > 0 && iterations <= 1000000)) return false;
    return safeEqual(await pbkdf2(pw, Buffer.from(parts[2], 'hex'), iterations), Buffer.from(parts[3], 'hex'));
  }
  if (parts[0] === 'scrypt' && parts.length === 3) {
    return safeEqual(crypto.scryptSync(pw, Buffer.from(parts[1], 'hex'), 64), Buffer.from(parts[2], 'hex'));
  }
  return false;
}
function checkPasswordStrength(pw) {
  if (typeof pw !== 'string' || pw.length < 8) fail(400, 'Password must be at least 8 characters');
  if (pw.length > 200) fail(400, 'Password is too long');
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const SESSION_DAYS = 7;
const ROLE_RANK = { viewer: 1, staff: 2, storekeeper: 3, admin: 4 };
const ROLES = Object.keys(ROLE_RANK);
// What a non-admin account may do. Administrators can do everything, including managing user accounts.
const PERMS = ['stock_view', 'stock_issue', 'stock_manage', 'equipment_view', 'equipment_log', 'equipment_manage',
  'roster_view_hca', 'roster_edit_hca', 'roster_view_nurses', 'roster_edit_nurses', 'roster_view_doctors', 'roster_edit_doctors',
  'leave_view', 'leave_edit', 'leaveplan_view', 'leaveplan_edit', 'leaveplan_approve', 'reports', 'settings', 'anniv_view', 'anniv_edit', 'staff_view', 'staff_edit',
  'pv', 'petty_view', 'petty_edit', 'budget_view', 'budget_edit', 'stafffund_view', 'stafffund_edit', 'fin_report'];
// Access lists saved before the finance and anniversary choices existed carry no '_v2' mark:
// they keep what they could do then (everyone saw anniversaries; 'pv' covered all the finance pages).
const PERMS_V2 = '_v2';
const FIN_ALL = ['petty_view', 'petty_edit', 'budget_view', 'budget_edit', 'stafffund_view', 'stafffund_edit', 'fin_report'];
function olderPerms(list) {
  const p = [...list, 'anniv_view'];
  if (['leave_edit', 'settings', 'roster_edit_hca', 'roster_edit_nurses', 'roster_edit_doctors'].some((x) => list.includes(x))) p.push('anniv_edit');
  if (list.includes('pv')) p.push(...FIN_ALL);
  if (list.some((x) => x === 'leave_edit' || x.startsWith('roster_edit_'))) p.push('staff_view', 'staff_edit');
  else if (list.some((x) => x === 'leave_view' || x.startsWith('roster_view_'))) p.push('staff_view');
  return p;
}
// Older access lists saved with '_v2' (before the Staff page) get Staff access from what they could already do
// Each time a module gets its own access choices, lists saved before that get them from what they could already do.
// The marks '_v3', '_v4' ... say which of these steps a saved list has already been through.
function v2Perms(list) {
  const p = [...list];
  if (!list.includes('_v3')) { // Staff page
    if (list.some((x) => x === 'leave_edit' || x.startsWith('roster_edit_'))) p.push('staff_view', 'staff_edit');
    else if (list.some((x) => x === 'leave_view' || x.startsWith('roster_view_'))) p.push('staff_view');
  }
  if (!list.includes('_v4')) { // Leave plan (was part of leave balance access)
    if (list.includes('leave_view') || list.includes('leave_edit')) p.push('leaveplan_view');
    if (list.includes('leave_edit')) p.push('leaveplan_edit', 'leaveplan_approve');
  }
  return p;
}
// Accounts made before access lists existed: work out their access from the old role
function legacyPerms(u) {
  const r = ROLE_RANK[u.role] || 1;
  const p = ['stock_view', 'equipment_view', 'reports', 'leave_view', 'roster_view_hca', 'roster_view_nurses', 'roster_view_doctors'];
  if (r >= 2) p.push('stock_issue', 'equipment_log');
  if (r >= 3) p.push('stock_manage', 'equipment_manage');
  if (u.can_edit_roster) p.push('roster_edit_hca', 'roster_edit_nurses', 'roster_edit_doctors', 'leave_edit');
  return p;
}
function permsOf(u) {
  if (!u) return new Set();
  if (u.role === 'admin') return new Set(PERMS);
  const list = Array.isArray(u.permissions) ? (u.permissions.includes(PERMS_V2) ? v2Perms(u.permissions) : v2Perms(olderPerms(u.permissions))) : v2Perms(olderPerms(legacyPerms(u)));
  return new Set(list.filter((x) => PERMS.includes(x)));
}
const can = (u, p) => !!u && (u.role === 'admin' || (Array.isArray(p) ? p.some((x) => permsOf(u).has(x)) : permsOf(u).has(p)));
// p may be a list: any one of them is enough
function needPerm(user, p, msg) {
  if (!user) fail(401, 'Please sign in');
  if (!can(user, p)) fail(403, msg || 'You do not have permission to do this');
}
// A cleaned access list from a form: only known keys; edit/manage also gives view
function cleanPerms(list) {
  const set = new Set((Array.isArray(list) ? list : []).filter((x) => PERMS.includes(x)));
  if (set.has('stock_manage') || set.has('stock_issue')) set.add('stock_view');
  if (set.has('equipment_manage') || set.has('equipment_log')) set.add('equipment_view');
  for (const sec of ['hca', 'nurses', 'doctors']) if (set.has('roster_edit_' + sec)) set.add('roster_view_' + sec);
  if (set.has('leave_edit')) set.add('leave_view');
  if (set.has('anniv_edit')) set.add('anniv_view');
  if (set.has('staff_edit')) set.add('staff_view');
  if (set.has('leaveplan_edit') || set.has('leaveplan_approve')) set.add('leaveplan_view');
  for (const f of ['petty', 'budget', 'stafffund']) if (set.has(f + '_edit')) set.add(f + '_view');
  return [...PERMS.filter((x) => set.has(x)), PERMS_V2, '_v3', '_v4'];
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await q(
    `insert into sessions(token_hash, user_id, expires_at) values ($1, $2, now() + ($3 || ' days')::interval)`,
    [sha256(token), userId, String(SESSION_DAYS)],
  );
  await q(`delete from sessions where expires_at < now()`);
  return token;
}

async function authUser(req) {
  const h = req.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const row = await q1(
    `select u.id, u.username, u.full_name, u.designation, u.role, u.must_change_password, u.can_edit_roster, u.permissions
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now() and u.active`,
    [sha256(m[1])],
  );
  return row;
}
function need(user, role) {
  if (!user) fail(401, 'Please sign in');
  if (ROLE_RANK[user.role] < ROLE_RANK[role]) fail(403, 'You do not have permission to do this');
}

async function getSettings() {
  const rows = await q(`select key, value from settings where key not like 'pvdoc:%' and key not like 'staffphoto:%' and key not like 'staffpast:%'`);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
async function warnDays() {
  const r = await q1(`select value from settings where key = 'expiry_warning_days'`);
  const n = parseInt(r?.value, 10);
  return Number.isInteger(n) && n > 0 ? n : 90;
}

const KIND_PREFIX = { medicine: 'MED', consumable: 'CON', equipment: 'EQP', lab: 'LAB', office: 'OFF' };

// Item list query with computed stock values
const ITEM_SELECT = `
  select i.id, i.code, i.name, i.category_id, c.name as category, c.kind, i.unit, i.dosage_form,
         i.strength, i.reorder_level::float8 as reorder_level, i.track_expiry, i.storage_location,
         i.notes, i.active,
         coalesce(s.stock, 0)::float8 as stock,
         coalesce(s.usable, 0)::float8 as usable_stock,
         coalesce(s.expired, 0)::float8 as expired_stock,
         coalesce(s.expiring, 0)::float8 as expiring_stock,
         s.next_expiry::text as next_expiry,
         coalesce(s.value, 0)::float8 as stock_value
    from items i
    join categories c on c.id = i.category_id
    left join lateral (
      select sum(b.qty) as stock,
             sum(b.qty) filter (where b.expiry_date is null or b.expiry_date >= current_date) as usable,
             sum(b.qty) filter (where b.expiry_date < current_date) as expired,
             sum(b.qty) filter (where b.expiry_date >= current_date and b.expiry_date <= current_date + $1::int) as expiring,
             min(b.expiry_date) filter (where b.expiry_date >= current_date and b.qty > 0) as next_expiry,
             sum(b.qty * coalesce(b.unit_cost, 0)) as value
        from batches b where b.item_id = i.id and b.qty > 0
    ) s on true`;

// ---------------------------------------------------------------------------
// Stock operations (all run inside a transaction)
// ---------------------------------------------------------------------------
async function itemBalance(t, itemId) {
  const r = await t.q1(`select coalesce(sum(qty),0)::float8 as bal from batches where item_id = $1`, [itemId]);
  return r.bal;
}
async function lockItem(t, itemId) {
  const item = await t.q1(`select id, name, unit, track_expiry, active from items where id = $1 for update`, [itemId]);
  if (!item) fail(404, `Item ${itemId} not found`);
  return item;
}

async function receiveLine(t, user, hdr, line) {
  const itemId = intOrNull(line.item_id) ?? fail(400, 'Item is required');
  const qty = posNum(line.qty, 'Quantity');
  const item = await lockItem(t, itemId);
  const batchNo = str(line.batch_no, 80) || '';
  const expiry = dateOrNull(line.expiry_date, 'Expiry date');
  if (item.track_expiry && !expiry) fail(400, `Expiry date is required for ${item.name}`);
  const unitCost = numOrNull(line.unit_cost);
  if (unitCost !== null && unitCost < 0) fail(400, 'Unit cost cannot be negative');

  let batch = await t.q1(
    `select id from batches where item_id = $1 and batch_no = $2 and expiry_date is not distinct from $3::date for update`,
    [itemId, batchNo, expiry],
  );
  if (batch) {
    await t.q(
      `update batches set qty = qty + $2, unit_cost = coalesce($3, unit_cost), supplier_id = coalesce($4, supplier_id) where id = $1`,
      [batch.id, qty, unitCost, hdr.supplier_id],
    );
  } else {
    batch = await t.q1(
      `insert into batches(item_id, batch_no, expiry_date, qty, unit_cost, supplier_id) values ($1,$2,$3,$4,$5,$6) returning id`,
      [itemId, batchNo, expiry, qty, unitCost, hdr.supplier_id],
    );
  }
  const bal = await itemBalance(t, itemId);
  await t.q(
    `insert into movements(type, movement_date, item_id, batch_id, qty, balance_after, supplier_id, reference, reason, note, user_id)
     values ('receive', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [hdr.movement_date, itemId, batch.id, qty, bal, hdr.supplier_id, hdr.reference, hdr.reason, str(line.note) ?? hdr.note, user.id],
  );
  return { item_id: itemId, batch_id: batch.id, qty, balance: bal };
}

async function issueLine(t, user, hdr, line) {
  const itemId = intOrNull(line.item_id) ?? fail(400, 'Item is required');
  const qty = posNum(line.qty, 'Quantity');
  const item = await lockItem(t, itemId);
  const batchId = intOrNull(line.batch_id);

  // First-expiry-first-out across usable (not expired) batches, unless a batch is chosen
  const batches = batchId
    ? await t.q(
        `select id, qty::float8 as qty, expiry_date::text as expiry_date from batches
          where id = $1 and item_id = $2 and qty > 0 and (expiry_date is null or expiry_date >= current_date) for update`,
        [batchId, itemId])
    : await t.q(
        `select id, qty::float8 as qty, expiry_date::text as expiry_date from batches
          where item_id = $1 and qty > 0 and (expiry_date is null or expiry_date >= current_date)
          order by expiry_date asc nulls last, received_at asc, id asc for update`,
        [itemId]);
  const available = batches.reduce((a, b) => a + b.qty, 0);
  if (available + 1e-9 < qty) {
    fail(400, `Not enough usable stock of ${item.name}: ${available} ${item.unit} available, ${qty} requested` +
      (batchId ? ' in the selected batch' : '') + '. Expired stock cannot be issued.');
  }
  let remaining = qty;
  const used = [];
  for (const b of batches) {
    if (remaining <= 0) break;
    const take = Math.min(b.qty, remaining);
    remaining = Math.round((remaining - take) * 100) / 100;
    await t.q(`update batches set qty = qty - $2 where id = $1`, [b.id, take]);
    const bal = await itemBalance(t, itemId);
    await t.q(
      `insert into movements(type, movement_date, item_id, batch_id, qty, balance_after, department_id, reference, reason, note, user_id)
       values ('issue', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [hdr.movement_date, itemId, b.id, -take, bal, hdr.department_id, hdr.reference, hdr.reason, str(line.note) ?? hdr.note, user.id],
    );
    used.push({ batch_id: b.id, qty: take, expiry_date: b.expiry_date });
  }
  return { item_id: itemId, qty, batches: used, balance: await itemBalance(t, itemId) };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, handler });
};

// ----- Setup & auth -----
route('GET', '/setup', async () => {
  const r = await q1(`select count(*)::int as n from users`);
  return { needed: r.n === 0, center: (await getSettings()).center_name };
});

route('POST', '/setup', async ({ body }) => {
  const username = reqStr(body.username, 'Username', 50).toLowerCase();
  const fullName = reqStr(body.full_name, 'Full name', 120);
  checkPasswordStrength(body.password);
  const created = await tx(async (t) => {
    await t.q(`lock table users in exclusive mode`);
    const r = await t.q1(`select count(*)::int as n from users`);
    if (r.n > 0) fail(409, 'Setup has already been completed');
    return t.q1(
      `insert into users(username, full_name, designation, role, password_hash) values ($1,$2,$3,'admin',$4) returning id`,
      [username, fullName, str(body.designation, 120), await hashPassword(body.password)],
    );
  });
  const token = await createSession(created.id);
  return { token };
});

// Keep-alive: a daily scheduled job (.github/workflows/keepalive.yml) calls this so the database sees activity
// even when nobody uses the app for a week (Supabase Free plan pauses idle projects). No login, no data returned.
route('GET', '/ping', async () => {
  await q1(`select count(*)::int as n from items`);
  return { ok: true, at: new Date().toISOString() };
});
route('POST', '/login', async ({ body }) => {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const u = await q1(`select id, password_hash, active, failed_logins, locked_until > now() as locked from users where username = $1`, [username]);
  if (u?.locked) fail(429, 'Too many failed attempts. Try again in 15 minutes or ask an admin.');
  if (!u || !u.active || !(await verifyPassword(password, u.password_hash))) {
    if (u) {
      await q(
        `update users set failed_logins = failed_logins + 1,
                locked_until = case when failed_logins + 1 >= 5 then now() + interval '15 minutes' else locked_until end
          where id = $1`, [u.id]);
    }
    fail(401, 'Wrong username or password');
  }
  await q(`update users set failed_logins = 0, locked_until = null, last_login_at = now() where id = $1`, [u.id]);
  if (!String(u.password_hash).startsWith('pbkdf2$')) {
    await q(`update users set password_hash = $2 where id = $1`, [u.id, await hashPassword(password)]);
  }
  return { token: await createSession(u.id) };
});

route('POST', '/logout', async ({ req }) => {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (m) await q(`delete from sessions where token_hash = $1`, [sha256(m[1])]);
  return { ok: true };
});

route('GET', '/me', async ({ user }) => {
  need(user, 'viewer');
  return { user: { ...user, is_admin: user.role === 'admin', perms: [...permsOf(user)] }, settings: await getSettings() };
});

route('POST', '/me/password', async ({ user, body }) => {
  need(user, 'viewer');
  const u = await q1(`select password_hash from users where id = $1`, [user.id]);
  if (!(await verifyPassword(String(body.current_password || ''), u.password_hash))) fail(400, 'Current password is wrong');
  checkPasswordStrength(body.new_password);
  await q(`update users set password_hash = $2, must_change_password = false where id = $1`, [user.id, await hashPassword(body.new_password)]);
  return { ok: true };
});

// ----- Lookups -----
route('GET', '/meta', async ({ user }) => {
  need(user, 'viewer');
  const [categories, departments, suppliers, settings] = await Promise.all([
    q(`select id, name, kind from categories order by kind, name`),
    q(`select id, name, active from departments order by name`),
    q(`select id, name, contact, phone, email, notes, active from suppliers order by name`),
    getSettings(),
  ]);
  return { categories, departments, suppliers, settings };
});

// ----- Dashboard -----
route('GET', '/dashboard', async ({ user }) => {
  need(user, 'viewer');
  const days = await warnDays();
  const items = await q(`${ITEM_SELECT} where i.active`, [days]);
  const low = items.filter((i) => i.usable_stock <= i.reorder_level && i.reorder_level > 0 && i.kind !== 'equipment');
  const out = items.filter((i) => i.usable_stock <= 0 && i.kind !== 'equipment');
  const expiring = await q(
    `select b.id as batch_id, i.id as item_id, i.code, i.name, i.unit, b.batch_no, b.expiry_date::text as expiry_date,
            b.qty::float8 as qty, (b.expiry_date - current_date) as days_left
       from batches b join items i on i.id = b.item_id
      where b.qty > 0 and b.expiry_date is not null and b.expiry_date <= current_date + $1::int and i.active
      order by b.expiry_date limit 50`, [days]);
  const recent = await q(
    `select m.id, m.created_at, m.movement_date::text as movement_date, m.type, m.qty::float8 as qty, i.name as item, i.unit,
            d.name as department, s.name as supplier, u.full_name as by_user, m.reference
       from movements m join items i on i.id = m.item_id
       left join departments d on d.id = m.department_id
       left join suppliers s on s.id = m.supplier_id
       left join users u on u.id = m.user_id
      order by m.created_at desc, m.id desc limit 12`);
  const month = await q1(
    `select count(*) filter (where type='receive')::int as receipts,
            count(*) filter (where type='issue')::int as issues
       from movements where movement_date >= date_trunc('month', current_date)`);
  // Last 6 months of stock activity, for the dashboard chart (one small grouped query)
  const monthly = await q(
    `select to_char(date_trunc('month', movement_date), 'YYYY-MM') as month,
            count(*) filter (where type='receive')::int as receipts,
            count(*) filter (where type='issue')::int as issues
       from movements where movement_date >= date_trunc('month', current_date) - interval '5 months'
      group by 1 order by 1`);
  const assets = await q1(
    `select count(*)::int as total,
            count(*) filter (where status in ('under_repair','out_of_order'))::int as needs_attention,
            count(*) filter (where next_service_date is not null and next_service_date <= current_date + 30 and status <> 'condemned')::int as service_due
       from assets`);
  const byKind = {};
  for (const i of items) {
    byKind[i.kind] ??= { items: 0, value: 0 };
    byKind[i.kind].items++;
    byKind[i.kind].value += i.stock_value;
  }
  return {
    warn_days: days,
    totals: {
      items: items.length,
      stock_value: items.reduce((a, i) => a + i.stock_value, 0),
      low_stock: low.length,
      out_of_stock: out.length,
      expired_batches: expiring.filter((e) => e.days_left < 0).length,
      alerts: new Set([...low, ...out].map((i) => i.id)).size + expiring.filter((e) => e.days_left < 0).length,
      expiring_batches: expiring.filter((e) => e.days_left >= 0).length,
      ...month,
    },
    contracts: can(user, 'staff_view') ? await contractNotices() : null,
    by_kind: byKind,
    low_stock: low.sort((a, b) => a.usable_stock - b.usable_stock).slice(0, 15),
    expiring,
    recent,
    monthly,
    assets,
  };
});

// ----- Payment vouchers -----
// Kept in the settings table (key 'pv_config'): latest PV number used, GL code list, default signatories.
const PV_GL_DEFAULT = ['221001', '221002', '221005', '222001', '222002', '222003', '222004', '222005', '222006', '222007', '222008', '222009', '222011',
  '223008', '223011', '223012', '223013', '224001', '226002', '226006', '226007', '226009', '226010', '226014', '226016', '423001', '423002', '423008'];
const PV_SIG_DEFAULT = [
  { label: 'Prepared By', name: 'Yasmeen Abdul Gadir', designation: 'HealthCare Administration Officer' },
  { label: 'Checked by', name: 'Aishath Hidhayaa', designation: 'HealthCare Administration Officer' },
  { label: 'Authrsd by', name: 'Shaiba Ishag Khalid', designation: 'Senior HealthCare Administration Officer' },
  { label: 'Authrsd by', name: '', designation: 'Financial Executive ( MOH)' },
];
async function pvConfig() {
  const row = await q1(`select value from settings where key = 'pv_config'`);
  let c = {};
  try { c = row ? JSON.parse(row.value) : {}; } catch {}
  return {
    latest: typeof c.latest === 'string' ? c.latest : '',
    latest_budget: typeof c.latest_budget === 'string' ? c.latest_budget : '', // Budget vouchers: B-PV/1622/2027/0001 …
    latest_staff: typeof c.latest_staff === 'string' ? c.latest_staff : '', // Staff fund vouchers: P2026/01 …
    gl_codes: Array.isArray(c.gl_codes) ? c.gl_codes : PV_GL_DEFAULT,
    signatories: Array.isArray(c.signatories) && c.signatories.length === 4 ? c.signatories : PV_SIG_DEFAULT,
  };
}
async function savePvConfig(c) {
  await q(`insert into settings(key, value) values ('pv_config', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(c)]);
}
const pvNoClean = (v) => { const s = str(v, 60); if (s && !/^[A-Za-z0-9/._\- ]+$/.test(s)) fail(400, 'PV number can only use letters, numbers and / - .'); return s || ''; };
// PV/1622/2026/0045 -> [2026, 45]; used to make sure the latest number only goes forward
const ANY_FIN_PV = ['pv', 'petty_view', 'budget_view', 'stafffund_view', 'fin_report'];
const pvKey = (s) => { const m = String(s || '').match(/(\d{4})\D+(\d+)\s*$/); return m ? [+m[1], +m[2]] : null; };
// Budget vouchers (B-PV/…) keep their own latest number
// Staff fund vouchers (P2026/01 …) keep their own latest number too
const pvSeries = (no) => (/^B-/i.test(String(no).trim()) ? 'latest_budget' : /^P\d{4}\//i.test(String(no).trim()) ? 'latest_staff' : 'latest');
const pvNewer = (a, b) => { const x = pvKey(a), y = pvKey(b); if (!x || !y) return true; return x[0] > y[0] || (x[0] === y[0] && x[1] > y[1]); };
route('GET', '/pv/config', async ({ user }) => {
  needPerm(user, ANY_FIN_PV);
  return pvConfig();
});
route('PUT', '/pv/config', async ({ user, body }) => {
  // Finance users may add GL codes; the rest of the voucher set-up needs voucher access
  needPerm(user, body.latest !== undefined || body.latest_budget !== undefined || body.latest_staff !== undefined || body.signatories !== undefined ? 'pv' : ['pv', 'petty_edit', 'budget_edit', 'stafffund_edit']);
  const c = await pvConfig();
  if (body.latest !== undefined) c.latest = pvNoClean(body.latest);
  if (body.latest_budget !== undefined) c.latest_budget = pvNoClean(body.latest_budget);
  if (body.latest_staff !== undefined) c.latest_staff = pvNoClean(body.latest_staff);
  if (body.gl_codes !== undefined) {
    if (!Array.isArray(body.gl_codes)) fail(400, 'GL codes must be a list');
    if (!can(user, 'pv') && c.gl_codes.some((g) => !body.gl_codes.map(String).includes(String(g)))) fail(403, 'Only payment voucher users can remove GL codes');
    const codes = [...new Set(body.gl_codes.map((x) => String(x).trim()).filter(Boolean))];
    for (const g of codes) if (!/^\d{3,12}$/.test(g)) fail(400, `GL code “${g}” should be numbers only`);
    if (codes.length > 500) fail(400, 'Too many GL codes');
    c.gl_codes = codes.sort();
  }
  if (body.signatories !== undefined) {
    if (!Array.isArray(body.signatories) || body.signatories.length !== 4) fail(400, 'Four signature lines are needed');
    c.signatories = body.signatories.map((g, i) => ({ label: str(g.label, 40) || PV_SIG_DEFAULT[i].label, name: str(g.name, 80) || '', designation: str(g.designation, 100) || '' }));
  }
  await savePvConfig(c);
  return c;
});
// Called when a voucher is downloaded: its number becomes the latest (only ever moves forward)
route('POST', '/pv/used', async ({ user, body }) => {
  needPerm(user, 'pv');
  const no = pvNoClean(body.pv_no);
  if (!no) fail(400, 'PV number is required');
  const c = await pvConfig();
  const k = pvSeries(no);
  if (!c[k] || pvNewer(no, c[k])) { c[k] = no; await savePvConfig(c); }
  return c;
});

// Saved vouchers (PV history). Each voucher is one row in the settings table, key 'pvdoc:<PV number>',
// so no new tables are needed. Saving the same PV number again replaces it only when asked to.
const PV_DOC = 'pvdoc:';
const pvSummary = (key, value) => {
  let d = {}; try { d = JSON.parse(value); } catch {}
  const v = d.voucher || {};
  const lines = Array.isArray(v.lines) ? v.lines : [];
  const rate = Number(v.rate) || 1;
  const total = Math.round(lines.reduce((a, l) => a + Math.round((Number(l.amount) || 0) * rate * 100) / 100, 0) * 100) / 100;
  return { pv_no: key.slice(PV_DOC.length), date: v.date || '', type: v.type || '', vendor: v.vendor || '', note: v.note || '', total,
    gl: [...new Set(lines.map((l) => l.gl).filter(Boolean))], saved_at: d.saved_at || '', saved_by: d.saved_by || '', created_at: d.created_at || d.saved_at || '', created_by: d.created_by || d.saved_by || '' };
};
route('GET', '/pv/history', async ({ user }) => {
  needPerm(user, 'pv');
  const rows = await q(`select key, value from settings where key like 'pvdoc:%'`);
  return rows.map((r) => pvSummary(r.key, r.value)).sort((a, b) => {
    const x = pvKey(a.pv_no), y = pvKey(b.pv_no);
    if (x && y && (x[0] !== y[0] || x[1] !== y[1])) return y[0] - x[0] || y[1] - x[1];
    return String(b.saved_at).localeCompare(String(a.saved_at));
  });
});
route('GET', '/pv/doc', async ({ user, url }) => {
  needPerm(user, 'pv');
  const no = pvNoClean(url.searchParams.get('no'));
  const r = await q1(`select key, value from settings where key = $1`, [PV_DOC + no]);
  if (!r) fail(404, `${no} is not saved`);
  return { ...pvSummary(r.key, r.value), voucher: JSON.parse(r.value).voucher };
});
// Every saved voucher for one year (by the year in the PV number, else the PV date), in PV number order
route('GET', '/pv/export', async ({ user, url }) => {
  needPerm(user, 'pv');
  const year = +url.searchParams.get('year');
  if (!(year >= 2000 && year <= 2100)) fail(400, 'Choose a year');
  const rows = await q(`select key, value from settings where key like 'pvdoc:%'`);
  const out = [];
  for (const r of rows) {
    let d; try { d = JSON.parse(r.value); } catch { continue; }
    const no = r.key.slice(PV_DOC.length), k = pvKey(no);
    const y = k ? k[0] : +String(d.voucher?.date || '').slice(0, 4);
    if (y === year) out.push({ pv_no: no, seq: k ? k[1] : 0, voucher: d.voucher, saved_at: d.saved_at || '', saved_by: d.saved_by || '' });
  }
  return out.sort((a, b) => a.seq - b.seq || a.pv_no.localeCompare(b.pv_no)).map(({ seq, ...x }) => x);
});
route('POST', '/pv/save', async ({ user, body }) => {
  needPerm(user, 'pv');
  const no = pvNoClean(body.pv_no);
  if (!no) fail(400, 'PV number is required');
  const v = body.voucher;
  if (!v || typeof v !== 'object' || !Array.isArray(v.lines) || !Array.isArray(v.invoices)) fail(400, 'Voucher details are missing');
  const text = JSON.stringify(v);
  if (text.length > 100000) fail(400, 'This voucher is too large to save');
  const old = await q1(`select value from settings where key = $1`, [PV_DOC + no]);
  let prev = {}; try { prev = old ? JSON.parse(old.value) : {}; } catch {}
  if (old && !body.replace) fail(409, `${no} is already saved`);
  const now = new Date().toISOString(), who = user.full_name || user.username;
  const doc = { voucher: { ...v, pvNo: no }, saved_at: now, saved_by: who, created_at: prev.created_at || now, created_by: prev.created_by || who };
  const funded = await tx(async (t) => {
    await t.q(`insert into settings(key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [PV_DOC + no, JSON.stringify(doc)]);
    return pvToFunds(t, no, doc.voucher, user);
  });
  const c = await pvConfig();
  const k = pvSeries(no);
  if (!c[k] || pvNewer(no, c[k])) { c[k] = no; await savePvConfig(c); }
  return { saved: pvSummary(PV_DOC + no, JSON.stringify(doc)), config: c, replaced: !!old, funded };
});
route('DELETE', '/pv/doc', async ({ user, url }) => {
  if (!user) fail(401, 'Please sign in');
  if (user.role !== 'admin') fail(403, 'Only an administrator can delete a saved voucher');
  const no = pvNoClean(url.searchParams.get('no'));
  await tx(async (t) => {
    await t.q(`delete from settings where key = $1`, [PV_DOC + no]);
    if ((await t.q1(`select to_regclass('public.fund_entries') as t`))?.t) await t.q(`delete from fund_entries where pv_no = $1`, [no]);
  });
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Finance: petty cash, budget (per GL code per year) and staff fund.
// A saved payment voucher takes its amount from the fund that matches its Type,
// one line per GL code; saving it again replaces those lines, deleting it removes them.
// ---------------------------------------------------------------------------
const FUNDS = { petty: 'Petty cash', budget: 'Budget', staff: 'Staff fund' };
const PV_FUND = { 'budget': 'budget', 'petty cash': 'petty', 'staff fund': 'staff' };
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
function pvFundLines(v) {
  const fund = PV_FUND[String(v.type || '').trim().toLowerCase()];
  if (!fund) return { fund: null, lines: [] };
  const rate = Number(v.rate) || 1, by = new Map();
  for (const l of Array.isArray(v.lines) ? v.lines : []) {
    const a = money((Number(l.amount) || 0) * rate);
    if (a > 0) by.set(l.gl || '', money((by.get(l.gl || '') || 0) + a));
  }
  return { fund, lines: [...by].map(([gl, amount]) => ({ gl, amount })) };
}
async function pvToFunds(t, no, v, user) {
  if (!(await t.q1(`select to_regclass('public.fund_entries') as t`))?.t) return null; // finance tables not set up yet
  return (async () => {
    await t.q(`delete from fund_entries where pv_no = $1`, [no]);
    const { fund, lines } = pvFundLines(v);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(v.date || '') ? v.date : new Date().toISOString().slice(0, 10);
    const what = [v.vendor, v.note].filter(Boolean).join(' — ');
    for (const l of lines) {
      await t.q(`insert into fund_entries(fund, direction, entry_date, amount, description, gl_code, pv_no, created_by)
        values ($1, 'out', $2, $3, $4, $5, $6, $7)`, [fund, date, l.amount, what || null, l.gl || null, no, user.id]);
    }
    return fund ? { fund, total: money(lines.reduce((a, l) => a + l.amount, 0)) } : null;
  })();
}
const needFunds = async () => {
  const ok = await q1(`select to_regclass('public.fund_entries') as t`);
  if (!ok?.t) fail(503, 'The finance tables are not set up yet. Please run supabase/funds.sql in Supabase first.');
};
const fundConfig = async () => {
  const r = await q1(`select value from settings where key = 'fund_config'`);
  let c = {}; try { c = r ? JSON.parse(r.value) : {}; } catch {}
  return { staff_monthly: Number(c.staff_monthly) || 0, petty_low: Number(c.petty_low) || 0 };
};
const balanceOf = async (fund, upTo = null) => {
  const r = await q1(`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0) as b,
      coalesce(sum(amount) filter (where direction = 'in'), 0) as i, coalesce(sum(amount) filter (where direction = 'out'), 0) as o
    from fund_entries where fund = $1 and ($2::date is null or entry_date <= $2::date)`, [fund, upTo]);
  return { balance: money(r.b), money_in: money(r.i), money_out: money(r.o) };
};
const glNames = async () => Object.fromEntries(((await pvConfig()).gl_codes || []).filter((g) => g && typeof g === 'object').map((g) => [g.code, g.name || '']));
// Transfers of money between GL codes (Petty cash or Budget). Kept in settings ('fund_transfers'), so no
// database change. They move money from one GL code to another; the fund's total does not change.
async function fundTransfers() {
  try { const v = JSON.parse((await q1(`select value from settings where key = 'fund_transfers'`))?.value || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
const saveTransfers = (list) => q(`insert into settings(key, value) values ('fund_transfers', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(list)]);
const transfersIn = (list, fund, from, to) => list.filter((t) => t.fund === fund && (!from || t.date >= from) && (!to || t.date <= to));
async function budgetFor(year) {
  const alloc = await q(`select gl_code, amount::float as amount, note from budget_allocations where year = $1`, [year]);
  const moves = transfersIn(await fundTransfers(), 'budget', `${year}-01-01`, `${year}-12-31`);
  const spent = await q(`select gl_code, sum(amount)::float as spent, count(distinct pv_no)::int as vouchers from fund_entries
    where fund = 'budget' and direction = 'out' and extract(year from entry_date) = $1 group by gl_code`, [year]);
  const names = await glNames(), by = new Map();
  for (const a of alloc) by.set(a.gl_code || '', { gl_code: a.gl_code || '', allocated: money(a.amount), has_budget: true, note: a.note || '', spent: 0, vouchers: 0 });
  for (const x of spent) { const k = x.gl_code || ''; const o = by.get(k) || { gl_code: k, allocated: 0, has_budget: false, note: '', spent: 0, vouchers: 0 }; o.spent = money(x.spent); o.vouchers = x.vouchers; by.set(k, o); }
  // money moved between GL codes: a GL code that receives a transfer has a budget of its own
  for (const t of moves) for (const [k, sign] of [[t.from_gl || '', -1], [t.to_gl || '', 1]]) {
    const o = by.get(k) || { gl_code: k, allocated: 0, has_budget: false, note: '', spent: 0, vouchers: 0 };
    o.transfer = money((o.transfer || 0) + sign * t.amount);
    if (sign > 0) o.has_budget = true;
    by.set(k, o);
  }
  // A general budget (no GL code) also pays for GL codes that have no budget of their own
  const general = by.get('');
  if (general && general.has_budget) {
    general.own_spent = general.spent;
    for (const o of by.values()) if (o !== general && !o.has_budget) { o.under_general = true; general.spent = money(general.spent + o.spent); }
  }
  const rows = [...by.values()].map((o) => ({ ...o, transfer: o.transfer || 0, available: money(o.allocated + (o.transfer || 0)), name: o.gl_code ? names[o.gl_code] || '' : 'General budget (no GL code)', remaining: o.under_general ? 0 : money(o.allocated + (o.transfer || 0) - o.spent) }))
    .sort((a, b) => (a.gl_code === '' ? -1 : b.gl_code === '' ? 1 : String(a.gl_code).localeCompare(String(b.gl_code))));
  const allocated = money(alloc.reduce((a, r) => a + r.amount, 0)), total = money(spent.reduce((a, r) => a + r.spent, 0));
  return { year, rows, allocated, spent: total, remaining: money(allocated - total) };
}
// Saved vouchers whose amounts are not in the funds yet (saved before the finance tables existed)
async function uncountedPvs() {
  const docs = await q(`select key, value from settings where key like 'pvdoc:%'`);
  const have = new Set((await q(`select distinct pv_no from fund_entries where pv_no is not null`)).map((r) => r.pv_no));
  const out = [];
  for (const d of docs) {
    let v = {}; try { v = JSON.parse(d.value).voucher || {}; } catch {}
    const no = d.key.slice(PV_DOC.length);
    if (!have.has(no) && pvFundLines(v).lines.length) out.push({ pv_no: no, type: v.type, date: v.date, vendor: v.vendor || '', total: money(pvFundLines(v).lines.reduce((a, l) => a + l.amount, 0)) });
  }
  return out.sort((a, b) => String(a.pv_no).localeCompare(String(b.pv_no)));
}

// Who may see or change each fund
const FUND_VIEW = { petty: 'petty_view', budget: 'budget_view', staff: 'stafffund_view' };
const FUND_EDIT = { petty: 'petty_edit', budget: 'budget_edit', staff: 'stafffund_edit' };
const ANY_FIN = ['pv', 'petty_view', 'budget_view', 'stafffund_view', 'fin_report'];
route('GET', '/funds/summary', async ({ user, url }) => {
  needPerm(user, ANY_FIN);
  await needFunds();
  const year = +url.searchParams.get('year') || new Date().getFullYear();
  const [petty, staff, budget, config, uncounted] = await Promise.all([balanceOf('petty'), balanceOf('staff'), budgetFor(year), fundConfig(), uncountedPvs()]);
  return { petty, staff, budget, config, uncounted };
});
route('GET', '/funds/config', async ({ user }) => { needPerm(user, ANY_FIN); return fundConfig(); });
route('PUT', '/funds/config', async ({ user, body }) => {
  if (body.staff_monthly !== undefined) needPerm(user, 'stafffund_edit', 'You do not have permission to change the staff fund');
  if (body.petty_low !== undefined) needPerm(user, 'petty_edit', 'You do not have permission to change petty cash');
  needPerm(user, ANY_FIN);
  const c = { ...(await fundConfig()) };
  if (body.staff_monthly !== undefined) c.staff_monthly = Math.max(0, money(body.staff_monthly));
  if (body.petty_low !== undefined) c.petty_low = Math.max(0, money(body.petty_low));
  await q(`insert into settings(key, value) values ('fund_config', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(c)]);
  return c;
});
// One fund's entries for a date range, with the balance before, running balance and totals
route('GET', '/funds/entries', async ({ user, url }) => {
  if (!user) fail(401, 'Please sign in');
  await needFunds();
  const fund = url.searchParams.get('fund');
  if (fund && !FUNDS[fund]) fail(400, 'Unknown fund');
  needPerm(user, fund ? [FUND_VIEW[fund], 'fin_report'] : 'fin_report');
  const from = url.searchParams.get('from') || '2000-01-01', to = url.searchParams.get('to') || '2100-12-31';
  const gl = url.searchParams.get('gl') || null;
  const rows = await q(`select e.id, e.fund, e.direction, to_char(e.entry_date, 'YYYY-MM-DD') as date, e.amount::float as amount, e.description,
      e.gl_code, e.pv_no, e.staff_id, s.name as staff_name, e.period, u.full_name as created_by, e.created_at
    from fund_entries e left join roster_staff s on s.id = e.staff_id left join users u on u.id = e.created_by
    where ($1::text is null or e.fund = $1) and e.entry_date between $2::date and $3::date and ($4::text is null or coalesce(e.gl_code, '') = (case when $4 = '-' then '' else $4 end))
    order by e.entry_date, e.id`, [fund || null, from, to, gl]);
  const names = await glNames();
  let opening = 0;
  if (fund && fund !== 'budget' && !gl) { const d = new Date(from + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); opening = (await balanceOf(fund, d.toISOString().slice(0, 10))).balance; }
  let bal = opening;
  const list = rows.map((r) => { bal = money(bal + (r.direction === 'in' ? r.amount : -r.amount)); return { ...r, gl_name: names[r.gl_code] || '', balance: bal }; });
  const mi = money(rows.filter((r) => r.direction === 'in').reduce((a, r) => a + r.amount, 0));
  const mo = money(rows.filter((r) => r.direction === 'out').reduce((a, r) => a + r.amount, 0));
  return { fund, from, to, opening, money_in: mi, money_out: mo, closing: money(opening + mi - mo), entries: list };
});
const cleanEntry = (b) => {
  const fund = b.fund, direction = b.direction;
  if (!FUNDS[fund]) fail(400, 'Choose a fund');
  if (!['in', 'out'].includes(direction)) fail(400, 'Choose money in or money out');
  if (fund === 'budget' && direction === 'in') fail(400, 'Set the budget for each GL code on the Budget page');
  const amount = money(b.amount);
  if (!(amount > 0)) fail(400, 'Enter an amount above 0');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) fail(400, 'Enter a date');
  return { fund, direction, amount, date: b.date, description: str(b.description, 300) || null, gl: str(b.gl_code, 20) || null,
    staff_id: b.staff_id ? +b.staff_id : null, period: /^\d{4}-\d{2}$/.test(b.period || '') ? b.period : null };
};
route('POST', '/funds/entries', async ({ user, body }) => {
  if (!user) fail(401, 'Please sign in');
  await needFunds();
  const e = cleanEntry(body);
  needPerm(user, FUND_EDIT[e.fund]);
  return q1(`insert into fund_entries(fund, direction, entry_date, amount, description, gl_code, staff_id, period, created_by)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`, [e.fund, e.direction, e.date, e.amount, e.description, e.gl, e.staff_id, e.period, user.id]);
});
route('PUT', '/funds/entries/:id', async ({ user, body, params }) => {
  if (!user) fail(401, 'Please sign in');
  const old = await q1(`select pv_no, fund from fund_entries where id = $1`, [+params.id]);
  if (!old) fail(404, 'Entry not found');
  needPerm(user, FUND_EDIT[old.fund]);
  if (old.pv_no) fail(400, `This comes from ${old.pv_no}. Change the payment voucher instead.`);
  const e = cleanEntry(body);
  needPerm(user, FUND_EDIT[e.fund]);
  await q(`update fund_entries set fund = $1, direction = $2, entry_date = $3, amount = $4, description = $5, gl_code = $6, staff_id = $7, period = $8 where id = $9`,
    [e.fund, e.direction, e.date, e.amount, e.description, e.gl, e.staff_id, e.period, +params.id]);
  return { ok: true };
});
route('DELETE', '/funds/entries/:id', async ({ user, params }) => {
  if (!user) fail(401, 'Please sign in');
  const old = await q1(`select pv_no, fund from fund_entries where id = $1`, [+params.id]);
  if (!old) fail(404, 'Entry not found');
  needPerm(user, FUND_EDIT[old.fund]);
  if (old.pv_no) fail(400, `This comes from ${old.pv_no}. It is removed only when that voucher is deleted.`);
  await q(`delete from fund_entries where id = $1`, [+params.id]);
  return { ok: true };
});
// Budget per GL code per year
route('GET', '/funds/budget', async ({ user, url }) => {
  needPerm(user, ['budget_view', 'fin_report']);
  await needFunds();
  return budgetFor(+url.searchParams.get('year') || new Date().getFullYear());
});
// Transfers between GL codes
route('GET', '/funds/transfers', async ({ user, url }) => {
  const fund = url.searchParams.get('fund') || '';
  needPerm(user, fund === 'petty' ? ['petty_view', 'fin_report'] : fund === 'budget' ? ['budget_view', 'fin_report'] : 'fin_report');
  const names = await glNames();
  const list = (await fundTransfers()).filter((t) => !fund || t.fund === fund)
    .filter((t) => (!url.searchParams.get('from') || t.date >= url.searchParams.get('from')) && (!url.searchParams.get('to') || t.date <= url.searchParams.get('to')));
  return { transfers: list.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id).map((t) => ({ ...t, from_name: names[t.from_gl] || '', to_name: names[t.to_gl] || '' })) };
});
route('POST', '/funds/transfers', async ({ user, body }) => {
  const fund = body.fund;
  if (!['petty', 'budget'].includes(fund)) fail(400, 'Choose Petty cash or Budget');
  needPerm(user, FUND_EDIT[fund]);
  const from_gl = str(body.from_gl, 20) || '', to_gl = str(body.to_gl, 20) || '', amount = money(body.amount);
  for (const g of [from_gl, to_gl]) if (g && !/^\d{3,12}$/.test(g)) fail(400, 'GL code should be numbers only');
  if (from_gl === to_gl) fail(400, 'Choose two different GL codes');
  if (!(amount > 0)) fail(400, 'Enter an amount above 0');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) fail(400, 'Enter a date');
  const list = await fundTransfers();
  const t = { id: list.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1, fund, date: body.date, from_gl, to_gl, amount, note: str(body.note, 200) || '', by: user.full_name || user.username, at: new Date().toISOString() };
  list.push(t); await saveTransfers(list);
  return t;
});
route('DELETE', '/funds/transfers/:id', async ({ user, params }) => {
  const list = await fundTransfers();
  const t = list.find((x) => x.id === +params.id) ?? fail(404, 'Transfer not found');
  needPerm(user, FUND_EDIT[t.fund]);
  await saveTransfers(list.filter((x) => x !== t));
  return { ok: true };
});
route('PUT', '/funds/budget', async ({ user, body }) => {
  needPerm(user, 'budget_edit');
  await needFunds();
  const year = +body.year, gl = str(body.gl_code, 20) || '', amount = money(body.amount);
  if (!(year >= 2000 && year <= 2100)) fail(400, 'Choose a year');
  if (gl && !/^\d{3,12}$/.test(gl)) fail(400, 'GL code should be numbers only');
  if (!(amount >= 0)) fail(400, 'Enter the budget amount');
  await q(`insert into budget_allocations(year, gl_code, amount, note, updated_by) values ($1, $2, $3, $4, $5)
    on conflict (year, gl_code) do update set amount = excluded.amount, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()`,
    [year, gl, amount, str(body.note, 200) || null, user.id]);
  return budgetFor(year);
});
route('DELETE', '/funds/budget', async ({ user, url }) => {
  needPerm(user, 'budget_edit');
  const year = +url.searchParams.get('year');
  await q(`delete from budget_allocations where year = $1 and gl_code = $2`, [year, url.searchParams.get('gl') || '']);
  return budgetFor(year);
});
// Who is in the staff fund: ticked on the Staff page. Without a tick choice, permanent and contract staff are in
// and temporary staff are not. The choices are kept in settings ('fund_staff' = { id: true/false }), no database change.
async function fundChoices() {
  try { const v = JSON.parse((await q1(`select value from settings where key = 'fund_staff'`))?.value || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
const inFund = (s, ch) => (typeof ch[s.id] === 'boolean' ? ch[s.id] : s.employment !== 'temporary');
async function setFund(id, on) {
  const ch = await fundChoices();
  ch[id] = !!on;
  await q(`insert into settings(key, value) values ('fund_staff', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(ch)]);
}
// Staff fund: each person's contributions for a month, and the whole year
route('GET', '/funds/staff', async ({ user, url }) => {
  needPerm(user, 'stafffund_view');
  await needFunds();
  const year = +url.searchParams.get('year') || new Date().getFullYear();
  const staff = await q(`select id, name, designation, section, ${await employmentCol()} as employment from roster_staff where active order by name`);
  const paid = await q(`select staff_id, period, sum(amount)::float as amount from fund_entries
    where fund = 'staff' and direction = 'in' and staff_id is not null and period like $1 group by staff_id, period`, [`${year}-%`]);
  const by = {};
  for (const p of paid) (by[p.staff_id] ||= {})[p.period] = money(p.amount);
  // Only staff ticked for the staff fund (anyone who already paid in this year stays listed)
  const ch = await fundChoices();
  return { year, staff: (await withGroups(staff.filter((s) => inFund(s, ch) || by[s.id]), { sort: false })).map((s) => ({ ...s, paid: by[s.id] || {} })), config: await fundConfig() };
});
route('POST', '/funds/staff', async ({ user, body }) => {
  needPerm(user, 'stafffund_edit');
  await needFunds();
  const period = String(body.period || '');
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'Choose the month');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : new Date().toISOString().slice(0, 10);
  const items = Array.isArray(body.items) ? body.items : [];
  const label = new Date(period + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  await tx(async (t) => {
    for (const it of items) {
      const id = +it.staff_id, amount = money(it.amount);
      if (!id) continue;
      // one contribution per person per month: the new amount replaces what was entered before
      await t.q(`delete from fund_entries where fund = 'staff' and direction = 'in' and staff_id = $1 and period = $2 and pv_no is null`, [id, period]);
      if (amount > 0) await t.q(`insert into fund_entries(fund, direction, entry_date, amount, description, staff_id, period, created_by)
        values ('staff', 'in', $1, $2, $3, $4, $5, $6)`, [date, amount, `Contribution — ${label}`, id, period, user.id]);
    }
  });
  return { ok: true };
});
// Vouchers saved before the finance tables existed: count them now (only when asked)
route('GET', '/funds/uncounted', async ({ user }) => { needPerm(user, ANY_FIN); await needFunds(); return uncountedPvs(); });
route('POST', '/funds/uncounted', async ({ user, body }) => {
  needPerm(user, ['pv', 'petty_edit', 'budget_edit', 'stafffund_edit']);
  await needFunds();
  const want = new Set(Array.isArray(body.pv_nos) ? body.pv_nos : []);
  const docs = await q(`select key, value from settings where key like 'pvdoc:%'`);
  let n = 0;
  await tx(async (t) => {
    for (const d of docs) {
      const no = d.key.slice(PV_DOC.length);
      if (!want.has(no)) continue;
      let v = {}; try { v = JSON.parse(d.value).voucher || {}; } catch { continue; }
      if (await pvToFunds(t, no, v, user)) n++;
    }
  });
  return { counted: n };
});

// Work anniversaries: every active staff member with a joined date. Photos are small JPEGs kept in the
// settings table (key 'staffphoto:<staff id>'), so no new tables are needed.
const PHOTO = 'staffphoto:';
const canStaffPhoto = (u) => can(u, 'anniv_edit');
route('GET', '/anniversaries', async ({ user }) => {
  needPerm(user, 'anniv_view');
  const staff = await q(`select id, name, designation, section, to_char(joined_date, 'YYYY-MM-DD') as joined_date
    from roster_staff where active order by name`);
  const photos = new Set((await q(`select key from settings where key like 'staffphoto:%'`)).map((r) => +r.key.slice(PHOTO.length)));
  return { staff: (await withGroups(staff, { sort: false })).map((s) => ({ ...s, has_photo: photos.has(s.id) })), can_edit_photos: canStaffPhoto(user) };
});
route('GET', '/staff-photos', async ({ user }) => {
  needPerm(user, 'anniv_view');
  const rows = await q(`select key, value from settings where key like 'staffphoto:%'`);
  return Object.fromEntries(rows.map((r) => [r.key.slice(PHOTO.length), r.value]));
});
route('PUT', '/staff-photo/:id', async ({ user, body, params }) => {
  if (!canStaffPhoto(user)) fail(403, 'You do not have permission to change staff photos');
  const id = +params.id;
  if (!(await q1(`select id from roster_staff where id = $1`, [id]))) fail(404, 'Staff member not found');
  const photo = String(body.photo || '');
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)) fail(400, 'Please choose a photo (JPEG)');
  if (photo.length > 400000) fail(400, 'This photo is too large');
  await q(`insert into settings(key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [PHOTO + id, photo]);
  return { ok: true };
});
route('DELETE', '/staff-photo/:id', async ({ user, params }) => {
  if (!canStaffPhoto(user)) fail(403, 'You do not have permission to change staff photos');
  await q(`delete from settings where key = $1`, [PHOTO + (+params.id)]);
  return { ok: true };
});

// ----- Items -----
route('GET', '/items', async ({ user, url }) => {
  needPerm(user, 'stock_view');
  const days = await warnDays();
  const p = url.searchParams;
  const where = [];
  const params = [days];
  if (p.get('q')) {
    params.push(`%${p.get('q')}%`);
    where.push(`(i.name ilike $${params.length} or i.code ilike $${params.length} or i.strength ilike $${params.length})`);
  }
  if (p.get('kind')) { params.push(p.get('kind')); where.push(`c.kind = $${params.length}`); }
  if (p.get('category_id')) { params.push(intOrNull(p.get('category_id'))); where.push(`i.category_id = $${params.length}`); }
  if (p.get('active') !== 'all') where.push(p.get('active') === 'no' ? 'not i.active' : 'i.active');
  let rows = await q(`${ITEM_SELECT} ${where.length ? 'where ' + where.join(' and ') : ''} order by i.name`, params);
  const status = p.get('status');
  if (status === 'low') rows = rows.filter((i) => i.reorder_level > 0 && i.usable_stock <= i.reorder_level);
  if (status === 'out') rows = rows.filter((i) => i.usable_stock <= 0);
  if (status === 'expiring') rows = rows.filter((i) => i.expiring_stock > 0 || i.expired_stock > 0);
  return { items: rows, warn_days: days };
});

route('GET', '/items/:id', async ({ user, params }) => {
  needPerm(user, 'stock_view');
  const id = intOrNull(params.id);
  const item = await q1(`${ITEM_SELECT} where i.id = $2`, [await warnDays(), id]);
  if (!item) fail(404, 'Item not found');
  const batches = await q(
    `select b.id, b.batch_no, b.expiry_date::text as expiry_date, b.qty::float8 as qty, b.unit_cost::float8 as unit_cost,
            b.received_at, s.name as supplier, (b.expiry_date - current_date) as days_left
       from batches b left join suppliers s on s.id = b.supplier_id
      where b.item_id = $1 and b.qty > 0 order by b.expiry_date asc nulls last, b.received_at`, [id]);
  const movements = await q(
    `select m.id, m.created_at, m.movement_date::text as movement_date, m.type, m.qty::float8 as qty,
            m.balance_after::float8 as balance_after, b.batch_no, b.expiry_date::text as expiry_date,
            d.name as department, s.name as supplier, m.reference, m.reason, m.note, u.full_name as by_user
       from movements m left join batches b on b.id = m.batch_id
       left join departments d on d.id = m.department_id
       left join suppliers s on s.id = m.supplier_id
       left join users u on u.id = m.user_id
      where m.item_id = $1 order by m.created_at desc, m.id desc limit 200`, [id]);
  return { item, batches, movements };
});

function itemFields(body) {
  return {
    name: reqStr(body.name, 'Item name', 200),
    category_id: intOrNull(body.category_id) ?? fail(400, 'Category is required'),
    unit: str(body.unit, 30) || 'pcs',
    dosage_form: str(body.dosage_form, 60),
    strength: str(body.strength, 60),
    reorder_level: Math.max(0, numOrNull(body.reorder_level) ?? 0),
    track_expiry: bool(body.track_expiry),
    storage_location: str(body.storage_location, 120),
    notes: str(body.notes, 1000),
  };
}

route('POST', '/items', async ({ user, body }) => {
  needPerm(user, 'stock_manage');
  const f = itemFields(body);
  const cat = await q1(`select kind from categories where id = $1`, [f.category_id]);
  if (!cat) fail(400, 'Unknown category');
  let code = str(body.code, 40);
  if (!code) {
    const prefix = KIND_PREFIX[cat.kind];
    const r = await q1(
      `select coalesce(max(substring(code from '^${prefix}-(\\d+)$')::int), 0) + 1 as n from items where code ~ '^${prefix}-\\d+$'`);
    code = `${prefix}-${String(r.n).padStart(4, '0')}`;
  }
  try {
    const row = await q1(
      `insert into items(code, name, category_id, unit, dosage_form, strength, reorder_level, track_expiry, storage_location, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [code, f.name, f.category_id, f.unit, f.dosage_form, f.strength, f.reorder_level, f.track_expiry, f.storage_location, f.notes]);
    // Optional opening stock
    if (numOrNull(body.opening_qty) > 0) {
      await tx((t) => receiveLine(t, user,
        { movement_date: todayMV(), supplier_id: null, reference: 'Opening stock', reason: 'Opening stock', note: null },
        { item_id: row.id, qty: body.opening_qty, batch_no: body.opening_batch_no, expiry_date: body.opening_expiry, unit_cost: body.opening_unit_cost }));
    }
    return { id: row.id, code };
  } catch (e) {
    if (e.code === '23505') fail(409, `Item code ${code} already exists`);
    throw e;
  }
});

route('PUT', '/items/:id', async ({ user, body, params }) => {
  needPerm(user, 'stock_manage');
  const f = itemFields(body);
  const code = reqStr(body.code, 'Item code', 40);
  try {
    const r = await q1(
      `update items set code=$2, name=$3, category_id=$4, unit=$5, dosage_form=$6, strength=$7, reorder_level=$8,
              track_expiry=$9, storage_location=$10, notes=$11, active=$12, updated_at=now()
        where id=$1 returning id`,
      [intOrNull(params.id), code, f.name, f.category_id, f.unit, f.dosage_form, f.strength, f.reorder_level,
        f.track_expiry, f.storage_location, f.notes, body.active === undefined ? true : bool(body.active)]);
    if (!r) fail(404, 'Item not found');
    return { ok: true };
  } catch (e) {
    if (e.code === '23505') fail(409, `Item code ${code} already exists`);
    throw e;
  }
});

route('DELETE', '/items/:id', async ({ user, params }) => {
  need(user, 'admin');
  // Permanent delete: the item, its batches and every transaction for it are removed.
  const id = intOrNull(params.id);
  const r = await tx(async (t) => {
    const item = await t.q1(`select id from items where id = $1`, [id]);
    if (!item) fail(404, 'Item not found');
    const m = await t.q(`delete from movements where item_id = $1 returning id`, [id]);
    await t.q(`delete from batches where item_id = $1`, [id]);
    await t.q(`delete from items where id = $1`, [id]);
    return m.length;
  });
  return { ok: true, deleted: true, transactions_removed: r };
});

// ----- Stock transactions -----
function header(body) {
  return {
    movement_date: dateOrNull(body.movement_date, 'Date') || todayMV(),
    supplier_id: intOrNull(body.supplier_id),
    department_id: intOrNull(body.department_id),
    reference: str(body.reference, 120),
    reason: str(body.reason, 200),
    note: str(body.note, 1000),
  };
}
function lines(body) {
  const l = Array.isArray(body.lines) ? body.lines : [];
  if (!l.length) fail(400, 'Add at least one item');
  if (l.length > 200) fail(400, 'Too many lines in one entry');
  return l;
}

route('POST', '/stock/receive', async ({ user, body }) => {
  needPerm(user, 'stock_manage');
  const hdr = header(body);
  const ls = lines(body);
  const results = await tx(async (t) => {
    const out = [];
    for (const l of ls) out.push(await receiveLine(t, user, hdr, l));
    return out;
  });
  return { ok: true, lines: results };
});

route('POST', '/stock/issue', async ({ user, body }) => {
  needPerm(user, 'stock_issue');
  const hdr = header(body);
  if (!hdr.department_id) fail(400, 'Choose the department / unit receiving the items');
  const ls = lines(body);
  const results = await tx(async (t) => {
    const out = [];
    for (const l of ls) out.push(await issueLine(t, user, hdr, l));
    return out;
  });
  return { ok: true, lines: results };
});

// Return unused stock from a department back into a batch
route('POST', '/stock/return', async ({ user, body }) => {
  needPerm(user, 'stock_issue');
  const hdr = header(body);
  const batchId = intOrNull(body.batch_id) ?? fail(400, 'Batch is required');
  const qty = posNum(body.qty, 'Quantity');
  return tx(async (t) => {
    const b = await t.q1(`select id, item_id from batches where id = $1 for update`, [batchId]);
    if (!b) fail(404, 'Batch not found');
    await lockItem(t, b.item_id);
    await t.q(`update batches set qty = qty + $2 where id = $1`, [batchId, qty]);
    const bal = await itemBalance(t, b.item_id);
    await t.q(
      `insert into movements(type, movement_date, item_id, batch_id, qty, balance_after, department_id, reference, reason, note, user_id)
       values ('return', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [hdr.movement_date, b.item_id, batchId, qty, bal, hdr.department_id, hdr.reference, hdr.reason, hdr.note, user.id]);
    return { ok: true, balance: bal };
  });
});

// Physical count: set a batch to the counted quantity
route('POST', '/stock/adjust', async ({ user, body }) => {
  needPerm(user, 'stock_manage');
  const hdr = header(body);
  const batchId = intOrNull(body.batch_id) ?? fail(400, 'Batch is required');
  const counted = numOrNull(body.counted_qty);
  if (counted === null || counted < 0) fail(400, 'Counted quantity must be 0 or more');
  if (!hdr.reason) fail(400, 'Reason is required for adjustments');
  return tx(async (t) => {
    const b = await t.q1(`select id, item_id, qty::float8 as qty from batches where id = $1 for update`, [batchId]);
    if (!b) fail(404, 'Batch not found');
    await lockItem(t, b.item_id);
    const diff = Math.round((counted - b.qty) * 100) / 100;
    if (diff === 0) return { ok: true, unchanged: true };
    await t.q(`update batches set qty = $2 where id = $1`, [batchId, counted]);
    const bal = await itemBalance(t, b.item_id);
    await t.q(
      `insert into movements(type, movement_date, item_id, batch_id, qty, balance_after, reference, reason, note, user_id)
       values ('adjust', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [hdr.movement_date, b.item_id, batchId, diff, bal, hdr.reference, hdr.reason, hdr.note, user.id]);
    return { ok: true, diff, balance: bal };
  });
});

// Write off expired / damaged stock
route('POST', '/stock/dispose', async ({ user, body }) => {
  needPerm(user, 'stock_manage');
  const hdr = header(body);
  const batchId = intOrNull(body.batch_id) ?? fail(400, 'Batch is required');
  const qty = posNum(body.qty, 'Quantity');
  if (!hdr.reason) fail(400, 'Reason is required for disposal');
  return tx(async (t) => {
    const b = await t.q1(`select id, item_id, qty::float8 as qty from batches where id = $1 for update`, [batchId]);
    if (!b) fail(404, 'Batch not found');
    await lockItem(t, b.item_id);
    if (qty > b.qty + 1e-9) fail(400, `Only ${b.qty} in this batch`);
    await t.q(`update batches set qty = qty - $2 where id = $1`, [batchId, qty]);
    const bal = await itemBalance(t, b.item_id);
    await t.q(
      `insert into movements(type, movement_date, item_id, batch_id, qty, balance_after, reference, reason, note, user_id)
       values ('dispose', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [hdr.movement_date, b.item_id, batchId, -qty, bal, hdr.reference, hdr.reason, hdr.note, user.id]);
    return { ok: true, balance: bal };
  });
});

// ----- Movements ledger -----
route('GET', '/movements', async ({ user, url }) => {
  needPerm(user, 'stock_view');
  const p = url.searchParams;
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (p.get('from')) add('m.movement_date >= ?', dateOrNull(p.get('from')));
  if (p.get('to')) add('m.movement_date <= ?', dateOrNull(p.get('to')));
  if (p.get('type')) add('m.type = ?', p.get('type'));
  if (p.get('item_id')) add('m.item_id = ?', intOrNull(p.get('item_id')));
  if (p.get('department_id')) add('m.department_id = ?', intOrNull(p.get('department_id')));
  if (p.get('kind')) add('c.kind = ?', p.get('kind'));
  const limit = Math.min(parseInt(p.get('limit') || '500', 10) || 500, 5000);
  const rows = await q(
    `select m.id, m.created_at, m.movement_date::text as movement_date, m.type, m.qty::float8 as qty,
            m.balance_after::float8 as balance_after, i.id as item_id, i.code, i.name as item, i.unit,
            b.batch_no, b.expiry_date::text as expiry_date, d.name as department, s.name as supplier,
            m.reference, m.reason, m.note, u.full_name as by_user
       from movements m join items i on i.id = m.item_id join categories c on c.id = i.category_id
       left join batches b on b.id = m.batch_id
       left join departments d on d.id = m.department_id
       left join suppliers s on s.id = m.supplier_id
       left join users u on u.id = m.user_id
      ${where.length ? 'where ' + where.join(' and ') : ''}
      order by m.movement_date desc, m.created_at desc, m.id desc limit ${limit}`, params);
  return { movements: rows };
});

// ----- Reports -----
route('GET', '/reports/consumption', async ({ user, url }) => {
  needPerm(user, 'reports');
  const p = url.searchParams;
  const from = dateOrNull(p.get('from')) ?? fail(400, 'From date is required');
  const to = dateOrNull(p.get('to')) ?? fail(400, 'To date is required');
  const kind = p.get('kind') || null;
  const deptId = intOrNull(p.get('department_id'));
  const byItem = await q(
    `select i.id, i.code, i.name, i.unit, c.name as category, c.kind,
            sum(-m.qty) filter (where m.type = 'issue')::float8 as issued,
            coalesce(sum(m.qty) filter (where m.type = 'return'), 0)::float8 as returned,
            (sum(-m.qty) filter (where m.type = 'issue') - coalesce(sum(m.qty) filter (where m.type = 'return'), 0))::float8 as net,
            count(*) filter (where m.type = 'issue')::int as issue_count
       from movements m join items i on i.id = m.item_id join categories c on c.id = i.category_id
      where m.type in ('issue','return') and m.movement_date between $1 and $2
        and ($3::text is null or c.kind = $3) and ($4::int is null or m.department_id = $4)
      group by i.id, c.name, c.kind having sum(-m.qty) filter (where m.type = 'issue') > 0
      order by net desc`, [from, to, kind, deptId]);
  const byDept = await q(
    `select coalesce(d.name, '(none)') as department, count(distinct m.item_id)::int as items,
            count(*)::int as issues, sum(-m.qty)::float8 as total_qty
       from movements m join items i on i.id = m.item_id join categories c on c.id = i.category_id
       left join departments d on d.id = m.department_id
      where m.type = 'issue' and m.movement_date between $1 and $2
        and ($3::text is null or c.kind = $3) and ($4::int is null or m.department_id = $4)
      group by d.name order by issues desc`, [from, to, kind, deptId]);
  return { from, to, by_item: byItem, by_department: byDept };
});

route('GET', '/reports/expiry', async ({ user, url }) => {
  needPerm(user, 'reports');
  const days = parseInt(url.searchParams.get('days') || '', 10) || (await warnDays());
  const rows = await q(
    `select b.id as batch_id, i.id as item_id, i.code, i.name, i.unit, c.name as category, b.batch_no,
            b.expiry_date::text as expiry_date, b.qty::float8 as qty, b.unit_cost::float8 as unit_cost,
            (b.qty * coalesce(b.unit_cost,0))::float8 as value, (b.expiry_date - current_date) as days_left,
            s.name as supplier
       from batches b join items i on i.id = b.item_id join categories c on c.id = i.category_id
       left join suppliers s on s.id = b.supplier_id
      where b.qty > 0 and b.expiry_date is not null and b.expiry_date <= current_date + $1::int
      order by b.expiry_date`, [days]);
  return { days, batches: rows };
});

route('GET', '/reports/stock', async ({ user, url }) => {
  needPerm(user, 'reports');
  const kind = url.searchParams.get('kind');
  const rows = await q(`${ITEM_SELECT} where i.active ${kind ? 'and c.kind = $2' : ''} order by c.kind, c.name, i.name`,
    kind ? [await warnDays(), kind] : [await warnDays()]);
  return { items: rows };
});

// ----- Suppliers -----
function supplierFields(body) {
  return [reqStr(body.name, 'Supplier name', 200), str(body.contact, 120), str(body.phone, 40), str(body.email, 120), str(body.notes, 1000)];
}
route('POST', '/suppliers', async ({ user, body }) => {
  needPerm(user, 'stock_manage');
  try {
    return await q1(`insert into suppliers(name, contact, phone, email, notes) values ($1,$2,$3,$4,$5) returning id`, supplierFields(body));
  } catch (e) { if (e.code === '23505') fail(409, 'A supplier with this name already exists'); throw e; }
});
route('PUT', '/suppliers/:id', async ({ user, body, params }) => {
  needPerm(user, 'stock_manage');
  try {
    await q(`update suppliers set name=$2, contact=$3, phone=$4, email=$5, notes=$6, active=$7 where id=$1`,
      [intOrNull(params.id), ...supplierFields(body), body.active === undefined ? true : bool(body.active)]);
    return { ok: true };
  } catch (e) { if (e.code === '23505') fail(409, 'A supplier with this name already exists'); throw e; }
});

// ----- Departments & categories (admin) -----
route('POST', '/departments', async ({ user, body }) => {
  needPerm(user, 'settings');
  try { return await q1(`insert into departments(name) values ($1) returning id`, [reqStr(body.name, 'Name', 120)]); }
  catch (e) { if (e.code === '23505') fail(409, 'Already exists'); throw e; }
});
route('PUT', '/departments/:id', async ({ user, body, params }) => {
  needPerm(user, 'settings');
  await q(`update departments set name=$2, active=$3 where id=$1`, [intOrNull(params.id), reqStr(body.name, 'Name', 120), body.active === undefined ? true : bool(body.active)]);
  return { ok: true };
});
// Delete a unit only when nothing uses it, so stock history and equipment records stay correct.
route('DELETE', '/departments/:id', async ({ user, params }) => {
  needPerm(user, 'settings');
  const id = intOrNull(params.id);
  const u = await q1(`select (select count(*)::int from movements where department_id = $1) as tx, (select count(*)::int from assets where department_id = $1) as eq`, [id]);
  if (u.tx || u.eq) fail(409, `This unit is used in ${[u.tx && `${u.tx} transaction${u.tx === 1 ? '' : 's'}`, u.eq && `${u.eq} equipment record${u.eq === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}, so it can't be deleted. Untick "Active" to hide it instead.`);
  const r = await q1(`delete from departments where id = $1 returning id`, [id]);
  if (!r) fail(404, 'Not found');
  return { ok: true };
});
route('DELETE', '/categories/:id', async ({ user, params }) => {
  needPerm(user, 'settings');
  const id = intOrNull(params.id);
  const u = await q1(`select (select count(*)::int from items where category_id = $1) as items, (select count(*)::int from assets where category_id = $1) as eq`, [id]);
  if (u.items || u.eq) fail(409, `This category has ${[u.items && `${u.items} stock item${u.items === 1 ? '' : 's'}`, u.eq && `${u.eq} equipment record${u.eq === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}. Move them to another category first, then delete it.`);
  const r = await q1(`delete from categories where id = $1 returning id`, [id]);
  if (!r) fail(404, 'Not found');
  return { ok: true };
});
route('POST', '/categories', async ({ user, body }) => {
  needPerm(user, 'settings');
  if (!KIND_PREFIX[body.kind]) fail(400, 'Choose a valid type');
  try { return await q1(`insert into categories(name, kind) values ($1,$2) returning id`, [reqStr(body.name, 'Name', 120), body.kind]); }
  catch (e) { if (e.code === '23505') fail(409, 'Already exists'); throw e; }
});
route('PUT', '/categories/:id', async ({ user, body, params }) => {
  needPerm(user, 'settings');
  if (!KIND_PREFIX[body.kind]) fail(400, 'Choose a valid type');
  await q(`update categories set name=$2, kind=$3 where id=$1`, [intOrNull(params.id), reqStr(body.name, 'Name', 120), body.kind]);
  return { ok: true };
});

// ----- Settings (admin) -----
route('PUT', '/settings', async ({ user, body }) => {
  needPerm(user, 'settings');
  const allowed = ['center_name', 'center_address', 'expiry_warning_days'];
  for (const k of allowed) {
    if (body[k] === undefined) continue;
    let v = str(body[k], 300) ?? '';
    if (k === 'expiry_warning_days') {
      const n = parseInt(v, 10);
      if (!(n >= 1 && n <= 730)) fail(400, 'Expiry warning days must be between 1 and 730');
      v = String(n);
    }
    await q(`insert into settings(key, value) values ($1,$2) on conflict (key) do update set value = excluded.value`, [k, v]);
  }
  return { ok: true };
});

// ----- Users (admin) -----
route('GET', '/users', async ({ user }) => {
  need(user, 'admin');
  const users = await q(`select id, username, full_name, designation, role, active, can_edit_roster, permissions, last_login_at, created_at, locked_until > now() as locked from users order by full_name`);
  // Designations used on the duty rosters, for the account form
  const designations = await q(`select section, designation, count(*)::int as staff from roster_staff where active and section <> 'other' group by section, designation
                                order by case section when 'hca' then 1 when 'nurses' then 2 else 3 end, min(sort_order), designation`);
  return { users: users.map((u) => ({ ...u, is_admin: u.role === 'admin', perms: [...permsOf(u)] })), perms: PERMS, sections: ROSTER_SECTIONS,
    designations: designations.map((d) => ({ ...d, roster: ROSTER_SECTIONS[d.section] || d.section })) };
});
route('POST', '/users', async ({ user, body }) => {
  need(user, 'admin');
  const role = bool(body.is_admin) ? 'admin' : 'staff';
  const perms = cleanPerms(body.permissions);
  checkPasswordStrength(body.password);
  const username = reqStr(body.username, 'Username', 50).toLowerCase();
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) fail(400, 'Username: 3+ characters, letters, numbers, dot, dash or underscore');
  try {
    return await q1(
      `insert into users(username, full_name, designation, role, password_hash, must_change_password, can_edit_roster, permissions) values ($1,$2,$3,$4,$5,true,$6,$7) returning id`,
      [username, reqStr(body.full_name, 'Full name', 120), str(body.designation, 120), role, await hashPassword(body.password), perms.some((x) => x.startsWith('roster_edit_')), perms]);
  } catch (e) { if (e.code === '23505') fail(409, 'Username already taken'); throw e; }
});
route('PUT', '/users/:id', async ({ user, body, params }) => {
  need(user, 'admin');
  const id = intOrNull(params.id);
  const role = bool(body.is_admin) ? 'admin' : 'staff';
  const perms = cleanPerms(body.permissions);
  const active = body.active === undefined ? true : bool(body.active);
  if (id === user.id && (role !== 'admin' || !active)) fail(400, 'You cannot remove your own admin access');
  await tx(async (t) => {
    await t.q(`update users set full_name=$2, designation=$3, role=$4, active=$5, can_edit_roster=$6, permissions=$7 where id=$1`,
      [id, reqStr(body.full_name, 'Full name', 120), str(body.designation, 120), role, active, perms.some((x) => x.startsWith('roster_edit_')), perms]);
    const admins = await t.q1(`select count(*)::int as n from users where role='admin' and active`);
    if (admins.n < 1) fail(400, 'At least one active admin is required');
    if (body.new_password) {
      checkPasswordStrength(body.new_password);
      await t.q(`update users set password_hash=$2, must_change_password=true, failed_logins=0, locked_until=null where id=$1`, [id, await hashPassword(body.new_password)]);
      await t.q(`delete from sessions where user_id=$1`, [id]);
    }
    if (!active) await t.q(`delete from sessions where user_id=$1`, [id]);
    if (body.unlock) await t.q(`update users set failed_logins=0, locked_until=null where id=$1`, [id]);
  });
  return { ok: true };
});

// ----- Equipment / assets -----
const ASSET_STATUSES = ['in_use', 'in_store', 'under_repair', 'out_of_order', 'condemned'];
const ASSET_SELECT = `
  select a.id, a.asset_tag, a.name, a.category_id, c.name as category, a.model, a.serial_no, a.manufacturer,
         a.department_id, d.name as department, a.location, a.status, a.condition,
         a.purchase_date::text as purchase_date, a.purchase_cost::float8 as purchase_cost, a.supplier_id, s.name as supplier,
         a.warranty_until::text as warranty_until, a.last_service_date::text as last_service_date,
         a.next_service_date::text as next_service_date, (a.next_service_date - current_date) as service_days_left,
         a.notes, a.updated_at
    from assets a left join categories c on c.id = a.category_id
    left join departments d on d.id = a.department_id
    left join suppliers s on s.id = a.supplier_id`;

route('GET', '/assets', async ({ user, url }) => {
  needPerm(user, 'equipment_view');
  const p = url.searchParams;
  const where = [];
  const params = [];
  if (p.get('q')) { params.push(`%${p.get('q')}%`); where.push(`(a.name ilike $1 or a.asset_tag ilike $1 or a.serial_no ilike $1 or a.model ilike $1)`); }
  if (p.get('status')) { params.push(p.get('status')); where.push(`a.status = $${params.length}`); }
  if (p.get('department_id')) { params.push(intOrNull(p.get('department_id'))); where.push(`a.department_id = $${params.length}`); }
  if (p.get('category_id')) { params.push(intOrNull(p.get('category_id'))); where.push(`a.category_id = $${params.length}`); }
  if (p.get('service_due')) where.push(`a.next_service_date <= current_date + 30 and a.status <> 'condemned'`);
  // grouped by category (no category last), then by tag
  return { assets: await q(`${ASSET_SELECT} ${where.length ? 'where ' + where.join(' and ') : ''} order by (a.category_id is null), c.name, a.asset_tag`, params) };
});
route('GET', '/assets/:id', async ({ user, params }) => {
  needPerm(user, 'equipment_view');
  const id = intOrNull(params.id);
  const asset = await q1(`${ASSET_SELECT} where a.id = $1`, [id]);
  if (!asset) fail(404, 'Equipment not found');
  const logs = await q(`select l.id, l.created_at, l.event, l.note, u.full_name as by_user from asset_logs l left join users u on u.id = l.user_id where l.asset_id = $1 order by l.created_at desc`, [id]);
  return { asset, logs };
});
function assetFields(body) {
  const status = body.status || 'in_use';
  if (!ASSET_STATUSES.includes(status)) fail(400, 'Invalid status');
  const cost = numOrNull(body.purchase_cost);
  return [
    reqStr(body.name, 'Equipment name', 200), intOrNull(body.category_id), str(body.model, 120), str(body.serial_no, 120),
    str(body.manufacturer, 120), intOrNull(body.department_id), str(body.location, 120), status, str(body.condition, 120),
    dateOrNull(body.purchase_date, 'Purchase date'), cost, intOrNull(body.supplier_id), dateOrNull(body.warranty_until, 'Warranty date'),
    dateOrNull(body.last_service_date, 'Last service date'), dateOrNull(body.next_service_date, 'Next service date'), str(body.notes, 2000),
  ];
}
route('POST', '/assets', async ({ user, body }) => {
  needPerm(user, 'equipment_manage');
  const f = assetFields(body);
  let tag = str(body.asset_tag, 60);
  if (!tag) {
    const r = await q1(`select coalesce(max(substring(asset_tag from '^IHC-EQ-(\\d+)$')::int), 0) + 1 as n from assets where asset_tag ~ '^IHC-EQ-\\d+$'`);
    tag = `IHC-EQ-${String(r.n).padStart(4, '0')}`;
  }
  try {
    const row = await q1(
      `insert into assets(asset_tag, name, category_id, model, serial_no, manufacturer, department_id, location, status, condition,
                          purchase_date, purchase_cost, supplier_id, warranty_until, last_service_date, next_service_date, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`, [tag, ...f]);
    await q(`insert into asset_logs(asset_id, event, note, user_id) values ($1, 'Registered', null, $2)`, [row.id, user.id]);
    return { id: row.id, asset_tag: tag };
  } catch (e) { if (e.code === '23505') fail(409, `Asset tag ${tag} already exists`); throw e; }
});
route('PUT', '/assets/:id', async ({ user, body, params }) => {
  needPerm(user, 'equipment_manage');
  const id = intOrNull(params.id);
  const f = assetFields(body);
  const tag = reqStr(body.asset_tag, 'Asset tag', 60);
  const before = await q1(`select status, department_id from assets where id = $1`, [id]);
  if (!before) fail(404, 'Equipment not found');
  try {
    await q(
      `update assets set asset_tag=$2, name=$3, category_id=$4, model=$5, serial_no=$6, manufacturer=$7, department_id=$8, location=$9,
              status=$10, condition=$11, purchase_date=$12, purchase_cost=$13, supplier_id=$14, warranty_until=$15,
              last_service_date=$16, next_service_date=$17, notes=$18, updated_at=now() where id=$1`, [id, tag, ...f]);
  } catch (e) { if (e.code === '23505') fail(409, `Asset tag ${tag} already exists`); throw e; }
  if (before.status !== f[7]) {
    await q(`insert into asset_logs(asset_id, event, note, user_id) values ($1, $2, $3, $4)`,
      [id, `Status: ${before.status.replace(/_/g, ' ')} → ${f[7].replace(/_/g, ' ')}`, str(body.change_note), user.id]);
  }
  if ((before.department_id ?? null) !== (f[5] ?? null)) {
    const d = f[5] ? await q1(`select name from departments where id=$1`, [f[5]]) : null;
    await q(`insert into asset_logs(asset_id, event, note, user_id) values ($1, $2, $3, $4)`,
      [id, `Moved to ${d?.name || 'no department'}`, str(body.change_note), user.id]);
  }
  return { ok: true };
});
route('POST', '/assets/:id/log', async ({ user, body, params }) => {
  needPerm(user, 'equipment_log');
  const id = intOrNull(params.id);
  const event = reqStr(body.event, 'Event', 120);
  await q(`insert into asset_logs(asset_id, event, note, user_id) values ($1,$2,$3,$4)`, [id, event, str(body.note, 2000), user.id]);
  if (bool(body.is_service)) {
    const next = dateOrNull(body.next_service_date, 'Next service date');
    await q(`update assets set last_service_date = current_date, next_service_date = coalesce($2, next_service_date), updated_at = now() where id = $1`, [id, next]);
  }
  return { ok: true };
});

// ----- Duty rosters -----
const ROSTER_SECTIONS = { hca: 'Health Care Attendants & Drivers', nurses: 'Nurses', doctors: 'CSO' };
// Staff kept only for the leave balance (not on any duty roster) are stored with section 'other'
// They are shown in two groups, Administrative and Public health. Which group each person is in is kept in
// settings ('staff_group' = { id: 'admin' }); anyone not listed is Public health. No database change is needed.
const STAFF_GROUPS = { admin: 'Administrative', ph: 'Public health' };
const sectionName = (s) => ROSTER_SECTIONS[s] || STAFF_GROUPS[s] || (s === 'other' ? STAFF_GROUPS.ph : s);
const FIRST_ADMIN = /^(yasmeen abdul gadir|aminath nasha|aishath hidhayaa?)$/i; // chosen by the centre when the groups were added
async function staffGroups() {
  const row = await q1(`select value from settings where key = 'staff_group'`);
  if (row) { try { const v = JSON.parse(row.value || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
  const g = {};
  for (const r of await q(`select id, name from roster_staff where section = 'other'`)) if (FIRST_ADMIN.test(r.name.trim().replace(/\s+/g, ' '))) g[r.id] = 'admin';
  await q(`insert into settings(key, value) values ('staff_group', $1) on conflict (key) do nothing`, [JSON.stringify(g)]);
  return g;
}
async function setStaffGroup(id, group) {
  const g = await staffGroups();
  if (group === 'admin') g[id] = 'admin'; else delete g[id];
  await q(`insert into settings(key, value) values ('staff_group', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(g)]);
}
// Administrative / Public health staff can also be put on duty rosters while staying in their group
// (settings 'staff_guest' = { id: ['nurses', ...] }). Their roster boxes count for leave like anyone else's.
async function guestChoices() {
  try { const v = JSON.parse((await q1(`select value from settings where key = 'staff_guest'`))?.value || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
async function setGuests(id, sections) {
  const g = await guestChoices();
  const list = [...new Set((sections || []).filter((x) => ROSTER_SECTIONS[x]))];
  if (list.length) g[id] = list; else delete g[id];
  await q(`insert into settings(key, value) values ('staff_guest', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(g)]);
}
const guestIdsOf = (g, section) => Object.entries(g).filter(([, l]) => Array.isArray(l) && l.includes(section)).map(([id]) => +id);
// The group key shown to the app: roster key, or 'admin' / 'ph' for staff not on a duty roster
const viewSection = (row, g) => (row.section === 'other' ? (g[row.id] === 'admin' ? 'admin' : 'ph') : row.section);
// Adds section (as above), roster label and no_roster to staff rows; keeps the order but puts the two groups one after the other
async function withGroups(rows, { sort = true } = {}) {
  const g = await staffGroups();
  const out = rows.map((r) => { const sec = viewSection(r, g); return { ...r, section: sec, roster: sectionName(sec), no_roster: r.section === 'other' }; });
  if (!sort) return out;
  // each run of not-on-a-roster staff: Administrative first, then Public health (order inside each kept)
  const res = [];
  for (let i = 0; i < out.length;) {
    if (!out[i].no_roster) { res.push(out[i++]); continue; }
    const run = [];
    while (i < out.length && out[i].no_roster) run.push(out[i++]);
    res.push(...run.filter((r) => r.section === 'admin'), ...run.filter((r) => r.section !== 'admin'));
  }
  return res;
}
const SIGS = (a, b, c) => [
  { label: 'Prepared By', name: a[0], title: a[1] },
  { label: 'Checked By', name: b[0], title: b[1] },
  { label: 'Authorised By', name: c[0], title: c[1] },
];
const CSO_SHCA = 'S. / Health Care Administration Officer / S. Health Care Administration Assistant';
const DOCTOR_LEGEND = { title: 'Doctors Duty', lines: ['M - Morning (08:00 - 16:00)', 'E - Evening (16:00 - 00:00)', 'F - Friday (14:00 - 22:00)'] };
const ROSTER_DEFAULTS = {
  hca: {
    title: 'HEALTH CARE ATTENDANTS & DRIVERS DUTY ROSTER',
    extras: [
      { key: 'xbr1', label: 'BREAK RELEASE', after: 'Health Care Attendants' },
      { key: 'xbr2', label: '', after: 'Health Care Attendants' },
      { key: 'xoc1', label: 'ONCALL  16:00 - 08:00', after: 'Drivers' },
      { key: 'xoc2', label: 'ONCALL  00:00 - 08:00', after: 'Drivers' },
    ],
    legend: [
      { title: 'Translator/Receptionist/ASCO / Attendants', lines: ['M - Morning (08:00 - 16:00)', 'E - Evening (16:00 - 00:00)', 'N - Night (00:00 - 08:00)'] },
      { title: 'Driver', lines: ['M - Morning (08:00 - 16:00)', 'E - Evening (16:00 - 00:00)', 'N - Night (00:00 - 08:00)', 'HOLIDAY ONCALL: 24HRS'] },
    ],
    count_rows: [
      { code: 'M, M*', label: 'M & M* (08:00 – 16:00)' },
      { code: 'E, E*', label: 'E & E* (16:00 – 00:00)' },
      { code: 'N, N*', label: 'N & N* (00:00 – 08:00)' },
    ],
    signatures: SIGS(['Yasmeen Abdul Gadir', 'Health Care Administration Officer'], ['Aminath Nasha', 'Principal Health Care Administration Officer'], ['Aminath Nasha', 'Principal Health Care Administration Officer']),
    note: '',
  },
  nurses: {
    title: 'NURSES DUTY ROSTER',
    extras: [{ key: 'xbr1', label: 'BREAK RELEASE', after: '' }, { key: 'xbr2', label: '', after: '' }],
    legend: [{ title: 'Nurses Duty', lines: ['M - 08:00 - 16:00', 'E - 16:00 - 00:00', 'N - 00:00 - 08:00'] }],
    signatures: SIGS(['Aishath Zeena', 'Registered Nurse'], ['Yasmeen Abdul Gadir', 'Health Care Administration Officer'], ['Aminath Nasha', 'Principal Health Care Administration Officer']),
    note: '',
  },
  doctors: {
    title: 'CSO DUTY ROSTER',
    // On-call rows pick a name from the group above them; break release picks a name and a shift.
    extras: [
      { key: 'xoc1', label: '00:00 to 08:00 (ON CALL)', after: 'Medical Officers' },
      { key: 'xoc2', label: 'ONCALL  00:00 - 08:00', after: CSO_SHCA },
      { key: 'xbr1', label: 'BREAK RELEASE (S.H.A.A)', after: CSO_SHCA },
      { key: 'xbr2', label: '', after: CSO_SHCA },
    ],
    legend: [DOCTOR_LEGEND, { title: 'Translator/Receptionist/ASCO / Attendants', lines: ['M - Morning (08:00 - 16:00)', 'E - Evening (16:00 - 00:00)', 'N - Night (00:00 - 08:00)'] }],
    count_rows: [
      { code: 'M, M*', label: 'M & M* (08:00 – 16:00)' },
      { code: 'E, E*', label: 'E & E* (16:00 – 00:00)' },
      { code: 'F', label: 'F (14:00 – 22:00)' },
      { code: 'N, N*', label: 'N & N* (00:00 – 08:00)' },
    ],
    signatures: SIGS(['', ''], ['', ''], ['Aminath Nasha', 'Principal Health Care Administration Officer']),
    note: '',
  },
};
const rosterSection = (s) => (ROSTER_SECTIONS[s] ? s : fail(404, 'Unknown roster'));
const canEditRoster = (user, section) => can(user, 'roster_edit_' + section);
const canViewRoster = (user, section) => can(user, 'roster_view_' + section) || canEditRoster(user, section);
const needRosterEditor = (user, section) => { need(user, 'viewer'); if (!canEditRoster(user, rosterSection(section))) fail(403, 'You do not have permission to edit this duty roster'); };
const needRosterView = (user, section) => { need(user, 'viewer'); if (!canViewRoster(user, rosterSection(section))) fail(403, 'You do not have access to this duty roster'); };
function weekStart(v) {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : todayMV();
  const d = new Date(iso + 'T00:00:00Z');
  if (isNaN(d)) fail(400, 'Invalid week');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay()); // back to Sunday
  return d.toISOString().slice(0, 10);
}
const addDaysISO = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
async function rosterConfig(section) {
  const row = await q1(`select config from roster_sections where section = $1`, [section]);
  return { ...ROSTER_DEFAULTS[section], ...(row?.config || {}) };
}
async function checkRowKey(section, key) {
  if (/^s\d+$/.test(key)) {
    const s = await q1(`select id from roster_staff where id = $1 and (section = $2 or id = any($4::int[]) or exists (select 1 from roster_entries e where e.section = $2 and e.row_key = $3))`, [Number(key.slice(1)), section, key, guestIdsOf(await guestChoices(), section)]);
    if (!s) fail(400, 'That person is not on this roster');
  } else if (/^x[a-z0-9]{1,12}$/.test(key)) {
    if (!(await rosterConfig(section)).extras.some((x) => x.key === key)) fail(400, 'Unknown roster row');
  } else fail(400, 'Unknown roster row');
  return key;
}
const cellValue = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, 40));

// Who is on leave or off (OFF, OFF*, OFF©, OFF®) on one day, from all duty rosters (for the dashboard)
const ROSTER_LEAVE_TYPES = { AL: 'Annual Leave', SL: 'Sick Leave (with MC)', 'SL*': 'Sick Leave (without MC)', ML: 'Maternity Leave', PL: 'Paternity Leave', FRL: 'Family Responsibility Leave', SPL: 'Special Leave', NPL: 'No Pay Leave', OFF: 'Day off' };
// The code a roster box stands for: letters only (OFF© -> OFF), except SL* which is sick leave without an MC.
const leaveCode = (v) => { const t = String(v || '').toUpperCase().replace(/\s+/g, ''); return /^SL\*/.test(t) ? 'SL*' : t.replace(/[^A-Z]/g, ''); };
route('GET', '/roster-leave', async ({ user, url }) => {
  need(user, 'viewer');
  const date = dateOrNull(url.searchParams.get('date')) || todayMV();
  const rows = await q(
    `select s.id, s.section, s.name, s.designation, e.value
       from roster_entries e join roster_staff s on e.row_key = 's' || s.id
      where e.duty_date = $1 and s.active order by s.section, s.sort_order, s.name`, [date]);
  const people = (await withGroups(rows.map((r) => ({ ...r, code: leaveCode(r.value) })).filter((r) => ROSTER_LEAVE_TYPES[r.code])))
    .map((r) => ({ roster: r.roster, section: r.section, name: r.name, designation: r.designation, code: r.code }));
  const counts = {};
  for (const p of people) counts[p.code] = (counts[p.code] || 0) + 1;
  // Staff numbers for the dashboard: everyone active on a roster, and who works a shift that day
  const staffTotal = (await q1(`select count(*)::int as n from roster_staff where active and section <> 'other'`)).n;
  const duty = {};
  for (const r of rows) {
    const code = leaveCode(r.value);
    if (!code || ROSTER_LEAVE_TYPES[code] || code === 'ONCALL') continue;
    duty[code] = (duty[code] || 0) + 1;
  }
  return { date, types: ROSTER_LEAVE_TYPES, counts, people, total: people.length,
    staff_total: staffTotal, on_duty: Object.values(duty).reduce((a, n) => a + n, 0), duty_counts: duty };
});

route('GET', '/roster', async ({ user }) => {
  need(user, 'viewer');
  const sections = Object.fromEntries(Object.entries(ROSTER_SECTIONS).filter(([k]) => canViewRoster(user, k)));
  return { sections, can_edit: Object.keys(sections).some((k) => canEditRoster(user, k)) };
});
route('GET', '/roster/:section', async ({ user, params, url }) => {
  needRosterView(user, params.section);
  const section = rosterSection(params.section);
  const start = weekStart(url.searchParams.get('week'));
  const end = addDaysISO(start, 6);
  const prevStart = addDaysISO(start, -7);
  const all = await q(
    `select row_key, duty_date::text as d, value from roster_entries where section = $1 and duty_date between $2 and $3`, [section, prevStart, end]);
  const entries = all.filter((e) => e.d >= start);
  const used = new Set(entries.map((e) => e.row_key));
  const usedIds = [...used].filter((k) => /^s\d+$/.test(k)).map((k) => +k.slice(1));
  const pastDes = Object.fromEntries((await q(`select key, value from settings where key = any($1)`, [usedIds.map((i) => 'staffpast:' + i)]))
    .map((r) => [+r.key.slice(10), JSON.parse(r.value || '{}')[section]]));
  const groups = await staffGroups();
  const guests = new Set(guestIdsOf(await guestChoices(), section));
  const staff = (await q(`select id, designation, name, sort_order, active, foreign_worker, section, joined_date::text as joined_date from roster_staff where section = $1 or id = any($2) or id = any($3::int[]) order by sort_order, id`, [section, usedIds, [...guests]]))
    // someone who joins after this week is not shown on it (unless something was already entered for them)
    .map((s) => (s.section === section ? { ...s, on_week: (s.active && !(s.joined_date > end)) || used.has('s' + s.id) }
      // Administrative / Public health staff also put on this roster: shown after the roster's own staff
      : s.section === 'other' && guests.has(s.id) ? { ...s, guest: true, group: sectionName(viewSection(s, groups)), sort_order: 100000 + (s.sort_order || 0), on_week: (s.active && !(s.joined_date > end)) || used.has('s' + s.id) }
      : { ...s, designation: pastDes[s.id] || s.designation, active: false, moved: true, now_on: sectionName(s.section === 'other' ? viewSection(s, groups) : s.section), on_week: true }))
    .sort((a, b) => (a.guest ? 1 : 0) - (b.guest ? 1 : 0));
  const cells = {};
  const prevCells = {};
  for (const e of all) ((e.d >= start ? cells : prevCells)[e.row_key] ||= {})[e.d] = e.value;
  return {
    section, name: ROSTER_SECTIONS[section], week_start: start,
    days: Array.from({ length: 7 }, (_, i) => addDaysISO(start, i)),
    prev_days: Array.from({ length: 7 }, (_, i) => addDaysISO(prevStart, i)), prev_cells: prevCells,
    config: await rosterConfig(section), staff, cells, can_edit: canEditRoster(user, section),
    // people on the Staff page who are not on any duty roster yet, to pick from
    pickable: canEditRoster(user, section) ? (await withGroups(await q(`select id, name, designation, foreign_worker, section from roster_staff where active and section = 'other' and not (id = any($1::int[])) order by name`, [[...guests]]))) : [],
    holidays: (await publicHolidays()).filter((h) => h.date >= start && h.date <= addDaysISO(start, 6)),
  };
});

// ----- Maldives government public holidays (highlighted on the rosters; editable in Settings) -----
// Islamic dates depend on the moon and are announced by the government, so check and correct them each year.
const DEFAULT_HOLIDAYS = [
  ['2026-01-01', "New Year's Day"], ['2026-02-05', 'Government holiday'], ['2026-02-19', 'First of Ramazan'],
  ...['10', '11', '12', '13', '14', '15', '16', '17', '18', '19'].map((d) => [`2026-03-${d}`, 'Ramazan government holiday']),
  ['2026-03-20', 'Eid-ul Fithr'], ['2026-03-21', 'Eid-ul Fithr holiday'], ['2026-03-22', 'Eid-ul Fithr holiday'],
  ['2026-04-05', 'Government holiday'], ['2026-04-06', 'Government holiday'],
  ['2026-05-01', "Workers' Day"], ['2026-05-27', 'Hajj Day'], ['2026-05-28', 'Eid-ul Al-haa'], ['2026-05-29', 'Eid-ul Al-haa holiday'], ['2026-05-30', 'Eid-ul Al-haa holiday'], ['2026-05-31', 'Eid-ul Al-haa holiday'],
  ['2026-06-16', 'Islamic New Year'], ['2026-07-26', 'Independence Day'], ['2026-08-15', 'Qaumee Dhuvas (National Day)'],
  ['2026-08-25', 'Mawlid al-Nabi'], ['2026-09-13', 'The Day Maldives Embraced Islam'], ['2026-11-03', 'Victory Day'],
  ['2026-11-11', 'Republic Day'], ['2026-11-12', 'Republic Day holiday'],
  ['2027-01-01', "New Year's Day"], ['2027-02-09', 'First of Ramazan'], ['2027-03-09', 'Eid-ul Fithr'], ['2027-03-10', 'Eid-ul Fithr holiday'], ['2027-03-11', 'Eid-ul Fithr holiday'],
  ['2027-05-01', "Workers' Day"], ['2027-05-15', 'Hajj Day'], ['2027-05-16', 'Eid-ul Al-haa'], ['2027-05-17', 'Eid-ul Al-haa holiday'], ['2027-05-18', 'Eid-ul Al-haa holiday'], ['2027-05-19', 'Eid-ul Al-haa holiday'],
  ['2027-06-06', 'Islamic New Year'], ['2027-07-26', 'Independence Day'], ['2027-08-04', 'Qaumee Dhuvas (National Day)'],
  ['2027-08-15', 'Mawlid al-Nabi'], ['2027-09-03', 'The Day Maldives Embraced Islam'], ['2027-11-03', 'Victory Day'], ['2027-11-11', 'Republic Day'],
].map(([date, name]) => ({ date, name }));
async function publicHolidays() {
  const r = await q1(`select value from settings where key = 'public_holidays'`);
  if (!r) return DEFAULT_HOLIDAYS;
  try { const v = JSON.parse(r.value); return Array.isArray(v) ? v : DEFAULT_HOLIDAYS; } catch { return DEFAULT_HOLIDAYS; }
}
// Foreign staff: annual leave is not deducted on Fridays and on these holidays only (first day of Ramazan, Eid-ul Fithr
// and Eid-ul Al-haa, not the extra holiday days). Saturdays, New Year's Day and every other holiday are deducted.
// Each holiday can override this in Settings (foreign_free true / false); otherwise it is worked out from the name.
const FOREIGN_FREE_NAME = /mawlid|birth of (the )?prophet|embraced islam|convert(ed|ing)? to islam|independence|qaumee|national day|first (day )?of rama[zd]h?an|victory day|republic day|hajj|eid/i;
const foreignFree = (h) => (typeof h.foreign_free === 'boolean' ? h.foreign_free : FOREIGN_FREE_NAME.test(h.name || '') && !/holiday/i.test(h.name || ''));
// date -> { name, foreign_free }, for leave that is not deducted on public holidays
const holidayMap = async () => new Map((await publicHolidays()).map((h) => [h.date, { name: h.name || 'Public holiday', foreign_free: foreignFree(h) }]));
route('GET', '/holidays', async ({ user }) => {
  need(user, 'viewer');
  return { holidays: (await publicHolidays()).map((h) => ({ ...h, foreign_free: foreignFree(h), foreign_set: typeof h.foreign_free === 'boolean' })).sort((a, b) => a.date.localeCompare(b.date)) };
});
route('PUT', '/holidays', async ({ user, body }) => {
  needPerm(user, 'settings');
  const list = (Array.isArray(body.holidays) ? body.holidays : []).slice(0, 500).map((h) => ({
    date: dateOrNull(h?.date, 'Date') ?? fail(400, 'Every holiday needs a date'),
    name: reqStr(h?.name, 'Holiday name', 80),
    ...(typeof h?.foreign_free === 'boolean' && h?.foreign_set ? { foreign_free: h.foreign_free } : {}),
  }));
  const seen = new Set();
  const clean = list.filter((h) => !seen.has(h.date) && seen.add(h.date)).sort((a, b) => a.date.localeCompare(b.date));
  await q(`insert into settings(key, value) values ('public_holidays', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(clean)]);
  return { holidays: clean };
});
// Staff boxes before the person's joined date cannot be filled (clearing them is always allowed).
async function joinedOf(keys) {
  const ids = [...new Set(keys)].filter((k) => /^s\d+$/.test(k)).map((k) => +k.slice(1));
  if (!ids.length) return new Map();
  return new Map((await q(`select id, joined_date::text as j, name from roster_staff where id = any($1) and joined_date is not null`, [ids])).map((r) => ['s' + r.id, r]));
}
route('PUT', '/roster/:section/cell', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const key = await checkRowKey(section, String(body.row_key || ''));
  const date = dateOrNull(body.date) ?? fail(400, 'Date is required');
  const value = cellValue(body.value);
  const jn = (await joinedOf([key])).get(key);
  if (value && jn && date < jn.j) fail(400, `${jn.name} joined on ${jn.j.split('-').reverse().join('-')}. Days before that can't be filled.`);
  if (!value) await q(`delete from roster_entries where section=$1 and row_key=$2 and duty_date=$3`, [section, key, date]);
  else {
    await q(`insert into roster_entries(section, row_key, duty_date, value, updated_by) values ($1,$2,$3,$4,$5)
             on conflict (section, row_key, duty_date) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
    [section, key, date, value, user.id]);
  }
  return { ok: true, value };
});
// Save many cells at once (auto-fill and its undo). only_empty: never overwrite a box that already has something.
route('PUT', '/roster/:section/bulk', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const list = Array.isArray(body.cells) ? body.cells : fail(400, 'Nothing to save');
  if (list.length > 1000) fail(400, 'Too many boxes at once');
  const staffIds = new Set([...(await q(`select id from roster_staff where section = $1`, [section])).map((r) => 's' + r.id),
    ...(await q(`select distinct row_key from roster_entries where section = $1 and row_key like 's%'`, [section])).map((r) => r.row_key)]);
  const extraKeys = new Set((await rosterConfig(section)).extras.map((x) => x.key));
  const clean = list.map((c) => {
    const key = String(c?.row_key || '');
    if (!staffIds.has(key) && !extraKeys.has(key)) fail(400, 'Unknown roster row');
    return { key, date: dateOrNull(c.date) ?? fail(400, 'Date is required'), value: cellValue(c.value), replace: c.replace === true };
  });
  const onlyEmpty = bool(body.only_empty);
  const joined = await joinedOf(clean.map((c) => c.key));
  let saved = 0;
  await tx(async (t) => {
    for (const c of clean) {
      if (c.value && joined.has(c.key) && c.date < joined.get(c.key).j) continue; // before they joined
      if (!c.value) { await t.q(`delete from roster_entries where section=$1 and row_key=$2 and duty_date=$3`, [section, c.key, c.date]); continue; }
      const r = await t.q(
        `insert into roster_entries(section, row_key, duty_date, value, updated_by) values ($1,$2,$3,$4,$5)
         on conflict (section, row_key, duty_date) do ${onlyEmpty && !c.replace ? 'nothing' : 'update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()'}
         returning 1`, [section, c.key, c.date, c.value, user.id]);
      saved += r.length;
    }
  });
  return { ok: true, saved };
});
route('PUT', '/roster/:section/row', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const key = await checkRowKey(section, String(body.row_key || ''));
  const start = weekStart(body.week);
  const value = cellValue(body.value);
  const jn = (await joinedOf([key])).get(key);
  const from = jn && jn.j > start ? jn.j : start; // only from the day they joined
  await tx(async (t) => {
    await t.q(`delete from roster_entries where section=$1 and row_key=$2 and duty_date between $3 and $4`, [section, key, start, addDaysISO(start, 6)]);
    if (value && from <= addDaysISO(start, 6)) {
      await t.q(`insert into roster_entries(section, row_key, duty_date, value, updated_by)
                 select $1, $2, d::date, $4, $5 from generate_series($3::date, $6::date, interval '1 day') d`, [section, key, from, value, user.id, addDaysISO(start, 6)]);
    }
  });
  return { ok: true };
});
route('POST', '/roster/:section/copy', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const start = weekStart(body.week);
  const from = addDaysISO(start, -7);
  const n = await tx(async (t) => {
    await t.q(`delete from roster_entries where section=$1 and duty_date between $2 and $3`, [section, start, addDaysISO(start, 6)]);
    const rows = await t.q(
      `insert into roster_entries(section, row_key, duty_date, value, updated_by)
       select e.section, e.row_key, e.duty_date + 7, e.value, $4 from roster_entries e
        where e.section = $1 and e.duty_date between $2 and $3
          and (e.row_key not like 's%' or exists (select 1 from roster_staff s where 's' || s.id = e.row_key and s.active and s.section = e.section
                                                   and (s.joined_date is null or s.joined_date <= e.duty_date + 7)))
       returning 1`, [section, from, addDaysISO(from, 6), user.id]);
    return rows.length;
  });
  return { ok: true, copied: n };
});
route('POST', '/roster/:section/clear', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const start = weekStart(body.week);
  // keep_leave: remove shifts, OFF and the extra rows, but keep leave (AL, SL, SL*, FRL, ML, PL, SPL, NPL)
  const r = await q(`delete from roster_entries where section=$1 and duty_date between $2 and $3
                     and not ($4 and upper(value) ~ '^(AL|SL|FRL|ML|PL|SPL|NPL)') returning 1`, [section, start, addDaysISO(start, 6), bool(body.keep_leave)]);
  return { ok: true, removed: r.length };
});
function rosterStaffFields(body) {
  return [reqStr(body.designation, 'Designation', 120), reqStr(body.name, 'Name', 120), intOrNull(body.sort_order) ?? 0];
}
route('POST', '/roster/:section/staff', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const [designation, name, order] = rosterStaffFields(body);
  let sort = order;
  if (body.sort_order === undefined || body.sort_order === '') {
    const g = await q1(`select max(sort_order) as n from roster_staff where section = $1 and designation = $2`, [section, designation]);
    sort = g.n != null ? g.n + 1 : (await q1(`select coalesce(max(sort_order), 0) + 10 as n from roster_staff where section = $1`, [section])).n;
  }
  return q1(`insert into roster_staff(section, designation, name, sort_order, foreign_worker) values ($1,$2,$3,$4,$5) returning id`, [section, designation, name, sort, bool(body.foreign_worker)]);
});
route('PUT', '/roster-staff/:id', async ({ user, params, body }) => {
  needRosterEditor(user, (await q1(`select section from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found')).section);
  const [designation, name, order] = rosterStaffFields(body);
  const r = await q1(`update roster_staff set designation=$2, name=$3, sort_order=$4, active=$5, foreign_worker=coalesce($6, foreign_worker) where id=$1 returning id`,
    [intOrNull(params.id), designation, name, order, body.active === undefined ? true : bool(body.active), body.foreign_worker === undefined ? null : bool(body.foreign_worker)]);
  if (!r) fail(404, 'Not found');
  return { ok: true };
});
route('PUT', '/roster/:section/config', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const s = (v, max) => (v == null ? '' : String(v).trim().slice(0, max));
  const extras = (Array.isArray(body.extras) ? body.extras : []).slice(0, 12).map((x, i) => ({
    key: /^x[a-z0-9]{1,12}$/.test(x?.key || '') ? x.key : 'x' + Date.now().toString(36).slice(-6) + i,
    label: s(x?.label, 60), after: s(x?.after, 120),
  }));
  if (new Set(extras.map((x) => x.key)).size !== extras.length) fail(400, 'Duplicate rows');
  const legend = (Array.isArray(body.legend) ? body.legend : []).slice(0, 6).map((b) => ({
    title: s(b?.title, 80), lines: (Array.isArray(b?.lines) ? b.lines : []).map((l) => s(l, 80)).filter(Boolean).slice(0, 10),
  })).filter((b) => b.title || b.lines.length);
  // signature picture: a small JPEG (data URL) made in the browser; anything else is dropped
  const sigImage = (v) => (typeof v === 'string' && v.length <= 200000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) ? v : '');
  const sigs = (Array.isArray(body.signatures) ? body.signatures : []).slice(0, 3).map((g) => ({ label: s(g?.label, 40), name: s(g?.name, 80), title: s(g?.title, 120), image: sigImage(g?.image) }));
  // Duty Count rows: [{ code, label }]. Kept as they are when the request does not send them.
  const countRows = body.count_rows === undefined ? (await rosterConfig(section)).count_rows
    : Array.isArray(body.count_rows) ? body.count_rows.slice(0, 20).map((x) => ({ code: s(x?.code, 40), label: s(x?.label, 80) })).filter((x) => x.code) : undefined;
  // Night shift order for auto-fill: kept as it is when the request does not send it
  const nightOrder = body.night_order === undefined ? (await rosterConfig(section)).night_order : s(body.night_order, 300);
  const config = { title: s(body.title, 120) || ROSTER_DEFAULTS[section].title, extras, legend, signatures: sigs, note: s(body.note, 500),
    ...(countRows ? { count_rows: countRows } : {}), ...(nightOrder ? { night_order: nightOrder } : {}) };
  await q(`insert into roster_sections(section, config, updated_at) values ($1, $2, now())
           on conflict (section) do update set config = excluded.config, updated_at = now()`, [section, JSON.stringify(config)]);
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Leave balance. Every year a person gets the entitlement below, counted from
// their joining anniversary. Leave is taken from the duty rosters (AL, SL, SL*, FRL):
// each day entered there is deducted. Days beyond the entitlement are no pay.
// Annual leave (AL) on a Friday, Saturday or public holiday stays on the roster as AL but is not deducted.
// ---------------------------------------------------------------------------
const LEAVE_BALANCE_DEFAULTS = [
  { code: 'AL', name: 'Annual Leave', days: 30 },
  { code: 'SL', name: 'Sick Leave with MC', days: 15 },
  { code: 'SL*', name: 'Sick Leave without MC', days: 15 },
  { code: 'FRL', name: 'Family Responsibility Leave', days: 10 },
  // No pay leave: no yearly allowance, every day is counted as no pay
  { code: 'NPL', name: 'No Pay Leave', days: 0, unpaid: true },
];
async function leaveEntitlements() {
  const r = await q1(`select value from settings where key = 'leave_entitlements'`);
  let saved = {};
  try { saved = r ? JSON.parse(r.value) : {}; } catch { saved = {}; }
  return LEAVE_BALANCE_DEFAULTS.map((t) => (t.unpaid ? { ...t } : { ...t, days: Number.isFinite(+saved[t.code]) ? +saved[t.code] : t.days }));
}
// The leave year that contains `date`, starting on the joining anniversary (29 Feb -> 28 Feb).
function leaveYear(joined, date) {
  const anniv = (y) => { const m = +joined.slice(5, 7), d = +joined.slice(8, 10); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`; };
  if (!joined) { const y = date.slice(0, 4); return { start: `${y}-01-01`, end: `${y}-12-31`, calendar: true }; }
  if (date < joined) return { start: joined, end: addDaysISO(anniv(+joined.slice(0, 4) + 1), -1), not_started: true };
  let y = +date.slice(0, 4);
  if (anniv(y) > date) y -= 1;
  return { start: anniv(y), end: addDaysISO(anniv(y + 1), -1) };
}
// Leave-type boxes of the given people from one query: { staffId: [{ date, value }] } (dates in order)
async function leaveRows(staffList, from, to) {
  // a person's boxes on any roster (they may have moved roster; past weeks stay on the old one)
  const rows = await q(`select e.row_key, e.duty_date::text as date, e.value from roster_entries e join roster_staff s on e.row_key = 's' || s.id
                         where s.id = any($1) and e.duty_date between $2 and $3 and upper(e.value) ~ '^(AL|SL|FRL|NPL)' order by e.duty_date`, [staffList.map((x) => x.id), from, to]);
  const by = {};
  for (const r of rows) (by[r.row_key.slice(1)] ||= []).push(r);
  return by;
}
// Manual adjustments of the given people: { staffId: [{ code, year_start, as_of, used, note }] }
async function leaveAdjustments(staffList) {
  const rows = await q(`select a.staff_id, a.code, a.year_start::text as year_start, a.as_of::text as as_of, a.used::float8 as used, a.note,
                               to_char(a.updated_at at time zone 'Indian/Maldives', 'YYYY-MM-DD HH24:MI') as updated_at, u.full_name as updated_by
                          from leave_adjustments a left join users u on u.id = a.updated_by where a.staff_id = any($1)`, [staffList.map((x) => x.id)]);
  const by = {};
  for (const r of rows) (by[r.staff_id] ||= []).push(r);
  return by;
}
// Balance for one person's leave year. If a manual adjustment exists for that year, its "used" figure
// is the starting point and only roster leave after its date is added.
const AL_FREE_DOW = { 5: 'Friday', 6: 'Saturday' };
// Contract staff: one leave period from contract start to contract end, allowance pro-rated to its length
// (yearly days × contract days / 365, to the nearest half day). Everyone else: the leave year from the joining date.
function leavePeriod(staff, date) {
  if (staff.employment === 'contract' && staff.contract_start && staff.contract_end) {
    const len = Math.round((Date.parse(staff.contract_end) - Date.parse(staff.contract_start)) / 86400000) + 1;
    return { start: staff.contract_start, end: staff.contract_end, contract: true, contract_days: len, factor: len / 365,
      not_started: date < staff.contract_start, ended: date > staff.contract_end };
  }
  return leaveYear(staff.joined_date, date);
}
const contractTypes = (types, yr) => (yr.contract ? types.map((t) => (t.unpaid ? t : { ...t, yearly: t.days, days: Math.round(t.days * yr.factor * 2) / 2 })) : types);
function leaveFor(staff, date, types0, entries, adjs, holidays = new Map()) {
  const yr = leavePeriod(staff, date);
  const types = contractTypes(types0, yr);
  const adj = Object.fromEntries((adjs || []).filter((a) => a.year_start === yr.start).map((a) => [a.code, a]));
  const rows = (entries || []).filter((r) => r.date >= yr.start && r.date <= yr.end);
  const used = Object.fromEntries(types.map((t) => [t.code, adj[t.code] ? adj[t.code].used : 0]));
  const days = [];
  for (const r of rows) {
    const code = leaveCode(r.value);
    const t = types.find((x) => x.code === code);
    if (!t || (adj[code] && r.date <= adj[code].as_of)) continue;
    if (code === 'AL') {
      const dow = new Date(r.date + 'T00:00:00Z').getUTCDay(), hol = holidays.get(r.date);
      // local staff: Fridays, Saturdays and all public holidays are free; foreign staff: Fridays and their listed holidays only
      const free = staff.foreign_worker
        ? (hol?.foreign_free ? hol.name : dow === 5 ? 'Friday' : null)
        : hol?.name || AL_FREE_DOW[dow];
      if (free) { days.push({ date: r.date, code, value: r.value, count: null, not_counted: free }); continue; }
    }
    used[code] += 1;
    days.push({ date: r.date, code, value: r.value, count: used[code], no_pay: used[code] > t.days });
  }
  const balance = Object.fromEntries(types.map((t) => [t.code, { entitled: t.days, used: used[t.code], left: Math.max(0, t.days - used[t.code]), no_pay: Math.max(0, used[t.code] - t.days), adjusted: adj[t.code] || null, ...(t.yearly !== undefined ? { yearly: t.yearly } : {}) }]));
  return { year: yr, balance, days };
}
// Contracts that have ended or end in the next 30 days (for Alerts and the dashboard)
async function contractNotices() {
  await contractCols();
  if (!hasContract) return { ended: 0, ending: 0 };
  return q1(`select count(*) filter (where contract_end < current_date)::int as ended,
      count(*) filter (where contract_end between current_date and current_date + 30)::int as ending
    from roster_staff where active and employment = 'contract' and contract_end is not null`);
}
// ----- Staff: everyone (on a roster or not); Permanent / Temporary and Local / Foreign -----
// employment is a column added by supabase/staff-type.sql; until it is run everyone counts as permanent
let hasEmployment = false;
async function employmentCol() {
  if (!hasEmployment) hasEmployment = !!(await q1(`select 1 as ok from information_schema.columns where table_name = 'roster_staff' and column_name = 'employment'`));
  return hasEmployment ? 'employment' : `'permanent'::text`;
}
let hasContract = false;
async function contractCols(alias = '') {
  if (!hasContract) hasContract = !!(await q1(`select 1 as ok from information_schema.columns where table_name = 'roster_staff' and column_name = 'contract_end'`));
  return hasContract ? `${alias}contract_start::text as contract_start, ${alias}contract_end::text as contract_end` : `null::text as contract_start, null::text as contract_end`;
}
// employment, contract_start, contract_end for a staff select
const staffTypeCols = async (alias = '') => `${(await employmentCol()) === 'employment' ? alias + 'employment' : `'permanent'::text`} as employment, ${await contractCols(alias)}`;
const EMPLOYMENT = ['permanent', 'temporary', 'contract'];
// Temporary staff chosen on the Staff page to have leave balance (and leave plans) like permanent staff.
// Kept as a list of staff ids in the settings table, so no database change is needed.
async function tempLeaveIds() {
  try { const v = JSON.parse((await q1(`select value from settings where key = 'temp_leave_staff'`))?.value || '[]'); return Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : []; } catch { return []; }
}
async function setTempLeave(id, on) {
  const ids = new Set(await tempLeaveIds());
  if (on) ids.add(id); else ids.delete(id);
  await q(`insert into settings(key, value) values ('temp_leave_staff', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify([...ids].sort((a, b) => a - b))]);
}
// SQL condition: not temporary, or temporary with leave balance ticked ($n = the id list)
const leaveStaffCond = async (n, alias = '') => `(${(await employmentCol()) === 'employment' ? alias + 'employment' : `'permanent'`} <> 'temporary' or ${alias}id = any($${n}::int[]))`;
route('GET', '/staff', async ({ user }) => {
  needPerm(user, 'staff_view');
  const staff = await q(`select s.id, s.section, s.designation, s.name, s.active, s.foreign_worker, ${await staffTypeCols('s.')},
      s.joined_date::text as joined_date, s.sort_order,
      exists (select 1 from roster_entries e where e.section = s.section and e.row_key = 's' || s.id) as has_duty
    from roster_staff s order by s.active desc, case s.section when 'hca' then 1 when 'nurses' then 2 when 'doctors' then 3 else 4 end, s.sort_order, s.name`);
  const tl = new Set(await tempLeaveIds());
  const ch = await fundChoices();
  const gu = await guestChoices();
  return { staff: (await withGroups(staff)).map((x) => ({ ...x, also_on: x.no_roster ? (gu[x.id] || []).filter((k) => ROSTER_SECTIONS[k]) : [], temp_leave: x.employment === 'temporary' && tl.has(x.id), in_fund: inFund(x, ch) })),
    sections: { ...ROSTER_SECTIONS, ...STAFF_GROUPS },
    can_edit: can(user, 'staff_edit'), can_fund: can(user, 'staff_edit') || can(user, 'stafffund_edit'), ready: hasEmployment, contract_ready: hasContract };
});
function staffBody(body) {
  const chosen = String(body.section || 'ph');
  if (!ROSTER_SECTIONS[chosen] && !STAFF_GROUPS[chosen] && chosen !== 'other') fail(400, 'Choose a duty roster or group');
  const section = ROSTER_SECTIONS[chosen] ? chosen : 'other';
  const group = chosen === 'admin' ? 'admin' : 'ph';
  const employment = String(body.employment || 'permanent');
  if (!EMPLOYMENT.includes(employment)) fail(400, 'Choose permanent, temporary or contract');
  const cs = dateOrNull(body.contract_start, 'Contract start'), ce = dateOrNull(body.contract_end, 'Contract end');
  if (employment === 'contract' && (!cs || !ce)) fail(400, 'Enter the contract start and end dates');
  if (cs && ce && ce < cs) fail(400, 'The contract end must be after the start');
  return { section, group, employment, cstart: employment === 'contract' ? cs : null, cend: employment === 'contract' ? ce : null, designation: reqStr(body.designation, 'Designation', 120), name: reqStr(body.name, 'Name', 120),
    foreign: bool(body.foreign_worker), joined: dateOrNull(body.joined_date, 'Joined date'), active: body.active === undefined ? true : bool(body.active) };
}
async function needEmployment(b) {
  if (b.employment !== 'permanent' && (await employmentCol()) !== 'employment') fail(503, 'Temporary staff are not set up yet. Run supabase/staff-type.sql in Supabase first.');
  if (b.employment === 'contract') { await contractCols(); if (!hasContract) fail(503, 'Contract staff are not set up yet. Run supabase/staff-contract.sql in Supabase first.'); }
}
async function nextSort(section, designation) {
  if (section === 'other') return 0;
  const g = await q1(`select max(sort_order) as n from roster_staff where section = $1 and designation = $2`, [section, designation]);
  return g.n != null ? g.n + 1 : (await q1(`select coalesce(max(sort_order), 0) + 10 as n from roster_staff where section = $1`, [section])).n;
}
// Boxes already filled for someone on their roster from a date on (asked before moving them to another roster)
route('GET', '/staff/:id/roster-ahead', async ({ user, params, url }) => {
  needPerm(user, 'staff_view');
  const s0 = await q1(`select id, section from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found');
  const from = dateOrNull(url.searchParams.get('from')) || todayMV();
  return q1(`select count(*)::int as boxes, min(duty_date)::text as first, max(duty_date)::text as last from roster_entries where section = $1 and row_key = $2 and duty_date >= $3`, [s0.section, 's' + s0.id, from]);
});
route('POST', '/staff', async ({ user, body }) => {
  needPerm(user, 'staff_edit', 'You do not have permission to add staff');
  const b = staffBody(body);
  await needEmployment(b);
  const emp = (await employmentCol()) === 'employment';
  await contractCols();
  const id = (await q1(`insert into roster_staff(section, designation, name, sort_order, joined_date, foreign_worker, active${emp ? ', employment' : ''})
    values ($1,$2,$3,$4,$5,$6,$7${emp ? ',$8' : ''}) returning id`,
    [b.section, b.designation, b.name, await nextSort(b.section, b.designation), b.joined, b.foreign, b.active, ...(emp ? [b.employment] : [])])).id;
  if (b.employment === 'temporary' && bool(body.temp_leave)) await setTempLeave(id, true);
  if (b.section === 'other' && b.group === 'admin') await setStaffGroup(id, 'admin');
  if (b.section === 'other' && Array.isArray(body.also_on)) await setGuests(id, body.also_on);
  if (hasContract) await q(`update roster_staff set contract_start = $2, contract_end = $3 where id = $1`, [id, b.cstart, b.cend]);
  return { id };
});
route('PUT', '/staff/:id', async ({ user, params, body }) => {
  needPerm(user, 'staff_edit', 'You do not have permission to change staff');
  const old = await q1(`select id, section, designation from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found');
  const b = staffBody(body);
  await needEmployment(b);
  let sort = null;
  if (b.section !== old.section) {
    // Moving roster: weeks already written stay on the old roster (and still count for leave);
    // from now on they appear on the new roster. Boxes already filled on the old roster from the move date on are cleared only when asked (clear_old).
    sort = await nextSort(b.section, b.designation);
    const from = dateOrNull(body.move_from, 'Move date') || todayMV();
    // remember the designation they had on the old roster, so its past weeks still show them under it
    if (old.section !== 'other') {
      const past = JSON.parse((await q1(`select value from settings where key = $1`, ['staffpast:' + old.id]))?.value || '{}');
      past[old.section] = old.designation;
      await q(`insert into settings(key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, ['staffpast:' + old.id, JSON.stringify(past)]);
    }
    if (old.section !== 'other' && body.clear_old === true) await q(`delete from roster_entries where section = $1 and row_key = $2 and duty_date >= $3`, [old.section, 's' + old.id, from]);
  }
  const emp = (await employmentCol()) === 'employment';
  await q(`update roster_staff set section = $2, designation = $3, name = $4, joined_date = $5, foreign_worker = $6, active = $7,
      sort_order = coalesce($8, sort_order)${emp ? ', employment = $9' : ''} where id = $1`,
    [old.id, b.section, b.designation, b.name, b.joined, b.foreign, b.active, sort, ...(emp ? [b.employment] : [])]);
  await contractCols();
  if (hasContract) await q(`update roster_staff set contract_start = $2, contract_end = $3 where id = $1`, [old.id, b.cstart, b.cend]);
  if (body.temp_leave !== undefined || b.employment !== 'temporary') await setTempLeave(old.id, b.employment === 'temporary' && bool(body.temp_leave));
  if (b.section === 'other' || old.section === 'other') await setStaffGroup(old.id, b.section === 'other' ? b.group : 'ph');
  if (b.section !== 'other') { if (old.section === 'other') await setGuests(old.id, []); }
  else if (Array.isArray(body.also_on)) await setGuests(old.id, body.also_on);
  return { ok: true };
});
// Staff fund tick on the Staff page
route('PUT', '/staff/:id/fund', async ({ user, params, body }) => {
  needPerm(user, ['staff_edit', 'stafffund_edit'], 'You do not have permission to change who is in the staff fund');
  const s = await q1(`select id from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found');
  await setFund(s.id, bool(body.in_fund));
  return { ok: true, in_fund: bool(body.in_fund) };
});
// Put someone from the staff list (not on a duty roster yet) onto a roster
route('POST', '/roster/:section/staff/pick', async ({ user, params, body }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const s = await q1(`select id, name, designation, section from roster_staff where id = $1 and active`, [intOrNull(body.staff_id)]) ?? fail(404, 'Choose a staff member');
  if (s.section === section) return { ok: true, id: s.id };
  if (s.section !== 'other') fail(400, `${s.name} is on the ${sectionName(s.section)} roster. Change their roster on the Staff page.`);
  // they stay in their group (Administrative / Public health) and are also shown on this roster
  const g = await guestChoices();
  await setGuests(s.id, [...(g[s.id] || []), section]);
  return { ok: true, id: s.id };
});
// Take an Administrative / Public health person off this roster (their boxes already filled are kept)
route('DELETE', '/roster/:section/staff/:id/guest', async ({ user, params }) => {
  needRosterEditor(user, params.section);
  const section = rosterSection(params.section);
  const id = intOrNull(params.id);
  const g = await guestChoices();
  await setGuests(id, (g[id] || []).filter((x) => x !== section));
  return { ok: true };
});
route('GET', '/leave-balance', async ({ user, url }) => {
  needPerm(user, 'leave_view');
  const date = dateOrNull(url.searchParams.get('date')) || todayMV();
  const types = await leaveEntitlements();
  const staff = await q(`select id, section, designation, name, foreign_worker, joined_date::text as joined_date, ${await staffTypeCols()} from roster_staff where active
                         and ${await leaveStaffCond(1)}
                         order by case section when 'hca' then 1 when 'nurses' then 2 when 'doctors' then 3 else 4 end, sort_order, name`, [await tempLeaveIds()]);
  const entries = staff.length ? await leaveRows(staff, addDaysISO(date, -367), addDaysISO(date, 367)) : {};
  const adjs = staff.length ? await leaveAdjustments(staff) : {};
  const hols = await holidayMap();
  const out = (await withGroups(staff)).map((s) => { const r = leaveFor(s, date, types, entries[s.id], adjs[s.id], hols); return { ...s, year: r.year, balance: r.balance }; });
  return { date, types, staff: out, can_edit: can(user, 'leave_edit') };
});
route('GET', '/leave-balance/:id', async ({ user, params, url }) => {
  needPerm(user, 'leave_view');
  const date = dateOrNull(url.searchParams.get('date')) || todayMV();
  const s = await q1(`select id, section, designation, name, foreign_worker, joined_date::text as joined_date, ${await staffTypeCols()} from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found');
  const types = await leaveEntitlements();
  const entries = await leaveRows([s], addDaysISO(date, -367), addDaysISO(date, 367));
  const adjs = await leaveAdjustments([s]);
  return { ...(await withGroups([s]))[0], other: s.section === 'other', types, ...leaveFor(s, date, types, entries[s.id], adjs[s.id], await holidayMap()) };
});
// Manual adjustment: body { date, as_of, left: { AL: 12, ... }, note }. A blank figure removes that type's adjustment.
route('PUT', '/leave-balance/:id/adjust', async ({ user, params, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const s = await q1(`select id, joined_date::text as joined_date, ${await staffTypeCols()} from roster_staff where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Not found');
  const yr = leavePeriod(s, dateOrNull(body.date) || todayMV());
  const asOf = dateOrNull(body.as_of, 'Date') ?? fail(400, 'Choose the date the balance is correct up to');
  if (asOf < yr.start || asOf > yr.end) fail(400, `The date must be inside the leave ${yr.contract ? 'period' : 'year'} ${yr.start} to ${yr.end}`);
  const types = contractTypes(await leaveEntitlements(), yr);
  const note = str(body.note, 300);
  await tx(async (t) => {
    for (const ty of types.filter((x) => !x.unpaid)) {
      const raw = body.left?.[ty.code];
      if (raw === undefined) continue;
      if (raw === '' || raw === null) { await t.q(`delete from leave_adjustments where staff_id=$1 and code=$2 and year_start=$3`, [s.id, ty.code, yr.start]); continue; }
      const left = Number(raw);
      if (!Number.isFinite(left) || left < -366 || left > 366 || Math.round(left * 2) !== left * 2) fail(400, `Enter whole or half days for ${ty.name}`);
      await t.q(`insert into leave_adjustments(staff_id, code, year_start, as_of, used, note, updated_by) values ($1,$2,$3,$4,$5,$6,$7)
                 on conflict (staff_id, code, year_start) do update set as_of = excluded.as_of, used = excluded.used, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()`,
        [s.id, ty.code, yr.start, asOf, ty.days - left, note, user.id]);
    }
  });
  return { ok: true };
});
route('PUT', '/roster-staff/:id/joined', async ({ user, params, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const joined = dateOrNull(body.joined_date, 'Joined date');
  const r = await q1(`update roster_staff set joined_date = $2 where id = $1 returning id`, [intOrNull(params.id), joined]);
  if (!r) fail(404, 'Not found');
  return { ok: true };
});
// ----- Staff not on a duty roster: kept in the leave balance, leave recorded by dates -----
const otherStaff = async (id) => (await q1(`select id, name from roster_staff where id = $1 and section = 'other'`, [intOrNull(id)])) ?? fail(404, 'Not found');
// Anyone in the leave balance (on a roster or not). Leave for roster staff is written into their roster.
const leaveStaff = async (id) => (await q1(`select id, name, section from roster_staff where id = $1`, [intOrNull(id)])) ?? fail(404, 'Not found');
route('POST', '/leave-staff', async ({ user, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  return q1(`insert into roster_staff(section, designation, name, sort_order, joined_date, foreign_worker) values ('other', $1, $2, 0, $3, $4) returning id`,
    [reqStr(body.designation, 'Designation', 120), reqStr(body.name, 'Name', 120), dateOrNull(body.joined_date, 'Joined date'), bool(body.foreign_worker)]);
});
route('PUT', '/leave-staff/:id', async ({ user, params, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const s = await otherStaff(params.id);
  await q(`update roster_staff set designation = $2, name = $3, active = $4, foreign_worker = coalesce($5, foreign_worker) where id = $1`,
    [s.id, reqStr(body.designation, 'Designation', 120), reqStr(body.name, 'Name', 120), body.active === undefined ? true : bool(body.active), body.foreign_worker === undefined ? null : bool(body.foreign_worker)]);
  return { ok: true };
});
// Record leave for every day from..to (body { code, from, to }); replaces whatever was on those days
// (for roster staff: the boxes on their duty roster, across as many weeks as the leave covers)
route('POST', '/leave-staff/:id/leave', async ({ user, params, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const s = await leaveStaff(params.id);
  const types = await leaveEntitlements();
  const code = String(body.code || '').toUpperCase();
  if (!types.some((t) => t.code === code)) fail(400, 'Choose the type of leave');
  const from = dateOrNull(body.from, 'From') ?? fail(400, 'Choose the first day of leave');
  const to = dateOrNull(body.to, 'To') || from;
  if (to < from) fail(400, 'The last day must be on or after the first day');
  const dates = [];
  for (let d = from; d <= to; d = addDaysISO(d, 1)) { dates.push(d); if (dates.length > 366) fail(400, 'That is more than a year'); }
  await tx(async (t) => {
    for (const d of dates) {
      await t.q(`insert into roster_entries(section, row_key, duty_date, value, updated_by) values ($5, $1, $2, $3, $4)
                 on conflict (section, row_key, duty_date) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`, ['s' + s.id, d, code, user.id, s.section]);
    }
  });
  return { days: dates.length };
});
route('DELETE', '/leave-staff/:id/leave', async ({ user, params, url }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const s = await leaveStaff(params.id);
  const date = dateOrNull(url.searchParams.get('date'), 'Date') ?? fail(400, 'Choose a date');
  // only leave is removed here, never a shift (on whichever roster it was written, in case they moved roster)
  await q(`delete from roster_entries where row_key = $1 and duty_date = $2 and upper(value) ~ '^(AL|SL|FRL|ML|PL|SPL|NPL)'`, ['s' + s.id, date]);
  return { ok: true };
});
// Remove all the leave days shown in someone's leave details at once (only leave, never a shift)
route('POST', '/leave-staff/:id/leave-remove', async ({ user, params, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const s = await leaveStaff(params.id);
  const dates = (Array.isArray(body.dates) ? body.dates : []).slice(0, 1000).map((d) => dateOrNull(d, 'Date')).filter(Boolean);
  if (!dates.length) fail(400, 'No leave days to remove');
  const r = await q(`delete from roster_entries where row_key = $1 and duty_date = any($2::date[]) and upper(value) ~ '^(AL|SL|FRL|ML|PL|SPL|NPL)' returning duty_date`, ['s' + s.id, dates]);
  return { removed: r.length };
});
// ----- Full backup: every table of the app as one JSON file (administrators only) -----
// Left out: login sessions, and password hashes / lock-out counters of staff accounts.
const BACKUP_SKIP_TABLES = new Set(['sessions']);
const BACKUP_SKIP_COLS = { users: ['password_hash', 'failed_logins', 'locked_until'] };
route('GET', '/backup', async ({ user }) => {
  if (!user) fail(401, 'Please sign in');
  if (user.role !== 'admin') fail(403, 'Only an administrator can download a full backup');
  const names = (await q(`select tablename from pg_tables where schemaname = 'public' order by tablename`)).map((r) => r.tablename).filter((t) => !BACKUP_SKIP_TABLES.has(t));
  const tables = {};
  for (const t of names) {
    if (!/^[a-z0-9_]+$/.test(t)) continue;
    const rows = (await q1(`select coalesce(json_agg(x), '[]'::json) as rows from (select * from "${t}") x`)).rows;
    const skip = BACKUP_SKIP_COLS[t] || [];
    tables[t] = { count: rows.length, rows: skip.length ? rows.map((r) => { const o = { ...r }; for (const c of skip) delete o[c]; return o; }) : rows };
  }
  const at = new Date().toISOString();
  await q(`insert into settings(key, value) values ('backup_last', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ at, by: user.full_name || user.username })]);
  return { app: 'IHC Inventory', centre: (await getSettings()).center_name || '', format: 1, created_at: at, created_by: user.full_name || user.username,
    note: 'Full copy of the IHC Inventory database. Staff account passwords are not included; after a restore, set new passwords.', tables };
});

// ----- Leave plan: planned leave per staff member (Requested -> Approved / Rejected). Table from supabase/leave-plans.sql -----
async function needPlans() {
  if (!(await q1(`select to_regclass('public.leave_plans') as t`)).t) fail(503, 'The leave plan is not set up yet. Run supabase/leave-plans.sql in Supabase first.');
}
const PLAN_STATUS = ['requested', 'approved', 'rejected'];
route('GET', '/leave-plans', async ({ user, url }) => {
  needPerm(user, 'leaveplan_view');
  await needPlans();
  const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? +url.searchParams.get('year') : +todayMV().slice(0, 4);
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const staff = await q(`select id, name, designation, section, foreign_worker from roster_staff where active and ${await leaveStaffCond(1)}
    order by case section when 'hca' then 1 when 'nurses' then 2 when 'doctors' then 3 else 4 end, sort_order, name`, [await tempLeaveIds()]);
  const plans = await q(`select p.id, p.staff_id, p.code, p.date_from::text as date_from, p.date_to::text as date_to, p.status, p.note,
      p.created_at, c.full_name as created_by, p.decided_at, d.full_name as decided_by
    from leave_plans p left join users c on c.id = p.created_by left join users d on d.id = p.decided_by
    where p.date_to >= $1 and p.date_from <= $2 order by p.date_from, p.id`, [from, to]);
  return { year, staff: await withGroups(staff), plans, types: await leaveEntitlements(),
    holidays: (await publicHolidays()).filter((h) => h.date >= from && h.date <= to), can_edit: can(user, 'leaveplan_edit'), can_approve: can(user, 'leaveplan_approve') };
});
async function planBody(body) {
  const types = await leaveEntitlements();
  const code = String(body.code || '').toUpperCase();
  if (!types.some((t) => t.code === code)) fail(400, 'Choose the type of leave');
  const from = dateOrNull(body.date_from, 'From') ?? fail(400, 'Choose the first day');
  const to = dateOrNull(body.date_to, 'To') || from;
  if (to < from) fail(400, 'The last day must be on or after the first day');
  if (Date.parse(to) - Date.parse(from) > 366 * 86400000) fail(400, 'A plan can be at most one year long');
  return { code, from, to, note: str(body.note, 300) };
}
route('POST', '/leave-plans', async ({ user, body }) => {
  needPerm(user, 'leaveplan_edit', 'You do not have permission to plan leave');
  await needPlans();
  const s = await leaveStaff(body.staff_id);
  const b = await planBody(body);
  // only approvers can add a plan that is already approved / rejected
  const status = PLAN_STATUS.includes(body.status) && can(user, 'leaveplan_approve') ? body.status : 'requested';
  return q1(`insert into leave_plans(staff_id, code, date_from, date_to, status, note, created_by, decided_by, decided_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [s.id, b.code, b.from, b.to, status, b.note, user.id, status === 'requested' ? null : user.id, status === 'requested' ? null : new Date()]);
});
route('PUT', '/leave-plans/:id', async ({ user, params, body }) => {
  if (!user) fail(401, 'Please sign in');
  await needPlans();
  const old = await q1(`select id, code, date_from::text as date_from, date_to::text as date_to, note, status from leave_plans where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Plan not found');
  const onlyStatus = body.status && Object.keys(body).length === 1;
  if (!onlyStatus) needPerm(user, 'leaveplan_edit', 'You do not have permission to change leave plans');
  const b = onlyStatus ? null : await planBody(body);
  let status = body.status === undefined ? old.status : PLAN_STATUS.includes(body.status) ? body.status : fail(400, 'Unknown status');
  const approver = can(user, 'leaveplan_approve');
  if (status !== old.status && !approver) {
    if (onlyStatus) fail(403, 'You do not have permission to approve or reject leave plans');
    status = old.status;
  }
  // someone who cannot approve changes the dates or leave of an approved / rejected plan: it goes back to Requested
  if (!approver && b && old.status !== 'requested' && (b.code !== old.code || b.from !== old.date_from || b.to !== old.date_to)) status = 'requested';
  const decided = status !== old.status;
  await q(`update leave_plans set code = $2, date_from = $3, date_to = $4, note = $5, status = $6,
      decided_by = case when $7 then $8 else decided_by end, decided_at = case when $7 then now() else decided_at end where id = $1`,
    [old.id, b ? b.code : old.code, b ? b.from : old.date_from, b ? b.to : old.date_to, b ? b.note : old.note, status, decided, status === 'requested' ? null : user.id]);
  return { ok: true };
});
route('DELETE', '/leave-plans/:id', async ({ user, params }) => {
  needPerm(user, 'leaveplan_edit', 'You do not have permission to delete leave plans');
  await needPlans();
  const old = await q1(`select status from leave_plans where id = $1`, [intOrNull(params.id)]);
  if (old && old.status === 'approved') needPerm(user, 'leaveplan_approve', 'Only someone who can approve leave plans can delete an approved plan');
  await q(`delete from leave_plans where id = $1`, [intOrNull(params.id)]);
  return { ok: true };
});
route('PUT', '/leave-entitlements', async ({ user, body }) => {
  needPerm(user, 'leave_edit', 'You do not have permission to change leave balances');
  const out = {};
  for (const t of LEAVE_BALANCE_DEFAULTS.filter((x) => !x.unpaid)) {
    const n = Number(body?.[t.code]);
    if (!Number.isInteger(n) || n < 0 || n > 366) fail(400, `Enter a whole number of days for ${t.name}`);
    out[t.code] = n;
  }
  await q(`insert into settings(key, value) values ('leave_entitlements', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(out)]);
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function handle(req, pool) {
  return als.run({ pool }, () => route_(req));
}
async function route_(req) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  try {
    const match = routes.find((r) => r.method === req.method && r.re.test(path));
    if (!match) return json({ error: 'Not found' }, 404);
    const m = path.match(match.re);
    const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    let body = {};
    if (req.method !== 'GET' && req.method !== 'DELETE') {
      const text = await req.text();
      if (text.length > 1_000_000) fail(413, 'Request too large');
      try { body = text ? JSON.parse(text) : {}; } catch { fail(400, 'Invalid JSON'); }
    }
    const user = await authUser(req);
    const result = await match.handler({ req, url, params, body, user });
    return json(result);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    if (e.code === '23503') return json({ error: 'This record is linked to other data and cannot be changed that way' }, 409);
    return json({ error: 'Server error. Please try again.' }, 500);
  }
}
