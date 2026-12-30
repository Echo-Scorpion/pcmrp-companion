# ADR 008 — Compose the snapshot reader

**Status** · Accepted.

## Decision

[SnapshotReader](../../python/pcmrp/snapshot_reader.py) wraps a [SnapshotManager](../../python/pcmrp/snapshot.py). It exposes familiar operations such as `get_part` and `get_bom_components` to callers that also work with the [DBF reader](../../python/pcmrp/reader.py).

The adapter translates SQLite fields to the source keys expected by planning and document code. Keeping that translation at the edge avoids coupling a SQLite reader to DBF file discovery, table caches or source paths.

## Consequences

A caller can work with either reader when it uses their common operations. The two implementations still need matching semantics. When adding a field, verify its type, default, key spelling and handling of missing rows. A component lookup also needs consistent effectivity dates.

Use a small synthetic dataset and compare the values returned through both paths. Include duplicate occurrences and an effective-date boundary. See the [snapshot reader tests](../../python/tests/test_snapshot_reader.py).
