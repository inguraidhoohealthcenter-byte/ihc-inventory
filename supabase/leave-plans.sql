-- =====================================================================
-- IHC Inventory — Leave plan: planned leave for each staff member, with approval.
-- Adds ONE new table only. Nothing existing is changed or deleted.
-- Safe to run more than once.
-- =====================================================================
create table if not exists leave_plans (
  id          serial primary key,
  staff_id    integer not null references roster_staff(id) on delete cascade,
  code        text not null,                 -- AL, SL, FRL, NPL ... (leave type code)
  date_from   date not null,
  date_to     date not null check (date_to >= date_from),
  status      text not null default 'requested' check (status in ('requested', 'approved', 'rejected')),
  note        text,
  created_by  integer references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  decided_by  integer references users(id) on delete set null,
  decided_at  timestamptz
);
create index if not exists leave_plans_dates_idx on leave_plans (date_from, date_to);
create index if not exists leave_plans_staff_idx on leave_plans (staff_id);

-- Only the app's server reads this table (not the public API)
alter table leave_plans enable row level security;
revoke all on leave_plans from anon, authenticated;

select count(*) as leave_plans from leave_plans;
