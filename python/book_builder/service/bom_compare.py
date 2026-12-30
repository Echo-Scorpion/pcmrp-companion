"""Line-identity comparison and three-way merging for immutable BOM occurrences."""

import json
from difflib import SequenceMatcher

from .bom_values import EngineeringBomLine


def raw(line):
    return {key: line[key] for key in EngineeringBomLine.model_fields}


def moved_keys(old_order, new_order):
    """Compare relative order of surviving occurrence keys, ignoring pure inserts/removals."""
    common = set(old_order).intersection(new_order)
    old = [key for key in old_order if key in common]
    new = [key for key in new_order if key in common]
    stable = set()
    for i, _, length in SequenceMatcher(None, old, new, autojunk=False).get_matching_blocks():
        stable.update(old[i : i + length])
    return common - stable


def differences(before, after):
    old = {v["line_id"]: (i, v) for i, v in enumerate(before)}
    new = {v["line_id"]: (i, v) for i, v in enumerate(after)}
    moved_occurrences = moved_keys(old, new)
    rows = []
    for key in dict.fromkeys((*old, *new)):
        old_index, left = old.get(key, (None, None))
        new_index, right = new.get(key, (None, None))
        fields = []
        if left is None:
            change = "added"
        elif right is None:
            change = "removed"
        else:
            fields = [field for field in EngineeringBomLine.model_fields if left[field] != right[field]]
            moved = key in moved_occurrences
            if not fields and not moved:
                continue
            change = "modified" if fields else "moved"
            if moved:
                fields.append("position")
        rows.append(
            dict(
                line_id=key,
                change=change,
                fields=fields,
                before=left,
                after=right,
                before_index=old_index,
                after_index=new_index,
            )
        )
    return rows


def merge_sources(base, mine, theirs, comments):
    """Preserve all non-overlapping edits. Explicit conflicts default to mine for the editing screen."""
    conflicts = []

    def resolve(key, field, original, local, remote):
        if remote == original or local == remote:
            return local
        if local == original:
            return remote

        def text(value):
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

        conflicts.append(dict(line_id=key, field=field, base=text(original), mine=text(local), theirs=text(remote)))
        return local

    old, local, remote = ({v["line_id"]: raw(v) for v in seq} for seq in (base, mine, theirs))
    anchors = {}
    for label, table in (("mine", local), ("theirs", remote)):
        previous = None
        for index, k in enumerate(table):
            anchors.setdefault(k, {})[label + "_after"] = previous
            anchors[k][label + "_index"] = index
            previous = k
    result = {}
    for key in dict.fromkeys((*old, *local, *remote)):
        a, b, c = (table.get(key) for table in (old, local, remote))
        if a is None or b is None or c is None:
            prior_conflicts = len(conflicts)
            winner = resolve(key, "occurrence", a, b, c)
            if len(conflicts) != prior_conflicts:
                conflicts[-1].update(anchors.get(key, {}))
        else:
            winner = {f: resolve(key, f, a[f], b[f], c[f]) for f in a}
        if winner is not None:
            result[key] = winner
    common = set(old) & set(local) & set(remote) & set(result)
    ordered = list(
        resolve(
            "",
            "order",
            [k for k in old if k in common],
            [k for k in local if k in common],
            [k for k in remote if k in common],
        )
    )
    for source in (local, remote):
        previous = None
        for key in source:
            if key not in result:
                continue
            if key not in ordered:
                ordered.insert(0 if previous is None else ordered.index(previous) + 1, key)
            previous = key
    return [result[k] for k in ordered], resolve("", "header_comment", *comments), conflicts
