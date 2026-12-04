-- Foreign / local worker on each staff member (foreign workers get 1 day off a week in roster auto-fill)
alter table roster_staff add column if not exists foreign_worker boolean not null default false;
