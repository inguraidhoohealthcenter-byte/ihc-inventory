// =====================================================================
// Roster Manager — weekly (Sunday–Saturday) staff roster system (PRD v1.1)
// Screens: overview, weekly roster, shift requests, leave & availability,
// holidays & driver on-call, reports, setup. Registered from app.js.
// Principle: the system suggests and validates; the administrator decides.
// =====================================================================
export function registerRM(ctx) {
  const { html, raw, $, $$, api, GET, POST, PUT, modal, toast, busy, confirmBox, fmtDate, today, addDays, PAGES, S, route, downloadExcel, downloadRosterPdf, downloadRosterXlsx } = ctx;
  const DEL = (p) => api('DELETE', p);
  const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const WD3 = WD.map((d) => d.slice(0, 3));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dow = (iso) => new Date(iso + 'T00:00:00Z').getUTCDay();
  const sundayOf = (iso) => addDays(iso, -dow(iso));
  const short = (iso) => `${WD3[dow(iso)]} ${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]}`;
  const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const longDate = (iso) => `${ordinal(+iso.slice(8, 10))} ${MONTHS_LONG[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
  const headDate = (iso) => `${iso.slice(8, 10)}-${MON[+iso.slice(5, 7) - 1]}-${iso.slice(2, 4)}`;
  const STATUS = { draft: ['Draft', ''], review: ['Under review', 'info'], published: ['Published', 'ok'], locked: ['Locked', 'brand'], archived: ['Archived', ''] };
  const SEV = { critical: ['Critical', 'bad'], important: ['Important', 'warn'], info: ['Information', 'info'] };
  const STAFF_STATUS = { active: ['Active', 'ok'], inactive: ['Inactive', ''], on_leave: ['On leave', 'warn'], resigned: ['Resigned', 'bad'] };
  const REQ_TYPE = { exchange: 'Shift exchange', change: 'Shift change', replacement: 'Shift replacement' };
  const REQ_STATUS = { pending: ['Pending', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'], cancelled: ['Cancelled', ''] };
  const DAY_TYPES = [['all', 'Every day'], ['sun', 'Sunday'], ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['holiday', 'Holiday']];
  const badge = ([label, cls]) => html`<span class="badge ${cls}">${label}</span>`;
  const hoursOf = (st) => { const [a, b] = [st.start_time, st.end_time].map((t) => +t.slice(0, 2) * 60 + +t.slice(3, 5)); return ((b <= a ? b + 1440 : b) - a) / 60; };
  const crosses = (st) => st.end_time <= st.start_time;

  // ------------------------------------------------------------------ lookups
  let L = null;
  const loadL = async () => (L = await GET('/rm/lookups'));
  const deptName = (id) => L.departments.find((d) => d.id === id)?.name || '—';
  const staffName = (id) => L.staff.find((s) => s.id === id)?.full_name || '—';
  const shiftOf = (id) => L.shifts.find((s) => s.id === id);
  const shiftLabel = (id) => { const s = shiftOf(id); return s ? `${s.code} (${s.start_time}–${s.end_time})` : '—'; };
  const staffOptions = (selected, { blank = '— choose —', filter = (s) => s.status !== 'resigned' } = {}) => html`<option value="">${blank}</option>${L.departments.map((d) => {
    const people = L.staff.filter((s) => s.department_id === d.id && (filter(s) || s.id === +selected));
    return people.length ? html`<optgroup label="${d.name}">${people.map((s) => html`<option value="${s.id}" ${s.id === +selected ? raw('selected') : ''}>${s.full_name}</option>`)}</optgroup>` : '';
  })}`;

  // ------------------------------------------------------------------ generic record forms
  // field: { k, label, type: text|textarea|number|date|time|datetime|select|check|days|multi, req, options: () => [[value,label]], def, hint, full }
  function fieldHtml(f, v) {
    const val = v ?? f.def ?? '';
    const req = f.req ? raw('required') : '';
    let input;
    if (f.type === 'textarea') input = html`<textarea name="${f.k}" rows="3">${val}</textarea>`;
    else if (f.type === 'select') input = html`<select name="${f.k}" ${req}>${f.blank === false ? '' : html`<option value="">${f.blank || '—'}</option>`}${f.options().map(([o, l]) => html`<option value="${o}" ${String(o) === String(val) ? raw('selected') : ''}>${l}</option>`)}</select>`;
    else if (f.type === 'staff') input = html`<select name="${f.k}" ${req}>${staffOptions(val, { blank: f.blank || '— choose —', filter: f.filter })}</select>`;
    else if (f.type === 'check') return html`<div class="${f.full ? 'full' : ''}"><label class="check" style="margin-top:22px"><input type="checkbox" name="${f.k}" ${(v ?? f.def) ? raw('checked') : ''}> ${f.label}</label>${f.hint ? html`<div class="field-hint">${f.hint}</div>` : ''}</div>`;
    else if (f.type === 'days' || f.type === 'multi') {
      const opts = f.type === 'days' ? WD3.map((d, i) => [i, d]) : f.options();
      const sel = new Set((Array.isArray(val) ? val : []).map(String));
      input = html`<div class="rm-checks">${opts.map(([o, l]) => html`<label class="check"><input type="checkbox" data-multi="${f.k}" value="${o}" ${sel.has(String(o)) ? raw('checked') : ''}> ${l}</label>`)}</div>`;
    } else input = html`<input name="${f.k}" type="${f.type === 'datetime' ? 'datetime-local' : f.type || 'text'}" value="${val}" ${req} ${f.type === 'number' ? raw('step="1" min="0"') : ''}>`;
    return html`<div class="${f.full ? 'full' : ''}"><label>${f.label}${f.req ? ' *' : ''}</label>${input}${f.hint ? html`<div class="field-hint">${f.hint}</div>` : ''}</div>`;
  }
  function collect(form, fields) {
    const o = {};
    for (const f of fields) {
      if (f.type === 'days' || f.type === 'multi') o[f.k] = $$(`[data-multi="${f.k}"]:checked`, form).map((x) => +x.value);
      else if (f.type === 'check') o[f.k] = form.elements[f.k].checked;
      else o[f.k] = form.elements[f.k].value;
    }
    return o;
  }
  function recordModal({ title, entity, fields, row, onSaved, extra = null, wide = false }) {
    const m = modal(title, html`<form class="form-grid">${fields.map((f) => fieldHtml(f, row?.[f.k]))}</form>${extra || ''}`, {
      wide, foot: html`${row?.id && fields.del ? html`<button class="btn" data-a="del" style="margin-right:auto;color:var(--bad)">Delete</button>` : ''}<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>`,
    });
    const form = $('form', m.el);
    form.addEventListener('submit', (e) => e.preventDefault());
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      if (!form.reportValidity()) return;
      const body = collect(form, fields);
      if (row?.id) await PUT(`/rm/data/${entity}/${row.id}`, body); else await POST(`/rm/data/${entity}`, body);
      m.close(); toast('Saved', 'ok'); await onSaved?.();
    });
    if ($('[data-a=del]', m.el)) $('[data-a=del]', m.el).onclick = async (e) => {
      if (!(await confirmBox('Delete', 'Delete this record? This cannot be undone.', 'Delete'))) return;
      busy(e.target, async () => { await DEL(`/rm/data/${entity}/${row.id}`); m.close(); toast('Deleted', 'ok'); await onSaved?.(); });
    };
    return m;
  }
  const table = (heads, rows, empty = 'Nothing here yet.') => html`<div class="table-wrap"><table><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead>
    <tbody>${rows.length ? rows : html`<tr><td colspan="${heads.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
  const pageHead = (title, sub, buttons = '') => html`<div class="page-head"><div><h1>${title}</h1>${sub ? html`<div class="muted small">${sub}</div>` : ''}</div><div class="spacer"></div><div class="btn-row">${buttons}</div></div>`;
  const tabsHtml = (list, active, attr = 'data-tab') => html`<div class="tabs">${list.map(([k, l]) => html`<button ${raw(attr)}="${k}" class="${k === active ? 'active' : ''}">${l}</button>`)}</div>`;

  // ================================================================== OVERVIEW
  PAGES.rm = async (view) => {
    await loadL();
    const o = await GET('/rm/overview');
    const st = o.period ? STATUS[o.period.status] : null;
    const byDept = {};
    for (const a of o.today_assignments) (byDept[a.department_id] ||= []).push(a);
    view.innerHTML = html`
      ${pageHead('Roster Manager', 'Weekly rosters, Sunday to Saturday · Maldives time', html`
        <a class="btn" href="#/rm-week?start=${o.week_start}">Open this week</a>
        ${o.can_edit ? html`<a class="btn primary" href="#/rm-week?start=${o.next_week.start}">${o.next_week.status ? 'Open next week' : '+ Create next week'}</a>` : ''}`)}
      <div class="kpis">
        <a class="kpi" href="#/rm-week?start=${o.week_start}"><div class="label">This week · ${short(o.week_start)} – ${short(o.week_end)}</div><div class="value" style="font-size:1.1rem">${st ? badge(st) : html`<span class="muted">Not created yet</span>`}</div></a>
        <a class="kpi ${o.issue_counts?.critical ? 'bad' : 'ok'}" href="#/rm-week?start=${o.week_start}"><div class="label">Critical issues this week</div><div class="value">${o.issue_counts ? o.issue_counts.critical : '–'}</div></a>
        <a class="kpi ${o.issue_counts?.important ? 'warn' : 'ok'}" href="#/rm-week?start=${o.week_start}"><div class="label">Warnings this week</div><div class="value">${o.issue_counts ? o.issue_counts.important : '–'}</div></a>
        <a class="kpi ${o.pending.length ? 'warn' : ''}" href="#/rm-requests"><div class="label">Pending shift requests</div><div class="value">${o.pending.length}</div></a>
        <a class="kpi" href="#/rm-leave"><div class="label">On leave today</div><div class="value">${o.on_leave.length}</div></a>
      </div>
      <div class="grid grid-2">
        <div class="panel"><div class="panel-head"><h2>Today on duty · ${short(o.today)}</h2></div><div class="panel-body">
          ${o.today_assignments.length ? o.departments.filter((d) => byDept[d.id]).map((d) => html`<div class="rm-today"><strong>${d.name}</strong>
            ${[...new Set(byDept[d.id].map((a) => a.code))].map((code) => { const list = byDept[d.id].filter((a) => a.code === code); return html`<div><span class="rm-chip">${code}</span> <span class="small muted">${list[0].start}–${list[0].end}</span> ${list.map((a) => a.staff).join(', ')}</div>`; })}</div>`)
            : html`<div class="empty">No duties recorded for today.</div>`}
        </div></div>
        <div class="panel"><div class="panel-head"><h2>Needs attention</h2></div><div class="panel-body">
          ${o.top_issues.length ? html`<ul class="rm-issues">${o.top_issues.map((i) => html`<li>${badge(SEV[i.severity])} ${i.message}</li>`)}</ul>` : html`<div class="muted">${o.period ? 'No critical issues or warnings this week.' : 'This week’s roster has not been created yet.'}</div>`}
          ${o.pending.length ? html`<h3 class="rm-h3">Pending requests</h3><ul class="rm-issues">${o.pending.map((r) => html`<li><a href="#/rm-requests">${r.ref}</a> · ${REQ_TYPE[r.type]} · ${staffName(r.staff_id)} · ${short(r.orig_date)}</li>`)}</ul>` : ''}
          ${o.on_leave.length ? html`<h3 class="rm-h3">On leave today</h3><ul class="rm-issues">${o.on_leave.map((l) => html`<li>${staffName(l.staff_id)} — ${l.type} until ${fmtDate(l.end_date)}</li>`)}</ul>` : ''}
          <h3 class="rm-h3">Upcoming holidays & driver on-call</h3>
          ${o.holidays.length || o.oncall.length ? html`<ul class="rm-issues">${o.holidays.map((h) => html`<li>★ ${short(h.holiday_date)} — ${h.name}${h.oncall_required ? ' (driver on-call needed)' : ''}</li>`)}
            ${o.oncall.map((x) => html`<li>☎ ${x.starts_at} → ${x.ends_at}: ${staffName(x.driver_id)}</li>`)}</ul>` : html`<div class="muted small">None in the next 45 days.</div>`}
        </div></div>
      </div>`.s;
  };

  // ================================================================== WEEKLY ROSTER
  let lastGen = null;
  PAGES['rm-week'] = async (view, { query }) => {
    await loadL();
    const start = sundayOf(query.get('start') || today());
    const dept = query.get('dept') || '';
    const mode = query.get('view') || 'staff';
    const W = await GET(`/rm/week?start=${start}`);
    const p = W.period;
    const editable = W.can_edit && p && !['locked', 'archived'].includes(p.status);
    const link = (o = {}) => `#/rm-week?${new URLSearchParams({ start: o.start ?? start, ...(o.dept ?? dept ? { dept: o.dept ?? dept } : {}), view: o.view ?? mode, ...(o.day || query.get('day') ? { day: o.day ?? query.get('day') } : {}) })}`;
    const depts = W.departments.filter((d) => d.active && (!dept || String(d.id) === dept));
    const ST = new Map(W.shifts.map((s) => [s.id, s]));
    const LT = new Map(W.leave_types.map((t) => [t.id, t]));
    const staffIn = (d) => W.staff.filter((s) => s.department_id === d.id);
    const cellAssign = (sid, date) => W.assignments.filter((a) => a.staff_id === sid && a.duty_date === date);
    const leaveOn = (sid, date) => W.leave.find((l) => l.staff_id === sid && l.start_date <= date && l.end_date >= date);
    const holidayOn = (date) => W.holidays.find((h) => h.holiday_date === date);
    const issues = W.issues.filter((i) => !dept || !i.department_id || String(i.department_id) === dept);
    const cellIssue = new Map();
    for (const i of issues) if (i.staff_id && i.date) { const k = `${i.staff_id}|${i.date}`; if (!cellIssue.has(k) || i.severity === 'critical') cellIssue.set(k, i); }
    const count = (sev) => issues.filter((i) => i.severity === sev).length;
    const chip = (a) => {
      if (a.kind === 'off') return html`<span class="rm-chip off">OFF</span>`;
      if (a.kind === 'leave') return html`<span class="rm-chip leave">${LT.get(a.leave_type_id)?.code || 'L'}</span>`;
      const s = ST.get(a.shift_type_id);
      return html`<span class="rm-chip" style="background:${s?.color || '#e7e6e6'}" title="${s ? `${s.name} ${s.start_time}–${s.end_time}` : ''}">${s?.code || '?'}</span>`;
    };
    const statusBtns = () => {
      if (!W.can_edit || !p) return '';
      const b = (to, label, cls = '') => html`<button class="btn small ${cls}" data-status="${to}">${label}</button>`;
      return { draft: html`${b('review', 'Send for review')}${b('published', 'Publish', 'primary')}`, review: html`${b('draft', 'Back to draft')}${b('published', 'Publish', 'primary')}`,
        published: html`${b('review', 'Unpublish')}${b('locked', 'Lock')}`, locked: html`${b('published', 'Unlock')}${b('archived', 'Archive')}`, archived: b('locked', 'Restore') }[p.status];
    };

    // ---- the views
    const staffView = () => html`<div class="table-wrap"><table class="rm-grid">
      <thead><tr><th class="rm-name">Staff</th>${W.days.map((d) => { const h = holidayOn(d); return html`<th class="${dow(d) === 5 ? 'fri' : ''}">${WD3[dow(d)]}<div class="small">${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}</div>${h ? html`<div class="rm-hol" title="${h.name}">★ ${h.name}</div>` : ''}</th>`; })}<th>Hours</th></tr></thead>
      <tbody>${depts.map((d) => { const people = staffIn(d); return html`<tr class="rm-dept"><td colspan="9">${d.name} <span class="muted small">· ${people.length} staff</span></td></tr>
        ${people.length ? people.map((s) => html`<tr><td class="rm-name"><div>${s.full_name}</div><div class="small muted">${s.staff_code}${s.status !== 'active' ? html` · ${STAFF_STATUS[s.status][0]}` : ''}</div></td>
          ${W.days.map((date) => { const as = cellAssign(s.id, date); const iss = cellIssue.get(`${s.id}|${date}`); const lv = leaveOn(s.id, date);
            return html`<td class="rm-cell ${editable ? 'edit' : ''} ${iss ? 'iss-' + iss.severity : ''} ${dow(date) === 5 ? 'fri' : ''}" data-s="${s.id}" data-d="${date}" title="${iss ? iss.message : ''}">
              ${as.map(chip)}${!as.length && lv ? html`<span class="rm-chip leave ghost">${LT.get(lv.leave_type_id)?.code || 'L'}</span>` : ''}${as.some((a) => a.note) ? html`<div class="rm-note" title="${[...new Set(as.map((a) => a.note).filter(Boolean))].join(' · ')}">${[...new Set(as.map((a) => a.note).filter(Boolean))].join(' · ')}</div>` : ''}</td>`; })}
          <td class="rm-hours">${W.hours[s.id] || 0}</td></tr>`) : html`<tr><td colspan="9" class="muted small">No active staff in ${d.name}. Add them under Roster setup → Staff.</td></tr>`}`; })}</tbody></table></div>`;
    const shiftView = () => html`<div class="table-wrap"><table class="rm-grid">
      <thead><tr><th class="rm-name">Shift</th>${W.days.map((d) => html`<th class="${dow(d) === 5 ? 'fri' : ''}">${WD3[dow(d)]}<div class="small">${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}</div></th>`)}</tr></thead>
      <tbody>${depts.map((d) => html`<tr class="rm-dept"><td colspan="8">${d.name}</td></tr>
        ${W.shifts.filter((s) => s.department_id === d.id && s.active).map((s) => html`<tr><td class="rm-name"><span class="rm-chip" style="background:${s.color || '#e7e6e6'}">${s.code}</span> ${s.name}<div class="small muted">${s.start_time}–${s.end_time}</div></td>
          ${W.days.map((date) => {
            const applies = !s.weekdays?.length || s.weekdays.includes(dow(date));
            const names = W.assignments.filter((a) => a.kind === 'duty' && a.shift_type_id === s.id && a.duty_date === date).map((a) => W.staff.find((x) => x.id === a.staff_id)?.full_name || '?');
            const req = reqFor(s, date);
            const short_ = req && names.length < req.min_staff;
            return applies || names.length ? html`<td class="rm-shiftcell ${short_ ? 'iss-critical' : ''}">${req ? html`<span class="badge ${short_ ? 'bad' : 'ok'}">${names.length}/${req.min_staff}</span>` : ''}<div>${names.map((n) => html`<div class="small">${n}</div>`)}</div></td>` : html`<td class="muted small">—</td>`;
          })}</tr>`)}`)}</tbody></table></div>`;
    const reqFor = (s, date) => {
      const list = W.requirements.filter((r) => r.shift_type_id === s.id);
      const hol = holidayOn(date) && (!holidayOn(date).department_ids?.length || holidayOn(date).department_ids.includes(s.department_id));
      return (hol && list.find((r) => r.day_type === 'holiday')) || list.find((r) => r.day_type === ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][dow(date)]) || list.find((r) => r.day_type === 'all');
    };
    const dayIdx = Math.min(6, Math.max(0, +(query.get('day') ?? (W.days.includes(today()) ? dow(today()) : 0))));
    const dailyView = () => {
      const date = W.days[dayIdx];
      return html`<div style="margin-bottom:10px">${tabsHtml(W.days.map((d, i) => [i, short(d)]), String(dayIdx), 'data-day')}</div>
        ${holidayOn(date) ? html`<div class="rm-banner">★ ${holidayOn(date).name}</div>` : ''}
        <div class="grid grid-2">${depts.map((d) => { const people = staffIn(d); return html`<div class="panel"><div class="panel-head"><h2>${d.name}</h2></div><div class="panel-body">
          ${W.shifts.filter((s) => s.department_id === d.id && s.active && (!s.weekdays?.length || s.weekdays.includes(dow(date)))).map((s) => {
            const names = W.assignments.filter((a) => a.kind === 'duty' && a.shift_type_id === s.id && a.duty_date === date).map((a) => W.staff.find((x) => x.id === a.staff_id)?.full_name);
            const req = reqFor(s, date);
            return html`<div class="rm-dayrow"><span class="rm-chip" style="background:${s.color || '#e7e6e6'}">${s.code}</span> <span class="small muted">${s.start_time}–${s.end_time}</span>
              ${req ? html`<span class="badge ${names.length < req.min_staff ? 'bad' : 'ok'}">${names.length}/${req.min_staff}</span>` : ''} ${names.join(', ') || html`<span class="muted">nobody</span>`}</div>`; })}
          <div class="small muted" style="margin-top:6px">Off: ${people.filter((s) => cellAssign(s.id, date).some((a) => a.kind === 'off')).map((s) => s.full_name).join(', ') || '—'}
            · Leave: ${people.filter((s) => cellAssign(s.id, date).some((a) => a.kind === 'leave') || leaveOn(s.id, date)).map((s) => s.full_name).join(', ') || '—'}</div>
        </div></div>`; })}</div>`;
    };

    const run = W.last_run?.summary;
    view.innerHTML = html`
      ${pageHead('Weekly roster', `${longDate(W.week_start)} to ${longDate(W.week_end)}`, html`
        ${p ? badge(STATUS[p.status]) : ''}
        <button class="btn" id="pdf" ${p ? '' : raw('disabled')}>PDF</button><button class="btn" id="xls" ${p ? '' : raw('disabled')}>Excel</button><button class="btn" data-print ${p ? '' : raw('disabled')}>Print</button>`)}
      <div class="panel no-print" style="margin-bottom:14px"><div class="panel-head" style="flex-wrap:wrap;gap:10px">
        <div class="btn-row week-nav"><a class="btn small" href="${link({ start: addDays(start, -7) })}">‹ Prev</a>
          <input type="date" id="wk" value="${start}" aria-label="Week"><a class="btn small" href="${link({ start: addDays(start, 7) })}">Next ›</a>
          <a class="btn small" href="${link({ start: sundayOf(today()) })}">This week</a></div>
        <select id="dept" style="width:auto"><option value="">Whole centre</option>${W.departments.filter((d) => d.active).map((d) => html`<option value="${d.id}" ${String(d.id) === dept ? raw('selected') : ''}>${d.name}</option>`)}</select>
        ${tabsHtml([['staff', 'Staff view'], ['shift', 'Shift view'], ['day', 'Daily view']], mode, 'data-view')}
      </div>
      ${p && W.can_edit ? html`<div class="panel-body rm-actions">
        ${p.status !== 'locked' && p.status !== 'archived' ? html`<button class="btn small primary" id="gen">✨ Generate suggestion</button><button class="btn small" id="copy">Copy…</button><button class="btn small" id="clear">Clear…</button>` : html`<span class="small muted">${p.status === 'locked' ? 'Locked — unlock to make changes.' : 'Archived — read only.'}</span>`}
        <div class="spacer" style="flex:1"></div>${statusBtns()}</div>` : ''}</div>
      ${!p ? html`<div class="panel"><div class="panel-body empty">
          <p>No roster has been created for this week yet.</p>
          ${W.can_edit ? html`<button class="btn primary" id="create">+ Create roster for ${short(W.week_start)} – ${short(W.week_end)}</button>` : ''}</div></div>` : html`
      <div class="panel no-print" style="margin-bottom:14px"><div class="panel-head"><h2>Checks</h2>
          <div class="btn-row">${['critical', 'important', 'info'].map((s) => html`<button class="badge ${SEV[s][1]} rm-sev" data-sev="${s}">${count(s)} ${SEV[s][0]}</button>`)}</div></div>
        <div class="panel-body" id="issueList" style="display:${count('critical') + count('important') ? 'block' : 'none'}">
          ${issues.length ? html`<ul class="rm-issues">${issues.slice(0, 60).map((i) => html`<li data-sevrow="${i.severity}">${badge(SEV[i.severity])} ${i.message}</li>`)}</ul>${issues.length > 60 ? html`<div class="small muted">…and ${issues.length - 60} more.</div>` : ''}` : html`<div class="muted">All checks passed.</div>`}
        </div></div>
      ${run && lastGen !== false ? html`<details class="panel no-print rm-run" style="margin-bottom:14px"><summary class="panel-head"><h2>Last generated suggestion</h2><span class="small muted">${W.last_run.created_at ? new Date(W.last_run.created_at).toLocaleString('en-GB', { timeZone: 'Indian/Maldives' }) : ''} · ${run.assigned} shifts, ${run.offs} days off${run.unfilled?.length ? `, ${run.unfilled.length} not filled` : ''}</span></summary>
        <div class="panel-body">${genSummary(run)}</div></details>` : ''}
      <div class="panel"><div class="panel-body">
        <div class="rm-print-head"><div class="small"><strong>${(S.settings.center_name || '').toUpperCase()}</strong><br>${S.settings.center_address || ''}</div>
          <div class="roster-title">WEEKLY DUTY ROSTER${dept ? ` — ${W.departments.find((d) => String(d.id) === dept)?.name.toUpperCase()}` : ' — WHOLE CENTRE'}</div><div></div></div>
        <div class="roster-period">Period: ${longDate(W.week_start)} to ${longDate(W.week_end)} · Status: ${STATUS[p.status][0]}</div>
        ${mode === 'shift' ? shiftView() : mode === 'day' ? dailyView() : staffView()}
        <div class="rm-legend">${legendLines(W, depts).map((l) => html`<span>${l}</span>`)}</div>
      </div></div>`}`.s;

    // ---- wiring
    $('#wk', view).onchange = (e) => { if (e.target.value) location.hash = link({ start: sundayOf(e.target.value) }); };
    $('#dept', view).onchange = (e) => { location.hash = link({ dept: e.target.value || '' }); };
    $$('[data-view]', view).forEach((b) => b.onclick = () => { location.hash = link({ view: b.dataset.view }); });
    $$('[data-day]', view).forEach((b) => b.onclick = () => { location.hash = link({ day: b.dataset.day }); });
    if ($('#create', view)) $('#create', view).onclick = (e) => busy(e.target, async () => { await POST('/rm/period', { week_start: start }); toast('Week created as a draft', 'ok'); route(); });
    if (!p) return;
    $$('[data-sev]', view).forEach((b) => b.onclick = () => {
      const list = $('#issueList', view); list.style.display = 'block';
      $$('[data-sevrow]', list).forEach((li) => { li.style.display = li.dataset.sevrow === b.dataset.sev || b.classList.contains('on') ? '' : 'none'; });
      $$('[data-sev]', view).forEach((x) => x.classList.toggle('on', x === b && !b.classList.contains('on')));
    });
    $('#pdf', view).onclick = () => downloadRosterPdf(rmModel(W, depts, dept), `ihc-weekly-roster-${start}.pdf`);
    $('#xls', view).onclick = () => downloadRosterXlsx(rmModel(W, depts, dept), `ihc-weekly-roster-${start}.xlsx`, `Roster ${start}`);
    $$('[data-status]', view).forEach((b) => b.onclick = () => changeStatus(start, b.dataset.status));
    if (!W.can_edit || ['locked', 'archived'].includes(p.status)) return;
    $('#gen', view).onclick = () => generateModal(W, start, p);
    $('#copy', view).onclick = () => copyModal(W, start, p);
    $('#clear', view).onclick = () => clearModal(W, start, p);
    if (editable) $$('.rm-cell.edit', view).forEach((td) => td.onclick = () => assignModal(W, +td.dataset.s, td.dataset.d, p));
  };

  const legendLines = (W, depts) => {
    const seen = new Map();
    for (const s of W.shifts.filter((x) => x.active && depts.some((d) => d.id === x.department_id))) {
      const k = `${s.code}|${s.start_time}|${s.end_time}`;
      if (!seen.has(k)) seen.set(k, { s, deps: [] });
      seen.get(k).deps.push(W.departments.find((d) => d.id === s.department_id)?.name);
    }
    const all = depts.length;
    return [...seen.values()].map(({ s, deps }) => `${s.code} = ${s.name} ${s.start_time}–${s.end_time}${crosses(s) ? ' (+1 day)' : ''}${deps.length < all ? ` (${deps.join(', ')})` : ''}`)
      .concat(W.leave_types.filter((t) => t.active).map((t) => `${t.code} = ${t.name}`), ['OFF = day off']);
  };

  // Model for the shared PDF / Excel roster writer (roster-export.js)
  function rmModel(W, depts, dept) {
    const ST = new Map(W.shifts.map((s) => [s.id, s]));
    const LT = new Map(W.leave_types.map((t) => [t.id, t]));
    const cells = [];
    const add = (r, c, text, k, rs = 1, cs = 1) => cells.push({ r, c, rs, cs, text: String(text ?? ''), k });
    add(0, 0, 'Department', 'h', 2); add(0, 1, 'Name', 'h', 2);
    W.days.forEach((d, i) => { const k = dow(d) === 5 ? 'hf' : 'h'; add(0, 2 + i, headDate(d), k); add(1, 2 + i, WD[dow(d)], k); });
    const notes = [];
    let r = 2;
    for (const d of depts) {
      const people = W.staff.filter((s) => s.department_id === d.id);
      if (!people.length) continue;
      add(r, 0, d.name, 'des', people.length);
      for (const s of people) {
        add(r, 1, s.full_name, 'name');
        W.days.forEach((date, i) => {
          const as = W.assignments.filter((a) => a.staff_id === s.id && a.duty_date === date);
          const text = as.map((a) => a.kind === 'off' ? 'OFF' : a.kind === 'leave' ? (LT.get(a.leave_type_id)?.code || 'L') : ST.get(a.shift_type_id)?.code).join(' / ');
          const nt = [...new Set(as.map((a) => a.note).filter(Boolean))].join(' · ');
          if (nt) notes.push(`${s.full_name}, ${short(date)}: ${nt}`);
          add(r, 2 + i, nt ? `${text} *` : text, as.some((a) => a.kind === 'leave') ? 'leave' : as.some((a) => a.kind === 'off') ? 'off' : dow(date) === 5 ? 'cf' : 'c');
        });
        r++;
      }
    }
    return {
      org: [(S.settings.center_name || '').toUpperCase(), (S.settings.center_address || '').toUpperCase()],
      title: `WEEKLY DUTY ROSTER — ${dept ? W.departments.find((d) => String(d.id) === dept)?.name.toUpperCase() : 'WHOLE CENTRE'}`,
      period: `Period: ${longDate(W.week_start)} to ${longDate(W.week_end)} · ${STATUS[W.period.status][0]}`,
      nrows: r, cells, legend: [{ title: 'Shift times', lines: legendLines(W, depts) }, ...(notes.length ? [{ title: 'Notes (*)', lines: notes }] : [])], note: '',
      sigs: [{ label: 'Prepared By', name: '', title: '' }, { label: 'Checked By', name: '', title: '' }, { label: 'Authorised By', name: '', title: '' }],
    };
  }

  function genSummary(run) {
    const people = Object.values(run.per_staff || {});
    return html`<p>${run.assigned} shifts assigned, ${run.offs} days off, ${run.leave} leave days${run.oncall ? `, ${run.oncall} holiday on-call` : ''}. After generation: ${run.critical} critical issues, ${run.important} warnings.</p>
      ${run.unfilled?.length ? html`<h3 class="rm-h3">Could not be filled</h3><ul class="rm-issues">${run.unfilled.map((u) => html`<li>${badge(SEV.critical)} ${u.department} · ${short(u.date)} · ${u.shift}: ${u.assigned} of ${u.needed}
        <span class="small muted">— ${Object.entries(u.reasons || {}).map(([k, n]) => `${n} ${k}`).join(', ') || 'no staff in this department'}</span></li>`)}</ul>` : ''}
      ${people.length ? html`<h3 class="rm-h3">Hours and shift spread</h3>${table(['Staff', 'Hours', 'Shifts'], people.sort((a, b) => b.hours - a.hours).map((x) => html`<tr><td>${x.name}</td><td>${x.hours}</td><td>${Object.entries(x.shifts).map(([k, n]) => `${k} × ${n}`).join(', ')}</td></tr>`))}` : ''}`;
  }

  // ---- status workflow
  async function changeStatus(start, to) {
    const labels = { review: 'Send this roster for review?', draft: 'Move this roster back to draft?', published: 'Publish this roster? It becomes the official roster.', locked: 'Lock this roster? Nobody can change it until it is unlocked.', archived: 'Archive this roster? It becomes read-only.' };
    if (to === 'published' || to === 'locked' || to === 'archived') { if (!(await confirmBox('Change roster status', labels[to], 'Yes, continue'))) return; }
    try {
      const r = await PUT('/rm/period/status', { week_start: start, status: to });
      if (r.needs_ack) return ackModal(start, r.critical);
      toast('Roster status updated', 'ok'); route();
    } catch (e) { toast(e.message, 'error'); }
  }
  function ackModal(start, critical) {
    const m = modal('Critical issues are not resolved', html`<p>Critical issues should normally be fixed before publishing:</p>
      <ul class="rm-issues">${critical.slice(0, 15).map((i) => html`<li>${badge(SEV.critical)} ${i.message}</li>`)}</ul>${critical.length > 15 ? html`<p class="small muted">…and ${critical.length - 15} more.</p>` : ''}
      <label>Reason for publishing anyway *</label><textarea id="why" rows="2"></textarea>
      <label class="check" style="margin-top:8px"><input type="checkbox" id="ack"> I understand these issues are not resolved</label>`, {
      foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Publish anyway</button>`,
    });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      if (!$('#ack', m.el).checked || !$('#why', m.el).value.trim()) throw new Error('Tick the box and give a reason');
      await PUT('/rm/period/status', { week_start: start, status: 'published', acknowledge: true, reason: $('#why', m.el).value });
      m.close(); toast('Roster published', 'ok'); route();
    });
  }

  // ---- edit one person's day
  function assignModal(W, sid, date, p) {
    const s = W.staff.find((x) => x.id === sid);
    const cur = W.assignments.filter((a) => a.staff_id === sid && a.duty_date === date);
    const mine = W.shifts.filter((x) => x.department_id === s.department_id && x.active);
    const lv = W.leave.find((l) => l.staff_id === sid && l.start_date <= date && l.end_date >= date);
    const selected = new Set(cur.map((a) => a.kind === 'duty' ? `d${a.shift_type_id}` : a.kind === 'off' ? 'off' : `l${a.leave_type_id}`));
    const opt = (key, label, sub, color, dim) => html`<button type="button" class="rm-opt ${selected.has(key) ? 'on' : ''} ${dim ? 'dim' : ''}" data-key="${key}" style="${color ? `--c:${color}` : ''}"><strong>${label}</strong>${sub ? html`<span>${sub}</span>` : ''}</button>`;
    const m = modal(`${s.full_name} — ${short(date)}`, html`
      ${lv ? html`<div class="rm-banner warn">On approved leave (${W.leave_types.find((t) => t.id === lv.leave_type_id)?.name}) ${fmtDate(lv.start_date)} – ${fmtDate(lv.end_date)}</div>` : ''}
      <label>Shifts <span class="small muted">(tap one or more)</span></label>
      <div class="rm-opts">${mine.map((x) => opt(`d${x.id}`, x.code, `${x.start_time}–${x.end_time}`, x.color, x.weekdays?.length && !x.weekdays.includes(dow(date))))}</div>
      <label style="margin-top:10px">Or not working</label>
      <div class="rm-opts">${opt('off', 'OFF', 'Day off', '#f8cbad')}${W.leave_types.filter((t) => t.active).map((t) => opt(`l${t.id}`, t.code, t.name, '#fff2cc'))}</div>
      <label style="margin-top:10px">Note</label><input id="note" value="${cur.find((a) => a.note)?.note || ''}" maxlength="300" placeholder="Optional">
      ${p.status === 'published' ? html`<label class="check" style="margin-top:10px"><input type="checkbox" id="pubok"> I am changing a published roster (this will be recorded)</label>` : ''}
      <div id="why" style="display:none;margin-top:10px"><div class="rule-warn" id="whyList"></div><label>Reason for this change *</label><textarea id="reason" rows="2"></textarea></div>`, {
      wide: false, foot: html`<button class="btn" data-a="clear" style="margin-right:auto">Clear day</button><button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save</button>`,
    });
    $$('.rm-opt', m.el).forEach((b) => b.onclick = () => {
      const k = b.dataset.key;
      if (k.startsWith('d')) { [...selected].filter((x) => !x.startsWith('d')).forEach((x) => selected.delete(x)); selected.has(k) ? selected.delete(k) : selected.add(k); }
      else { const had = selected.has(k); selected.clear(); if (!had) selected.add(k); }
      $$('.rm-opt', m.el).forEach((x) => x.classList.toggle('on', selected.has(x.dataset.key)));
    });
    const save = async (items) => {
      const body = { staff_id: sid, date, items, note: $('#note', m.el).value, confirm_published: $('#pubok', m.el)?.checked || false, override_reason: $('#reason', m.el).value };
      if (p.status === 'published' && !body.confirm_published) throw new Error('Tick the box to confirm changing a published roster');
      if (!items.length && body.note.trim()) throw new Error('Choose a shift, OFF or leave first — the note is saved with it');
      const r = await PUT('/rm/assign', body);
      if (r.needs_reason) {
        $('#why', m.el).style.display = 'block';
        $('#whyList', m.el).innerHTML = html`<strong>This change creates ${r.issues.length === 1 ? 'a problem' : 'problems'}:</strong><ul>${r.issues.map((i) => html`<li>${i.message}</li>`)}</ul>Give a reason to save it anyway.`.s;
        $('#reason', m.el).focus();
        return;
      }
      m.close(); route();
    };
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=clear]', m.el).onclick = (e) => busy(e.target, () => save([]));
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, () => save([...selected].map((k) => k === 'off' ? { kind: 'off' } : k.startsWith('l') ? { kind: 'leave', leave_type_id: +k.slice(1) } : { kind: 'duty', shift_type_id: +k.slice(1) })));
  }

  const deptChecks = (W, name = 'dep') => html`<div class="rm-checks">${W.departments.filter((d) => d.active).map((d) => html`<label class="check"><input type="checkbox" data-${raw(name)} value="${d.id}" ${W.staff.some((s) => s.department_id === d.id && s.status === 'active') ? raw('checked') : ''}> ${d.name}</label>`)}</div>`;
  const pubBox = (p) => p.status === 'published' ? html`<label class="check" style="margin-top:10px"><input type="checkbox" id="pubok"> I am changing a published roster</label>` : '';
  function generateModal(W, start, p) {
    const m = modal('Generate a roster suggestion', html`
      <p class="small muted">The generator fills empty days for the chosen departments using the staffing levels, leave, availability, rest rules and a fair spread of shifts. It never publishes — you review and decide. Entries you made yourself are kept.</p>
      <label>Departments</label>${deptChecks(W)}
      <label class="check" style="margin-top:10px"><input type="checkbox" id="replace"> Replace entries from an earlier suggestion</label>${pubBox(p)}`, {
      foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Generate</button>`,
    });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const ids = $$('[data-dep]:checked', m.el).map((x) => +x.value);
      if (!ids.length) throw new Error('Choose at least one department');
      const r = await POST('/rm/generate', { week_start: start, department_ids: ids, replace_generated: $('#replace', m.el).checked, confirm_published: $('#pubok', m.el)?.checked });
      m.close(); await route();
      modal('Suggestion ready — please review', genSummary(r.summary), { wide: true });
    });
  }
  function copyModal(W, start, p) {
    const m = modal('Copy assignments', html`
      <p class="small muted">Copies shifts and days off into the empty days of this week. Everything copied is checked again against this week’s leave, holidays and rules.</p>
      <div class="form-grid"><div><label>Copy from week starting</label><input type="date" id="from" value="${addDays(start, -7)}"></div>
        <div><label>Only this person (optional)</label><select id="who">${staffOptions('', { blank: 'Everyone' })}</select></div></div>
      <label style="margin-top:10px">Days</label><div class="rm-checks">${WD3.map((d, i) => html`<label class="check"><input type="checkbox" data-day value="${i}" checked> ${d}</label>`)}</div>
      <label style="margin-top:10px">Departments</label>${deptChecks(W)}${pubBox(p)}`, {
      foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Copy</button>`,
    });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const r = await POST('/rm/copy', { week_start: start, from_start: $('#from', m.el).value, days: $$('[data-day]:checked', m.el).map((x) => +x.value),
        department_ids: $$('[data-dep]:checked', m.el).map((x) => +x.value), staff_ids: $('#who', m.el).value ? [+$('#who', m.el).value] : [], confirm_published: $('#pubok', m.el)?.checked });
      m.close(); toast(`${r.copied} entries copied — check the warnings`, 'ok'); route();
    });
  }
  function clearModal(W, start, p) {
    const m = modal('Clear entries', html`<p class="small muted">Removes entries from this week for the chosen departments. This is recorded in the audit history.</p>
      <label>Departments</label>${deptChecks(W)}
      <label class="check" style="margin-top:10px"><input type="checkbox" id="onlygen" checked> Only entries made by the generator</label>${pubBox(p)}`, {
      foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s" style="background:var(--bad);border-color:var(--bad)">Clear</button>`,
    });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const r = await POST('/rm/clear', { week_start: start, department_ids: $$('[data-dep]:checked', m.el).map((x) => +x.value), only_generated: $('#onlygen', m.el).checked, confirm_published: $('#pubok', m.el)?.checked });
      m.close(); toast(`${r.removed} entries removed`, 'ok'); route();
    });
  }

  // ================================================================== SHIFT REQUESTS
  PAGES['rm-requests'] = async (view, { query }) => {
    await loadL();
    const status = query.get('status') ?? 'pending';
    const { requests } = await GET(`/rm/requests${status ? `?status=${status}` : ''}`);
    const shiftTxt = (date, id) => date ? `${short(date)}${id ? ' · ' + (shiftOf(id)?.code || '') : ''}` : '—';
    view.innerHTML = html`${pageHead('Shift-change requests', 'Requests received by phone, WhatsApp or in person. Pending requests never change the roster.', L.can_edit ? html`<button class="btn primary" id="new">+ Record request</button>` : '')}
      <div class="panel"><div class="panel-head">${tabsHtml([['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled'], ['', 'All']], status, 'data-st')}</div>
      ${table(['Ref', 'Received', 'Type', 'Employee', 'Other employee', 'Original duty', 'Requested', 'Reason', 'Status', ''], requests.map((r) => html`<tr>
        <td><strong>${r.ref}</strong></td><td>${fmtDate(r.received_date)}</td><td>${REQ_TYPE[r.type]}</td><td>${staffName(r.staff_id)}</td><td>${r.other_staff_id ? staffName(r.other_staff_id) : '—'}</td>
        <td>${shiftTxt(r.orig_date, r.orig_shift_id)}${r.orig_date < today() ? html` <span class="badge warn">past</span>` : ''}</td><td>${r.type === 'replacement' ? 'Covered by other employee' : shiftTxt(r.req_date || r.orig_date, r.req_shift_id)}</td>
        <td class="small">${r.reason || ''}${r.admin_notes ? html`<div class="muted">${r.admin_notes}</div>` : ''}</td>
        <td>${badge(REQ_STATUS[r.status])}${r.decided_at ? html`<div class="small muted">${r.decided_at}${r.decided_by ? ` · ${r.decided_by}` : ''}</div>` : ''}</td>
        <td class="nowrap">${r.status === 'pending' && L.can_edit ? html`<button class="btn small primary" data-approve="${r.id}">Approve…</button> <button class="btn small" data-reject="${r.id}">Reject</button> <button class="btn small" data-cancel="${r.id}">Cancel</button> <button class="btn small" data-edit="${r.id}">Edit</button>` : ''}</td></tr>`), 'No requests.')}</div>`.s;
    $$('[data-st]', view).forEach((b) => b.onclick = () => { location.hash = `#/rm-requests?status=${b.dataset.st}`; });
    if (!L.can_edit) return;
    $('#new', view).onclick = () => requestModal(null);
    $$('[data-edit]', view).forEach((b) => b.onclick = () => requestModal(requests.find((r) => r.id === +b.dataset.edit)));
    $$('[data-approve]', view).forEach((b) => b.onclick = () => approveModal(requests.find((r) => r.id === +b.dataset.approve)));
    for (const act of ['reject', 'cancel']) $$(`[data-${act}]`, view).forEach((b) => b.onclick = async () => {
      const r = requests.find((x) => x.id === +b.dataset[act]);
      const m = modal(`${act === 'reject' ? 'Reject' : 'Cancel'} ${r.ref}`, html`<label>Notes (optional)</label><textarea id="n" rows="2"></textarea>`, { foot: html`<button class="btn" data-a="c">Back</button><button class="btn primary" data-a="s">${act === 'reject' ? 'Reject request' : 'Cancel request'}</button>` });
      $('[data-a=c]', m.el).onclick = m.close;
      $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => { await POST(`/rm/requests/${r.id}/decide`, { action: act, notes: $('#n', m.el).value }); m.close(); toast('Saved', 'ok'); route(); });
    });
  };
  function requestModal(row) {
    const shiftOpts = (staffId, sel) => { const s = L.staff.find((x) => x.id === +staffId); return html`<option value="">Any / not specified</option>${L.shifts.filter((x) => s && x.department_id === s.department_id && x.active).map((x) => html`<option value="${x.id}" ${x.id === +sel ? raw('selected') : ''}>${x.code} ${x.start_time}–${x.end_time}</option>`)}`; };
    const m = modal(row ? `Edit ${row.ref}` : 'Record a shift-change request', html`<form class="form-grid">
      <div><label>Request type *</label><select name="type">${Object.entries(REQ_TYPE).map(([k, l]) => html`<option value="${k}" ${row?.type === k ? raw('selected') : ''}>${l}</option>`)}</select></div>
      <div><label>Date received</label><input type="date" name="received_date" value="${row?.received_date || today()}"></div>
      <div><label>Employee *</label><select name="staff_id" required>${staffOptions(row?.staff_id)}</select></div>
      <div id="otherBox"><label>Other employee</label><select name="other_staff_id">${staffOptions(row?.other_staff_id, { blank: '— none —' })}</select></div>
      <div><label>Original duty date *</label><input type="date" name="orig_date" value="${row?.orig_date || ''}" required></div>
      <div><label>Original shift</label><select name="orig_shift_id">${shiftOpts(row?.staff_id, row?.orig_shift_id)}</select></div>
      <div id="reqDateBox"><label>Requested date</label><input type="date" name="req_date" value="${row?.req_date || ''}"></div>
      <div id="reqShiftBox"><label>Requested shift</label><select name="req_shift_id">${shiftOpts(row?.other_staff_id || row?.staff_id, row?.req_shift_id)}</select></div>
      <div class="full"><label>Reason</label><input name="reason" value="${row?.reason || ''}"></div>
      <div class="full"><label>Administrator notes</label><textarea name="admin_notes" rows="2">${row?.admin_notes || ''}</textarea></div>
      <div class="full field-hint" id="typeHint"></div></form>`, { wide: true, foot: html`<button class="btn" data-a="c">Cancel</button><button class="btn primary" data-a="s">Save request</button>` });
    const f = $('form', m.el);
    const hints = { exchange: 'Two employees swap duties: the employee’s original duty goes to the other employee, and the other employee’s duty on the requested date/shift goes to the employee.', change: 'The employee moves from the original duty to the requested date and/or shift.', replacement: 'The other employee covers the employee’s original duty.' };
    const sync = () => {
      const t = f.elements.type.value;
      $('#otherBox', m.el).style.display = t === 'change' ? 'none' : '';
      $('#reqDateBox', m.el).style.display = t === 'replacement' ? 'none' : '';
      $('#reqShiftBox', m.el).style.display = t === 'replacement' ? 'none' : '';
      $('#typeHint', m.el).textContent = hints[t];
      f.elements.orig_shift_id.innerHTML = shiftOpts(f.elements.staff_id.value, f.elements.orig_shift_id.value).s;
      f.elements.req_shift_id.innerHTML = shiftOpts(t === 'exchange' ? f.elements.other_staff_id.value || f.elements.staff_id.value : f.elements.staff_id.value, f.elements.req_shift_id.value).s;
    };
    f.elements.type.onchange = sync; f.elements.staff_id.onchange = sync; f.elements.other_staff_id.onchange = sync; sync();
    f.addEventListener('submit', (e) => e.preventDefault());
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      if (!f.reportValidity()) return;
      const body = Object.fromEntries([...f.elements].filter((x) => x.name).map((x) => [x.name, x.value]));
      if (body.type === 'change') body.other_staff_id = '';
      if (row) await PUT(`/rm/requests/${row.id}`, body); else { const r = await POST('/rm/requests', body); toast(`Recorded as ${r.ref}`, 'ok'); }
      m.close(); route();
    });
  }
  async function approveModal(r) {
    let pv;
    try { pv = await GET(`/rm/requests/${r.id}/preview`); } catch (e) { return toast(e.message, 'error'); }
    const m = modal(`Approve ${r.ref}`, html`<p>Approving will change the roster like this:</p>
      <ul class="rm-issues">${pv.changes.map((c) => html`<li>${c.op === 'remove' ? '− Remove' : '+ Add'} <strong>${shiftOf(c.shift_type_id)?.code}</strong> for ${staffName(c.staff_id)} on ${short(c.date)}</li>`)}</ul>
      ${pv.past ? html`<div class="rule-warn">This changes a duty date that has already passed. It will be marked as a retrospective change.</div>` : ''}
      <label>Notes (optional)</label><textarea id="n" rows="2"></textarea>
      <div id="why" style="display:none;margin-top:10px"><div class="rule-warn" id="whyList"></div><label>Reason to approve anyway *</label><textarea id="reason" rows="2"></textarea></div>`, {
      foot: html`<button class="btn" data-a="c">Back</button><button class="btn primary" data-a="s">Confirm and update roster</button>`,
    });
    $('[data-a=c]', m.el).onclick = m.close;
    $('[data-a=s]', m.el).onclick = (e) => busy(e.target, async () => {
      const res = await POST(`/rm/requests/${r.id}/decide`, { action: 'approve', confirm: true, notes: $('#n', m.el).value, override_reason: $('#reason', m.el).value });
      if (res.needs_reason) {
        $('#why', m.el).style.display = 'block';
        $('#whyList', m.el).innerHTML = html`<strong>This creates new problems:</strong><ul>${res.issues.map((i) => html`<li>${i.message}</li>`)}</ul>`.s;
        return;
      }
      m.close(); toast('Approved — roster updated', 'ok'); route();
    });
  }

  // ================================================================== LEAVE & AVAILABILITY
  PAGES['rm-leave'] = async (view, { query }) => {
    await loadL();
    const tab = query.get('tab') || 'leave';
    const from = query.get('from') || addDays(today(), -30), to = query.get('to') || addDays(today(), 120);
    const { rows } = await GET(`/rm/data/${tab === 'leave' ? 'leave' : 'availability'}?from=${from}&to=${to}`);
    const leaveFields = [
      { k: 'staff_id', label: 'Employee', type: 'staff', req: true }, { k: 'leave_type_id', label: 'Leave type', type: 'select', req: true, options: () => L.leave_types.filter((t) => t.active).map((t) => [t.id, `${t.code} — ${t.name}`]) },
      { k: 'start_date', label: 'From', type: 'date', req: true }, { k: 'end_date', label: 'To', type: 'date', req: true },
      { k: 'status', label: 'Status', type: 'select', blank: false, def: 'approved', options: () => [['approved', 'Approved'], ['pending', 'Pending'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']] },
      { k: 'notes', label: 'Reason / notes', type: 'textarea', full: true },
    ];
    const availFields = [
      { k: 'staff_id', label: 'Employee', type: 'staff', req: true }, { k: 'shift_type_id', label: 'Only this shift', type: 'select', blank: 'All shifts', options: () => L.shifts.filter((s) => s.active).map((s) => [s.id, `${deptName(s.department_id)} · ${s.code} ${s.start_time}–${s.end_time}`]) },
      { k: 'start_date', label: 'From', type: 'date', req: true }, { k: 'end_date', label: 'To', type: 'date', req: true }, { k: 'note', label: 'Note / restriction', type: 'textarea', full: true },
    ];
    availFields.del = true;
    const lt = (id) => L.leave_types.find((t) => t.id === id);
    view.innerHTML = html`${pageHead('Leave & availability', 'Approved leave and unavailability are used by the generator and the roster checks.', L.can_edit ? html`<button class="btn primary" id="add">+ ${tab === 'leave' ? 'Record leave' : 'Record unavailability'}</button>` : '')}
      <div class="panel"><div class="panel-head" style="flex-wrap:wrap;gap:10px">${tabsHtml([['leave', 'Leave'], ['availability', 'Availability / restrictions']], tab)}
        <form class="filters"><div><label>From</label><input type="date" name="from" value="${from}"></div><div><label>To</label><input type="date" name="to" value="${to}"></div><div><button class="btn">Show</button></div></form></div>
      ${tab === 'leave' ? table(['Employee', 'Department', 'Type', 'From', 'To', 'Days', 'Status', 'Notes', ''], rows.map((r) => html`<tr><td>${staffName(r.staff_id)}</td><td>${deptName(L.staff.find((s) => s.id === r.staff_id)?.department_id)}</td>
          <td>${lt(r.leave_type_id)?.code} <span class="small muted">${lt(r.leave_type_id)?.name}</span></td><td>${fmtDate(r.start_date)}</td><td>${fmtDate(r.end_date)}</td>
          <td>${Math.round((Date.parse(r.end_date) - Date.parse(r.start_date)) / 864e5) + 1}</td><td>${badge({ approved: ['Approved', 'ok'], pending: ['Pending', 'warn'], rejected: ['Rejected', 'bad'], cancelled: ['Cancelled', ''] }[r.status])}</td>
          <td class="small">${r.notes || ''}</td><td>${L.can_edit ? html`<button class="btn small" data-edit="${r.id}">Edit</button>` : ''}</td></tr>`), 'No leave in this period.')
        : table(['Employee', 'From', 'To', 'Shift', 'Note', ''], rows.map((r) => html`<tr><td>${staffName(r.staff_id)}</td><td>${fmtDate(r.start_date)}</td><td>${fmtDate(r.end_date)}</td>
          <td>${r.shift_type_id ? shiftLabel(r.shift_type_id) : 'All shifts'}</td><td class="small">${r.note || ''}</td><td>${L.can_edit ? html`<button class="btn small" data-edit="${r.id}">Edit</button>` : ''}</td></tr>`), 'No records in this period.')}</div>`.s;
    $$('[data-tab]', view).forEach((b) => b.onclick = () => { location.hash = `#/rm-leave?tab=${b.dataset.tab}`; });
    $('form.filters', view).onsubmit = (e) => { e.preventDefault(); location.hash = `#/rm-leave?tab=${tab}&from=${e.target.from.value}&to=${e.target.to.value}`; };
    if (!L.can_edit) return;
    const fields = tab === 'leave' ? leaveFields : availFields;
    const entity = tab === 'leave' ? 'leave' : 'availability';
    $('#add', view).onclick = () => recordModal({ title: tab === 'leave' ? 'Record leave' : 'Record unavailability', entity, fields, onSaved: route });
    $$('[data-edit]', view).forEach((b) => b.onclick = () => recordModal({ title: 'Edit', entity, fields, row: rows.find((r) => r.id === +b.dataset.edit), onSaved: route }));
  };

  // ================================================================== HOLIDAYS & DRIVER ON-CALL
  PAGES['rm-holidays'] = async (view, { query }) => {
    await loadL();
    const tab = query.get('tab') || 'holidays';
    const from = query.get('from') || addDays(today(), -90), to = query.get('to') || addDays(today(), 365);
    const holFields = [
      { k: 'holiday_date', label: 'Date', type: 'date', req: true }, { k: 'name', label: 'Name', req: true },
      { k: 'type', label: 'Type', type: 'select', blank: false, def: 'public', options: () => [['public', 'Public holiday'], ['special', 'Special day'], ['local', 'Local / island']] },
      { k: 'oncall_required', label: 'Driver 24-hour on-call needed', type: 'check', def: true },
      { k: 'department_ids', label: 'Applies to departments (none ticked = all)', type: 'multi', full: true, options: () => L.departments.map((d) => [d.id, d.name]) },
      { k: 'description', label: 'Description', type: 'textarea', full: true }, { k: 'rules', label: 'Special roster rules', type: 'textarea', full: true },
    ];
    holFields.del = true;
    const drivers = () => L.staff.filter((s) => /driver/i.test(deptName(s.department_id)) && s.status !== 'resigned');
    let holidays = [], oncall = [];
    [holidays, oncall] = await Promise.all([GET(`/rm/data/holidays?from=${from}&to=${to}`).then((r) => r.rows), GET(`/rm/data/oncall?from=${addDays(today(), -365)}&to=${to}`).then((r) => r.rows)]);
    const ocFields = [
      { k: 'holiday_id', label: 'Holiday', type: 'select', blank: '— none —', options: () => holidays.map((h) => [h.id, `${fmtDate(h.holiday_date)} — ${h.name}`]) },
      { k: 'driver_id', label: 'Driver', type: 'select', req: true, options: () => drivers().map((s) => [s.id, s.full_name]) },
      { k: 'starts_at', label: 'Starts', type: 'datetime', req: true }, { k: 'ends_at', label: 'Ends', type: 'datetime', req: true, hint: 'Normally 24 hours: 00:00 to 00:00 the next day' },
      { k: 'replacement_id', label: 'Replacement driver', type: 'select', blank: '— none —', options: () => drivers().map((s) => [s.id, s.full_name]) },
      { k: 'notes', label: 'Notes', type: 'textarea', full: true },
    ];
    ocFields.del = true;
    const freq = {};
    for (const o of oncall) freq[o.driver_id] = (freq[o.driver_id] || 0) + 1;
    const now = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 16);
    view.innerHTML = html`${pageHead('Holidays & driver on-call', 'Holiday calendar, 24-hour driver on-call and actual call-outs', L.can_edit ? html`<button class="btn primary" id="add">+ ${tab === 'holidays' ? 'Add holiday' : 'Assign on-call'}</button>` : '')}
      <div class="panel"><div class="panel-head">${tabsHtml([['holidays', 'Holiday calendar'], ['oncall', 'Driver on-call & call-outs']], tab)}</div>
      ${tab === 'holidays' ? table(['Date', 'Holiday', 'Type', 'Departments', 'Driver on-call', 'Rules', ''], holidays.map((h) => {
          const oc = oncall.filter((o) => o.holiday_id === h.id);
          return html`<tr><td>${short(h.holiday_date)} ${h.holiday_date.slice(0, 4)}</td><td><strong>${h.name}</strong>${h.description ? html`<div class="small muted">${h.description}</div>` : ''}</td><td>${h.type}</td>
            <td class="small">${h.department_ids?.length ? h.department_ids.map(deptName).join(', ') : 'All'}</td>
            <td>${h.oncall_required ? (oc.length ? oc.map((o) => staffName(o.driver_id)).join(', ') : html`<span class="badge warn">Not assigned</span>`) : html`<span class="muted small">Not needed</span>`}</td>
            <td class="small">${h.rules || ''}</td><td>${L.can_edit ? html`<button class="btn small" data-edit="${h.id}">Edit</button>` : ''}</td></tr>`; }), 'No holidays in this period. Add them — holiday dates are not built in.')
        : html`<div class="panel-body"><strong>On-call in the last 12 months:</strong> ${drivers().map((d) => html`<span class="badge brand" style="margin-left:6px">${d.full_name}: ${freq[d.id] || 0}</span>`)}</div>
          ${table(['When', 'Driver', 'Replacement', 'Holiday', 'Call-outs', 'Notes', ''], oncall.map((o) => html`<tr class="${o.ends_at < now ? 'muted' : ''}"><td>${o.starts_at.replace('T', ' ')} → ${o.ends_at.replace('T', ' ')}${o.starts_at > now ? html` <span class="badge info">upcoming</span>` : ''}</td>
            <td>${staffName(o.driver_id)}</td><td>${o.replacement_id ? staffName(o.replacement_id) : '—'}</td><td>${holidays.find((h) => h.id === o.holiday_id)?.name || '—'}</td>
            <td><button class="btn small" data-calls="${o.id}">Call-outs…</button></td><td class="small">${o.notes || ''}</td><td>${L.can_edit ? html`<button class="btn small" data-edit="${o.id}">Edit</button>` : ''}</td></tr>`), 'No on-call duties recorded.')}`}</div>`.s;
    $$('[data-tab]', view).forEach((b) => b.onclick = () => { location.hash = `#/rm-holidays?tab=${b.dataset.tab}`; });
    $$('[data-calls]', view).forEach((b) => b.onclick = () => calloutsModal(oncall.find((o) => o.id === +b.dataset.calls)));
    if (!L.can_edit) return;
    if (tab === 'holidays') {
      $('#add', view).onclick = () => recordModal({ title: 'Add holiday', entity: 'holidays', fields: holFields, onSaved: route, wide: true });
      $$('[data-edit]', view).forEach((b) => b.onclick = () => recordModal({ title: 'Edit holiday', entity: 'holidays', fields: holFields, row: holidays.find((h) => h.id === +b.dataset.edit), onSaved: route, wide: true }));
    } else {
      $('#add', view).onclick = () => {
        const m = recordModal({ title: 'Assign driver on-call', entity: 'oncall', fields: ocFields, onSaved: route, wide: true });
        const f = $('form', m.el);
        f.elements.holiday_id.onchange = () => { const h = holidays.find((x) => x.id === +f.elements.holiday_id.value); if (h) { f.elements.starts_at.value = `${h.holiday_date}T00:00`; f.elements.ends_at.value = `${addDays(h.holiday_date, 1)}T00:00`; } };
      };
      $$('[data-edit]', view).forEach((b) => b.onclick = () => recordModal({ title: 'Edit on-call', entity: 'oncall', fields: ocFields, row: oncall.find((o) => o.id === +b.dataset.edit), onSaved: route, wide: true }));
    }
  };
  async function calloutsModal(o) {
    const { rows } = await GET(`/rm/data/callouts?from=${o.starts_at.slice(0, 10)}&to=${o.ends_at.slice(0, 10)}`);
    const mine = rows.filter((c) => c.oncall_id === o.id);
    const fields = [{ k: 'oncall_id', label: '', type: 'hidden' }, { k: 'call_at', label: 'Called at', type: 'datetime', req: true }, { k: 'return_at', label: 'Completed / returned at', type: 'datetime' },
      { k: 'reason', label: 'Reason', full: true }, { k: 'notes', label: 'Notes', type: 'textarea', full: true }];
    fields.del = true;
    const hrs = (c) => c.return_at ? Math.round((Date.parse(c.return_at) - Date.parse(c.call_at)) / 36e5 * 10) / 10 : '';
    const m = modal(`Call-outs — ${staffName(o.driver_id)}, ${o.starts_at.replace('T', ' ')}`, html`
      <p class="small muted">On-call is availability; a call-out is actual work time. Record each call-out here.</p>
      ${table(['Called', 'Returned', 'Hours', 'Reason', ''], mine.map((c) => html`<tr><td>${c.call_at.replace('T', ' ')}</td><td>${c.return_at ? c.return_at.replace('T', ' ') : '—'}</td><td>${hrs(c)}</td><td>${c.reason || ''}<div class="small muted">${c.notes || ''}</div></td>
        <td>${L.can_edit ? html`<button class="btn small" data-ce="${c.id}">Edit</button>` : ''}</td></tr>`), 'No call-outs recorded.')}`, {
      wide: true, foot: L.can_edit ? html`<button class="btn primary" data-a="add">+ Record call-out</button>` : null,
    });
    const reopen = async () => { m.close(); calloutsModal(o); };
    const fieldsNoHidden = fields.filter((f) => f.type !== 'hidden');
    fieldsNoHidden.del = true;
    const open = (row) => {
      const mm = recordModal({ title: row ? 'Edit call-out' : 'Record call-out', entity: 'callouts', fields: fieldsNoHidden, row, onSaved: reopen });
      // the on-call link is sent with every save
      const orig = $('[data-a=s]', mm.el).onclick;
      $('[data-a=s]', mm.el).onclick = (e) => busy(e.target, async () => {
        const f = $('form', mm.el);
        if (!f.reportValidity()) return;
        const body = { ...collect(f, fieldsNoHidden), oncall_id: o.id };
        if (row) await PUT(`/rm/data/callouts/${row.id}`, body); else await POST('/rm/data/callouts', body);
        mm.close(); toast('Saved', 'ok'); reopen();
      });
      void orig;
    };
    if ($('[data-a=add]', m.el)) $('[data-a=add]', m.el).onclick = () => open(null);
    $$('[data-ce]', m.el).forEach((b) => b.onclick = () => open(mine.find((c) => c.id === +b.dataset.ce)));
  }

  // ================================================================== REPORTS
  const REPORTS = [
    ['hours', 'Shift counts & scheduled hours'], ['coverage', 'Staffing coverage & shortages'], ['history', 'Individual duty history'],
    ['leave', 'Leave summary'], ['requests', 'Shift-change request history'], ['oncall', 'Driver on-call & call-outs'], ['audit', 'Change history (audit log)'],
  ];
  PAGES['rm-reports'] = async (view, { query }) => {
    await loadL();
    const kind = query.get('kind') || 'hours';
    const month = today().slice(0, 7);
    const from = query.get('from') || `${month}-01`;
    const to = query.get('to') || addDays(addDays(`${month}-01`, 32).slice(0, 8) + '01', -1);
    const staffId = query.get('staff_id') || '';
    let data = null, err = null;
    if (kind !== 'history' || staffId) { try { data = await GET(`/rm/report/${kind}?from=${from}&to=${to}${staffId ? `&staff_id=${staffId}` : ''}`); } catch (e) { err = e.message; } }
    const rows = data?.rows || [];
    const codes = kind === 'hours' ? [...new Set(rows.flatMap((r) => Object.keys(r.shifts)))].sort() : [];
    const defs = {
      hours: { heads: ['Staff', 'Department', ...codes, 'Nights', 'Scheduled hours', 'Days off', 'Leave days', 'On-call h', 'Call-out h'],
        cells: (r) => [staffName(r.staff_id), deptName(L.staff.find((s) => s.id === r.staff_id)?.department_id), ...codes.map((c) => r.shifts[c] || ''), r.nights, r.hours, r.off, r.leave, r.oncall_hours || '', r.callout_hours || ''] },
      coverage: { heads: ['Date', 'Department', 'Shift', 'Minimum', 'Maximum', 'Assigned', 'Short by'], cells: (r) => [short(r.date), r.department, r.shift, r.min ?? '—', r.max ?? '—', r.assigned, r.short || ''] },
      history: { heads: ['Date', 'Duty', 'Time', 'Note', 'Source'], cells: (r) => [short(r.duty_date) + ' ' + r.duty_date.slice(0, 4), r.kind === 'duty' ? r.code : r.kind === 'off' ? 'OFF' : r.leave_type, r.kind === 'duty' ? `${r.start_time}–${r.end_time}` : '', [r.note, r.override_reason && `Override: ${r.override_reason}`].filter(Boolean).join(' · '), r.source] },
      leave: { heads: ['Employee', 'Type', 'From', 'To', 'Days in period', 'Status', 'Notes'], cells: (r) => [staffName(r.staff_id), r.type, fmtDate(r.start_date), fmtDate(r.end_date), r.days_in_range, r.status, r.notes || ''] },
      requests: { heads: ['Ref', 'Received', 'Type', 'Employee', 'Other', 'Original', 'Requested', 'Status', 'Decided'], cells: (r) => [r.ref, fmtDate(r.received_date), REQ_TYPE[r.type], staffName(r.staff_id), r.other_staff_id ? staffName(r.other_staff_id) : '', `${short(r.orig_date)} ${shiftOf(r.orig_shift_id)?.code || ''}`, r.req_date || r.req_shift_id ? `${r.req_date ? short(r.req_date) : ''} ${shiftOf(r.req_shift_id)?.code || ''}` : '', r.status, r.decided_at || ''] },
      oncall: { heads: ['Starts', 'Ends', 'Driver', 'Replacement', 'Holiday', 'Call-outs', 'Call-out hours', 'Notes'], cells: (r) => [r.starts_at, r.ends_at, staffName(r.driver_id), r.replacement_id ? staffName(r.replacement_id) : '', r.holiday || '', r.callouts, r.callout_hours, r.notes || ''] },
      audit: { heads: ['When', 'By', 'Action', 'Record', 'Details'], cells: (r) => [r.at, r.user_name || '', r.action.replace(/_/g, ' '), `${r.entity}${r.entity_id ? ' #' + r.entity_id : ''}`, auditText(r.details)] },
    }[kind];
    const body = rows.map(defs.cells);
    view.innerHTML = html`${pageHead('Roster reports', 'Monthly figures use the actual duty date, so weeks that cross two months are split correctly.', html`<button class="btn" id="xls" ${rows.length ? '' : raw('disabled')}>Export Excel</button><button class="btn" data-print>Print</button>`)}
      <div class="panel no-print" style="margin-bottom:14px"><div class="panel-body"><form class="filters">
        <div class="grow"><label>Report</label><select name="kind">${REPORTS.map(([k, l]) => html`<option value="${k}" ${k === kind ? raw('selected') : ''}>${l}</option>`)}</select></div>
        <div><label>From</label><input type="date" name="from" value="${from}"></div><div><label>To</label><input type="date" name="to" value="${to}"></div>
        ${kind === 'history' ? html`<div class="grow"><label>Employee</label><select name="staff_id">${staffOptions(staffId, { filter: () => true })}</select></div>` : ''}
        <div><button class="btn primary">Show</button></div>
        <div class="btn-row"><button type="button" class="btn small" data-range="thismonth">This month</button><button type="button" class="btn small" data-range="lastmonth">Last month</button><button type="button" class="btn small" data-range="week">This week</button></div>
      </form></div></div>
      <div class="panel"><div class="panel-head"><h2>${REPORTS.find((r) => r[0] === kind)[1]}</h2><span class="muted small">${fmtDate(from)} – ${fmtDate(to)}</span></div>
        ${err ? html`<div class="panel-body"><div class="err">${err}</div></div>` : kind === 'history' && !staffId ? html`<div class="panel-body muted">Choose an employee.</div>`
          : table(defs.heads, body.map((cells, i) => html`<tr class="${kind === 'coverage' && rows[i].short ? 'rm-shortrow' : ''}">${cells.map((c) => html`<td>${c}</td>`)}</tr>`), 'Nothing in this period.')}</div>`.s;
    const f = $('form.filters', view);
    f.onsubmit = (e) => { e.preventDefault(); location.hash = `#/rm-reports?${new URLSearchParams([...new FormData(f)].filter(([, v]) => v))}`; };
    f.elements.kind.onchange = () => f.requestSubmit();
    $$('[data-range]', view).forEach((b) => b.onclick = () => {
      const t = today();
      const first = (iso) => iso.slice(0, 8) + '01';
      const last = (iso) => addDays(first(addDays(first(iso), 32)), -1);
      if (b.dataset.range === 'thismonth') { f.from.value = first(t); f.to.value = last(t); }
      if (b.dataset.range === 'lastmonth') { const p = addDays(first(t), -1); f.from.value = first(p); f.to.value = p; }
      if (b.dataset.range === 'week') { f.from.value = sundayOf(t); f.to.value = addDays(sundayOf(t), 6); }
      f.requestSubmit();
    });
    $('#xls', view).onclick = () => downloadExcel(`ihc-roster-${kind}-${from}-to-${to}.xlsx`, defs.heads, body, { title: REPORTS.find((r) => r[0] === kind)[1], period: `${fmtDate(from)} – ${fmtDate(to)}` });
  };
  const auditText = (d) => {
    if (!d || typeof d !== 'object') return '';
    const parts = [];
    if (d.staff) parts.push(d.staff);
    if (d.date) parts.push(d.date);
    if (d.before && d.after && Array.isArray(d.before)) parts.push(`${d.before.join('/') || 'empty'} → ${d.after.join('/') || 'empty'}`);
    if (d.from && d.to && typeof d.from === 'string' && d.to.length < 12) parts.push(`${d.from} → ${d.to}`);
    if (d.ref) parts.push(d.ref);
    if (d.override_reason) parts.push(`Reason: ${d.override_reason}`);
    if (d.reason) parts.push(`Reason: ${d.reason}`);
    if (d.copied != null) parts.push(`${d.copied} copied`);
    if (d.removed != null) parts.push(`${d.removed} removed`);
    if (d.assigned != null) parts.push(`${d.assigned} assigned, ${d.unfilled} unfilled`);
    if (d.retrospective) parts.push('retrospective');
    if (!parts.length) parts.push(JSON.stringify(d).slice(0, 160));
    return parts.join(' · ');
  };

  // ================================================================== SETUP
  PAGES['rm-setup'] = async (view, { query }) => {
    await loadL();
    const tab = query.get('tab') || 'staff';
    const deptFilter = query.get('dept') || '';
    const deptOpts = () => L.departments.map((d) => [d.id, d.name + (d.active ? '' : ' (inactive)')]);
    const F = {
      staff: [{ k: 'staff_code', label: 'Staff ID', req: true }, { k: 'full_name', label: 'Full name', req: true }, { k: 'department_id', label: 'Department', type: 'select', req: true, options: deptOpts },
        { k: 'designation', label: 'Designation' }, { k: 'contact', label: 'Contact number' }, { k: 'start_date', label: 'Employment start date', type: 'date' },
        { k: 'status', label: 'Status', type: 'select', blank: false, def: 'active', options: () => Object.entries(STAFF_STATUS).map(([k, v]) => [k, v[0]]) }, { k: 'sort_order', label: 'Order in lists', type: 'number', def: 0 },
        { k: 'notes', label: 'Notes', type: 'textarea', full: true }, { k: 'restrictions', label: 'Scheduling restrictions', type: 'textarea', full: true, hint: 'For your information. To block dates or shifts, use Leave & availability.' }],
      departments: [{ k: 'name', label: 'Name', req: true }, { k: 'sort_order', label: 'Order', type: 'number', def: 0 }, { k: 'active', label: 'Active', type: 'check', def: true }],
      shifts: [{ k: 'department_id', label: 'Department', type: 'select', req: true, options: deptOpts }, { k: 'code', label: 'Abbreviation', req: true, hint: 'e.g. M, E, N, F' }, { k: 'name', label: 'Name', req: true },
        { k: 'start_time', label: 'Start', type: 'time', req: true }, { k: 'end_time', label: 'End', type: 'time', req: true, hint: 'An end time earlier than the start means it ends the next day.' },
        { k: 'color', label: 'Colour', type: 'color', def: '#a9d18e' }, { k: 'sort_order', label: 'Order', type: 'number', def: 0 }, { k: 'active', label: 'Active', type: 'check', def: true },
        { k: 'weekdays', label: 'Days it applies (none ticked = every day)', type: 'days', full: true }],
      requirements: [{ k: 'department_id', label: 'Department', type: 'select', req: true, options: deptOpts }, { k: 'shift_type_id', label: 'Shift', type: 'select', req: true, options: () => L.shifts.map((s) => [s.id, `${deptName(s.department_id)} · ${s.code} ${s.start_time}–${s.end_time}`]) },
        { k: 'day_type', label: 'Day type', type: 'select', blank: false, def: 'all', options: () => DAY_TYPES }, { k: 'min_staff', label: 'Minimum staff', type: 'number', req: true, def: 1 }, { k: 'max_staff', label: 'Maximum staff (optional)', type: 'number' }],
      leave_types: [{ k: 'code', label: 'Code', req: true, hint: 'Shown in the roster, e.g. AL' }, { k: 'name', label: 'Name', req: true }, { k: 'active', label: 'Active', type: 'check', def: true }],
    };
    F.requirements.del = true;
    const tabs = [['staff', 'Staff'], ['departments', 'Departments'], ['shifts', 'Shifts'], ['requirements', 'Staffing levels'], ['leave_types', 'Leave types'], ['rules', 'Working-time rules']];
    let content;
    if (tab === 'rules') {
      const s = L.settings;
      content = html`<div class="panel-body"><p class="small muted">Set these to the health centre’s approved policies. They are used for warnings and by the generator; nothing here is a legal limit.</p>
        <form class="form-grid" id="rules">
          <div><label>Minimum rest between shifts (hours)</label><input type="number" name="min_rest_hours" value="${s.min_rest_hours}" min="0" step="1"></div>
          <div><label>Maximum working days in a row</label><input type="number" name="max_consecutive_days" value="${s.max_consecutive_days}" min="1" step="1"></div>
          <div><label>Maximum nights in a row</label><input type="number" name="max_consecutive_nights" value="${s.max_consecutive_nights}" min="1" step="1"></div>
          <div><label>Maximum hours per week</label><input type="number" name="max_weekly_hours" value="${s.max_weekly_hours}" min="1" step="1"></div>
          <div><label>Warn when night shifts differ by (per person, per week)</label><input type="number" name="fairness_spread" value="${s.fairness_spread}" min="1" step="1"></div>
          <div><label class="check" style="margin-top:24px"><input type="checkbox" name="no_day_shift_after_night" ${s.no_day_shift_after_night === true ? raw('checked') : ''}> No Morning/Evening the day after a Night</label></div>
          <div class="full">${L.can_edit ? html`<button class="btn primary">Save rules</button>` : ''}</div></form></div>`;
    } else {
      const { rows } = await GET(`/rm/data/${tab}`);
      const list = deptFilter && rows[0] && 'department_id' in rows[0] ? rows.filter((r) => String(r.department_id) === deptFilter) : rows;
      const cols = {
        staff: [['Staff ID', (r) => r.staff_code], ['Name', (r) => html`<strong>${r.full_name}</strong>`], ['Department', (r) => deptName(r.department_id)], ['Designation', (r) => r.designation || ''], ['Contact', (r) => r.contact || ''], ['Started', (r) => r.start_date ? fmtDate(r.start_date) : ''], ['Status', (r) => badge(STAFF_STATUS[r.status])]],
        departments: [['Department', (r) => html`<strong>${r.name}</strong>`], ['Staff', (r) => L.staff.filter((s) => s.department_id === r.id && s.status === 'active').length], ['Shifts', (r) => L.shifts.filter((s) => s.department_id === r.id && s.active).map((s) => s.code).join(', ')], ['Active', (r) => r.active ? badge(['Active', 'ok']) : badge(['Inactive', ''])]],
        shifts: [['Department', (r) => deptName(r.department_id)], ['Shift', (r) => html`<span class="rm-chip" style="background:${r.color || '#e7e6e6'}">${r.code}</span> ${r.name}`], ['Time', (r) => `${r.start_time}–${r.end_time}`], ['Hours', (r) => hoursOf(r) + (crosses(r) ? ' (crosses midnight)' : '')], ['Days', (r) => r.weekdays?.length ? r.weekdays.map((d) => WD3[d]).join(', ') : 'Every day'], ['Active', (r) => r.active ? '✓' : '—']],
        requirements: [['Department', (r) => deptName(r.department_id)], ['Shift', (r) => shiftLabel(r.shift_type_id)], ['Day type', (r) => DAY_TYPES.find((d) => d[0] === r.day_type)[1]], ['Minimum', (r) => r.min_staff], ['Maximum', (r) => r.max_staff ?? '—']],
        leave_types: [['Code', (r) => html`<strong>${r.code}</strong>`], ['Name', (r) => r.name], ['Active', (r) => r.active ? '✓' : '—']],
      }[tab];
      content = html`${['staff', 'shifts', 'requirements'].includes(tab) ? html`<div class="panel-body" style="padding-bottom:0"><select id="df" style="width:auto"><option value="">All departments</option>${L.departments.map((d) => html`<option value="${d.id}" ${String(d.id) === deptFilter ? raw('selected') : ''}>${d.name}</option>`)}</select></div>` : ''}
        ${table([...cols.map((c) => c[0]), ''], list.map((r) => html`<tr>${cols.map((c) => html`<td>${c[1](r)}</td>`)}<td>${L.can_edit ? html`<button class="btn small" data-edit="${r.id}">Edit</button>` : ''}</td></tr>`))}`;
      view._rows = rows;
    }
    view.innerHTML = html`${pageHead('Roster setup', 'Departments, staff, shifts, staffing levels and rules — change them any time without software changes.', L.can_edit && tab !== 'rules' ? html`<button class="btn primary" id="add">+ Add</button>` : '')}
      <div class="panel"><div class="panel-head">${tabsHtml(tabs, tab)}</div>${content}</div>
      ${tab === 'requirements' ? html`<p class="small muted" style="margin-top:10px">The starting numbers are the examples from the PRD. Please confirm the real minimum for each department and shift.</p>` : ''}`.s;
    $$('[data-tab]', view).forEach((b) => b.onclick = () => { location.hash = `#/rm-setup?tab=${b.dataset.tab}`; });
    if ($('#df', view)) $('#df', view).onchange = (e) => { location.hash = `#/rm-setup?tab=${tab}${e.target.value ? `&dept=${e.target.value}` : ''}`; };
    if (!L.can_edit) return;
    if (tab === 'rules') {
      $('#rules', view).onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => {
        await PUT('/rm/settings', { min_rest_hours: f.min_rest_hours.value, max_consecutive_days: f.max_consecutive_days.value, max_consecutive_nights: f.max_consecutive_nights.value,
          max_weekly_hours: f.max_weekly_hours.value, fairness_spread: f.fairness_spread.value, no_day_shift_after_night: f.no_day_shift_after_night.checked });
        toast('Rules saved', 'ok'); }); };
      return;
    }
    const title = { staff: 'staff member', departments: 'department', shifts: 'shift', requirements: 'staffing level', leave_types: 'leave type' }[tab];
    const nextCode = () => `IHC-${String(L.staff.length + 1).padStart(3, '0')}`;
    $('#add', view).onclick = () => {
      const m = recordModal({ title: `Add ${title}`, entity: tab, fields: F[tab], onSaved: route, wide: tab === 'staff' || tab === 'shifts', row: tab === 'staff' ? { staff_code: nextCode(), department_id: deptFilter || '' } : deptFilter ? { department_id: deptFilter } : null });
      if (tab === 'requirements') linkShiftSelect(m);
    };
    $$('[data-edit]', view).forEach((b) => b.onclick = () => {
      const m = recordModal({ title: `Edit ${title}`, entity: tab, fields: F[tab], row: view._rows.find((r) => r.id === +b.dataset.edit), onSaved: route, wide: tab === 'staff' || tab === 'shifts' });
      if (tab === 'requirements') linkShiftSelect(m);
    });
    function linkShiftSelect(m) {
      const f = $('form', m.el);
      const sync = () => { const cur = f.elements.shift_type_id.value; f.elements.shift_type_id.innerHTML = html`<option value="">—</option>${L.shifts.filter((s) => !f.elements.department_id.value || String(s.department_id) === f.elements.department_id.value).map((s) => html`<option value="${s.id}" ${String(s.id) === cur ? raw('selected') : ''}>${s.code} ${s.start_time}–${s.end_time}</option>`)}`.s; };
      f.elements.department_id.onchange = sync; sync();
    }
  };
}
