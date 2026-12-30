# ADR 009 — Configurable part types

**Status** · Accepted. Extends [the original classifier](005-ticket-classification.md).

## Decision

Keep the built-in `TicketType` values for existing consumers and allow a registered name for a custom classification. The [shared models](../../python/pcmrp/models.py) represent that choice with `TicketTypeValue`. The [classifier](../../python/pcmrp/classifier.py) can resolve a source value against the active registry.

The original desktop stores part type definitions in its [local database](../../python/pcmrp/db.py). The service manages shared definitions separately. A type can carry a display color, description, sort order and work order behavior. These settings let the same classification appear consistently in filters, reports and book sections.

## Consequences

A name can be meaningful even when it has no corresponding enum member. Carry it through serialization and preserve its registered spelling. Check assignments before attempting removal, and distinguish built-in definitions from user-maintained entries.

A display filter changes which rows appear. Changing a sourcing rule can affect the next plan. Test those actions independently.

See [service part type checks](../../python/pilot_tests/test_service_part_types.py) and [allocation policy](011-configurable-inventory-area-planning.md).
