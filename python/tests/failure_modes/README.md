# Failure and recovery checks

Identify the last confirmed effect before simulating an interruption. A missing response can follow a successful commit.

| Failure to reproduce | Existing example |
| --- | --- |
| A report was prepared but its acknowledgement was lost. | [Replay the stored preparation](../test_report_preparation_replay.py) |
| A source refresh succeeded but observation history failed. | [Recover observation history independently](../test_inventory_observation_recovery.py) |
| An assembly copy may have stopped partway through. | [Distinguish collisions from unknown or partial outcomes](../../pilot_tests/test_assembly_copy_recovery_properties.py) |
| Restoring to a fresh instance failed. | [Preserve the source and the failed attempt](../../pilot_tests/test_restore_failures.py) |

Use fictional inputs and a disposable destination. Check the original state, the durable result, the visible explanation and what a retry would do. For database or native prerequisites, see the [test guide](../../../docs/open-source/testing.md).
