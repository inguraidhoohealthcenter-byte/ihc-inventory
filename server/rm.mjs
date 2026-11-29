// =====================================================================
// Roster Manager — weekly (Sunday–Saturday) staff roster system (PRD v1.1)
// Registered from app.mjs: registerRM({ route, q, q1, tx, need, fail, ... })
// Principle: the system suggests and validates; the administrator decides.
// =====================================================================

const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 86400000;
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (iso) => new Date(iso + 'T00:00:00Z').getUTCDay();
const sundayOf = (iso) => addDays(iso, -dow(iso));
const niceDate = (iso) => `${WD_SHORT[dow(iso)]} ${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]}`;
const hm = (t) => String(t || '').slice(0, 5);
// Shift window as epoch ms in Maldives time (UTC+5). A shift belongs to the date it starts.
function shiftWindow(date, st) {
  const start = Date.parse(`${date}T${hm(st.start_time)}:00+05:00`);
  let end = Date.parse(`${date}T${hm(st.end_time)}:00+05:00`);
  if (end <= start) end += DAY;
  return { start, end };
}
const shiftHours = (st) => { const w = shiftWindow('2026-01-04', st); return (w.end - w.start) / 3600000; };
const isNightShift = (st) => String(st.code).toUpperCase().startsWith('N') || +hm(st.start_time).slice(0, 2) < 6;
const localTs = (ms) => new Date(ms + 5 * 3600000).toISOString().slice(0, 16); // "YYYY-MM-DDTHH:MM" in MVT

