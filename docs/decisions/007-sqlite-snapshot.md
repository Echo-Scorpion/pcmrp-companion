# ADR 007 — SQLite snapshots for the original desktop

**Status** · Accepted for the local snapshot reader.

## Decision

Material expansion repeatedly asks for part, component and sales rows. A local SQLite snapshot allows these lookups to share one consistent view and avoids a separate source-file read for every component.

[SnapshotManager](../../python/pcmrp/snapshot.py) handles local storage and refresh. [SnapshotReader](../../python/pcmrp/snapshot_reader.py) presents the resulting rows to callers. Keep source snapshots separate from the local database that holds settings and overrides.

## Recovery and durability

The last complete snapshot can remain useful while a refresh is unavailable. Its age matters. Show the state of the source check and avoid treating a cached result as a successful refresh.

The snapshot uses write-ahead logging. Writers involved in source publication and observation recovery use SQLite’s `FULL` synchronous setting. This protects the ordering between durable publication and the acknowledgement held in another database. Other connections can retain their existing settings. Recovery must distinguish an unsuccessful publication from an observation-history failure after successful publication.

## Verification

Use the [atomic refresh checks](../../python/tests/test_snapshot_refresh_atomicity.py) and [observation recovery tests](../../python/tests/test_inventory_observation_recovery.py). Preserve a last successful snapshot, interrupt the next refresh, reopen the store and confirm which source and observations are visible.

The service-backed workspace has its own [generation publication](../../python/book_builder/service/source_publication.py) and database lifecycle.
