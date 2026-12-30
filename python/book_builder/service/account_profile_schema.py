"""Owner-installed profile contacts, temporary challenges and append-only audit."""

from hashlib import sha256

from psycopg import sql

from .account_profile_personal_schema import install_personal, verify_personal
from .database import EnrollmentMismatch

RETIRE = "companion_service.retire_profile(text,bigint,uuid,bytea,text)"
PROFILE_SQL = """
CREATE TABLE companion_service.account_profile_schema (
    singleton boolean PRIMARY KEY CHECK(singleton), digest text NOT NULL
);
ALTER TABLE companion_service.principals
    ADD COLUMN removed boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT retired_accounts_stay_off CHECK (NOT removed OR NOT enabled);
CREATE TABLE companion_service.account_profiles (
    sid text PRIMARY KEY REFERENCES companion_service.principals,
    revision bigint NOT NULL CHECK (revision>0),
    contact text CHECK (length(contact) BETWEEN 3 AND 254),
    pending text CHECK (length(pending) BETWEEN 3 AND 254),
    pending_access bigint,
    pending_until timestamptz,
    CHECK (contact IS NULL OR pending IS NULL),
    CHECK ((pending IS NULL)=(pending_until IS NULL) AND (pending IS NULL)=(pending_access IS NULL))
);
CREATE UNIQUE INDEX one_profile_per_mailbox ON companion_service.account_profiles
    (lower(coalesce(contact,pending))) WHERE coalesce(contact,pending) IS NOT NULL;

CREATE TABLE companion_service.account_proofs (
    sid text PRIMARY KEY REFERENCES companion_service.account_profiles ON DELETE CASCADE,
    challenge_id uuid NOT NULL UNIQUE,
    purpose text NOT NULL CHECK (purpose IN ('contact','remove')),
    destination text NOT NULL CHECK (length(destination) BETWEEN 3 AND 254),
    digest bytea NOT NULL CHECK (octet_length(digest)=32),
    previous_digest bytea CHECK (previous_digest IS NULL OR (octet_length(previous_digest)=32 AND purpose='contact')),
    access_revision bigint NOT NULL,
    profile_revision bigint NOT NULL,
    session_tag text,
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    expires_at timestamptz NOT NULL
);
CREATE INDEX expiring_profile_proofs ON companion_service.account_proofs(expires_at);
CREATE TABLE companion_service.account_profile_events (
    actor_sid text NOT NULL REFERENCES companion_service.principals,
    command_id uuid NOT NULL, assertion_id uuid NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint)=32),
    target_sid text NOT NULL,
    action text NOT NULL CHECK (action IN
        ('invite','verify_contact','confirm_contact','request_removal','confirm_removal')),
    status text NOT NULL CHECK (status IN
        ('queued','verified','removed','unavailable','stale_profile','protected_user',
         'invalid_proof','already_verified','try_later')),
    challenge_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,command_id)
);
CREATE INDEX account_actor_history ON companion_service.account_profile_events(actor_sid,recorded_at DESC);
CREATE INDEX account_invitation_history ON companion_service.account_profile_events(target_sid,recorded_at DESC)
    WHERE action='invite' AND status='queued';

-- Retire only the account that supplied the still-current removal challenge.
-- Preserve its identity for old approvals and prohibit reactivation by old clients.
CREATE FUNCTION companion_service.retire_profile(
    person text, expected bigint, challenge uuid, proof bytea, session_key text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM 1 FROM companion_service.state WHERE singleton FOR UPDATE;
    UPDATE companion_service.principals p SET
        enabled=false, removed=true, access_revision=p.access_revision+1,
        assign_part_types=false, manage_part_types=false, manage_users=false,
        submit_suggestions=false, edit_bom_drafts=false, release_boms=false,
        purchasing=false, prepare_purchases=false, approve_purchases=false, receive_purchases=false,
        purchase_limit_currency=NULL, purchase_limit_amount=NULL
    FROM companion_service.account_profiles a, companion_service.account_proofs k
    WHERE p.sid=person AND p.enabled AND NOT p.removed AND a.sid=p.sid AND a.revision=expected
      AND k.sid=p.sid AND k.purpose='remove' AND k.destination=a.contact
      AND k.access_revision=p.access_revision AND k.profile_revision=a.revision
      AND k.challenge_id=challenge AND k.digest=proof AND k.attempts<5
      AND k.expires_at>clock_timestamp() AND k.session_tag IS NOT DISTINCT FROM session_key
      AND (p.role<>'Administrator' OR EXISTS (
          SELECT 1 FROM companion_service.principals other
          WHERE other.enabled AND other.role='Administrator' AND other.sid<>person
      ));
    IF NOT FOUND THEN RETURN false; END IF;
    -- The existing access-change trigger revokes employee sessions on disable.
    DELETE FROM companion_service.employee_sessions WHERE sid=person;
    DELETE FROM companion_service.employee_credentials WHERE sid=person;
    DELETE FROM companion_service.account_profiles WHERE sid=person;
    RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.retire_profile(text,bigint,uuid,bytea,text) FROM PUBLIC;
"""
PROFILE_DIGEST = sha256(PROFILE_SQL.encode()).hexdigest()


