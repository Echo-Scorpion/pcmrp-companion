"""One irreversible runtime transition. Only enrollment can stage or restore a policy."""

from psycopg import sql

from .database import EnrollmentMismatch

ACTIVATE = "companion_service.require_company_mfa(bigint,text,text,uuid,uuid,text,text)"
ACTIVATION_SQL = """
ALTER TABLE companion_service.company_sessions ADD COLUMN authenticated_at timestamptz;
CREATE TABLE companion_service.identity_mfa_stages (
    revision bigint PRIMARY KEY REFERENCES companion_service.identity_policies,
    previous_revision bigint NOT NULL REFERENCES companion_service.identity_policies,
    recovery_binding text NOT NULL CHECK (recovery_binding ~ '^[a-f0-9]{64}$'),
    mapped integer NOT NULL CHECK (mapped BETWEEN 1 AND 10000),
    CHECK (previous_revision<revision)
);
-- Retain one recent test per employee. Signing out does not undo the rehearsal.
-- A different access grant, issuer, mapping or owner policy needs a new proof.
CREATE TABLE companion_service.identity_mfa_checks (
    revision bigint NOT NULL REFERENCES companion_service.identity_mfa_stages,
    sid text NOT NULL REFERENCES companion_service.principals,
    access_revision bigint NOT NULL CHECK (access_revision>0),
    checked_at timestamptz NOT NULL,
    PRIMARY KEY (revision,sid)
);
CREATE TABLE companion_service.identity_mfa_activations (
    command_id uuid PRIMARY KEY, assertion_id uuid NOT NULL UNIQUE,
    actor_sid text NOT NULL REFERENCES companion_service.principals,
    stage_revision bigint NOT NULL UNIQUE REFERENCES companion_service.identity_mfa_stages,
    required_revision bigint NOT NULL UNIQUE REFERENCES companion_service.identity_policies,
    tested integer NOT NULL CHECK (tested>0), administrators integer NOT NULL CHECK (administrators>0),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (stage_revision<required_revision)
);
CREATE FUNCTION companion_service.record_mfa_test() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NEW.mfa AND NEW.authenticated_at BETWEEN clock_timestamp()-interval '5 minutes'
                                        AND clock_timestamp()+interval '30 seconds'
        AND NEW.expires_at>clock_timestamp()
        AND EXISTS (SELECT 1 FROM companion_service.identity_mfa_stages WHERE revision=NEW.revision) THEN
        INSERT INTO companion_service.identity_mfa_checks(revision,sid,access_revision,checked_at)
        VALUES (NEW.revision,NEW.sid,NEW.access_revision,NEW.authenticated_at)
        ON CONFLICT (revision,sid) DO UPDATE SET access_revision=excluded.access_revision,
                                                checked_at=excluded.checked_at;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.record_mfa_test() FROM PUBLIC;
CREATE TRIGGER company_factor_verified AFTER INSERT ON companion_service.company_sessions
FOR EACH ROW WHEN (NEW.mfa AND NEW.authenticated_at IS NOT NULL)
EXECUTE FUNCTION companion_service.record_mfa_test();

CREATE VIEW companion_service.identity_mfa_readiness AS
WITH active AS (SELECT revision FROM companion_service.identity_policies ORDER BY revision DESC LIMIT 1)
SELECT s.revision,s.mapped,count(p.sid) AS enabled,
       count(*) FILTER (WHERE p.role='Administrator') AS administrators,
       count(c.sid) AS tested
FROM active JOIN companion_service.identity_mfa_stages s USING (revision)
LEFT JOIN companion_service.principals p ON p.enabled AND NOT p.removed
LEFT JOIN companion_service.identity_mfa_checks c ON c.revision=s.revision AND c.sid=p.sid
    AND c.access_revision=p.access_revision
    AND c.checked_at BETWEEN statement_timestamp()-interval '7 days' AND statement_timestamp()+interval '30 seconds'
GROUP BY s.revision;
CREATE VIEW companion_service.fresh_mfa_administrators AS
SELECT c.revision,c.digest,c.sid FROM companion_service.company_sessions c
JOIN companion_service.principals p ON p.sid=c.sid AND p.access_revision=c.access_revision
WHERE c.mfa AND c.expires_at>clock_timestamp() AND p.enabled AND NOT p.removed AND p.role='Administrator'
    AND c.authenticated_at BETWEEN clock_timestamp()-interval '5 minutes' AND clock_timestamp()+interval '30 seconds';

CREATE FUNCTION companion_service.require_company_mfa(
    expected bigint, actor text, session_key text, request_key uuid, assertion uuid,
    approved_binding text, recovery text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    current_policy companion_service.identity_policies%ROWTYPE;
    receipt companion_service.identity_mfa_activations%ROWTYPE;
    ready companion_service.identity_mfa_readiness%ROWTYPE;
    next_revision bigint;
BEGIN
    PERFORM singleton FROM companion_service.state WHERE singleton FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing service state'; END IF;
    PERFORM pg_advisory_xact_lock(177,635);
    SELECT * INTO STRICT current_policy FROM companion_service.identity_policies ORDER BY revision DESC LIMIT 1;
    IF approved_binding IS NULL OR approved_binding IS DISTINCT FROM current_policy.binding THEN
        RETURN 'changed_policy';
    END IF;
    -- An acknowledged policy change keeps this sign-in. A lost reply can be
    -- recovered from an authorized session without applying a second change.
    SELECT * INTO receipt FROM companion_service.identity_mfa_activations WHERE command_id=request_key;
    IF FOUND THEN
        IF receipt.actor_sid IS DISTINCT FROM actor OR receipt.stage_revision IS DISTINCT FROM expected THEN
            RETURN 'changed_command';
        END IF;
        IF current_policy.mode='required_mfa' AND receipt.required_revision=current_policy.revision AND EXISTS (
            SELECT 1 FROM companion_service.live_sessions l JOIN companion_service.principals p USING (sid)
            WHERE l.sid=actor AND l.digest=session_key AND l.company AND p.role='Administrator'
        ) THEN RETURN 'required_mfa'; END IF;
        RETURN 'changed_policy';
    END IF;
    IF current_policy.mode<>'optional' OR expected IS DISTINCT FROM current_policy.revision
       OR NOT EXISTS (SELECT 1 FROM companion_service.identity_mfa_stages s
                      WHERE s.revision=expected AND s.recovery_binding=recovery) THEN
        RETURN 'changed_policy';
    END IF;
    PERFORM digest FROM companion_service.company_sessions WHERE digest=session_key AND sid=actor FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS (
        SELECT 1 FROM companion_service.fresh_mfa_administrators f
        WHERE f.revision=expected AND f.digest=session_key AND f.sid=actor
    ) THEN RETURN 'sign_in_again'; END IF;
    SELECT * INTO STRICT ready FROM companion_service.identity_mfa_readiness WHERE revision=expected;
    IF ready.administrators<1 OR ready.enabled<>ready.mapped OR ready.enabled<>ready.tested THEN
        RETURN 'check_sign_ins';
    END IF;
    INSERT INTO companion_service.identity_policies(mode,binding) VALUES ('required_mfa',current_policy.binding)
    RETURNING revision INTO next_revision;
    DELETE FROM companion_service.identity_flows;
    DELETE FROM companion_service.employee_sessions;
    DELETE FROM companion_service.account_proofs;
    DELETE FROM companion_service.company_sessions WHERE digest<>session_key;
    UPDATE companion_service.company_sessions SET revision=next_revision
    WHERE revision=expected AND digest=session_key AND sid=actor AND mfa AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION 'Sign in again'; END IF;
    INSERT INTO companion_service.identity_mfa_activations
        (command_id,assertion_id,actor_sid,stage_revision,required_revision,tested,administrators)
    VALUES (request_key,assertion,actor,expected,next_revision,ready.tested,ready.administrators);
    DELETE FROM companion_service.identity_mfa_checks WHERE revision=expected;
    RETURN 'required_mfa';
END;
$$;
REVOKE ALL ON FUNCTION companion_service.require_company_mfa(bigint,text,text,uuid,uuid,text,text) FROM PUBLIC;
"""

