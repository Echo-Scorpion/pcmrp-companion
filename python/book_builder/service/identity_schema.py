"""Owner-controlled sign-in policy, transient browser transactions and isolated company sessions."""

from hashlib import sha256

from psycopg import sql

from . import identity_activation_schema as activation
from .database import EnrollmentMismatch
from .identity_config import IdentityConfig

POLICY_SQL = """
CREATE TABLE companion_service.identity_schema (
    singleton boolean PRIMARY KEY CHECK (singleton), digest text NOT NULL
);
CREATE TABLE companion_service.identity_policies (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mode text NOT NULL CHECK (mode IN ('off','optional','required_mfa')),
    binding text CHECK (binding ~ '^[a-f0-9]{64}$'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((mode='off')=(binding IS NULL))
);
INSERT INTO companion_service.identity_policies(mode) VALUES ('off');
"""
SESSION_SQL = """
CREATE TABLE companion_service.identity_flows (
    state_digest bytea PRIMARY KEY CHECK (octet_length(state_digest)=32),
    nonce_digest bytea NOT NULL CHECK (octet_length(nonce_digest)=32),
    code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
    redirect_port integer NOT NULL CHECK (redirect_port BETWEEN 1024 AND 65535),
    revision bigint NOT NULL REFERENCES companion_service.identity_policies,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '180 seconds'
);
CREATE INDEX expired_identity_flows ON companion_service.identity_flows(expires_at);
CREATE TABLE companion_service.company_sessions (
    digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
    sid text NOT NULL REFERENCES companion_service.principals,
    revision bigint NOT NULL REFERENCES companion_service.identity_policies,
    access_revision bigint NOT NULL CHECK (access_revision>0),
    mfa boolean NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX company_session_owner ON companion_service.company_sessions(sid,expires_at);
CREATE VIEW companion_service.live_sessions AS
WITH policy AS (SELECT revision,mode FROM companion_service.identity_policies ORDER BY revision DESC LIMIT 1)
SELECT e.digest,e.sid,e.expires_at,false AS company
FROM companion_service.employee_sessions e,policy
WHERE policy.mode<>'required_mfa' AND e.expires_at>clock_timestamp()
UNION ALL
SELECT c.digest,c.sid,c.expires_at,true AS company
FROM companion_service.company_sessions c JOIN companion_service.principals p ON p.sid=c.sid,policy
WHERE policy.mode<>'off' AND c.revision=policy.revision AND p.enabled AND c.access_revision=p.access_revision
    AND (policy.mode='optional' OR c.mfa) AND c.expires_at>clock_timestamp();

CREATE FUNCTION companion_service.revoke_company_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    DELETE FROM companion_service.company_sessions WHERE sid=OLD.sid;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.revoke_company_sessions() FROM PUBLIC;
CREATE TRIGGER identity_access_changed AFTER UPDATE OF enabled,access_revision ON companion_service.principals
FOR EACH ROW WHEN (OLD.enabled IS DISTINCT FROM NEW.enabled OR OLD.access_revision IS DISTINCT FROM NEW.access_revision)
EXECUTE FUNCTION companion_service.revoke_company_sessions();
CREATE TRIGGER identity_password_changed AFTER UPDATE OF salt,verifier OR DELETE ON companion_service.employee_credentials
FOR EACH ROW EXECUTE FUNCTION companion_service.revoke_company_sessions();
"""
POLICY_DIGEST = sha256(POLICY_SQL.encode()).hexdigest()
SESSION_DIGEST = sha256((POLICY_SQL + SESSION_SQL).encode()).hexdigest()
DIGEST = sha256((POLICY_SQL + SESSION_SQL + activation.ACTIVATION_SQL).encode()).hexdigest()
_INVALID = "Company sign-in enrollment differs from the approved identity policy"


def current_policy(db):
    row = db.execute(
        "SELECT revision,mode,binding FROM companion_service.identity_policies ORDER BY revision DESC LIMIT 1"
    ).fetchone()
    if not row:
        raise EnrollmentMismatch(_INVALID)
    return row if isinstance(row, dict) else dict(zip(("revision", "mode", "binding"), row, strict=True))


