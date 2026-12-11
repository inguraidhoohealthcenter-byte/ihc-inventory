-- =====================================================================
-- IHC Inventory — Finance: petty cash, budget and staff fund.
-- Adds two NEW tables only. Nothing existing is changed or deleted.
-- Safe to run more than once.
-- =====================================================================

-- Every movement of money: money in, money out. Payment vouchers add their own lines
-- (one per GL code, linked by pv_no) and replace them when the voucher is saved again.
create table if not exists fund_entries (
  id          serial primary key,
  fund        text not null check (fund in ('petty', 'budget', 'staff')),
  direction   text not null check (direction in ('in', 'out')),
  entry_date  date not null,
  amount      numeric(14,2) not null check (amount > 0),
  description text,
  gl_code     text,
  pv_no       text,
  staff_id    integer references roster_staff(id) on delete set null,
  period      text,                       -- staff fund contributions: the month, 'YYYY-MM'
  created_by  integer references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists fund_entries_fund_date_idx on fund_entries (fund, entry_date);
create index if not exists fund_entries_pv_idx on fund_entries (pv_no);
create index if not exists fund_entries_staff_idx on fund_entries (staff_id, period);

-- Budget given to the health centre: one amount per GL code per year
create table if not exists budget_allocations (
  id          serial primary key,
  year        integer not null,
  gl_code     text not null,
  amount      numeric(14,2) not null check (amount >= 0),
  note        text,
  updated_by  integer references users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  unique (year, gl_code)
);

-- Only the app's server reads these tables (not the public API)
alter table fund_entries enable row level security;
alter table budget_allocations enable row level security;
revoke all on table fund_entries, budget_allocations from anon, authenticated;
revoke all on sequence fund_entries_id_seq, budget_allocations_id_seq from anon, authenticated;

select 'fund_entries' as new_table, count(*) as rows from fund_entries
union all select 'budget_allocations', count(*) from budget_allocations;
