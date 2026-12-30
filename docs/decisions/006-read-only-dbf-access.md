# ADR 006 — Read-only DBF access in the original workflow

**Status** · Superseded by [ADR 010](010-pcmrp-coexistence-and-write-boundaries.md).

## Historical decision

The original production book workflow read the part master, bill of materials and sales data. It kept overrides and generated documents outside the source tables. The source system remained responsible for changes to its records.

This kept the workbook reader independent of native file locking, indexes, memo files and the relationships between tables. A book could explain a proposed change without editing shared records.

## Current interpretation

Keep [DBF reading](../../python/pcmrp/reader.py), source capture and planning comparisons read-only. A distinct engineering workflow can submit a reviewed change through an explicitly configured writer and verify the result. Its authority does not extend to an ordinary reader or test fixture.

Consult [current write boundaries](010-pcmrp-coexistence-and-write-boundaries.md) before changing an integration.
