"""Read-only scenario input for a caller that checked Lead Times and the source grants."""

LATEST = """
    SELECT DISTINCT ON (kind, part_number, supplier_id) *
    FROM companion_service.observed_lead_reviews
    {where}
    ORDER BY kind, part_number, supplier_id, revision DESC
"""


def approved_leads_for_system(connection) -> list[dict]:
    """Only current publications. Call inside the authorized scenario transaction.

    Check Purchasing and lead-times before reading and dispatch supervision
    before using make rows. Never feed these rows into ordinary Planning.
    """
    # Retiring a source hides existing publications without deleting review history.
    query = """
        WITH settings AS (
            SELECT DISTINCT ON (system_id) system_id, mode
            FROM companion_service.system_changes WHERE system_id IN ('lead-times','dispatch')
            ORDER BY system_id, revision DESC
        ), latest AS ({latest})
        SELECT part_number,kind,days,NULLIF(supplier_id,'') AS supplier_id
        FROM latest WHERE action='publish'
          AND EXISTS (SELECT 1 FROM settings WHERE system_id='lead-times' AND mode<>'off')
          AND (kind='buy' OR EXISTS (SELECT 1 FROM settings WHERE system_id='dispatch' AND mode<>'off'))
        ORDER BY part_number,kind,supplier_id
    """.format(latest=LATEST.format(where=""))
    return [dict(row) for row in connection.execute(query)]
