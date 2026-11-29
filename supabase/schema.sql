-- =====================================================================
-- Inguraidhoo Health Center - Inventory: database setup for SUPABASE
-- Run this ONCE in Supabase: SQL Editor -> New query -> paste -> Run.
-- (Same tables as netlify/database/migrations, plus Supabase lockdown.)
-- =====================================================================


-- Use Maldives time so "today" and expiry checks match the island's date
do $$
begin
  execute format('alter database %I set timezone = %L', current_database(), 'Indian/Maldives');
exception when others then
  begin
    execute format('alter role %I set timezone = %L', current_user, 'Indian/Maldives');
  exception when others then null;
  end;
end $$;

-- ---------- Staff & sessions ----------
create table users (
  id            serial primary key,
  username      text not null unique,
  full_name     text not null,
  designation   text,
  role          text not null check (role in ('admin','storekeeper','staff','viewer')),
  password_hash text not null,
  active        boolean not null default true,
  must_change_password boolean not null default false,
  failed_logins integer not null default 0,
  locked_until  timestamptz,
  last_login_at timestamptz,
  created_at    timestamptz not null default now()
);

create table sessions (
  token_hash  text primary key,
  user_id     integer not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_user_idx on sessions(user_id);

-- ---------- Settings ----------
create table settings (
  key   text primary key,
  value text not null
);
insert into settings(key, value) values
  ('center_name', 'Inguraidhoo Health Center'),
  ('center_address', 'Inguraidhoo, Raa Atoll, Maldives'),
  ('expiry_warning_days', '90');

-- ---------- Master data ----------
create table categories (
  id    serial primary key,
  name  text not null unique,
  kind  text not null check (kind in ('medicine','consumable','equipment','lab','office'))
);

insert into categories(name, kind) values
  ('Tablets & Capsules', 'medicine'),
  ('Syrups & Suspensions', 'medicine'),
  ('Injections & Infusions', 'medicine'),
  ('Ointments, Creams & Drops', 'medicine'),
  ('Vaccines', 'medicine'),
  ('Emergency Drugs', 'medicine'),
  ('Dressings & Bandages', 'consumable'),
  ('Syringes, Needles & Cannulas', 'consumable'),
  ('Gloves & PPE', 'consumable'),
  ('Sutures & Surgical Items', 'consumable'),
  ('Medical Equipment', 'equipment'),
  ('Furniture', 'equipment'),
  ('Lab Reagents & Kits', 'lab'),
  ('Lab Consumables', 'lab'),
  ('Stationery & Forms', 'office'),
  ('Cleaning & Housekeeping', 'office');

create table departments (
  id     serial primary key,
  name   text not null unique,
  active boolean not null default true
);
insert into departments(name) values
  ('OPD'), ('Emergency'), ('Pharmacy'), ('Laboratory'), ('Dressing Room'),
  ('Maternal & Child Health'), ('Dental'), ('Inpatient / Observation'),
  ('Public Health'), ('Administration');

create table suppliers (
  id         serial primary key,
  name       text not null unique,
  contact    text,
  phone      text,
  email      text,
  notes      text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table items (
  id            serial primary key,
  code          text not null unique,
  name          text not null,
  category_id   integer not null references categories(id),
  unit          text not null default 'pcs',
  dosage_form   text,
  strength      text,
  reorder_level numeric(12,2) not null default 0 check (reorder_level >= 0),
  track_expiry  boolean not null default false,
  storage_location text,
  notes         text,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index items_category_idx on items(category_id);

-- Stock is held per batch (lot). Items without expiry use a single batch.
create table batches (
  id          serial primary key,
  item_id     integer not null references items(id) on delete cascade,
  batch_no    text not null default '',
  expiry_date date,
  qty         numeric(12,2) not null default 0 check (qty >= 0),
  unit_cost   numeric(12,2),
  supplier_id integer references suppliers(id),
  received_at timestamptz not null default now()
);
create index batches_item_idx on batches(item_id);
create index batches_expiry_idx on batches(expiry_date) where qty > 0;

-- Ledger of every stock change. qty is signed: + into stock, - out of stock.
create table movements (
  id            bigserial primary key,
  created_at    timestamptz not null default now(),
  movement_date date not null default current_date,
  type          text not null check (type in ('receive','issue','adjust','dispose','return')),
  item_id       integer not null references items(id),
  batch_id      integer references batches(id) on delete set null,
  qty           numeric(12,2) not null check (qty <> 0),
  balance_after numeric(12,2),
  department_id integer references departments(id),
  supplier_id   integer references suppliers(id),
  reference     text,
  reason        text,
  note          text,
  user_id       integer references users(id)
);
create index movements_item_idx on movements(item_id, created_at desc);
create index movements_date_idx on movements(movement_date);

-- ---------- Equipment / assets register ----------
create table assets (
  id             serial primary key,
  asset_tag      text not null unique,
  name           text not null,
  category_id    integer references categories(id),
  model          text,
  serial_no      text,
  manufacturer   text,
  department_id  integer references departments(id),
  location       text,
  status         text not null default 'in_use'
                 check (status in ('in_use','in_store','under_repair','out_of_order','condemned')),
  condition      text,
  purchase_date  date,
  purchase_cost  numeric(12,2),
  supplier_id    integer references suppliers(id),
  warranty_until date,
  last_service_date date,
  next_service_date date,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table asset_logs (
  id         bigserial primary key,
  asset_id   integer not null references assets(id) on delete cascade,
  created_at timestamptz not null default now(),
  event      text not null,
  note       text,
  user_id    integer references users(id)
);
create index asset_logs_asset_idx on asset_logs(asset_id, created_at desc);

-- ---------- Supabase lockdown ----------
-- The app talks to the database only through its own server function
-- (as the "postgres" owner). Block Supabase's public REST/GraphQL API
-- from these tables: enable RLS with no policies and revoke API roles.
do $$
declare t text;
begin
  foreach t in array array['users','sessions','settings','categories','departments','suppliers',
                           'items','batches','movements','assets','asset_logs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke usage, select on all sequences in schema public from anon, authenticated;

-- Duty roster tables live in supabase/roster.sql — run that file next.