def install_account_profile(connection, runtime_role):
    prior = connection.execute(
        "SELECT num_nonnulls(to_regclass('companion_service.account_profile_schema'), "
        "to_regclass('companion_service.account_profiles'),to_regclass('companion_service.account_proofs'),"
        "to_regclass('companion_service.account_profile_events'),to_regprocedure(%s),"
        "(SELECT attnum FROM pg_attribute WHERE attrelid='companion_service.principals'::regclass "
        "AND attname='removed' AND NOT attisdropped)) AS objects",
        (RETIRE,),
    ).fetchone()
    objects = prior["objects"] if isinstance(prior, dict) else prior[0]
    if objects:
        if objects != 6:
            raise EnrollmentMismatch("Incomplete account profile schema")
        receipt = connection.execute(
            "SELECT count(*)=1 AND bool_and(to_jsonb(m)->'singleton'='true'::jsonb AND "
            "to_jsonb(m)->>'digest'=%s) AS valid FROM companion_service.account_profile_schema m",
            (PROFILE_DIGEST,),
        ).fetchone()
        if not (receipt["valid"] if isinstance(receipt, dict) else receipt[0]):
            raise EnrollmentMismatch("Account profile schema receipt missing or changed")
        return install_personal(connection, runtime_role)
    connection.execute(PROFILE_SQL)
    connection.execute("INSERT INTO companion_service.account_profile_schema VALUES (true,%s)", (PROFILE_DIGEST,))
    for statement in (
        "GRANT SELECT ON companion_service.account_profile_schema TO {}",
        "GRANT SELECT,INSERT,UPDATE ON companion_service.account_profiles TO {}",
        "GRANT SELECT,INSERT,UPDATE,DELETE ON companion_service.account_proofs TO {}",
        "GRANT SELECT,INSERT ON companion_service.account_profile_events TO {}",
        "GRANT EXECUTE ON FUNCTION " + RETIRE + " TO {}",
    ):
        connection.execute(sql.SQL(statement).format(sql.Identifier(runtime_role)))
    install_personal(connection, runtime_role)
    return True


def verify_account_profile(connection):
    row = connection.execute(
        "SELECT digest, has_function_privilege(%s,'EXECUTE') "
        "AND NOT has_any_column_privilege('companion_service.principals','UPDATE') "
        "AND NOT has_table_privilege('companion_service.employee_credentials','DELETE') "
        "AND (SELECT bool_and(has_table_privilege(name,'SELECT') "
        "AND has_table_privilege(name,'INSERT')=can_add "
        "AND has_any_column_privilege(name,'UPDATE')=can_edit "
        "AND has_table_privilege(name,'DELETE')=can_delete "
        "AND NOT has_table_privilege(name,'TRUNCATE')) FROM (VALUES "
        "('companion_service.account_profile_schema',false,false,false),"
        "('companion_service.account_profiles',true,true,false),"
        "('companion_service.account_proofs',true,true,true),"
        "('companion_service.account_profile_events',true,false,false)"
        ") AS allowed(name,can_add,can_edit,can_delete)) AS valid "
        "FROM companion_service.account_profile_schema WHERE singleton",
        (RETIRE,),
    ).fetchone()
    if not row or row["digest"] != PROFILE_DIGEST or not row["valid"]:
        raise EnrollmentMismatch("Account profile schema or runtime permissions differ")
    verify_personal(connection)
