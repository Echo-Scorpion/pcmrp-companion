"""A supervisor's approval inbox, before applying local catalog filters or paging."""

from .sop_access import approval_policy
from .sop_handoff import queue_condition
from .sop_routing import eligible, ready_for_review
from .sop_sites import Sites, administrators

_PENDING = """
    SELECT p.procedure_id, p.revision, p.actor_sid AS author,
           (p.summary->>'signoffs')::integer AS signoffs,
           p.summary->>'folder' AS folder, p.summary->'tags' AS tags,
           p.summary->'_approval' AS saved, r.actor_sid AS first_signer,
           ARRAY(SELECT t.sid FROM companion_service.sop_reviewers t
                 WHERE t.procedure_id=p.procedure_id AND t.revision=p.revision) AS assigned,
           ARRAY(SELECT DISTINCT unnest(s.selectors) FROM companion_service.sop_read_subjects s
                 WHERE %(history)s AND s.procedure_id=p.procedure_id) AS prior,
           ARRAY(SELECT DISTINCT h.actor_sid FROM companion_service.lean_procedures h
                 WHERE (%(independent)s OR p.summary->'_approval'->>'independent'='true')
                   AND h.procedure_id=p.procedure_id AND h.revision<=p.revision
                   AND h.revision>coalesce((SELECT max(v.revision) FROM companion_service.lean_reviews v
                       WHERE v.procedure_id=p.procedure_id AND v.outcome='approved'),0)) AS authors
    FROM companion_service.lean_procedures p
    LEFT JOIN companion_service.lean_reviews r ON r.procedure_id=p.procedure_id
         AND r.revision=p.revision AND r.ordinal=1
    WHERE NOT EXISTS(SELECT 1 FROM companion_service.lean_procedures newer
                     WHERE newer.procedure_id=p.procedure_id AND newer.revision>p.revision)
      AND NOT EXISTS(SELECT 1 FROM companion_service.lean_reviews done
                     WHERE done.procedure_id=p.procedure_id AND done.revision=p.revision
                       AND (done.outcome<>'reviewing' OR done.actor_sid=%(sid)s))
      AND (NOT EXISTS(SELECT 1 FROM companion_service.sop_reviewers a
                      WHERE a.procedure_id=p.procedure_id AND a.revision=p.revision)
           OR EXISTS(SELECT 1 FROM companion_service.sop_reviewers a
                     WHERE a.procedure_id=p.procedure_id AND a.revision=p.revision AND a.sid=%(sid)s))
"""


def outstanding(db, sid):
    # Fixed query count even for many pending drafts. Only small routing facts
    # leave the database. Do not load the text, attachments or thumbnails.
    policy = approval_policy(db)
    available = set(eligible(db))
    if sid not in available:
        return {}
    rows = db.execute(
        _PENDING + queue_condition(db, False),
        {"sid": sid, "history": bool(policy.routes), "independent": any(rule.independent for rule in policy.routes)},
    )
    sites = Sites(policy, administrators(db), ()) if policy.sites else None
    return {
        row["procedure_id"]: row["revision"]
        for row in rows
        if ready_for_review(
            policy, available.intersection(sites.signers(row["folder"])) if sites else available, sid, row
        )
    }
