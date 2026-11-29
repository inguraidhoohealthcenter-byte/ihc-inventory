-- =====================================================================
-- IHC Inventory — move Drivers into their own duty roster
-- Safe to run more than once.
-- =====================================================================

-- 1. Allow the new 'drivers' roster
alter table roster_sections drop constraint if exists roster_sections_section_check;
alter table roster_staff    drop constraint if exists roster_staff_section_check;
alter table roster_entries  drop constraint if exists roster_entries_section_check;
alter table roster_sections add constraint roster_sections_section_check check (section in ('hca','drivers','nurses','doctors'));
alter table roster_staff    add constraint roster_staff_section_check    check (section in ('hca','drivers','nurses','doctors'));
alter table roster_entries  add constraint roster_entries_section_check  check (section in ('hca','drivers','nurses','doctors'));

-- 2. Move the drivers, their shifts and the two on-call rows
update roster_entries e set section = 'drivers'
  from roster_staff s
 where e.section = 'hca' and e.row_key = 's' || s.id and s.section = 'hca' and s.designation ilike '%driver%';
update roster_staff set section = 'drivers' where section = 'hca' and designation ilike '%driver%';
update roster_entries set section = 'drivers' where section = 'hca' and row_key in ('xoc1','xoc2');

-- 3. Health Care Attendants: drop the on-call rows from its settings (if settings were saved),
--    use the new title, and the same Duty Count rows as Nurses
update roster_sections
   set config = jsonb_set(config, '{extras}',
         coalesce((select jsonb_agg(x) from jsonb_array_elements(config->'extras') x where x->>'key' not in ('xoc1','xoc2')), '[]'::jsonb))
 where section = 'hca' and config ? 'extras';
update roster_sections set config = config - 'title' where section = 'hca' and config->>'title' ilike '%drivers%';
insert into roster_sections(section, config) values ('hca', '{}'::jsonb) on conflict (section) do nothing;
update roster_sections
   set config = config || '{"count_rows":[{"code":"M, M*","label":"M & M* (08:00 – 16:00)"},{"code":"E, E*","label":"E & E* (16:00 – 00:00)"},{"code":"N, N*","label":"N & N* (00:00 – 08:00)"}]}'::jsonb,
       updated_at = now()
 where section = 'hca';
