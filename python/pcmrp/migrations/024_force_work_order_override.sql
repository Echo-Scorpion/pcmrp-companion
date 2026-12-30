-- Migration 024: Reserved no-op migration.
-- force_work_order was retired before release, but the version is retained so
-- existing databases at v24 remain schema-compatible with the app.

SELECT 1;
