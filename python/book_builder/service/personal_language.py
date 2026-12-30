"""Per-employee interface language. Independent of approved translations, menu, and machine."""

from hashlib import sha256
from typing import Literal
from uuid import UUID

from psycopg import sql

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .database import EnrollmentMismatch
from .policy_values import Model
from .store import authorize

LanguageChoice = Literal["en", "es"]
AdditionalLanguage = Literal[
    "pt", "de", "uk", "nl", "it", "pl", "vi", "zh", "sk", "ht", "no", "fr", "km", "ja", "ar", "si", "fil", "th", "my"
]


class SavePersonalLanguageBody(Model):
    expected_context: ServiceContext
    expected_revision: Revision | None
    language: LanguageChoice | AdditionalLanguage


class PersonalLanguageSaved(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


_SCHEMA = """
CREATE TABLE companion_service.interface_language_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.interface_languages(
    actor_sid text NOT NULL REFERENCES companion_service.principals(sid),
    revision bigint NOT NULL CHECK(revision>0),
    expected_revision bigint,
    language text NOT NULL CHECK(language IN ('en','es')),
    command_id uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(actor_sid,revision),
    UNIQUE(actor_sid,command_id),
    CHECK(revision=coalesce(expected_revision,0)+1)
);
"""
_DIGEST = sha256(_SCHEMA.encode("utf-8")).hexdigest()

# Preserve the original contract, schema marker and history. A legacy desktop
# reads English for these revisions and can still switch to English or Spanish
# using the current revision. The actual choice shares its atomic save/receipt.
_LOCALES = """
CREATE TABLE companion_service.interface_locale_schema (
    singleton boolean PRIMARY KEY CHECK(singleton),
    sql_sha256 text NOT NULL
);
CREATE TABLE companion_service.interface_locales (
    actor_sid text NOT NULL,
    revision bigint NOT NULL,
    locale text NOT NULL CHECK (locale IN (
        'pt','de','uk','nl','it','pl','vi','zh','sk','ht','no','fr','km','ja','ar','si','fil','th','my'
    )),
    PRIMARY KEY (actor_sid,revision),
    FOREIGN KEY (actor_sid,revision) REFERENCES companion_service.interface_languages(actor_sid,revision)
);
"""
_LOCALE_DIGEST = sha256(_LOCALES.encode("utf-8")).hexdigest()


def has_language(db):
    return bool(
        db.execute("SELECT 1 WHERE to_regclass('companion_service.interface_language_schema') IS NOT NULL").fetchone()
    )


def _has_locales(db):
    return bool(
        db.execute("SELECT 1 WHERE to_regclass('companion_service.interface_locale_schema') IS NOT NULL").fetchone()
    )


def _install_language(db, role):
    db.execute(_SCHEMA)
    db.execute("INSERT INTO companion_service.interface_language_schema VALUES(true,%s)", (_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.interface_language_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.interface_languages TO {}",
    ):
        db.execute(sql.SQL(grant).format(sql.Identifier(role)))


def install_language(db, role):
    if not has_language(db):
        _install_language(db, role)
    if _has_locales(db):
        return False
    db.execute(_LOCALES)
    db.execute("INSERT INTO companion_service.interface_locale_schema VALUES(true,%s)", (_LOCALE_DIGEST,))
    for grant in (
        "GRANT SELECT ON companion_service.interface_locale_schema TO {}",
        "GRANT SELECT,INSERT ON companion_service.interface_locales TO {}",
    ):
        db.execute(sql.SQL(grant).format(sql.Identifier(role)))
    return True


def verify_language(db):
    if not has_language(db):
        return
    if not db.execute(
        "SELECT 1 FROM companion_service.interface_language_schema WHERE singleton AND sql_sha256=%s", (_DIGEST,)
    ).fetchone():
        raise EnrollmentMismatch("Personal language schema differs")
    tables = [("interface_language_schema", False), ("interface_languages", True)]
    if _has_locales(db):
        if not db.execute(
            "SELECT 1 FROM companion_service.interface_locale_schema WHERE singleton AND sql_sha256=%s",
            (_LOCALE_DIGEST,),
        ).fetchone():
            raise EnrollmentMismatch("Additional language schema differs")
        tables.extend([("interface_locale_schema", False), ("interface_locales", True)])
    for table, writing in tables:
        if not db.execute(
            "SELECT 1 FROM (SELECT %s::regclass AS rel) s WHERE has_table_privilege(rel,'SELECT') "
            "AND has_table_privilege(rel,'INSERT')=%s AND has_any_column_privilege(rel,'INSERT')=%s "
            "AND NOT has_any_column_privilege(rel,'UPDATE') AND NOT has_table_privilege(rel,'DELETE') "
            "AND NOT has_table_privilege(rel,'TRUNCATE')",
            ("companion_service." + table, writing, writing),
        ).fetchone():
            raise EnrollmentMismatch("Personal language permissions differ")


def save_language(store, actor, context, request):
    body = parse_body(request.body, SavePersonalLanguageBody)
    if body.expected_context != context:
        raise ContextChanged
    command = UUID(request.command_id)
    with store.transaction(write=True) as db:
        store.state(db, lock=True)
        authorize(db, actor)
        if not has_language(db):
            return 503, {"error": "unavailable"}
        locales = _has_locales(db)
        extended = body.language not in ("en", "es")
        if extended and not locales:
            return 503, {"error": "unavailable"}
        prior = db.execute(
            (
                "SELECT coalesce(t.locale,b.language) AS language,b.expected_revision::text,b.revision "
                "FROM companion_service.interface_languages b LEFT JOIN companion_service.interface_locales t "
                "USING(actor_sid,revision) WHERE b.actor_sid=%s AND b.command_id=%s"
                if locales
                else "SELECT language,expected_revision::text,revision FROM companion_service.interface_languages "
                "WHERE actor_sid=%s AND command_id=%s"
            ),
            (actor.sid, command),
        ).fetchone()
        if prior:
            if prior["language"] != body.language or prior["expected_revision"] != body.expected_revision:
                return 409, {"error": "changed_command"}
            revision = prior["revision"]
        else:
            latest = db.execute(
                "SELECT revision FROM companion_service.interface_languages WHERE actor_sid=%s "
                "ORDER BY revision DESC LIMIT 1",
                (actor.sid,),
            ).fetchone()
            if (str(latest["revision"]) if latest else None) != body.expected_revision:
                return 409, {"error": "stale_language"}
            revision = (latest["revision"] if latest else 0) + 1
            db.execute(
                "INSERT INTO companion_service.interface_languages(actor_sid,revision,expected_revision,language,command_id) "
                "VALUES(%s,%s,%s,%s,%s)",
                (actor.sid, revision, body.expected_revision, "en" if extended else body.language, command),
            )
            if extended:
                db.execute(
                    "INSERT INTO companion_service.interface_locales(actor_sid,revision,locale) VALUES(%s,%s,%s)",
                    (actor.sid, revision, body.language),
                )
    return 200, PersonalLanguageSaved(contract="companion-v1", context=context, revision=str(revision)).model_dump(
        mode="json"
    )
