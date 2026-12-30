"""Protect all numbers from an unfinished group, including branches without an assigned type."""


def copy_in_flight(db, numbers):
    # All delivery events, including verification results, carry the entire
    # immutable list of numbers. A later cleared attempt supersedes the earlier one.
    return bool(
        db.execute(
            """
            SELECT 1 FROM (
                SELECT DISTINCT ON (details->'summary'->>'proposal_id')
                       details->'summary'->'delivery'->>'status' AS outcome
                  FROM companion_service.bom_workspace_events
                 WHERE action IN ('copy_release','copy_verify')
                   AND details->'numbers' ?| %s::text[]
                 ORDER BY details->'summary'->>'proposal_id',(details->>'sequence')::int DESC
            ) AS copies WHERE outcome IN ('not_confirmed','readback_mismatch') LIMIT 1
            """,
            (list(numbers),),
        ).fetchone()
    )
