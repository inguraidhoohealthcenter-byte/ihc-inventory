-- =====================================================================
-- IHC — Roster Manager (weekly roster system from the PRD v1.1)
-- New tables only (rm_*). The older "Duty roster" tables are untouched.
-- Safe to run more than once.
-- =====================================================================

create table if not exists rm_departments (
  id          serial primary key,
  name        text not null unique,
  active      boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists rm_staff (
  id            serial primary key,
  staff_code    text not null unique,
  full_name     text not null,
  department_id integer not null references rm_departments(id),
  designation   text,
  contact       text,
  start_date    date,
  status        text not null default 'active' check (status in ('active','inactive','on_leave','resigned')),
  notes         text,
  restrictions  text,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists rm_staff_dept_idx on rm_staff(department_id);

-- Shift definitions per department. weekdays: 0=Sunday … 6=Saturday; empty = every day.
create table if not exists rm_shift_types (
  id            serial primary key,
  department_id integer not null references rm_departments(id),
  code          text not null,
  name          text not null,
  start_time    time not null,
  end_time      time not null,
  weekdays      smallint[] not null default '{}',
  color         text,
  active        boolean not null default true,
  sort_order    integer not null default 0,
  unique (department_id, code)
);

-- Minimum / maximum staff per department + shift + day type ('all','sun'…'sat','holiday').
create table if not exists rm_requirements (
  id            serial primary key,
  department_id integer not null references rm_departments(id),
  shift_type_id integer not null references rm_shift_types(id),
  day_type      text not null default 'all' check (day_type in ('all','sun','mon','tue','wed','thu','fri','sat','holiday')),
  min_staff     integer not null default 1 check (min_staff >= 0),
  max_staff     integer check (max_staff is null or max_staff >= 0),
  unique (shift_type_id, day_type)
);

create table if not exists rm_leave_types (
  id      serial primary key,
  code    text not null unique,
  name    text not null,
  active  boolean not null default true
);

create table if not exists rm_periods (
  id          serial primary key,
  week_start  date not null unique check (extract(dow from week_start) = 0),
  week_end    date generated always as (week_start + 6) stored,
  status      text not null default 'draft' check (status in ('draft','review','published','locked','archived')),
  notes       text,
  created_by  integer references users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One row per staff + day + duty. kind: duty (a shift), off, leave.
create table if not exists rm_assignments (
  id             serial primary key,
  period_id      integer not null references rm_periods(id),
  staff_id       integer not null references rm_staff(id),
  duty_date      date not null,
  kind           text not null default 'duty' check (kind in ('duty','off','leave')),
  shift_type_id  integer references rm_shift_types(id),
  leave_type_id  integer references rm_leave_types(id),
  starts_at      timestamptz,
  ends_at        timestamptz,
  note           text,
  source         text not null default 'manual' check (source in ('manual','generated','copied','request')),
  override_reason text,
  updated_by     integer references users(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (kind <> 'duty' or shift_type_id is not null)
);
create unique index if not exists rm_assign_unique on rm_assignments(staff_id, duty_date, coalesce(shift_type_id, 0));
create index if not exists rm_assign_period_idx on rm_assignments(period_id);
create index if not exists rm_assign_date_idx on rm_assignments(duty_date);

create table if not exists rm_leave (
  id            serial primary key,
  staff_id      integer not null references rm_staff(id),
  leave_type_id integer not null references rm_leave_types(id),
  start_date    date not null,
  end_date      date not null check (end_date >= start_date),
  notes         text,
  status        text not null default 'approved' check (status in ('pending','approved','rejected','cancelled')),
  recorded_by   integer references users(id),
  recorded_at   timestamptz not null default now()
);
create index if not exists rm_leave_dates_idx on rm_leave(start_date, end_date);

create table if not exists rm_holidays (
  id              serial primary key,
  holiday_date    date not null,
  name            text not null,
  type            text not null default 'public',
  description     text,
  department_ids  integer[] not null default '{}',
  oncall_required boolean not null default true,
  rules           text,
  unique (holiday_date, name)
);

create table if not exists rm_availability (
  id            serial primary key,
  staff_id      integer not null references rm_staff(id),
  start_date    date not null,
  end_date      date not null check (end_date >= start_date),
  shift_type_id integer references rm_shift_types(id),
  note          text,
  created_at    timestamptz not null default now()
);

create table if not exists rm_requests (
  id              serial primary key,
  ref             text not null unique,
  received_date   date not null default current_date,
  type            text not null check (type in ('exchange','change','replacement')),
  staff_id        integer not null references rm_staff(id),
  other_staff_id  integer references rm_staff(id),
  orig_date       date not null,
  orig_shift_id   integer references rm_shift_types(id),
  req_date        date,
  req_shift_id    integer references rm_shift_types(id),
  reason          text,
  admin_notes     text,
  status          text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  decided_at      timestamptz,
  decided_by      integer references users(id),
  created_at      timestamptz not null default now()
);

create table if not exists rm_oncall (
  id              serial primary key,
  holiday_id      integer references rm_holidays(id),
  starts_at       timestamptz not null,
  ends_at         timestamptz not null check (ends_at > starts_at),
  driver_id       integer not null references rm_staff(id),
  replacement_id  integer references rm_staff(id),
  notes           text,
  source          text not null default 'manual',
  created_at      timestamptz not null default now()
);

create table if not exists rm_callouts (
  id          serial primary key,
  oncall_id   integer not null references rm_oncall(id),
  call_at     timestamptz not null,
  return_at   timestamptz,
  reason      text,
  notes       text,
  created_at  timestamptz not null default now()
);

create table if not exists rm_gen_runs (
  id          serial primary key,
  period_id   integer not null references rm_periods(id),
  department_ids integer[] not null default '{}',
  summary     jsonb not null default '{}',
  created_by  integer references users(id),
  created_at  timestamptz not null default now()
);

create table if not exists rm_audit (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  user_id     integer references users(id),
  action      text not null,
  entity      text not null,
  entity_id   text,
  details     jsonb not null default '{}'
);
create index if not exists rm_audit_at_idx on rm_audit(at desc);

create table if not exists rm_settings (
  key    text primary key,
  value  jsonb not null
);

-- Lock every rm_ table away from Supabase's public API (the app uses its own server).
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename like 'rm\_%' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke usage, select on all sequences in schema public from anon, authenticated;

-- ---------------------------------------------------------------- starting data
insert into rm_settings(key, value) values
  ('min_rest_hours', '8'),
  ('max_consecutive_days', '6'),
  ('max_consecutive_nights', '2'),
  ('max_weekly_hours', '48'),
  ('no_day_shift_after_night', 'true'),
  ('fairness_spread', '3')
on conflict (key) do nothing;

insert into rm_leave_types(code, name) values
  ('AL', 'Annual Leave'), ('ML', 'Medical Leave'), ('EL', 'Emergency Leave'), ('UL', 'Unpaid Leave')
on conflict (code) do nothing;

do $$
declare
  d record;
  dep_id integer;
begin
  if exists (select 1 from rm_departments) then return; end if;

  for d in select * from (values
    ('Nursing', 10), ('Doctors', 20), ('Translator', 30), ('Receptionist', 40),
    ('ASCO', 50), ('Attendants', 60), ('Drivers', 70), ('CSO', 80)
  ) as v(name, ord) loop
    insert into rm_departments(name, sort_order) values (d.name, d.ord) returning id into dep_id;
    if d.name = 'Doctors' then
      insert into rm_shift_types(department_id, code, name, start_time, end_time, weekdays, color, sort_order) values
        (dep_id, 'M', 'Morning', '08:00', '16:00', '{0,1,2,3,4,6}', '#a9d18e', 1),
        (dep_id, 'E', 'Evening', '16:00', '00:00', '{0,1,2,3,4,6}', '#9dc3e6', 2),
        (dep_id, 'F', 'Friday special', '14:00', '22:00', '{5}', '#f4b6c2', 3);
    else
      insert into rm_shift_types(department_id, code, name, start_time, end_time, color, sort_order) values
        (dep_id, 'M', 'Morning', '08:00', '16:00', '#a9d18e', 1),
        (dep_id, 'E', 'Evening', '16:00', '00:00', '#9dc3e6', 2),
        (dep_id, 'N', 'Night', '00:00', '08:00', '#b4a7d6', 3);
    end if;
    -- illustrative minimum staffing from the PRD (to be confirmed by the health centre)
    insert into rm_requirements(department_id, shift_type_id, day_type, min_staff)
      select dep_id, s.id, 'all',
             case when d.name = 'Nursing' then 2 else 1 end
        from rm_shift_types s where s.department_id = dep_id and s.code in ('M','E','N','F');
  end loop;

  -- staff from the existing duty roster
  insert into rm_staff(staff_code, full_name, department_id, designation, sort_order)
  select 'IHC-' || lpad(row_number() over (order by dep.sort_order, rs.sort_order, rs.id)::text, 3, '0'),
         rs.name, dep.id, rs.designation, rs.sort_order
    from roster_staff rs
    join rm_departments dep on dep.name = case rs.section
           when 'nurses' then 'Nursing' when 'hca' then 'Attendants' when 'drivers' then 'Drivers' when 'doctors' then 'CSO' end
   where rs.active;
end $$;
