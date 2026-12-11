-- Staff module: Permanent / Temporary for each staff member (Local / Foreign is the existing foreign_worker column).
-- Adds one column. Existing staff start as Permanent; nothing else is changed or deleted.
alter table roster_staff add column if not exists employment text not null default 'permanent';
alter table roster_staff drop constraint if exists roster_staff_employment_check;
alter table roster_staff add constraint roster_staff_employment_check check (employment in ('permanent', 'temporary'));
select count(*) as staff, count(*) filter (where employment = 'permanent') as permanent,
       count(*) filter (where employment = 'temporary') as temporary, count(*) filter (where foreign_worker) as foreign_staff
from roster_staff;