export function registerRM(h) {
  const { route, q, q1, tx, need, fail, str, reqStr, intOrNull, dateOrNull, bool, todayMV } = h;

  const canEdit = (user) => !!user && (user.role === 'admin' || user.can_edit_roster === true);
  const needEditor = (user) => { need(user, 'viewer'); if (!canEdit(user)) fail(403, 'Only the roster administrator can change the roster'); };
  const audit = (t, user, action, entity, entityId, details = {}) =>
    (t ? t.q : q)(`insert into rm_audit(user_id, action, entity, entity_id, details) values ($1,$2,$3,$4,$5)`,
      [user?.id ?? null, action, entity, entityId == null ? null : String(entityId), JSON.stringify(details)]);

  async function settings() {
    const rows = await q(`select key, value from rm_settings`);
    const s = { min_rest_hours: 8, max_consecutive_days: 6, max_consecutive_nights: 2, max_weekly_hours: 48, no_day_shift_after_night: true, fairness_spread: 3 };
    for (const r of rows) s[r.key] = r.value;
    return s;
  }

  // ------------------------------------------------------------------ week context
  async function loadWeek(weekStart) {
    const start = sundayOf(weekStart);
    const end = addDays(start, 6);
    const from = addDays(start, -7);
    const [period, departments, staff, shifts, leaveTypes, requirements, assignments, leave, availability, holidays, oncall, requests, cfg] = await Promise.all([
      q1(`select id, week_start::text, week_end::text, status, notes, updated_at from rm_periods where week_start = $1`, [start]),
      q(`select id, name, active, sort_order from rm_departments order by sort_order, name`),
      q(`select id, staff_code, full_name, department_id, designation, status, sort_order, restrictions from rm_staff order by sort_order, full_name`),
      q(`select id, department_id, code, name, to_char(start_time,'HH24:MI') as start_time, to_char(end_time,'HH24:MI') as end_time, weekdays, color, active, sort_order from rm_shift_types order by department_id, sort_order, start_time`),
      q(`select id, code, name, active from rm_leave_types order by name`),
      q(`select id, department_id, shift_type_id, day_type, min_staff, max_staff from rm_requirements`),
      q(`select a.id, a.period_id, a.staff_id, a.duty_date::text as duty_date, a.kind, a.shift_type_id, a.leave_type_id, a.note, a.source, a.override_reason, a.updated_at
           from rm_assignments a where a.duty_date between $1 and $2`, [from, end]),
      q(`select id, staff_id, leave_type_id, start_date::text, end_date::text, status, notes from rm_leave where status = 'approved' and start_date <= $2 and end_date >= $1`, [from, end]),
      q(`select id, staff_id, start_date::text, end_date::text, shift_type_id, note from rm_availability where start_date <= $2 and end_date >= $1`, [start, end]),
      q(`select id, holiday_date::text, name, type, department_ids, oncall_required, rules from rm_holidays where holiday_date between $1 and $2 order by holiday_date`, [start, end]),
      q(`select o.id, o.holiday_id, to_char(o.starts_at at time zone 'Indian/Maldives','YYYY-MM-DD"T"HH24:MI') as starts_at,
                to_char(o.ends_at at time zone 'Indian/Maldives','YYYY-MM-DD"T"HH24:MI') as ends_at, o.driver_id, o.replacement_id, o.notes, o.source
           from rm_oncall o where o.starts_at < ($2::date + 1)::timestamp at time zone 'Indian/Maldives' and o.ends_at > $1::timestamp at time zone 'Indian/Maldives'`, [start, end]),
      q(`select id, ref, type, staff_id, other_staff_id, orig_date::text, orig_shift_id, req_date::text, req_shift_id, status from rm_requests
          where status = 'pending' and (orig_date between $1 and $2 or req_date between $1 and $2)`, [start, end]),
      settings(),
    ]);
    return {
      start, end, days: Array.from({ length: 7 }, (_, i) => addDays(start, i)),
      period, departments, staff, shifts, leaveTypes, requirements, assignments, leave, availability, holidays, oncall, requests, cfg,
    };
  }

  const holidayFor = (c, date, deptId) => c.holidays.find((x) => x.holiday_date === date && (!x.department_ids?.length || x.department_ids.includes(deptId)));
  const shiftApplies = (st, date) => st.active && (!st.weekdays?.length || st.weekdays.includes(dow(date)));
  function requirementFor(c, st, date) {
    const list = c.requirements.filter((r) => r.shift_type_id === st.id);
    if (holidayFor(c, date, st.department_id)) { const r = list.find((x) => x.day_type === 'holiday'); if (r) return r; }
    return list.find((x) => x.day_type === WD[dow(date)]) || list.find((x) => x.day_type === 'all') || null;
  }
  const onLeave = (c, staffId, date) => c.leave.find((l) => l.staff_id === staffId && l.start_date <= date && l.end_date >= date);
  const unavailable = (c, staffId, date, shiftId) => c.availability.find((a) => a.staff_id === staffId && a.start_date <= date && a.end_date >= date && (!a.shift_type_id || a.shift_type_id === shiftId));

  // ------------------------------------------------------------------ validation
  function validate(c) {
    const issues = [];
    const add = (severity, code, message, x = {}) => issues.push({ severity, code, message, ...x });
    const S = new Map(c.staff.map((s) => [s.id, s]));
    const ST = new Map(c.shifts.map((s) => [s.id, s]));
    const D = new Map(c.departments.map((d) => [d.id, d]));
    const cfg = c.cfg;
    const inWeek = (d) => d >= c.start && d <= c.end;
    const duties = c.assignments.filter((a) => a.kind === 'duty' && ST.has(a.shift_type_id));

    // Coverage. A department with nobody active gets one summary line instead of one per shift per day.
    const staffed = new Set(c.staff.filter((s) => s.status === 'active').map((s) => s.department_id));
    for (const dep of c.departments) {
      if (!dep.active || staffed.has(dep.id)) continue;
      if (c.shifts.some((st) => st.department_id === dep.id && c.days.some((d) => shiftApplies(st, d) && requirementFor(c, st, d)?.min_staff > 0)))
        add('critical', 'no_staff', `${dep.name}: no active staff, so none of its shifts can be covered this week (add staff in Roster setup, or set the department inactive)`, { department_id: dep.id });
    }
    for (const date of c.days) {
      for (const st of c.shifts) {
        const dep = D.get(st.department_id);
        if (!dep?.active || !staffed.has(dep.id) || !shiftApplies(st, date)) continue;
        const req = requirementFor(c, st, date);
        if (!req) continue;
        const n = duties.filter((a) => a.duty_date === date && a.shift_type_id === st.id).length;
        const where = `${dep.name} · ${niceDate(date)} · ${st.code}`;
        const x = { date, department_id: dep.id, shift_type_id: st.id };
        if (req.min_staff > 0 && n === 0) add('critical', 'uncovered', `${where}: nobody assigned (needs ${req.min_staff})`, x);
        else if (n < req.min_staff) add('critical', 'short', `${where}: ${n} of ${req.min_staff} assigned`, x);
        if (req.max_staff != null && n > req.max_staff) add('important', 'over', `${where}: ${n} assigned, maximum is ${req.max_staff}`, x);
      }
    }

    // Per person
    const byStaff = new Map();
    for (const a of duties) { if (!byStaff.has(a.staff_id)) byStaff.set(a.staff_id, []); byStaff.get(a.staff_id).push(a); }
    for (const [sid, list] of byStaff) {
      const s = S.get(sid);
      if (!s) continue;
      const nm = s.full_name;
      const items = list.map((a) => ({ a, st: ST.get(a.shift_type_id), ...shiftWindow(a.duty_date, ST.get(a.shift_type_id)) })).sort((x, y) => x.start - y.start);
      for (const it of items) {
        if (!inWeek(it.a.duty_date)) continue;
        const x = { date: it.a.duty_date, staff_id: sid, department_id: s.department_id, shift_type_id: it.st.id };
        if (s.status === 'inactive' || s.status === 'resigned') add('critical', 'inactive', `${nm} is ${s.status} but assigned ${it.st.code} on ${niceDate(it.a.duty_date)}`, x);
        const lv = onLeave(c, sid, it.a.duty_date);
        if (lv) add('critical', 'on_leave', `${nm} is on approved leave but assigned ${it.st.code} on ${niceDate(it.a.duty_date)}`, x);
        const un = unavailable(c, sid, it.a.duty_date, it.st.id);
        if (un) add('important', 'unavailable', `${nm} is marked unavailable on ${niceDate(it.a.duty_date)}${un.note ? ` (${un.note})` : ''}`, x);
      }
      for (let i = 1; i < items.length; i++) {
        const p = items[i - 1], n = items[i];
        if (!inWeek(n.a.duty_date) && !inWeek(p.a.duty_date)) continue;
        const x = { date: n.a.duty_date, staff_id: sid, department_id: s.department_id, shift_type_id: n.st.id };
        if (n.start < p.end) { add('critical', 'overlap', `${nm}: ${p.st.code} (${niceDate(p.a.duty_date)}) overlaps ${n.st.code} (${niceDate(n.a.duty_date)})`, x); continue; }
        const gap = (n.start - p.end) / 3600000;
        if (gap < +cfg.min_rest_hours) add('important', 'rest', `${nm}: only ${gap} h rest between ${p.st.code} (${niceDate(p.a.duty_date)}) and ${n.st.code} (${niceDate(n.a.duty_date)}); minimum is ${cfg.min_rest_hours} h`, x);
        if (cfg.no_day_shift_after_night === true && isNightShift(p.st) && !isNightShift(n.st) && n.a.duty_date === addDays(p.a.duty_date, 1))
          add('important', 'after_night', `${nm}: ${n.st.code} on ${niceDate(n.a.duty_date)} straight after a Night shift`, x);
      }
      // consecutive days / nights, weekly hours
      const workDates = new Set(items.map((i) => i.a.duty_date));
      const nightDates = new Set(items.filter((i) => isNightShift(i.st)).map((i) => i.a.duty_date));
      let flaggedDays = false, flaggedNights = false;
      for (const date of c.days) {
        let run = 0; for (let d = date; workDates.has(d); d = addDays(d, -1)) run++;
        if (!flaggedDays && run > +cfg.max_consecutive_days) { flaggedDays = true; add('important', 'consecutive_days', `${nm}: ${run} working days in a row up to ${niceDate(date)} (maximum ${cfg.max_consecutive_days})`, { date, staff_id: sid, department_id: s.department_id }); }
        let nr = 0; for (let d = date; nightDates.has(d); d = addDays(d, -1)) nr++;
        if (!flaggedNights && nr > +cfg.max_consecutive_nights) { flaggedNights = true; add('important', 'consecutive_nights', `${nm}: ${nr} nights in a row up to ${niceDate(date)} (maximum ${cfg.max_consecutive_nights})`, { date, staff_id: sid, department_id: s.department_id }); }
      }
      const hours = items.filter((i) => inWeek(i.a.duty_date)).reduce((t, i) => t + (i.end - i.start) / 3600000, 0);
      if (hours > +cfg.max_weekly_hours) add('important', 'max_hours', `${nm}: ${hours} h this week (maximum ${cfg.max_weekly_hours} h)`, { staff_id: sid, department_id: s.department_id });
    }

    // Fair distribution of nights per department
    for (const dep of c.departments.filter((d) => d.active)) {
      const people = c.staff.filter((s) => s.department_id === dep.id && s.status === 'active');
      const hasNights = c.shifts.some((st) => st.department_id === dep.id && st.active && isNightShift(st));
      if (people.length < 2 || !hasNights) continue;
      const nights = people.map((p) => duties.filter((a) => a.staff_id === p.id && inWeek(a.duty_date) && isNightShift(ST.get(a.shift_type_id))).length);
      const working = people.filter((p) => duties.some((a) => a.staff_id === p.id && inWeek(a.duty_date)));
      if (working.length < 2) continue;
      const spread = Math.max(...nights) - Math.min(...nights);
      if (spread >= +cfg.fairness_spread) add('important', 'unfair', `${dep.name}: night shifts are unevenly shared (${Math.min(...nights)} to ${Math.max(...nights)} per person)`, { department_id: dep.id });
    }

    // Holiday driver on-call
    for (const hd of c.holidays.filter((x) => x.oncall_required)) {
      const ms = Date.parse(`${hd.holiday_date}T00:00:00+05:00`);
      const covered = c.oncall.some((o) => Date.parse(o.starts_at + ':00+05:00') < ms + DAY && Date.parse(o.ends_at + ':00+05:00') > ms);
      if (!covered) add('important', 'holiday_driver', `${hd.name} (${niceDate(hd.holiday_date)}): no driver on-call assigned`, { date: hd.holiday_date });
    }

    // Information
    for (const r of c.requests) add('info', 'pending_request', `Pending ${r.type} request ${r.ref} for ${S.get(r.staff_id)?.full_name || 'staff'} (${niceDate(r.orig_date)})`, { date: r.orig_date, staff_id: r.staff_id });
    if (c.period && ['published', 'locked'].includes(c.period.status)) {
      const pub = new Date(c.period.updated_at).getTime();
      for (const a of c.assignments.filter((x) => inWeek(x.duty_date) && new Date(x.updated_at).getTime() > pub + 1000))
        add('info', 'changed', `${S.get(a.staff_id)?.full_name}: changed on ${niceDate(a.duty_date)} after the roster was ${c.period.status}`, { date: a.duty_date, staff_id: a.staff_id });
    }
    const rank = { critical: 0, important: 1, info: 2 };
    return issues.sort((a, b) => rank[a.severity] - rank[b.severity] || String(a.date || '').localeCompare(String(b.date || '')));
  }
  const issueKey = (i) => `${i.code}|${i.date || ''}|${i.staff_id || ''}|${i.shift_type_id || ''}|${i.department_id || ''}`;

  // ------------------------------------------------------------------ week view
  async function weekPayload(start, user) {
    const c = await loadWeek(start);
    const ST = new Map(c.shifts.map((s) => [s.id, s]));
    const weekAssign = c.assignments.filter((a) => a.duty_date >= c.start);
    const hours = {};
    for (const a of weekAssign) if (a.kind === 'duty' && ST.has(a.shift_type_id)) hours[a.staff_id] = (hours[a.staff_id] || 0) + shiftHours(ST.get(a.shift_type_id));
    const lastRun = c.period ? await q1(`select summary, created_at from rm_gen_runs where period_id = $1 order by id desc limit 1`, [c.period.id]) : null;
    const used = new Set(weekAssign.map((a) => a.staff_id));
    return {
      week_start: c.start, week_end: c.end, days: c.days, period: c.period,
      departments: c.departments, staff: c.staff.filter((s) => ['active', 'on_leave'].includes(s.status) || used.has(s.id)),
      shifts: c.shifts, leave_types: c.leaveTypes, requirements: c.requirements,
      assignments: weekAssign, prev_assignments: c.assignments.filter((a) => a.duty_date < c.start),
      leave: c.leave, availability: c.availability, holidays: c.holidays, oncall: c.oncall, requests: c.requests,
      issues: validate(c), hours, settings: c.cfg, last_run: lastRun, can_edit: canEdit(user),
    };
  }

  route('GET', '/rm/week', async ({ user, url }) => {
    need(user, 'viewer');
    return weekPayload(dateOrNull(url.searchParams.get('start')) || todayMV(), user);
  });

  route('POST', '/rm/period', async ({ user, body }) => {
    needEditor(user);
    const start = sundayOf(dateOrNull(body.week_start) || todayMV());
    const r = await q1(`insert into rm_periods(week_start, created_by) values ($1,$2) on conflict (week_start) do nothing returning id`, [start, user.id]);
    if (r) await audit(null, user, 'create_week', 'period', r.id, { week_start: start });
    return { ok: true, week_start: start };
  });

  const TRANSITIONS = {
    draft: ['review', 'published'], review: ['draft', 'published'],
    published: ['review', 'locked'], locked: ['published', 'archived'], archived: ['locked'],
  };
  route('PUT', '/rm/period/status', async ({ user, body }) => {
    needEditor(user);
    const start = sundayOf(dateOrNull(body.week_start) ?? fail(400, 'Week is required'));
    const p = await q1(`select id, status from rm_periods where week_start = $1`, [start]);
    if (!p) fail(404, 'This week has no roster yet');
    const to = String(body.status || '');
    if (!(TRANSITIONS[p.status] || []).includes(to)) fail(400, `A ${p.status} roster cannot be changed to ${to}`);
    let critical = [];
    if (to === 'published') {
      critical = validate(await loadWeek(start)).filter((i) => i.severity === 'critical');
      if (critical.length && !(bool(body.acknowledge) && str(body.reason, 500)))
        return { needs_ack: true, critical };
    }
    await q(`update rm_periods set status = $2, updated_at = now() where id = $1`, [p.id, to]);
    await audit(null, user, `status_${to}`, 'period', p.id, { from: p.status, to, reason: str(body.reason, 500), unresolved_critical: critical.map((i) => i.message) });
    return { ok: true };
  });

  async function editablePeriod(start, confirmPublished) {
    const p = await q1(`select id, status from rm_periods where week_start = $1`, [start]);
    if (!p) fail(400, 'Create the roster for this week first');
    if (p.status === 'locked') fail(423, 'This roster is locked. Unlock it before editing.');
    if (p.status === 'archived') fail(423, 'This roster is archived and cannot be edited.');
    if (p.status === 'published' && !confirmPublished) fail(409, 'This roster is published. Confirm that you want to edit a published roster.');
    return p;
  }
  const rowFor = (periodId, staffId, date, item, ST, user, source, note, reason) => {
    const st = item.kind === 'duty' ? ST.get(item.shift_type_id) : null;
    if (item.kind === 'duty' && !st) fail(400, 'Unknown shift');
    const w = st ? shiftWindow(date, st) : null;
    return [periodId, staffId, date, item.kind, st?.id ?? null, item.kind === 'leave' ? item.leave_type_id ?? null : null,
      w ? new Date(w.start).toISOString() : null, w ? new Date(w.end).toISOString() : null, note, source, reason, user.id];
  };
  const INSERT_ASSIGN = `insert into rm_assignments(period_id, staff_id, duty_date, kind, shift_type_id, leave_type_id, starts_at, ends_at, note, source, override_reason, updated_by)
                         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing`;

  // Set everything one person has on one day.
  route('PUT', '/rm/assign', async ({ user, body }) => {
    needEditor(user);
    const date = dateOrNull(body.date) ?? fail(400, 'Date is required');
    const start = sundayOf(date);
    const p = await editablePeriod(start, bool(body.confirm_published));
    const staffId = intOrNull(body.staff_id) ?? fail(400, 'Staff is required');
    const c = await loadWeek(start);
    const s = c.staff.find((x) => x.id === staffId) ?? fail(404, 'Staff not found');
    const ST = new Map(c.shifts.map((x) => [x.id, x]));
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 4).map((i) => ({
      kind: ['duty', 'off', 'leave'].includes(i?.kind) ? i.kind : fail(400, 'Unknown entry'),
      shift_type_id: intOrNull(i.shift_type_id), leave_type_id: intOrNull(i.leave_type_id),
    }));
    if (items.filter((i) => i.kind !== 'duty').length > 1 || (items.some((i) => i.kind !== 'duty') && items.some((i) => i.kind === 'duty')))
      fail(400, 'A day can have shifts, or OFF, or leave — not a mix');
    for (const i of items) if (i.kind === 'duty' && ST.get(i.shift_type_id)?.department_id !== s.department_id && !bool(body.allow_other_department))
      fail(400, `${ST.get(i.shift_type_id)?.code || 'That shift'} belongs to another department`);
    const note = str(body.note, 300);
    const reason = str(body.override_reason, 500);
    // what changes, and does it create new problems?
    const before = c.assignments.filter((a) => a.staff_id === staffId && a.duty_date === date);
    const issuesBefore = new Set(validate(c).map(issueKey));
    const c2 = { ...c, assignments: c.assignments.filter((a) => !(a.staff_id === staffId && a.duty_date === date))
      .concat(items.map((i, n) => ({ id: -1 - n, staff_id: staffId, duty_date: date, kind: i.kind, shift_type_id: i.shift_type_id, leave_type_id: i.leave_type_id, updated_at: new Date() }))) };
    const created = validate(c2).filter((i) => i.severity !== 'info' && !issuesBefore.has(issueKey(i)));
    if (created.length && !reason) return { needs_reason: true, issues: created };
    await tx(async (t) => {
      await t.q(`delete from rm_assignments where staff_id = $1 and duty_date = $2`, [staffId, date]);
      for (const i of items) await t.q(INSERT_ASSIGN, rowFor(p.id, staffId, date, i, ST, user, 'manual', note, created.length ? reason : null));
      await audit(t, user, p.status === 'published' ? 'edit_published' : 'assign', 'assignment', `${staffId}:${date}`, {
        staff: s.full_name, date,
        before: before.map((a) => a.kind === 'duty' ? ST.get(a.shift_type_id)?.code : a.kind),
        after: items.map((i) => i.kind === 'duty' ? ST.get(i.shift_type_id)?.code : i.kind),
        override_reason: created.length ? reason : null, warnings: created.map((i) => i.message),
      });
    });
    return { ok: true };
  });

  // Copy assignments from another week into empty days of this week.
  route('POST', '/rm/copy', async ({ user, body }) => {
    needEditor(user);
    const start = sundayOf(dateOrNull(body.week_start) ?? fail(400, 'Week is required'));
    const from = sundayOf(dateOrNull(body.from_start) || addDays(start, -7));
    if (from === start) fail(400, 'Choose a different week to copy from');
    const p = await editablePeriod(start, bool(body.confirm_published));
    const days = Array.isArray(body.days) && body.days.length ? body.days.map(Number).filter((d) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6];
    const staffIds = Array.isArray(body.staff_ids) && body.staff_ids.length ? body.staff_ids.map(Number) : null;
    const deptIds = Array.isArray(body.department_ids) && body.department_ids.length ? body.department_ids.map(Number) : null;
    const c = await loadWeek(start);
    const ST = new Map(c.shifts.map((x) => [x.id, x]));
    const src = await q(`select staff_id, duty_date::text as duty_date, kind, shift_type_id, leave_type_id, note from rm_assignments where duty_date between $1 and $2 and kind <> 'leave'`, [from, addDays(from, 6)]);
    const busy = new Set(c.assignments.filter((a) => a.duty_date >= start).map((a) => `${a.staff_id}|${a.duty_date}`));
    const S = new Map(c.staff.map((s) => [s.id, s]));
    let n = 0;
    await tx(async (t) => {
      for (const a of src) {
        const i = dow(a.duty_date);
        const s = S.get(a.staff_id);
        const date = addDays(start, i);
        if (!days.includes(i) || !s || s.status !== 'active' || busy.has(`${a.staff_id}|${date}`)) continue;
        if ((staffIds && !staffIds.includes(a.staff_id)) || (deptIds && !deptIds.includes(s.department_id))) continue;
        if (a.kind === 'duty' && (!ST.get(a.shift_type_id)?.active)) continue;
        const r = await t.q(INSERT_ASSIGN + ' returning 1', rowFor(p.id, a.staff_id, date, a, ST, user, 'copied', a.note, null));
        n += r.length;
      }
      await audit(t, user, 'copy', 'period', p.id, { from, days, staff_ids: staffIds, department_ids: deptIds, copied: n });
    });
    return { ok: true, copied: n };
  });

  route('POST', '/rm/clear', async ({ user, body }) => {
    needEditor(user);
    const start = sundayOf(dateOrNull(body.week_start) ?? fail(400, 'Week is required'));
    const p = await editablePeriod(start, bool(body.confirm_published));
    const deptIds = Array.isArray(body.department_ids) && body.department_ids.length ? body.department_ids.map(Number) : null;
    const onlyGenerated = bool(body.only_generated);
    const r = await q(`delete from rm_assignments a using rm_staff s where a.staff_id = s.id and a.period_id = $1
                         and ($2::int[] is null or s.department_id = any($2)) and (not $3 or a.source = 'generated') returning a.id`, [p.id, deptIds, onlyGenerated]);
    await audit(null, user, 'clear', 'period', p.id, { department_ids: deptIds, only_generated: onlyGenerated, removed: r.length });
    return { ok: true, removed: r.length };
  });

  // ------------------------------------------------------------------ automatic generation
  route('POST', '/rm/generate', async ({ user, body }) => {
    needEditor(user);
    const start = sundayOf(dateOrNull(body.week_start) ?? fail(400, 'Week is required'));
    const p = await editablePeriod(start, bool(body.confirm_published));
    let c = await loadWeek(start);
    const deptIds = (Array.isArray(body.department_ids) && body.department_ids.length ? body.department_ids.map(Number) : c.departments.filter((d) => d.active).map((d) => d.id));
    if (bool(body.replace_generated)) {
      await q(`delete from rm_assignments a using rm_staff s where a.staff_id = s.id and a.period_id = $1 and a.source = 'generated' and s.department_id = any($2)`, [p.id, deptIds]);
      c = await loadWeek(start);
    }
    const cfg = c.cfg;
    const ST = new Map(c.shifts.map((x) => [x.id, x]));
    // recent history (4 weeks before) for fairness
    const hist = await q(`select a.staff_id, st.code, count(*)::int as n from rm_assignments a join rm_shift_types st on st.id = a.shift_type_id
                           where a.kind = 'duty' and a.duty_date between $1 and $2 group by 1, 2`, [addDays(start, -28), addDays(start, -1)]);
    const recent = new Map(hist.map((h) => [`${h.staff_id}|${h.code}`, h.n]));
    const dutiesOf = new Map(); // staff -> [{date, st, start, end}]
    const dayTaken = new Set(); // staff|date
    for (const a of c.assignments) {
      dayTaken.add(`${a.staff_id}|${a.duty_date}`);
      if (a.kind === 'duty' && ST.has(a.shift_type_id)) {
        if (!dutiesOf.has(a.staff_id)) dutiesOf.set(a.staff_id, []);
        dutiesOf.get(a.staff_id).push({ date: a.duty_date, st: ST.get(a.shift_type_id), ...shiftWindow(a.duty_date, ST.get(a.shift_type_id)) });
      }
    }
    const newRows = [];
    const unfilled = [];
    const weekOrder = Math.floor(Date.parse(start) / (7 * DAY));
    for (const depId of deptIds) {
      const dep = c.departments.find((d) => d.id === depId);
      if (!dep?.active) continue;
      const people = c.staff.filter((s) => s.department_id === depId && s.status === 'active');
      const depShifts = c.shifts.filter((s) => s.department_id === depId && s.active);
      const order = (st) => (isNightShift(st) ? 0 : 10) + (24 - +hm(st.start_time).slice(0, 2)) / 100; // nights first, then later starts
      for (const date of c.days) {
        // approved leave → leave entry
        for (const s of people) {
          const lv = onLeave(c, s.id, date);
          if (lv && !dayTaken.has(`${s.id}|${date}`)) { newRows.push({ staff_id: s.id, date, kind: 'leave', leave_type_id: lv.leave_type_id }); dayTaken.add(`${s.id}|${date}`); }
        }
        const todays = depShifts.filter((st) => shiftApplies(st, date)).sort((a, b) => order(a) - order(b));
        for (const st of todays) {
          const req = requirementFor(c, st, date);
          if (!req || req.min_staff <= 0) continue;
          const have = c.assignments.filter((a) => a.kind === 'duty' && a.duty_date === date && a.shift_type_id === st.id).length
            + newRows.filter((r) => r.kind === 'duty' && r.date === date && r.shift_type_id === st.id).length;
          const w = shiftWindow(date, st);
          const hrs = (w.end - w.start) / 3600000;
          for (let k = have; k < req.min_staff; k++) {
            const why = {};
            const no = (r) => { why[r] = (why[r] || 0) + 1; return false; };
            const cands = people.filter((s) => {
              if (dayTaken.has(`${s.id}|${date}`)) return no('already has that day');
              if (onLeave(c, s.id, date)) return no('on leave');
              if (unavailable(c, s.id, date, st.id)) return no('unavailable');
              const mine = (dutiesOf.get(s.id) || []).sort((x, y) => x.start - y.start);
              const before = mine.filter((d) => d.start < w.start).pop();
              const after = mine.find((d) => d.start >= w.start);
              if (before && (w.start - before.end) / 3600000 < +cfg.min_rest_hours) return no('rest time');
              if (after && (after.start - w.end) / 3600000 < +cfg.min_rest_hours) return no('rest time');
              if (cfg.no_day_shift_after_night === true && !isNightShift(st) && mine.some((d) => isNightShift(d.st) && d.date === addDays(date, -1))) return no('after a night');
              if (cfg.no_day_shift_after_night === true && isNightShift(st) && mine.some((d) => !isNightShift(d.st) && d.date === addDays(date, 1))) return no('after a night');
              const dates = new Set(mine.map((d) => d.date));
              let run = 1; for (let d = addDays(date, -1); dates.has(d); d = addDays(d, -1)) run++;
              if (run > +cfg.max_consecutive_days) return no('too many days in a row');
              if (isNightShift(st)) {
                const nd = new Set(mine.filter((d) => isNightShift(d.st)).map((d) => d.date));
                let nr = 1; for (let d = addDays(date, -1); nd.has(d); d = addDays(d, -1)) nr++;
                if (nr > +cfg.max_consecutive_nights) return no('too many nights in a row');
              }
              const weekHrs = mine.filter((d) => d.date >= start).reduce((t, d) => t + (d.end - d.start) / 3600000, 0);
              if (weekHrs + hrs > +cfg.max_weekly_hours) return no('weekly hours limit');
              return true;
            });
            if (!cands.length) { unfilled.push({ date, department: dep.name, shift: st.code, needed: req.min_staff, assigned: k, reasons: why }); break; }
            const score = (s) => {
              const mine = dutiesOf.get(s.id) || [];
              const wk = mine.filter((d) => d.date >= start);
              const hrsWk = wk.reduce((t, d) => t + (d.end - d.start) / 3600000, 0);
              const sameWk = wk.filter((d) => d.st.code === st.code).length;
              const nightsWk = wk.filter((d) => isNightShift(d.st)).length;
              const contNight = isNightShift(st) && mine.some((d) => isNightShift(d.st) && d.date === addDays(date, -1)) ? -6 : 0;
              return hrsWk / 8 * 3 + sameWk * 2 + (recent.get(`${s.id}|${st.code}`) || 0) * 0.5 + (isNightShift(st) ? nightsWk * 2 : 0) + contNight
                + ((s.id + weekOrder) % people.length) * 0.01;
            };
            const best = cands.sort((a, b) => score(a) - score(b))[0];
            newRows.push({ staff_id: best.id, date, kind: 'duty', shift_type_id: st.id });
            dayTaken.add(`${best.id}|${date}`);
            if (!dutiesOf.has(best.id)) dutiesOf.set(best.id, []);
            dutiesOf.get(best.id).push({ date, st, ...w });
          }
        }
        // everyone else in the department: day off
        for (const s of people) if (!dayTaken.has(`${s.id}|${date}`)) { newRows.push({ staff_id: s.id, date, kind: 'off' }); dayTaken.add(`${s.id}|${date}`); }
      }
    }
    // Holiday driver on-call (fair rotation by count in the last year)
    const oncallNew = [];
    const drivers = c.staff.filter((s) => s.status === 'active' && /driver/i.test(c.departments.find((d) => d.id === s.department_id)?.name || ''));
    if (drivers.length) {
      const counts = new Map((await q(`select driver_id, count(*)::int as n from rm_oncall where starts_at > now() - interval '365 days' group by 1`)).map((r) => [r.driver_id, r.n]));
      for (const hd of c.holidays.filter((x) => x.oncall_required)) {
        const ms = Date.parse(`${hd.holiday_date}T00:00:00+05:00`);
        if (c.oncall.some((o) => Date.parse(o.starts_at + ':00+05:00') < ms + DAY && Date.parse(o.ends_at + ':00+05:00') > ms)) continue;
        const pick = drivers.filter((d) => !onLeave(c, d.id, hd.holiday_date)).sort((a, b) => (counts.get(a.id) || 0) - (counts.get(b.id) || 0))[0];
        if (!pick) { unfilled.push({ date: hd.holiday_date, department: 'Drivers', shift: 'Holiday on-call', needed: 1, assigned: 0, reasons: { 'all drivers on leave': 1 } }); continue; }
        oncallNew.push({ holiday_id: hd.id, ms, driver_id: pick.id });
        counts.set(pick.id, (counts.get(pick.id) || 0) + 1);
      }
    }
    let saved = 0;
    await tx(async (t) => {
      for (const r of newRows) saved += (await t.q(INSERT_ASSIGN + ' returning 1', rowFor(p.id, r.staff_id, r.date, r, ST, user, 'generated', null, null))).length;
      for (const o of oncallNew) await t.q(`insert into rm_oncall(holiday_id, starts_at, ends_at, driver_id, notes, source) values ($1,$2,$3,$4,'Suggested by the generator','generated')`,
        [o.holiday_id, new Date(o.ms).toISOString(), new Date(o.ms + DAY).toISOString(), o.driver_id]);
    });
    // summary: hours and shift counts per person after generation
    const after = await loadWeek(start);
    const ST2 = new Map(after.shifts.map((x) => [x.id, x]));
    const perStaff = {};
    for (const a of after.assignments.filter((x) => x.duty_date >= start && x.kind === 'duty')) {
      const s = after.staff.find((x) => x.id === a.staff_id);
      if (!s || !deptIds.includes(s.department_id)) continue;
      const st = ST2.get(a.shift_type_id);
      const e = perStaff[a.staff_id] ||= { name: s.full_name, hours: 0, shifts: {} };
      e.hours += shiftHours(st); e.shifts[st.code] = (e.shifts[st.code] || 0) + 1;
    }
    const issues = validate(after);
    const summary = {
      assigned: newRows.filter((r) => r.kind === 'duty').length, offs: newRows.filter((r) => r.kind === 'off').length,
      leave: newRows.filter((r) => r.kind === 'leave').length, oncall: oncallNew.length, saved, unfilled, per_staff: perStaff,
      critical: issues.filter((i) => i.severity === 'critical').length, important: issues.filter((i) => i.severity === 'important').length,
    };
    const run = await q1(`insert into rm_gen_runs(period_id, department_ids, summary, created_by) values ($1,$2,$3,$4) returning id`, [p.id, deptIds, JSON.stringify(summary), user.id]);
    await audit(null, user, 'generate', 'period', p.id, { run: run.id, department_ids: deptIds, assigned: summary.assigned, unfilled: unfilled.length });
    return { ok: true, summary };
  });

  // ------------------------------------------------------------------ shift-change requests
  route('GET', '/rm/requests', async ({ user, url }) => {
    need(user, 'viewer');
    const status = url.searchParams.get('status');
    return {
      requests: await q(`select r.id, r.ref, r.received_date::text, r.type, r.staff_id, r.other_staff_id, r.orig_date::text, r.orig_shift_id, r.req_date::text, r.req_shift_id,
                         r.reason, r.admin_notes, r.status, to_char(r.decided_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as decided_at, u.full_name as decided_by
                    from rm_requests r left join users u on u.id = r.decided_by
                   where ($1::text is null or r.status = $1) order by r.id desc limit 500`, [status || null]),
    };
  });
  const requestFields = (body) => {
    const type = ['exchange', 'change', 'replacement'].includes(body.type) ? body.type : fail(400, 'Choose the request type');
    const f = {
      received_date: dateOrNull(body.received_date) || todayMV(), type,
      staff_id: intOrNull(body.staff_id) ?? fail(400, 'Choose the employee'), other_staff_id: intOrNull(body.other_staff_id),
      orig_date: dateOrNull(body.orig_date) ?? fail(400, 'Original duty date is required'), orig_shift_id: intOrNull(body.orig_shift_id),
      req_date: dateOrNull(body.req_date), req_shift_id: intOrNull(body.req_shift_id), reason: str(body.reason, 500), admin_notes: str(body.admin_notes, 1000),
    };
    if (type !== 'change' && !f.other_staff_id) fail(400, 'Choose the other employee');
    if (type === 'change' && !f.req_shift_id && !f.req_date) fail(400, 'Choose the requested date or shift');
    if (f.other_staff_id === f.staff_id) fail(400, 'Choose two different employees');
    return f;
  };
  route('POST', '/rm/requests', async ({ user, body }) => {
    needEditor(user);
    const f = requestFields(body);
    const yr = f.received_date.slice(0, 4);
    const r = await tx(async (t) => {
      await t.q(`lock table rm_requests in share row exclusive mode`);
      const n = (await t.q1(`select count(*)::int + 1 as n from rm_requests where ref like $1`, [`REQ-${yr}-%`])).n;
      const ref = `REQ-${yr}-${String(n).padStart(4, '0')}`;
      const row = await t.q1(`insert into rm_requests(ref, received_date, type, staff_id, other_staff_id, orig_date, orig_shift_id, req_date, req_shift_id, reason, admin_notes)
                              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id, ref`,
        [ref, f.received_date, f.type, f.staff_id, f.other_staff_id, f.orig_date, f.orig_shift_id, f.req_date, f.req_shift_id, f.reason, f.admin_notes]);
      await audit(t, user, 'request_recorded', 'request', row.id, { ref, ...f });
      return row;
    });
    return { ok: true, ...r };
  });
  route('PUT', '/rm/requests/:id', async ({ user, params, body }) => {
    needEditor(user);
    const r = await q1(`select status from rm_requests where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Request not found');
    if (r.status !== 'pending') fail(400, 'Only pending requests can be edited');
    const f = requestFields(body);
    await q(`update rm_requests set received_date=$2, type=$3, staff_id=$4, other_staff_id=$5, orig_date=$6, orig_shift_id=$7, req_date=$8, req_shift_id=$9, reason=$10, admin_notes=$11 where id=$1`,
      [intOrNull(params.id), f.received_date, f.type, f.staff_id, f.other_staff_id, f.orig_date, f.orig_shift_id, f.req_date, f.req_shift_id, f.reason, f.admin_notes]);
    await audit(null, user, 'request_edited', 'request', params.id, f);
    return { ok: true };
  });
  // What an approved request would change in the roster.
  async function requestChanges(r) {
    const duty = async (staffId, date, shiftId) => q1(`select id, shift_type_id from rm_assignments where staff_id=$1 and duty_date=$2 and kind='duty' and ($3::int is null or shift_type_id=$3) order by id limit 1`, [staffId, date, shiftId]);
    const ch = [];
    if (r.type === 'change') {
      const a = await duty(r.staff_id, r.orig_date, r.orig_shift_id) ?? fail(400, 'The employee has no such duty on the original date');
      ch.push({ op: 'remove', staff_id: r.staff_id, date: r.orig_date, shift_type_id: a.shift_type_id });
      ch.push({ op: 'add', staff_id: r.staff_id, date: r.req_date || r.orig_date, shift_type_id: r.req_shift_id || a.shift_type_id });
    } else if (r.type === 'replacement') {
      const a = await duty(r.staff_id, r.orig_date, r.orig_shift_id) ?? fail(400, 'The employee has no such duty on the original date');
      ch.push({ op: 'remove', staff_id: r.staff_id, date: r.orig_date, shift_type_id: a.shift_type_id });
      ch.push({ op: 'add', staff_id: r.other_staff_id, date: r.orig_date, shift_type_id: a.shift_type_id });
    } else {
      const a = await duty(r.staff_id, r.orig_date, r.orig_shift_id) ?? fail(400, 'The employee has no such duty on the original date');
      const bDate = r.req_date || r.orig_date;
      const b = await duty(r.other_staff_id, bDate, r.req_shift_id) ?? fail(400, 'The other employee has no such duty to exchange');
      ch.push({ op: 'remove', staff_id: r.staff_id, date: r.orig_date, shift_type_id: a.shift_type_id });
      ch.push({ op: 'remove', staff_id: r.other_staff_id, date: bDate, shift_type_id: b.shift_type_id });
      ch.push({ op: 'add', staff_id: r.other_staff_id, date: r.orig_date, shift_type_id: a.shift_type_id });
      ch.push({ op: 'add', staff_id: r.staff_id, date: bDate, shift_type_id: b.shift_type_id });
    }
    return ch;
  }
  route('GET', '/rm/requests/:id/preview', async ({ user, params }) => {
    need(user, 'viewer');
    const r = await q1(`select *, orig_date::text as orig_date, req_date::text as req_date from rm_requests where id = $1`, [intOrNull(params.id)]) ?? fail(404, 'Request not found');
    const changes = await requestChanges(r);
    return { changes, past: changes.some((x) => x.date < todayMV()) };
  });
  route('POST', '/rm/requests/:id/decide', async ({ user, params, body }) => {
    needEditor(user);
    const id = intOrNull(params.id);
    const r = await q1(`select *, orig_date::text as orig_date, req_date::text as req_date from rm_requests where id = $1`, [id]) ?? fail(404, 'Request not found');
    if (r.status !== 'pending') fail(400, `This request is already ${r.status}`);
    const action = String(body.action || '');
    const notes = str(body.notes, 1000);
    if (action === 'reject' || action === 'cancel') {
      await q(`update rm_requests set status=$2, admin_notes=coalesce($3, admin_notes), decided_at=now(), decided_by=$4 where id=$1`, [id, action === 'reject' ? 'rejected' : 'cancelled', notes, user.id]);
      await audit(null, user, action === 'reject' ? 'request_rejected' : 'request_cancelled', 'request', id, { ref: r.ref, notes });
      return { ok: true };
    }
    if (action !== 'approve') fail(400, 'Unknown action');
    if (!bool(body.confirm)) fail(400, 'Confirm the roster change to approve');
    const changes = await requestChanges(r);
    const reason = str(body.override_reason, 500);
    // periods: must exist and be editable
    const weeks = [...new Set(changes.map((x) => sundayOf(x.date)))];
    const periods = {};
    for (const w of weeks) periods[w] = await editablePeriod(w, true);
    // new warnings?
    const ctxs = {};
    const created = [];
    for (const w of weeks) {
      const c = await loadWeek(w);
      const before = new Set(validate(c).map(issueKey));
      let as = c.assignments.slice();
      for (const x of changes) {
        if (x.op === 'remove') as = as.filter((a) => !(a.staff_id === x.staff_id && a.duty_date === x.date && a.shift_type_id === x.shift_type_id && a.kind === 'duty'));
        else as = as.filter((a) => !(a.staff_id === x.staff_id && a.duty_date === x.date && a.kind !== 'duty')).concat([{ id: -1, staff_id: x.staff_id, duty_date: x.date, kind: 'duty', shift_type_id: x.shift_type_id, updated_at: new Date() }]);
      }
      created.push(...validate({ ...c, assignments: as }).filter((i) => i.severity !== 'info' && !before.has(issueKey(i))));
      ctxs[w] = c;
    }
    if (created.length && !reason) return { needs_reason: true, issues: created };
    const original = [];
    await tx(async (t) => {
      for (const x of changes) {
        const c = ctxs[sundayOf(x.date)];
        const ST = new Map(c.shifts.map((s) => [s.id, s]));
        if (x.op === 'remove') {
          const rows = await t.q(`delete from rm_assignments where staff_id=$1 and duty_date=$2 and shift_type_id=$3 and kind='duty' returning id, note, source`, [x.staff_id, x.date, x.shift_type_id]);
          original.push({ ...x, code: ST.get(x.shift_type_id)?.code, removed: rows });
        } else {
          await t.q(`delete from rm_assignments where staff_id=$1 and duty_date=$2 and kind<>'duty'`, [x.staff_id, x.date]);
          await t.q(INSERT_ASSIGN, rowFor(periods[sundayOf(x.date)].id, x.staff_id, x.date, { kind: 'duty', shift_type_id: x.shift_type_id }, ST, user, 'request', `Request ${r.ref}`, created.length ? reason : null));
          original.push({ ...x, code: ST.get(x.shift_type_id)?.code });
        }
      }
      await t.q(`update rm_requests set status='approved', admin_notes=coalesce($2, admin_notes), decided_at=now(), decided_by=$3 where id=$1`, [id, notes, user.id]);
      await audit(t, user, 'request_approved', 'request', id, { ref: r.ref, changes: original, retrospective: changes.some((x) => x.date < todayMV()), override_reason: created.length ? reason : null, warnings: created.map((i) => i.message) });
    });
    return { ok: true, changes: original };
  });

  // ------------------------------------------------------------------ simple records (setup, leave, holidays, on-call…)
  const T = {
    departments: { table: 'rm_departments', cols: { name: 'str!', active: 'bool', sort_order: 'int' }, order: 'sort_order, name' },
    staff: { table: 'rm_staff', cols: { staff_code: 'str!', full_name: 'str!', department_id: 'int!', designation: 'str', contact: 'str', start_date: 'date', status: 'enum:active,inactive,on_leave,resigned', notes: 'text', restrictions: 'text', sort_order: 'int' }, order: 'sort_order, full_name' },
    shifts: { table: 'rm_shift_types', cols: { department_id: 'int!', code: 'str!', name: 'str!', start_time: 'time!', end_time: 'time!', weekdays: 'days', color: 'str', active: 'bool', sort_order: 'int' }, order: 'department_id, sort_order, start_time' },
    requirements: { table: 'rm_requirements', cols: { department_id: 'int!', shift_type_id: 'int!', day_type: 'enum:all,sun,mon,tue,wed,thu,fri,sat,holiday', min_staff: 'int!', max_staff: 'int' }, order: 'department_id, shift_type_id, day_type', del: true },
    leave_types: { table: 'rm_leave_types', cols: { code: 'str!', name: 'str!', active: 'bool' }, order: 'name' },
    leave: { table: 'rm_leave', cols: { staff_id: 'int!', leave_type_id: 'int!', start_date: 'date!', end_date: 'date!', notes: 'text', status: 'enum:approved,pending,rejected,cancelled' }, order: 'start_date desc', range: ['start_date', 'end_date'] },
    holidays: { table: 'rm_holidays', cols: { holiday_date: 'date!', name: 'str!', type: 'str=public', description: 'text', department_ids: 'ints', oncall_required: 'bool', rules: 'text' }, order: 'holiday_date', range: ['holiday_date', 'holiday_date'], del: true },
    availability: { table: 'rm_availability', cols: { staff_id: 'int!', start_date: 'date!', end_date: 'date!', shift_type_id: 'int', note: 'text' }, order: 'start_date desc', range: ['start_date', 'end_date'], del: true },
    oncall: { table: 'rm_oncall', cols: { holiday_id: 'int', starts_at: 'ts!', ends_at: 'ts!', driver_id: 'int!', replacement_id: 'int', notes: 'text' }, order: 'starts_at desc', range: ['starts_at', 'ends_at'], del: true },
    callouts: { table: 'rm_callouts', cols: { oncall_id: 'int!', call_at: 'ts!', return_at: 'ts', reason: 'str', notes: 'text' }, order: 'call_at desc', range: ['call_at', 'call_at'], del: true },
  };
  const selectList = (spec) => ['id', ...Object.entries(spec.cols).map(([k, t]) => {
    const ty = t.replace('!', '').split('=')[0];
    if (ty === 'date') return `${k}::text as ${k}`;
    if (ty === 'time') return `to_char(${k},'HH24:MI') as ${k}`;
    if (ty === 'ts') return `to_char(${k} at time zone 'Indian/Maldives','YYYY-MM-DD"T"HH24:MI') as ${k}`;
    return k;
  })].join(', ');
  function parseVal(k, t, v) {
    const required = t.endsWith('!');
    const [ty, dflt] = t.replace('!', '').split('=');
    let out;
    if (ty === 'str') out = str(v, 200) ?? (dflt !== undefined ? dflt : null);
    else if (ty === 'text') out = str(v, 2000);
    else if (ty === 'int') out = intOrNull(v);
    else if (ty === 'bool') out = v === undefined ? undefined : bool(v);
    else if (ty === 'date') out = dateOrNull(v, k);
    else if (ty === 'time') { out = str(v, 5); if (out && !/^\d{2}:\d{2}$/.test(out)) fail(400, `${k} must be HH:MM`); }
    else if (ty === 'ts') { out = str(v, 16); if (out) { if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(out)) fail(400, `${k} must be a date and time`); out = new Date(Date.parse(out + ':00+05:00')).toISOString(); } }
    else if (ty === 'days' || ty === 'ints') out = (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && (ty === 'ints' || (n >= 0 && n <= 6)));
    else if (ty.startsWith('enum:')) { out = v == null || v === '' ? undefined : String(v); if (out !== undefined && !ty.slice(5).split(',').includes(out)) fail(400, `Invalid ${k}`); }
    if (required && (out === null || out === undefined || out === '')) fail(400, `${k.replace(/_/g, ' ')} is required`);
    return out;
  }
  route('GET', '/rm/data/:entity', async ({ user, params, url }) => {
    need(user, 'viewer');
    const spec = T[params.entity] ?? fail(404, 'Unknown list');
    const from = dateOrNull(url.searchParams.get('from')), to = dateOrNull(url.searchParams.get('to'));
    const where = [], args = [];
    if (spec.range && from) { args.push(from); where.push(`${spec.range[1]} >= $${args.length}::date`); }
    if (spec.range && to) { args.push(to); where.push(`${spec.range[0]} < ($${args.length}::date + 1)`); }
    const staffId = intOrNull(url.searchParams.get('staff_id'));
    if (staffId && spec.cols.staff_id) { args.push(staffId); where.push(`staff_id = $${args.length}`); }
    return { rows: await q(`select ${selectList(spec)} from ${spec.table} ${where.length ? 'where ' + where.join(' and ') : ''} order by ${spec.order} limit 2000`, args) };
  });
  route('POST', '/rm/data/:entity', async ({ user, params, body }) => {
    needEditor(user);
    const spec = T[params.entity] ?? fail(404, 'Unknown list');
    const vals = Object.fromEntries(Object.entries(spec.cols).map(([k, t]) => [k, parseVal(k, t, body[k])]).filter(([, v]) => v !== undefined && v !== null));
    const keys = Object.keys(vals);
    const r = await q1(`insert into ${spec.table}(${keys.join(',')}) values (${keys.map((_, i) => '$' + (i + 1)).join(',')}) returning id`, Object.values(vals));
    await audit(null, user, 'create', params.entity, r.id, vals);
    return { ok: true, id: r.id };
  });
  route('PUT', '/rm/data/:entity/:id', async ({ user, params, body }) => {
    needEditor(user);
    const spec = T[params.entity] ?? fail(404, 'Unknown list');
    const id = intOrNull(params.id);
    const before = await q1(`select ${selectList(spec)} from ${spec.table} where id = $1`, [id]) ?? fail(404, 'Not found');
    const vals = Object.fromEntries(Object.entries(spec.cols).filter(([k]) => k in body).map(([k, t]) => [k, parseVal(k, t, body[k])]).filter(([, v]) => v !== undefined));
    const keys = Object.keys(vals);
    if (keys.length) await q(`update ${spec.table} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...Object.values(vals)]);
    await audit(null, user, 'update', params.entity, id, { before, after: vals });
    return { ok: true };
  });
  route('DELETE', '/rm/data/:entity/:id', async ({ user, params }) => {
    needEditor(user);
    const spec = T[params.entity] ?? fail(404, 'Unknown list');
    if (!spec.del) fail(400, 'These records are kept for history. Mark them inactive or cancelled instead.');
    const id = intOrNull(params.id);
    const before = await q1(`select ${selectList(spec)} from ${spec.table} where id = $1`, [id]) ?? fail(404, 'Not found');
    await q(`delete from ${spec.table} where id = $1`, [id]);
    await audit(null, user, 'delete', params.entity, id, { before });
    return { ok: true };
  });
  route('GET', '/rm/lookups', async ({ user }) => {
    need(user, 'viewer');
    const [departments, staff, shifts, leave_types, cfg] = await Promise.all([
      q(`select id, name, active, sort_order from rm_departments order by sort_order, name`),
      q(`select id, staff_code, full_name, department_id, designation, status from rm_staff order by sort_order, full_name`),
      q(`select id, department_id, code, name, to_char(start_time,'HH24:MI') as start_time, to_char(end_time,'HH24:MI') as end_time, weekdays, color, active from rm_shift_types order by department_id, sort_order, start_time`),
      q(`select id, code, name, active from rm_leave_types order by name`),
      settings(),
    ]);
    return { departments, staff, shifts, leave_types, settings: cfg, can_edit: canEdit(user) };
  });
  route('PUT', '/rm/settings', async ({ user, body }) => {
    needEditor(user);
    const allowed = { min_rest_hours: 'n', max_consecutive_days: 'n', max_consecutive_nights: 'n', max_weekly_hours: 'n', no_day_shift_after_night: 'b', fairness_spread: 'n' };
    for (const [k, t] of Object.entries(allowed)) {
      if (!(k in body)) continue;
      const v = t === 'b' ? bool(body[k]) : Number(body[k]);
      if (t === 'n' && (!Number.isFinite(v) || v < 0 || v > 200)) fail(400, `Invalid ${k}`);
      await q(`insert into rm_settings(key, value) values ($1,$2) on conflict (key) do update set value = excluded.value`, [k, JSON.stringify(v)]);
    }
    await audit(null, user, 'settings', 'settings', null, body);
    return { ok: true };
  });

  // ------------------------------------------------------------------ dashboard
  route('GET', '/rm/overview', async ({ user }) => {
    need(user, 'viewer');
    const today = todayMV();
    const c = await loadWeek(today);
    const issues = validate(c);
    const ST = new Map(c.shifts.map((s) => [s.id, s]));
    const S = new Map(c.staff.map((s) => [s.id, s]));
    const todayAssign = c.assignments.filter((a) => a.duty_date === today && a.kind === 'duty' && ST.has(a.shift_type_id))
      .map((a) => ({ staff: S.get(a.staff_id)?.full_name, department_id: S.get(a.staff_id)?.department_id, code: ST.get(a.shift_type_id).code, start: ST.get(a.shift_type_id).start_time, end: ST.get(a.shift_type_id).end_time }));
    const [pending, onLeave, holidays, oncall, next] = await Promise.all([
      q(`select id, ref, type, staff_id, orig_date::text, received_date::text from rm_requests where status = 'pending' order by id desc limit 10`),
      q(`select l.staff_id, l.start_date::text, l.end_date::text, t.name as type from rm_leave l join rm_leave_types t on t.id = l.leave_type_id where l.status = 'approved' and $1 between l.start_date and l.end_date`, [today]),
      q(`select id, holiday_date::text, name, oncall_required from rm_holidays where holiday_date between $1 and ($1::date + 45) order by holiday_date`, [today]),
      q(`select o.id, o.driver_id, to_char(o.starts_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as starts_at, to_char(o.ends_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as ends_at
           from rm_oncall o where o.ends_at > now() and o.starts_at < now() + interval '45 days' order by o.starts_at`),
      q1(`select status from rm_periods where week_start = $1`, [addDays(c.start, 7)]),
    ]);
    return {
      today, week_start: c.start, week_end: c.end, period: c.period, today_assignments: todayAssign,
      issue_counts: c.period ? { critical: issues.filter((i) => i.severity === 'critical').length, important: issues.filter((i) => i.severity === 'important').length, info: issues.filter((i) => i.severity === 'info').length } : null,
      top_issues: c.period ? issues.filter((i) => i.severity !== 'info').slice(0, 8) : [],
      pending, on_leave: onLeave, holidays, oncall, next_week: { start: addDays(c.start, 7), status: next?.status || null },
      departments: c.departments, staff: c.staff, can_edit: canEdit(user),
    };
  });

  // ------------------------------------------------------------------ reports
  route('GET', '/rm/report/:kind', async ({ user, params, url }) => {
    need(user, 'viewer');
    const from = dateOrNull(url.searchParams.get('from')) ?? fail(400, 'From date is required');
    const to = dateOrNull(url.searchParams.get('to')) ?? fail(400, 'To date is required');
    if (to < from) fail(400, 'The end date is before the start date');
    const kind = params.kind;
    if (kind === 'hours') {
      const rows = await q(`select a.staff_id, a.kind, st.code, to_char(st.start_time,'HH24:MI') as start_time, to_char(st.end_time,'HH24:MI') as end_time, lt.code as leave_code
                              from rm_assignments a left join rm_shift_types st on st.id = a.shift_type_id left join rm_leave_types lt on lt.id = a.leave_type_id
                             where a.duty_date between $1 and $2`, [from, to]);
      const oc = await q(`select o.driver_id, extract(epoch from (least(o.ends_at, ($2::date + 1)::timestamp at time zone 'Indian/Maldives') - greatest(o.starts_at, $1::timestamp at time zone 'Indian/Maldives')))/3600 as h,
                                 (select coalesce(sum(extract(epoch from (coalesce(c.return_at, c.call_at) - c.call_at))/3600), 0) from rm_callouts c where c.oncall_id = o.id) as callout_h
                            from rm_oncall o where o.starts_at < ($2::date + 1)::timestamp at time zone 'Indian/Maldives' and o.ends_at > $1::timestamp at time zone 'Indian/Maldives'`, [from, to]);
      const per = {};
      const ensure = (id) => (per[id] ||= { staff_id: id, shifts: {}, hours: 0, nights: 0, off: 0, leave: 0, oncall_hours: 0, callout_hours: 0 });
      for (const r of rows) {
        const e = ensure(r.staff_id);
        if (r.kind === 'duty') { e.shifts[r.code] = (e.shifts[r.code] || 0) + 1; e.hours += shiftHours(r); if (isNightShift(r)) e.nights++; }
        else if (r.kind === 'off') e.off++; else e.leave++;
      }
      for (const o of oc) { const e = ensure(o.driver_id); e.oncall_hours += Math.round(+o.h * 10) / 10; e.callout_hours += Math.round(+o.callout_h * 10) / 10; }
      return { rows: Object.values(per) };
    }
    if (kind === 'history') {
      const staffId = intOrNull(url.searchParams.get('staff_id')) ?? fail(400, 'Choose an employee');
      return { rows: await q(`select a.duty_date::text, a.kind, st.code, to_char(st.start_time,'HH24:MI') as start_time, to_char(st.end_time,'HH24:MI') as end_time, lt.name as leave_type, a.note, a.source, a.override_reason
                               from rm_assignments a left join rm_shift_types st on st.id = a.shift_type_id left join rm_leave_types lt on lt.id = a.leave_type_id
                              where a.staff_id = $1 and a.duty_date between $2 and $3 order by a.duty_date, st.start_time`, [staffId, from, to]) };
    }
    if (kind === 'coverage') {
      const out = [];
      for (let w = sundayOf(from); w <= to; w = addDays(w, 7)) {
        const c = await loadWeek(w);
        const D = new Map(c.departments.map((d) => [d.id, d]));
        for (const date of c.days.filter((d) => d >= from && d <= to)) for (const st of c.shifts) {
          if (!D.get(st.department_id)?.active || !shiftApplies(st, date)) continue;
          const req = requirementFor(c, st, date);
          const n = c.assignments.filter((a) => a.kind === 'duty' && a.duty_date === date && a.shift_type_id === st.id).length;
          if (!req && !n) continue;
          out.push({ date, department: D.get(st.department_id).name, shift: st.code, min: req?.min_staff ?? null, max: req?.max_staff ?? null, assigned: n, short: Math.max(0, (req?.min_staff || 0) - n) });
        }
      }
      return { rows: out };
    }
    if (kind === 'leave') {
      return { rows: await q(`select l.id, l.staff_id, t.name as type, l.start_date::text, l.end_date::text, l.status, l.notes,
                                     (least(l.end_date, $2::date) - greatest(l.start_date, $1::date) + 1) as days_in_range
                                from rm_leave l join rm_leave_types t on t.id = l.leave_type_id
                               where l.start_date <= $2 and l.end_date >= $1 order by l.start_date`, [from, to]) };
    }
    if (kind === 'requests') {
      return { rows: await q(`select r.ref, r.received_date::text, r.type, r.staff_id, r.other_staff_id, r.orig_date::text, r.orig_shift_id, r.req_date::text, r.req_shift_id, r.reason, r.status,
                                     to_char(r.decided_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as decided_at
                                from rm_requests r where r.received_date between $1 and $2 order by r.received_date, r.id`, [from, to]) };
    }
    if (kind === 'oncall') {
      return { rows: await q(`select o.id, o.driver_id, o.replacement_id, h.name as holiday, o.notes,
                                     to_char(o.starts_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as starts_at, to_char(o.ends_at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as ends_at,
                                     (select count(*)::int from rm_callouts c where c.oncall_id = o.id) as callouts,
                                     (select coalesce(round(sum(extract(epoch from (coalesce(c.return_at, c.call_at) - c.call_at))/3600)::numeric, 1), 0) from rm_callouts c where c.oncall_id = o.id) as callout_hours
                                from rm_oncall o left join rm_holidays h on h.id = o.holiday_id
                               where o.starts_at < ($2::date + 1)::timestamp at time zone 'Indian/Maldives' and o.ends_at > $1::timestamp at time zone 'Indian/Maldives' order by o.starts_at`, [from, to]) };
    }
    if (kind === 'audit') {
      return { rows: await q(`select to_char(a.at at time zone 'Indian/Maldives','YYYY-MM-DD HH24:MI') as at, u.full_name as user_name, a.action, a.entity, a.entity_id, a.details
                                from rm_audit a left join users u on u.id = a.user_id
                               where a.at >= $1::timestamp at time zone 'Indian/Maldives' and a.at < ($2::date + 1)::timestamp at time zone 'Indian/Maldives'
                               order by a.at desc limit 1000`, [from, to]) };
    }
    fail(404, 'Unknown report');
  });
}
