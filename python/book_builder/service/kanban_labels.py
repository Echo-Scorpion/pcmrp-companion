"""Project physical bin labels from the immutable events of a single card revision."""

from .lean_values import LeanConflict


def label_status(row, action, layout):
    """Apply one checked event to its label(s), leaving the other bin untouched.

    A paper pull card or order log has no bin label. The legacy first placement
    has no print record. Once a print is tracked, an unscoped legacy request
    must not post an untouched peer or turn a pull card into a bin label.
    """
    bins = {"first": row["first_bin_status"]}
    if row["second_bin_status"] is not None:
        bins["second"] = row["second_bin_status"]
    if layout == "second" and layout not in bins:
        raise LeanConflict("kanban_patch")
    targets = [key for key in bins if layout in (None, "bin", "both", key)]
    if action == "place" and any(bins[key] == "due" for key in targets):
        if layout or row.get("print_id") or any(value != "due" for value in bins.values()):
            raise LeanConflict("lean_transition")
    for key in targets:
        bins[key] = "placed" if action == "place" else "printed"
    if "printed" in bins.values():
        return "printed"
    return "due" if "due" in bins.values() else "placed"