def _setting(config, instance_id):
    if config is None:
        return "off", None
    if not isinstance(config, IdentityConfig) or config.instance_id != instance_id or not config.current():
        raise EnrollmentMismatch(_INVALID)
    return config.mode, config.binding if config.mode != "off" else None


def require_match(policy, config, instance_id):
    mode, binding = _setting(config, instance_id)
    if not _matches(policy, config, mode, binding):
        raise EnrollmentMismatch(_INVALID)


def _matches(policy, config, mode, binding):
    # Owner maintenance reapplying the same staged file must never lower an
    # activated policy. Provider changes still require an exact new approval.
    return policy["binding"] == binding and (
        policy["mode"] == mode
        or (mode == "optional" and policy["mode"] == "required_mfa" and config.recovery_binding is not None)
    )


def approve_identity(db, config, instance_id):
    """Called only inside the explicit owner maintenance transaction, never by runtime requests."""
    db.execute("SELECT singleton FROM companion_service.state WHERE singleton FOR UPDATE")
    # Match the Settings activation lock and wait out older password attempts.
    db.execute("SELECT pg_advisory_xact_lock(177,635)")
    prior = current_policy(db)
    mode, binding = _setting(config, instance_id)
    if _matches(prior, config, mode, binding):
        return False
    if config is None:
        # A missing file can never turn off an approved policy.
        raise EnrollmentMismatch(_INVALID)
    if config.recovery_binding is not None and (
        prior["mode"] != "optional" or prior["binding"] != config.recovery_binding or not config.recovery_current()
    ):
        raise EnrollmentMismatch("Verify the previous optional company sign-in enrollment for recovery")
    if mode != "off":
        rows = db.execute("SELECT sid,role FROM companion_service.principals WHERE enabled ORDER BY sid").fetchall()
        enabled = {row["sid"]: row["role"] for row in rows} if rows and isinstance(rows[0], dict) else dict(rows)
        mapped = set(config.bindings.values())
        if not mapped.issubset(enabled) or (
            mode == "required_mfa" and (mapped != enabled.keys() or "Administrator" not in enabled.values())
        ):
            raise EnrollmentMismatch("Review enabled identity mappings and administrator coverage")
    db.execute("INSERT INTO companion_service.identity_policies(mode,binding) VALUES (%s,%s)", (mode, binding))
    db.execute("DELETE FROM companion_service.identity_mfa_checks")
    if config.recovery_binding is not None:
        db.execute(
            "INSERT INTO companion_service.identity_mfa_stages(revision,previous_revision,recovery_binding,mapped) "
            "VALUES (%s,%s,%s,%s)",
            (current_policy(db)["revision"], prior["revision"], config.recovery_binding, len(config.bindings)),
        )
    db.execute("DELETE FROM companion_service.identity_flows")
    db.execute("DELETE FROM companion_service.company_sessions")
    if mode == "required_mfa" or prior["mode"] == "required_mfa":
        db.execute("DELETE FROM companion_service.employee_sessions")
        db.execute("DELETE FROM companion_service.account_proofs")
    return True


def _check_revocation(connection):
    row = connection.execute(
        "SELECT count(*)=2 AS valid FROM pg_catalog.pg_trigger WHERE tgenabled IN ('A','O') AND NOT tgisinternal "
        "AND tgfoid=to_regprocedure('companion_service.revoke_company_sessions()') AND ("
        "(tgname='identity_access_changed' AND tgrelid=to_regclass('companion_service.principals')) OR "
        "(tgname='identity_password_changed' AND tgrelid=to_regclass('companion_service.employee_credentials')))"
    ).fetchone()
    if not (row["valid"] if isinstance(row, dict) else row[0]):
        raise EnrollmentMismatch("Company session revocation is incomplete")


