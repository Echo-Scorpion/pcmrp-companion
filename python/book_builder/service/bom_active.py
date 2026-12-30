"""Current Engineering work and immutable revision history have different selection rules."""

# Use this relation where the caller picks the latest working revision. Exact
# history, comparisons, approval evidence and command receipts keep the raw rows.
# A closed submission also closes its earlier unsubmitted saves. An independent
# pending or approved ECN, and any later edits, retain their original identity.
ACTIVE_BOMS = """(
    SELECT b.* FROM companion_service.preliminary_bom_revisions b
     WHERE NOT EXISTS (
        SELECT 1 FROM companion_service.bom_workspace_events closed
         WHERE (closed.parent_part_number,closed.source_revision)=(b.parent_part_number,b.source_revision)
           AND closed.action='decline_bom' AND closed.revision>=b.revision
           AND (closed.revision=b.revision OR coalesce((
               SELECT e.status FROM companion_service.bom_workspace_events e
                WHERE (e.parent_part_number,e.source_revision,e.revision)=(b.parent_part_number,b.source_revision,b.revision)
                  AND e.action IN ('submit','approve','verify','retire_bom','recall_bom','return_bom','decline_bom')
                ORDER BY e.saved_at DESC,e.event_id DESC LIMIT 1
           ),'preliminary') NOT IN ('submitted','approved','verified','retired'))
     )
) AS active_revisions"""


def saved_through(db, number, series):
    """Never reuse a revision after a decline, even when the source is all that remains."""
    return db.execute(
        "SELECT coalesce(max(revision),0) AS version FROM companion_service.preliminary_bom_revisions "
        "WHERE parent_part_number=%s AND source_revision=%s",
        (number, series),
    ).fetchone()["version"]


def part_saved_through(db, number):
    return db.execute(
        "SELECT coalesce(max(revision),0) AS version FROM companion_service.bom_workspace_events "
        "WHERE parent_part_number=%s AND left(action,9)='part_ecn_'",
        (number,),
    ).fetchone()["version"]


# An unreleased design has no source master. Its description and classification
# must follow the surviving revision, including while the first save is being
# assembled. Collapse identity events only when no later revision still owns them.
ACTIVE_DESIGN_EVENT = f"""NOT EXISTS (
    SELECT 1 FROM companion_service.bom_workspace_events gone
     WHERE (gone.parent_part_number,gone.source_revision)=(e.parent_part_number,e.source_revision)
       AND gone.action='decline_bom' AND gone.revision>=e.revision
       AND NOT EXISTS (
           SELECT 1 FROM {ACTIVE_BOMS}
            WHERE parent_part_number=e.parent_part_number AND source_revision=e.source_revision
              AND revision>=e.revision AND (revision<=gone.revision OR saved_at<=gone.saved_at)
       )
)"""


def reusable_design_numbers(db, numbers):
    """A never-released new assembly can be retired without retiring its number.

    Old BOM component requests identify a design by number. Protect references
    on every surviving revision, including selectable older versions. A new
    design must never satisfy one of those links. Other reservations, source
    records, approvals and active revisions are checked by number_conflicts.
    """
    return [
        r["parent_part_number"]
        for r in db.execute(
            f"""SELECT DISTINCT closed.parent_part_number
                 FROM companion_service.bom_workspace_events closed
                WHERE closed.parent_part_number=ANY(%s) AND closed.action='decline_bom'
                  AND closed.source_revision=''
                  AND EXISTS (
                      SELECT 1 FROM companion_service.bom_workspace_events created
                       WHERE created.parent_part_number=closed.parent_part_number
                         AND created.source_revision='' AND created.revision<=closed.revision
                         AND created.action IN ('create_bom','duplicate'))
                  AND NOT EXISTS (
                      SELECT 1 FROM {ACTIVE_BOMS}
                       WHERE lines @> jsonb_build_array(jsonb_build_object('part_number',closed.parent_part_number)))""",
            (numbers,),
        )
    ]
