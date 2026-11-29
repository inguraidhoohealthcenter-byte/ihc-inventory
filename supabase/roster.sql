-- =====================================================================
-- IHC Inventory — Duty roster module
-- Safe to run more than once.
-- =====================================================================

alter table users add column if not exists can_edit_roster boolean not null default false;

-- Per-roster settings: title, extra rows (break release / on-call),
-- legend boxes and the three signature blocks.
create table if not exists roster_sections (
  section    text primary key check (section in ('hca','nurses','doctors')),
  config     jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- People on the rosters (not the same as app sign-in accounts).
create table if not exists roster_staff (
  id          serial primary key,
  section     text not null check (section in ('hca','nurses','doctors')),
  designation text not null,
  name        text not null,
  sort_order  integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists roster_staff_section_idx on roster_staff(section, sort_order, id);

-- One cell of a roster. row_key is 's<staff id>' for a person, or 'x…' for an extra row.
create table if not exists roster_entries (
  section    text not null check (section in ('hca','nurses','doctors')),
  row_key    text not null,
  duty_date  date not null,
  value      text not null,
  updated_by integer references users(id),
  updated_at timestamptz not null default now(),
  primary key (section, row_key, duty_date)
);
create index if not exists roster_entries_date_idx on roster_entries(section, duty_date);

-- Lock the new tables away from Supabase's public API (the app uses its own server).
do $$
declare t text;
begin
  foreach t in array array['roster_sections','roster_staff','roster_entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke usage, select on all sequences in schema public from anon, authenticated;

-- ---------- Starting staff lists and the 22–28 Nov 2026 rosters ----------
do $$
declare
  wk date := date '2026-11-22';
  r record;
  sid integer;
  i integer;
begin
  if exists (select 1 from roster_staff) then return; end if;

  for r in select * from (values
    ('hca',    'Health Care Attendants', 'Amaal Abdul Rahman',         10, array['OFF','M','M','E','E','OFF','N']),
    ('hca',    'Health Care Attendants', 'Aminath Zidna',              20, array['E','E','E','OFF','N','N','M']),
    ('hca',    'Health Care Attendants', 'Nazfa Hassan',               30, array['N','N','OFF','M','M','E','E']),
    ('hca',    'Health Care Attendants', 'Fathimath Jazuly',           40, array['E','E','M','M','OFF*','M','M']),
    ('hca',    'Health Care Attendants', 'Mariyam Ali Manik',          50, array['M','OFF','N','N','E','E','E']),
    ('hca',    'Health Care Attendants', 'Shahudha Easa Fulhu',        60, array['AL','AL','AL','AL','AL','AL','AL']),
    ('hca',    'Drivers',                'Hussain Abdul Rahman',       70, array['M','M','M','M','M','ONCALL','M']),
    ('hca',    'Drivers',                'Mohamed Irushaadhu',         80, array['AL','AL','AL','AL','AL','AL','AL']),
    ('nurses', 'Clinical Nurse',         'Fathimath Ali',              10, array['OFF','N','N','OFF','M*','M*','E*']),
    ('nurses', 'Registered Nurses',      'Sunitha Soman',              20, array['E','E*','OFF','M','M','M','OFF©']),
    ('nurses', 'Registered Nurses',      'Aishath Sakhava',            30, array['OFF','M*','M','M*','OFF','M','M*']),
    ('nurses', 'Registered Nurses',      'Mohamed Rishwan',            40, array['M','OFF','M','E*','OFF®','E','E']),
    ('nurses', 'Registered Nurses',      'Sreelekha Thankappan Nair',  50, array['M*','E','OFF©','E','E*','OFF','M']),
    ('nurses', 'Registered Nurses',      'Fathimath Javaadha',         60, array['M','E','OFF','N','N','OFF©','M']),
    ('nurses', 'Registered Nurses',      'Shilpa Varghese',            70, array['N','OFF','E*','E','E','E*','OFF']),
    ('nurses', 'Registered Nurses',      'Aishath Zeena',              80, array['E*','OFF©','M*','M','OFF','N','N']),
    ('nurses', 'Registered Nurses',      'Solomon Iranna Patil',       90, array['OFF®','M','E','OFF©','E','E','E']),
    ('nurses', 'Enrolled Nurse',         'Fathimath Abdul Rahmaan',   100, array['OFF','M','E','OFF','M','M','E'])
  ) as v(section, designation, name, sort_order, days) loop
    insert into roster_staff(section, designation, name, sort_order)
      values (r.section, r.designation, r.name, r.sort_order) returning id into sid;
    for i in 1..7 loop
      insert into roster_entries(section, row_key, duty_date, value)
        values (r.section, 's' || sid, wk + (i - 1), r.days[i]);
    end loop;
  end loop;

  -- Break release and driver on-call rows (Duty Roster B)
  insert into roster_entries(section, row_key, duty_date, value) values
    ('hca','xbr1', date '2026-11-24','Zidna - N'),
    ('hca','xbr1', date '2026-11-25','Amaal - N'),
    ('hca','xbr1', date '2026-11-26','Mariyam - N'),
    ('hca','xbr1', date '2026-11-27','Nazfa - M'),
    ('hca','xbr2', date '2026-11-24','Jazly - E'),
    ('hca','xbr2', date '2026-11-25','Nazfa - E'),
    ('hca','xoc1', date '2026-11-27','Hussain'),
    ('hca','xoc1', date '2026-11-28','Hussain');
  for i in 0..6 loop
    insert into roster_entries(section, row_key, duty_date, value) values ('hca','xoc2', wk + i, 'Hussain');
  end loop;
end $$;
