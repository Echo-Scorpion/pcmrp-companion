# Engineering bill of materials writer

This directory contains the native writer and its test fixtures. The writer handles explicit engineering operations such as a reviewed component change or an assembly’s first bill of materials (BOM). The [service release coordinator](../../python/book_builder/service/bom_direct_release.py) records the request and checks the resulting records independently.

**For a first contribution, use the [read-only copy planner](../probes/bom-copy/README.md).** The source preview provides no company database, configured writer or deployment authorization.

## What to preserve

- A component can appear more than once. Identify the occurrence by its complete path. Preserve unchanged branches and the original design.
- Existing and retired part numbers remain reserved. A new assembly starts with zero balance. Check its defaults independently after creation.
- A BOM description can differ from the part master description. Resolve conflicting descriptions before adding another occurrence.
- Keep routing separate from component notes. A memo edit alone must leave the routing intact.
- Retain one operation identity through a lost reply or restart. Check the recorded outcome and source state before any further write.

## Test boundaries

| Example | What it checks | Prerequisites |
| --- | --- | --- |
| [Copy recovery properties](../../python/pilot_tests/test_assembly_copy_recovery_properties.py) | Distinguish a pre-write collision from an incomplete or uncertain copy. | Synthetic Python records, no native process. |
| [Journal test](tests/test_synthetic_journal.py) | Recover complete receipts when replaying a deep journal. | Windows and the test compiler toolchain. |
| [Routing test](tests/test_synthetic_routing.py) | Preserve routing during component edits on newly created tables. | Windows and the native table provider. |
| [Engineering change tests](tests/test_engineering_ecns.py) | Exercise distinct engineering change operations on a detached target. | A separate, disposable, compatible test company. |

Use disposable fixtures for native checks and keep their generated records outside the source tree. Never point a test writer at shared operational records. Review [release scopes and recovery](ProductionRelease.md) and [the authority decision](../../docs/decisions/010-pcmrp-coexistence-and-write-boundaries.md) before modifying a write path.