_INVALID = "Company MFA activation schema or permissions differ"


def _ok(connection, query):
    row = connection.execute(query).fetchone()
    return bool(row and (row["valid"] if isinstance(row, dict) else row[0]))


def present(connection):
    return _ok(
        connection,
        f"""
        SELECT num_nonnulls(to_regclass('companion_service.identity_mfa_stages'),
            to_regclass('companion_service.identity_mfa_checks'),
            to_regclass('companion_service.identity_mfa_activations'),
            to_regclass('companion_service.identity_mfa_readiness'),
            to_regclass('companion_service.fresh_mfa_administrators'),
            to_regprocedure('companion_service.record_mfa_test()'),to_regprocedure('{ACTIVATE}'))>0
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
                       WHERE attrelid=to_regclass('companion_service.company_sessions')
                         AND attname='authenticated_at' AND NOT attisdropped) AS valid
    """,
    )


def verify(connection, *, runtime=False):
    if not _ok(
        connection,
        f"""
        SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgenabled IN ('A','O') AND NOT tgisinternal
            AND tgfoid=to_regprocedure('companion_service.record_mfa_test()')
            AND tgname='company_factor_verified' AND tgrelid=to_regclass('companion_service.company_sessions'))
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('companion_service.company_sessions')
            AND attname='authenticated_at' AND atttypid='timestamptz'::regtype AND NOT attisdropped)
        AND num_nonnulls(to_regclass('companion_service.identity_mfa_stages'),
            to_regclass('companion_service.identity_mfa_checks'),
            to_regclass('companion_service.identity_mfa_activations'),
            to_regclass('companion_service.identity_mfa_readiness'),
            to_regclass('companion_service.fresh_mfa_administrators'))=5
        AND (SELECT count(*)=2 AND bool_and(prosecdef AND 'search_path=pg_catalog, pg_temp'=ANY(proconfig)
             AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) a
                             WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
             FROM pg_catalog.pg_proc WHERE oid IN (to_regprocedure('companion_service.record_mfa_test()'),
                                                    to_regprocedure('{ACTIVATE}'))) AS valid
    """,
    ):
        raise EnrollmentMismatch(_INVALID)
    if runtime and not _ok(
        connection,
        f"""
        SELECT has_function_privilege('{ACTIVATE}','EXECUTE')
            AND NOT has_function_privilege('companion_service.record_mfa_test()','EXECUTE')
            AND (SELECT bool_and(has_any_column_privilege(name,'SELECT')=readable
                AND NOT has_any_column_privilege(name,'INSERT,UPDATE,REFERENCES')
                AND NOT has_table_privilege(name,'DELETE,TRUNCATE,TRIGGER'))
            FROM (VALUES ('companion_service.identity_mfa_stages',false),
                         ('companion_service.identity_mfa_checks',false),
                         ('companion_service.identity_mfa_activations',false),
                         ('companion_service.identity_mfa_readiness',true),
                         ('companion_service.fresh_mfa_administrators',true)) AS rights(name,readable)) AS valid
    """,
    ):
        raise EnrollmentMismatch(_INVALID)


def install(connection, role):
    connection.execute(ACTIVATION_SQL)
    connection.execute(
        sql.SQL(
            "GRANT SELECT ON companion_service.identity_mfa_readiness,companion_service.fresh_mfa_administrators TO {}"
        ).format(role)
    )
    connection.execute(sql.SQL(f"GRANT EXECUTE ON FUNCTION {ACTIVATE} TO {{}}").format(role))
    verify(connection)
