-- Keep the settings of an existing spaced definition, or rename the older definition in place.
DELETE FROM part_types
WHERE upper(trim(name)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY')
  AND name <> (
    SELECT name FROM part_types
    WHERE upper(trim(name)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY')
    ORDER BY CASE WHEN name='SUB ASSEMBLY' THEN 0 WHEN upper(trim(name))='SUB ASSEMBLY' THEN 1 ELSE 2 END, name
    LIMIT 1
  );
UPDATE part_types SET name='SUB ASSEMBLY'
WHERE name<>'SUB ASSEMBLY' AND upper(trim(name)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY');
UPDATE overrides SET ticket_type='SUB ASSEMBLY'
WHERE ticket_type<>'SUB ASSEMBLY' AND upper(trim(ticket_type)) IN ('SUB ASSEMBLY','SUB_ASSEMBLY')
  AND EXISTS (SELECT 1 FROM part_types WHERE name='SUB ASSEMBLY');
