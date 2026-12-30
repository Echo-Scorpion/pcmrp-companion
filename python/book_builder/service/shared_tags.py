"""One tag rule, independent area memberships. Match releases before paging or replay."""

from hashlib import sha256

from .kanban_values import KanbanPolicy
from .lean_values import LeanConflict, stored
from .sop_scope import normalized

# Older publications used Python casefold without Unicode normalization. Match those as
# well as new NFC rows. A later version with a different label cannot uncover a prior card.
_MATCHES = """
    SELECT DISTINCT p.card_id, normalize(t.value, NFC) AS tag
    FROM companion_service.kanban_publications p
    CROSS JOIN LATERAL unnest(p.tags) AS t(value)
    WHERE normalize(t.value, NFC) = ANY(%s::text[])
"""
HIDDEN = "SELECT DISTINCT card_id FROM (" + _MATCHES + ") AS matches"


def labels(policy, *, kanban, private=()):
    """A supervisor may choose labels without seeing other areas' grants or members."""
    found = {}
    for group in policy.groups:
        if not kanban or group.kanban:
            for tag in group.tags:
                found.setdefault(normalized(tag), tag)
    for tag in private:
        found.setdefault(normalized(tag), tag)
    return tuple(found[key] for key in sorted(found))


def shared_rules(policy):
    return sorted(
        (sorted(normalized(tag) for tag in group.tags), sorted(group.kanban_members))
        for group in policy.groups
        if group.kanban
    )


def denied_tags(policy, private, sid):
    # A single refusal wins, including a local supervisor-only label.
    blocked = {normalized(tag) for tag in private}
    for group in policy.groups:
        if group.kanban and sid not in group.kanban_members:
            blocked.update(normalized(tag) for tag in group.tags)
    return sorted(blocked)


def visibility(db, *, denied, policy_version, shared_version):
    """Within a revision, the set of historically matched IDs can only grow."""
    if not denied:
        return None
    count = db.execute("SELECT count(*) AS n FROM (" + HIDDEN + ") AS protected", (denied,)).fetchone()["n"]
    if not count:
        return None
    return sha256(f"kanban:{policy_version}:{shared_version}:{count}".encode()).hexdigest()


def existing_labels(db):
    # Look up only one card per distinct label for its original spelling. Most of
    # the release catalog can stay on the small publication index, without photos.
    rows = db.execute(
        """WITH chosen AS MATERIALIZED (
            SELECT DISTINCT ON (normalize(t.value,NFC)) p.card_id,p.version,(t.ordinal-1)::int AS slot,t.value
            FROM companion_service.kanban_publications p
            CROSS JOIN LATERAL unnest(p.tags) WITH ORDINALITY AS t(value,ordinal)
            ORDER BY normalize(t.value,NFC),p.version DESC,p.card_id,t.ordinal
        )
        SELECT coalesce(c.card->'design'->'tags'->>chosen.slot,chosen.value) AS tag
        FROM chosen JOIN companion_service.lean_cards c USING(card_id,version)"""
    )
    found = {}
    for row in rows:
        found.setdefault(normalized(row["tag"]), row["tag"])
    return tuple(found[key] for key in sorted(found))


def card_counts(rows, before, after, private):
    """Preview only the affected releases, prioritizing active refills in each sample."""
    covered, removed = [], []
    relevant = before | after
    overridden = set(private).intersection(relevant)
    private_count = 0
    for row in rows:
        tags = set(row["tags"])
        if not relevant.intersection(tags):
            continue
        if overlap := tags.intersection(private):
            overridden.update(overlap)
            private_count += 1
        target = covered if after.intersection(tags) else removed
        target.append(row)

    def opened(row):
        return row["state"] in {"requested", "reordered"}

    def sample(group):
        ordered = sorted(group, key=lambda row: (not opened(row), row["card_id"]))
        return tuple(row["card_id"] for row in ordered[:12])

    return {
        "kanban_cards": len(covered),
        "kanban_open": sum(map(opened, covered)),
        "kanban_removed": len(removed),
        "kanban_examples": sample(covered),
        "kanban_removed_examples": sample(removed),
        "kanban_private_tags": tuple(private[tag] for tag in sorted(overridden)),
        "kanban_supervisor_only": private_count,
    }


def impact(db, previous, proposed, readers):
    old, new = shared_rules(previous), shared_rules(proposed)
    if not old and not new:
        return {}, None, set()
    changed = old != new
    if readers is None:
        if changed:
            raise LeanConflict("sop_access_changed")
        return {}, None, set()
    if any(not set(g.kanban_members).issubset(readers) for g in proposed.groups):
        raise LeanConflict("sop_members")
    before = {tag for tags, _ in old for tag in tags}
    after = {tag for tags, _ in new for tag in tags}
    settings = db.execute(
        "SELECT revision,policy FROM companion_service.kanban_settings ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    private = (
        {normalized(tag): tag for tag in stored(KanbanPolicy, settings["policy"]).private_tags} if settings else {}
    )
    # Capture the latest version and refill event for each matching card on either
    # side. A removal, concurrent release or new placement invalidates the review.
    rows = db.execute(
        "WITH matches AS ("
        + _MATCHES
        + """), cards AS (
           SELECT card_id,array_agg(tag ORDER BY tag) AS tags FROM matches GROUP BY card_id
           HAVING bool_or(tag=ANY(%s::text[]))
        )
        SELECT c.card_id,c.tags,v.version,e.event,e.state
        FROM cards c
        CROSS JOIN LATERAL (SELECT version FROM companion_service.lean_cards
           WHERE card_id=c.card_id ORDER BY version DESC LIMIT 1) v
        LEFT JOIN LATERAL (SELECT event,state FROM companion_service.lean_refills
           WHERE card_id=c.card_id AND version=v.version ORDER BY event DESC LIMIT 1) e ON true
        ORDER BY c.card_id""",
        (sorted(before | after | set(private)), sorted(before | after)),
    ).fetchall()
    counts = card_counts(rows, before, after, private) | {"kanban_changed": changed}
    return (
        counts,
        [readers, rows, settings["revision"] if settings else 0],
        {tag for row in rows for tag in row["tags"]},
    )
