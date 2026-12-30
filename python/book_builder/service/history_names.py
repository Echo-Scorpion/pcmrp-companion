"""Read the current employee label for identities already visible in an authorized history.

The stored security identifier is the evidence. Names never participate in a signature,
command receipt or access check. There is no workstation or domain lookup here.
"""

from collections.abc import Iterable


def _label(row):
    account = (row["account_name"] or "").rsplit("\\", 1)[-1]
    for value in (row["display_name"], account):
        name = (value or "").strip()
        if name and name != row["sid"] and not name.upper().startswith("S-1-"):
            return name
    return None


def history_names(connection, identities: Iterable[str | None]) -> dict[str, str]:
    """Resolve at most one authorized page. Preserve history after an employee is disabled."""
    requested = sorted({sid for sid in identities if sid})
    if not requested:
        return {}
    rows = connection.execute(
        "SELECT p.sid,c.display_name,p.account_name FROM companion_service.principals p "
        "LEFT JOIN companion_service.employee_credentials c ON c.sid=p.sid WHERE p.sid=ANY(%s)",
        (requested,),
    )
    return {row["sid"]: name for row in rows if (name := _label(row))}
