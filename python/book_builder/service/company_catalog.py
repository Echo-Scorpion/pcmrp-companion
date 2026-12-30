"""Shared authoring choices. This catalog never assigns access or publishes restricted labels."""

from typing import Annotated, Literal
from unicodedata import normalize
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import AfterValidator, Field, TypeAdapter, model_validator

from .api_contract import ContextChanged, Cursor, Revision, ServiceContext, parse_body
from .company_catalog_schema import has_company_catalog
from .controlled_values import Tag
from .lean_values import LeanConflict, LeanLabel
from .policy_values import Model
from .store import authorize

# Every published choice must also be accepted by the document and form library.
_document_tag = TypeAdapter(Tag)
TagChoice = Annotated[
    LeanLabel, Field(max_length=28, pattern=r"^[^,|/]+$"), AfterValidator(_document_tag.validate_python)
]


def key(text):
    return normalize("NFC", text.strip().casefold())


class TagList(Model):
    choices: tuple[TagChoice, ...] = Field(max_length=500)
    allow_new: bool

    @model_validator(mode="after")
    def unique(self):
        if len({key(tag) for tag in self.choices}) != len(self.choices):
            raise ValueError("Choose distinct tags")
        return self


class TagSettings(TagList):
    revision: Cursor


class CompanyCatalog(Model):
    tags: TagSettings


class CatalogChange(TagList):
    catalog: Literal["tags"]
    expected_context: ServiceContext
    expected_revision: Cursor


class CatalogReceipt(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    revision: Revision


CATALOG_ROUTE = ("/users/configure-catalog", "configureCompanyCatalog", CatalogChange, CatalogReceipt)


def latest(db, name):
    return db.execute(
        "SELECT revision,settings FROM companion_service.company_catalog_changes "
        "WHERE catalog=%s ORDER BY revision DESC LIMIT 1",
        (name,),
    ).fetchone()


def _tags(db):
    row = latest(db, "tags")
    if not row:
        return TagSettings(revision="0", choices=(), allow_new=True)
    return TagSettings(
        revision=str(row["revision"]), choices=tuple(row["settings"]["choices"]), allow_new=row["settings"]["allow_new"]
    )


def shared_tag_settings(db):
    return _tags(db) if has_company_catalog(db) else None


def company_catalog(db):
    if not has_company_catalog(db):
        return None
    return CompanyCatalog(tags=_tags(db))


def configure_catalog(store, actor, context, request):
    change = parse_body(request.body, CatalogChange)
    if change.expected_context != context:
        raise ContextChanged
    command = UUID(request.command_id)
    settings = change.model_dump(mode="json", exclude={"expected_context", "expected_revision", "catalog"})
    expected = int(change.expected_revision)
    with store.transaction(write=True) as db:
        store.state(db, lock=True)
        authorize(db, actor, write=True)
        if not has_company_catalog(db):
            return 409, {"error": "stale_catalog"}
        first = db.execute(
            "SELECT catalog,revision,settings FROM companion_service.company_catalog_changes "
            "WHERE actor_sid=%s AND command_id=%s",
            (actor.sid, command),
        ).fetchone()
        if first:
            if first["catalog"] != change.catalog or first["revision"] != expected + 1 or first["settings"] != settings:
                return 409, {"error": "changed_command"}
        else:
            prior = latest(db, change.catalog)
            if (prior["revision"] if prior else 0) != expected:
                return 409, {"error": "stale_catalog"}
            db.execute(
                "INSERT INTO companion_service.company_catalog_changes(catalog,revision,settings,actor_sid,command_id) VALUES (%s,%s,%s,%s,%s)",
                (change.catalog, expected + 1, Jsonb(settings), actor.sid, command),
            )
    return 200, CatalogReceipt(contract="companion-v1", context=context, revision=str(expected + 1)).model_dump(
        mode="json"
    )


def require_tags(db, proposed, previous=(), *, area=None, folder=None, conflict=LeanConflict):
    """Retained values stay on their own record. Restriction labels are resolved per area only."""
    added = {key(tag) for tag in proposed} - {key(tag) for tag in previous}
    if not added or not has_company_catalog(db):
        return
    tags = _tags(db)
    if tags.allow_new:
        return
    added.difference_update(key(tag) for tag in tags.choices)
    if added and area in {"kanban", "procedures"}:
        from .kanban_access import policy
        from .shared_tags import labels
        from .sop_access import approval_policy

        kanban = area == "kanban"
        rules = approval_policy(db)
        private = policy(db)[1].private_tags if kanban else ()
        if not kanban and rules.sites:
            from .sop_scope import normalized
            from .sop_site_values import root

            site = root(folder)
            private = tuple(tag for item in rules.sites if normalized(item.name) == site for tag in item.tags)
            groups = tuple(group for group in rules.groups if not group.site or normalized(group.site) == site)
            rules = rules.model_copy(update={"groups": groups})
        restricted = labels(rules, kanban=kanban, private=private)
        added.difference_update(key(tag) for tag in restricted)
    if added:
        raise conflict("unlisted_tag")
