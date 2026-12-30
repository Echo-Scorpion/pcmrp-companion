"""Shared authoring choices. This catalog never assigns access or publishes restricted labels."""

from typing import Annotated, Literal
from unicodedata import normalize
from uuid import UUID

from psycopg.types.json import Jsonb
from pydantic import AfterValidator, Field, RootModel, TypeAdapter, model_validator

from .api_contract import ContextChanged, Cursor, Revision, ServiceContext, parse_body
from .company_catalog_schema import has_company_catalog
from .controlled_values import ControlledConflict, DocumentType, Tag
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


class DocumentTypeList(Model):
    choices: tuple[DocumentType, ...] = Field(min_length=3, max_length=100)

    @model_validator(mode="after")
    def unique(self):
        if len({key(choice.name) for choice in self.choices}) != len(self.choices) or len(
            {choice.id for choice in self.choices}
        ) != len(self.choices):
            raise ValueError("Choose distinct document types")
        return self


class DocumentTypeSettings(DocumentTypeList):
    revision: Cursor


class WorkstationList(Model):
    choices: tuple[LeanLabel, ...] = Field(max_length=500)

    @model_validator(mode="after")
    def distinct(self):
        if len({key(name) for name in self.choices}) != len(self.choices):
            raise ValueError("Choose distinct workstations")
        return self


class WorkstationSettings(WorkstationList):
    revision: Cursor


class WorkstationChange(WorkstationList):
    catalog: Literal["workstations"]
    expected_context: ServiceContext
    expected_revision: Cursor


class CompanyCatalog(Model):
    workstations: WorkstationSettings | None = Field(default=None, exclude_if=lambda value: value is None)
    tags: TagSettings
    document_types: DocumentTypeSettings | None = Field(default=None, exclude_if=lambda value: value is None)


class TagChange(TagList):
    catalog: Literal["tags"]
    expected_context: ServiceContext
    expected_revision: Cursor


class DocumentTypeChange(DocumentTypeList):
    catalog: Literal["document_types"]
    expected_context: ServiceContext
    expected_revision: Cursor


class CatalogChange(
    RootModel[Annotated[TagChange | DocumentTypeChange | WorkstationChange, Field(discriminator="catalog")]]
):
    pass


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


def document_types(db):
    row = latest(db, "document_types")
    if row:
        return DocumentTypeSettings(revision=str(row["revision"]), choices=tuple(row["settings"]["choices"]))
    return DocumentTypeSettings(
        revision="0",
        choices=tuple(
            DocumentType(id=kind, name=name, kind=kind)
            for kind, name in (("drawing", "Drawing"), ("sop", "SOP"), ("checklist", "Checklist"))
        ),
    )


def require_document_type(db, change, current):
    selected = change.organization.document_type if change.organization else None
    chosen = selected.id if selected else change.kind
    if current and chosen != (current["type_id"] or current["kind"]):
        raise ControlledConflict("stale_document_type")
    if selected and (
        selected.kind != change.kind or not has_company_catalog(db) or selected not in document_types(db).choices
    ):
        raise ControlledConflict("stale_document_type")


def company_catalog(db):
    if not has_company_catalog(db):
        return None
    row = latest(db, "workstations")
    stations = (
        WorkstationSettings(revision=str(row["revision"]), choices=tuple(row["settings"]["choices"]))
        if row
        else WorkstationSettings(revision="0", choices=())
    )
    return CompanyCatalog(tags=_tags(db), document_types=document_types(db), workstations=stations)


def configure_catalog(store, actor, context, request):
    change = parse_body(request.body, CatalogChange).root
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
            if isinstance(change, DocumentTypeChange):
                # Renaming is safe. Never orphan a previous ID or change its file policy.
                proposed = {item.id: item.kind for item in change.choices}
                if any(proposed.get(item.id) != item.kind for item in document_types(db).choices):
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
