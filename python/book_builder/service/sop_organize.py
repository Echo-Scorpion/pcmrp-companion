"""Join the canonical approval and access projections under the existing signed service transaction."""

from . import sop_sites
from .lean_values import LeanConflict
from .sop_order import Entry, Library, Placement
from .sop_order_schema import installed


def _placements(db):
    # Retain the last order per sibling group AND the destination of every
    # promoted branch, even if another action subsequently reordered it.
    return db.execute("""
        WITH ordering AS (
            SELECT DISTINCT ON (parent,left(item,7)='FOLDER/') revision
            FROM companion_service.sop_placements
            ORDER BY parent,left(item,7)='FOLDER/',revision DESC
        ), promotions AS (
            SELECT DISTINCT ON (item) revision FROM companion_service.sop_placements
            WHERE promoted ORDER BY item,revision DESC
        )
        SELECT revision,item,parent,siblings,promoted FROM companion_service.sop_placements
        WHERE revision IN (SELECT revision FROM ordering UNION SELECT revision FROM promotions)
        ORDER BY revision
    """).fetchall()


def _entries(db):
    # An open draft can add a child or change the filing folder. Include it
    # for conflict checks without returning its existence to readers.
    rows = db.execute("""
        WITH current_versions AS (
            SELECT p.procedure_id,max(p.revision) AS latest,
               max(p.revision) FILTER(WHERE r.outcome='approved') AS released
            FROM companion_service.lean_procedures p
            LEFT JOIN companion_service.lean_reviews r USING(procedure_id,revision)
            WHERE NOT EXISTS (SELECT 1 FROM companion_service.archived_procedures x
                              WHERE x.procedure_id=p.procedure_id)
            GROUP BY p.procedure_id
        )
        SELECT p.procedure_id,p.summary->>'folder' AS folder,
               CASE WHEN p.revision=h.released THEN p.revision END AS approved
        FROM current_versions h JOIN companion_service.lean_procedures p
          ON h.procedure_id=p.procedure_id AND p.revision IN(h.latest,h.released)
    """)
    return [Entry(row["procedure_id"], row["folder"], row["approved"]) for row in rows]


def _load(db, restricted, sites):
    rows = _placements(db)
    version = rows[-1]["revision"] if rows else 0
    changes = [Placement(r["item"], r["parent"], tuple(r["siblings"]), r["promoted"]) for r in rows]
    return Library(_entries(db), changes, set(restricted), sites=sites, version=version)


def projection(db, restricted, sites, supervisor, directory, items):
    if not installed(db):
        return directory
    library = _load(db, restricted, sites)
    directory["directory_order"] = library.project(
        directory["folder_codes"], [item.procedure_id for item in items], supervisor=supervisor
    )
    return directory


def authorize(db, actor, body):
    # Supervisors without a site policy see all approvals. With sites, a
    # restricted dependency may hide even a descendant in the current site.
    if not installed(db):
        raise LeanConflict("stale_lean")
    sites = sop_sites.load(db)
    library = _load(db, sites.blocked(actor.sid, True) if sites else (), sites is not None)
    library.authorize(body)
    return library


def organize(db, actor, body, library):
    change = library.change(body)
    revision = library.version + 1
    db.execute(
        "INSERT INTO companion_service.sop_placements(revision,actor_sid,item,parent,siblings,promoted) VALUES(%s,%s,%s,%s,%s,%s)",
        (revision, actor.sid, change.item, change.parent, list(change.siblings), change.promote),
    )
    return "reordered", revision, change.item
