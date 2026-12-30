-- Migration 025: Retire drawing rename queue automation.
--
-- Migration 008 remains immutable for databases that have already recorded it.
-- Dropping the table also removes its status index and notification trigger.

DROP TABLE IF EXISTS rename_queue CASCADE;
