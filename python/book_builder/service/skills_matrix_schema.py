"""Owner-installed, append-only named matrix definitions. Training evidence stays in lean_training."""

from hashlib import sha256

from psycopg import sql

from .database import EnrollmentMismatch

_MATRIX_SQL = """
CREATE TABLE companion_service.skills_matrix_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version=1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TABLE companion_service.skills_matrices (
    matrix_id text NOT NULL,
    version bigint NOT NULL CHECK (version>0),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition)='object' AND definition->>'matrix_id'=matrix_id),
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (matrix_id,version)
);
"""
_DIGEST = sha256(_MATRIX_SQL.encode()).hexdigest()


def has_skills_matrix(db):
    row = db.execute("SELECT to_regclass('companion_service.skills_matrix_schema') AS name").fetchone()
    return row["name"] if isinstance(row, dict) else row[0]


def witnessed_pairs(db, targets):
    """An active policy follows its people and matching skills across all manual assessment screens."""
    if not targets or not has_skills_matrix(db):
        return set()
    labels = {(t.employee_id, t.skill_id): " ".join(t.skill.split()).casefold() for t in targets}
    rows = db.execute(
        "SELECT definition FROM (SELECT DISTINCT ON (matrix_id) definition FROM companion_service.skills_matrices "
        "ORDER BY matrix_id,version DESC) latest WHERE definition->>'archived'='false' "
        "AND definition->>'require_signatures'='true' AND definition->'employees' ?| %s::text[]",
        (list({person for person, _ in labels}),),
    )
    result = set()
    for row in rows:
        definition = row["definition"]
        for item in definition["skills"]:
            name = " ".join(item["skill"].split()).casefold()
            result.update(
                (employee, item["skill_id"])
                for employee in definition["employees"]
                if labels.get((employee, item["skill_id"])) == name
            )
    return result


def install_skills_matrix(connection, runtime_role):
    if has_skills_matrix(connection):
        return False
    connection.execute(_MATRIX_SQL)
    connection.execute("INSERT INTO companion_service.skills_matrix_schema VALUES (true,1,%s)", (_DIGEST,))
    role = sql.Identifier(runtime_role)
    connection.execute(sql.SQL("GRANT SELECT ON companion_service.skills_matrix_schema TO {}").format(role))
    connection.execute(sql.SQL("GRANT SELECT,INSERT ON companion_service.skills_matrices TO {}").format(role))
    return True


def verify_skills_matrix(connection):
    if not has_skills_matrix(connection):
        return  # Existing Skills work continues before an owner installs this optional extension.
    row = connection.execute(
        "SELECT version,sql_sha256 FROM companion_service.skills_matrix_schema WHERE singleton"
    ).fetchone()
    grants = connection.execute(
        "SELECT bool_and(has_table_privilege(t,'SELECT') AND "
        "has_any_column_privilege(t,'INSERT')=(t='companion_service.skills_matrices') AND "
        "(t='companion_service.skills_matrix_schema' OR has_table_privilege(t,'INSERT')) AND "
        "NOT has_any_column_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE') AND "
        "NOT has_table_privilege(t,'TRUNCATE')) AS allowed FROM unnest(%s::text[]) AS tables(t)",
        (["companion_service.skills_matrix_schema", "companion_service.skills_matrices"],),
    ).fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != _DIGEST or not grants["allowed"]:
        raise EnrollmentMismatch("Skills matrix schema or runtime permissions differ")