def install_identity(connection, runtime_role):
    row = connection.execute(
        "SELECT num_nonnulls(to_regclass('companion_service.identity_schema'),"
        "to_regclass('companion_service.identity_policies')) AS policy,"
        "num_nonnulls(to_regclass('companion_service.managed_schema'),"
        "to_regclass('companion_service.employee_credentials'),"
        "to_regclass('companion_service.employee_sessions')) AS managed,"
        "num_nonnulls(to_regclass('companion_service.identity_flows'),"
        "to_regclass('companion_service.company_sessions'),to_regclass('companion_service.live_sessions'),"
        "to_regprocedure('companion_service.revoke_company_sessions()')) AS objects"
    ).fetchone()
    policy, managed, objects = (row["policy"], row["managed"], row["objects"]) if isinstance(row, dict) else row
    if policy not in (0, 2) or managed not in (0, 3) or objects not in (0, 4) or (objects and not (policy and managed)):
        raise EnrollmentMismatch("Incomplete company sign-in schema")
    role = sql.Identifier(runtime_role)
    staged = activation.present(connection)
    if staged and not objects:
        raise EnrollmentMismatch("Incomplete company MFA activation schema")
    if policy:
        row = connection.execute(
            "SELECT count(*)=1 AND bool_and(to_jsonb(m)->'singleton'='true'::jsonb AND to_jsonb(m)->>'digest'=%s) "
            "AS valid FROM companion_service.identity_schema m",
            (DIGEST if staged else SESSION_DIGEST if objects else POLICY_DIGEST,),
        ).fetchone()
        if not (row["valid"] if isinstance(row, dict) else row[0]):
            raise EnrollmentMismatch("Company sign-in schema receipt missing or changed")
        if objects:
            _check_revocation(connection)
            if staged:
                activation.verify(connection)
                return False
            return _upgrade_activation(connection, role)
        if current_policy(connection) != {"revision": 1, "mode": "off", "binding": None}:
            raise EnrollmentMismatch("Windows-only identity policy differs")
    else:
        connection.execute(POLICY_SQL)
        connection.execute("INSERT INTO companion_service.identity_schema VALUES (true,%s)", (POLICY_DIGEST,))
        connection.execute(
            sql.SQL(
                "GRANT SELECT ON companion_service.identity_schema,companion_service.identity_policies TO {}"
            ).format(role)
        )
    # A prior Windows-only enrollment has no employee tables to reference.
    # Only explicit owner maintenance can finish it. Runtime verification
    # always requires the full receipt and both revocation triggers.
    if not managed:
        return not policy
    connection.execute(SESSION_SQL)
    for statement in (
        "GRANT SELECT ON companion_service.live_sessions TO {}",
        "GRANT SELECT,INSERT,DELETE ON companion_service.identity_flows,companion_service.company_sessions TO {}",
    ):
        connection.execute(sql.SQL(statement).format(role))
    return _upgrade_activation(connection, role)


def _upgrade_activation(connection, role):
    activation.install(connection, role)
    connection.execute("UPDATE companion_service.identity_schema SET digest=%s WHERE singleton", (DIGEST,))
    return True


def verify_identity(connection):
    row = connection.execute(
        "SELECT digest,(SELECT bool_and(has_table_privilege(name,'SELECT') "
        "AND has_any_column_privilege(name,'INSERT')=writable AND has_table_privilege(name,'DELETE')=writable "
        "AND NOT has_any_column_privilege(name,'UPDATE') AND NOT has_table_privilege(name,'TRUNCATE')) "
        "FROM (VALUES ('companion_service.identity_schema',false),('companion_service.identity_policies',false),"
        "('companion_service.live_sessions',false),('companion_service.identity_flows',true),"
        "('companion_service.company_sessions',true)) AS rights(name,writable)) AS valid "
        "FROM companion_service.identity_schema WHERE singleton"
    ).fetchone()
    if not row or row["digest"] != DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Company sign-in schema or runtime permissions differ")
    _check_revocation(connection)
    activation.verify(connection, runtime=True)
    current_policy(connection)
