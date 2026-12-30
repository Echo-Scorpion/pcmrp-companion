# ADR 005 — Work order classification

**Status** · Accepted, extended by [the part type registry](009-part-type-registry.md).

## Decision

Apply a saved manual type assignment first. Otherwise the [classifier](../../python/pcmrp/classifier.py) evaluates source rules in order. The first matching rule wins.

| Priority | Input | Classification |
| --- | --- | --- |
| 1 | `PART_ASSY` is `P` | `PURCHASED` |
| 2 | Location is `S/A`, `BENCH` or `ASSY` | `SUB ASSEMBLY` |
| 3 | A recognized source part type | The corresponding built-in or registered name |
| 4 | Description starts with `STR,` | `WELD` |
| 5 | A direct child is recognized or explicitly marked as raw material | `FAB` |
| 6 | No earlier rule matched | `ASSEMBLY` |

The source type check prefers the raw field when available. An unfamiliar type can fall through to later rules. A saved assignment preserves an intentional exception across work orders.

## Consequences

Moving the raw material check ahead of the description rule would change work orders for a weldment with raw stock. Test overlapping conditions as well as isolated cases. Classifying a ticket and choosing whether to buy or make a part are separate decisions.

See [ticket classifier tests](../../python/tests/test_ticket_classifier.py), [BOM classification properties](../../python/tests/test_bom_classification_properties.py) and [sourcing](../../python/pcmrp/sourcing.py).
