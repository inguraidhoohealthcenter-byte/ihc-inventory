-- Staff who are not on a duty roster (e.g. pharmacist, admin officers) can be kept in the leave balance.
-- They are stored with section 'other'; their leave is recorded by date range from the Leave balance page.
alter table roster_staff drop constraint if exists roster_staff_section_check;
alter table roster_staff add constraint roster_staff_section_check check (section in ('hca','nurses','doctors','other'));
alter table roster_entries drop constraint if exists roster_entries_section_check;
alter table roster_entries add constraint roster_entries_section_check check (section in ('hca','nurses','doctors','other'));
