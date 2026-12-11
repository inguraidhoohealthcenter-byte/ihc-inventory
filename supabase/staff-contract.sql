-- Contract employees: a third employment type with contract start / end dates.
-- Adds two date columns and allows 'contract'. Nothing existing is changed or deleted.
alter table roster_staff add column if not exists contract_start date;
alter table roster_staff add column if not exists contract_end date;
alter table roster_staff drop constraint if exists roster_staff_employment_check;
alter table roster_staff add constraint roster_staff_employment_check check (employment in ('permanent', 'temporary', 'contract'));
alter table roster_staff drop constraint if exists roster_staff_contract_dates_check;
alter table roster_staff add constraint roster_staff_contract_dates_check check (contract_end is null or contract_start is null or contract_end >= contract_start);
select count(*) as staff, count(*) filter (where employment = 'contract') as contract, count(contract_start) as with_contract_dates from roster_staff;
