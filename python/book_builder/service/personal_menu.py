"""A default for the authenticated Companion account on previously unconfigured computers."""

from typing import Literal
from uuid import UUID

from pydantic import Field

from .api_contract import ContextChanged, Revision, ServiceContext, parse_body
from .personal_language import AdditionalLanguage, LanguageChoice
from .policy_values import Model
from .store import authorize

Layout = Literal["side", "compact", "top"]


class PersonalSettings(Model):
    default_menu: Layout | None
    menu_revision: Revision | None
    interface_language: LanguageChoice | None = None
    language_revision: Revision | None = None
    language_available: bool = False
    supports_additional_languages: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    interface_locale: AdditionalLanguage | None = Field(default=None, exclude_if=lambda value: value is None)


class SavePersonalMenuBody(Model):
    expected_context: ServiceContext
    expected_revision: Revision | None
    layout: Layout | None


class PersonalMenuSaved(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


def personal_settings(connection, actor, *, include_locales=False):
    # Detect both optional extensions in the original two round trips on the access hot path.
    installed = connection.execute(
        "SELECT to_regclass('companion_service.personal_settings_schema') IS NOT NULL AS menus,"
        "to_regclass('companion_service.interface_language_schema') IS NOT NULL AS languages,"
        "to_regclass('companion_service.interface_locale_schema') IS NOT NULL AS locales"
    ).fetchone()
    if not installed["menus"]:
        return None
    if not installed["languages"]:
        row = connection.execute(
            "SELECT layout AS default_menu,revision::text AS menu_revision FROM companion_service.personal_menus "
            "WHERE actor_sid=%s ORDER BY revision DESC LIMIT 1",
            (actor.sid,),
        ).fetchone()
        return PersonalSettings(**row) if row else PersonalSettings(default_menu=None, menu_revision=None)
    select = (
        "SELECT m.layout AS default_menu,m.revision::text AS menu_revision,"
        "l.language AS interface_language,l.revision::text AS language_revision "
    )
    latest = (
        "FROM (VALUES(true)) AS one(stub) LEFT JOIN ("
        "SELECT layout,revision FROM companion_service.personal_menus WHERE actor_sid=%s ORDER BY revision DESC LIMIT 1"
        ") m ON true LEFT JOIN ("
        "SELECT actor_sid,language,revision FROM companion_service.interface_languages "
        "WHERE actor_sid=%s ORDER BY revision DESC LIMIT 1"
        ") l ON true"
    )
    if include_locales and installed["locales"]:
        select += ",true AS supports_additional_languages,t.locale AS interface_locale "
        latest += (
            " LEFT JOIN companion_service.interface_locales t ON (t.actor_sid=l.actor_sid AND t.revision=l.revision)"
        )
    row = connection.execute(select + latest, (actor.sid, actor.sid)).fetchone()
    return PersonalSettings(**row, language_available=True)


def save_menu(store, actor, context, request):
    command = parse_body(request.body, SavePersonalMenuBody)
    if command.expected_context != context:
        raise ContextChanged
    key = UUID(request.command_id)
    with store.transaction(write=True) as connection:
        store.state(connection, lock=True)
        authorize(connection, actor)
        current = personal_settings(connection, actor)
        if current is None:
            return 503, {"error": "unavailable"}
        prior = connection.execute(
            "SELECT layout, expected_revision::text, revision FROM companion_service.personal_menus "
            "WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, key),
        ).fetchone()
        if prior:
            if prior["layout"] != command.layout or prior["expected_revision"] != command.expected_revision:
                return 409, {"error": "changed_command"}
            revision = prior["revision"]
        elif current.menu_revision != command.expected_revision:
            return 409, {"error": "stale_menu"}
        else:
            row = connection.execute(
                "INSERT INTO companion_service.personal_menus (actor_sid, command_id, expected_revision, layout) "
                "VALUES (%s,%s,%s,%s) RETURNING revision",
                (actor.sid, key, command.expected_revision, command.layout),
            ).fetchone()
            revision = row["revision"]
    result = PersonalMenuSaved(contract="companion-v1", context=context, revision=str(revision))
    return 200, result.model_dump(mode="json")
