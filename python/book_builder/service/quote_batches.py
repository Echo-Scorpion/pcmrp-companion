"""Keep the supplier documents of a single quote request tied to one buying decision."""

from collections import defaultdict
from uuid import UUID, uuid5

from .quote_values import MAX_QUOTE_GROUPS


def group_keys(command: UUID, count: int) -> tuple[UUID, ...]:
    """Stable receipt identities used by both existing and new split requests."""
    return (command, *(uuid5(command, f"quote-group-{n}") for n in range(1, count)))


def related_requests(connection, requests):
    """Find other RFQs saved in the *same* atomic command, even after a restart.

    The actor and digest narrow the search. They alone cannot identify a need:
    identical lists ordered a month apart have identical digests. Every additional
    group already has a persisted key derived from the command that created it.
    """
    wanted = set(map(int, requests))
    if not wanted:
        return {}
    receipts = connection.execute(
        """SELECT c.actor_sid, c.input_sha256, c.command_id, c.request_id
           FROM companion_service.quote_commands c
           JOIN (SELECT DISTINCT actor_sid, input_sha256 FROM companion_service.quote_commands
                 WHERE request_id=ANY(%s::bigint[])) origin USING (actor_sid, input_sha256)""",
        (sorted(wanted),),
    ).fetchall()
    grouped = defaultdict(dict)
    for row in receipts:
        grouped[row["actor_sid"], row["input_sha256"]][row["command_id"]] = row["request_id"]
    related = {}
    for group in grouped.values():
        if len(group) < 2:
            continue
        # Only a batch root has a persisted first child. An independent root
        # can never be treated as an extra member of an earlier shopping list.
        roots = {key for key in group if group_keys(key, 2)[1] in group}
        for root in roots:
            members = {group[root]}
            for child in group_keys(root, MAX_QUOTE_GROUPS)[1:]:
                if child not in group or child in roots:
                    break
                members.add(group[child])
            for request in wanted.intersection(members):
                related[request] = members - {request}
    return related


def competing_picks(connection, picks):
    """A source part may appear on more than one RFQ but must be awarded only once."""
    others = related_requests(connection, (number for number, _ in picks))
    return sorted(picks | {(str(other), part) for number, part in picks for other in others.get(int(number), ())})
