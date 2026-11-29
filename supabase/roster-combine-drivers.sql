-- =====================================================================
-- IHC Inventory — put Drivers back into the Health Care Attendants roster
-- (one roster: "Health Care Attendants & Drivers"). Safe to run more than once.
-- =====================================================================

-- 1. Move the drivers, their shifts and the on-call rows back
update roster_entries set section = 'hca' where section = 'drivers';
update roster_staff   set section = 'hca' where section = 'drivers';

-- 2. If the Attendants roster settings were saved, add the on-call rows and the Driver
--    legend back (only when they are missing) and use the combined title.
update roster_sections
   set config = jsonb_set(config, '{extras}', (config->'extras') || coalesce((
         select jsonb_agg(x) from jsonb_array_elements('[
           {"key":"xoc1","label":"ONCALL  16:00 - 08:00","after":"Drivers"},
           {"key":"xoc2","label":"ONCALL  00:00 - 08:00","after":"Drivers"}]'::jsonb) x
          where not exists (select 1 from jsonb_array_elements(config->'extras') e where e->>'key' = x->>'key')), '[]'::jsonb))
 where section = 'hca' and jsonb_typeof(config->'extras') = 'array';

update roster_sections
   set config = jsonb_set(config, '{legend}', (config->'legend') ||
         '[{"title":"Driver","lines":["M - Morning (08:00 - 16:00)","E - Evening (16:00 - 00:00)","N - Night (00:00 - 08:00)","HOLIDAY ONCALL: 24HRS"]}]'::jsonb)
 where section = 'hca' and jsonb_typeof(config->'legend') = 'array'
   and not exists (select 1 from jsonb_array_elements(config->'legend') b where b->>'title' ilike 'driver%');

update roster_sections set config = config - 'title'
 where section = 'hca' and config ? 'title' and config->>'title' not ilike '%driver%';

update roster_sections set updated_at = now() where section = 'hca';

-- 3. Check: should show no rows left in the old Drivers roster
select (select count(*) from roster_staff where section = 'drivers')   as drivers_staff_left,
       (select count(*) from roster_entries where section = 'drivers') as drivers_entries_left,
       (select count(*) from roster_staff where section = 'hca')       as attendants_and_drivers_staff;
