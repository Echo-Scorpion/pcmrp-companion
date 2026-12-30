"""Contracts for deliberate publication of one current guide or its approved folder."""

from typing import Annotated, Literal

from pydantic import Field, SecretStr, model_validator

from .api_contract import Cursor, Revision
from .lean_procedures import Language, ProcedureStep
from .lean_values import LeanBody, LeanId, LeanLabel, LeanResponse
from .policy_values import Model
from .sop_values import SopDigest

PostId = Annotated[str, Field(pattern=r"^[A-F0-9]{32}$")]
PostPassword = Annotated[SecretStr, Field(min_length=15, max_length=128)]
AccessKey = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]


class ManagePost(LeanBody):
    procedure_id: LeanId | None = None
    folder: LeanLabel | None = None

    @model_validator(mode="after")
    def one_target(self):
        if bool(self.procedure_id) == bool(self.folder):
            raise ValueError("Choose a procedure or a folder")
        if self.folder and any(not s.strip() or s.strip() in (".", "..") for s in self.folder.split("/")):
            raise ValueError("Choose the full folder name")
        return self

    @property
    def key(self):
        return (
            "SOP/" + self.procedure_id
            if self.procedure_id
            else "FOLDER/" + "/".join(s.strip().casefold() for s in self.folder.split("/"))
        )


class ChangePost(ManagePost):
    action: Literal["publish", "revoke"]
    expected_version: Cursor
    confirmed: Literal[True]
    revision: Revision | None = None
    days: Annotated[int, Field(ge=1, le=365)] | None = None
    password: PostPassword | None = Field(default=None, repr=False)

    @model_validator(mode="after")
    def target_version(self):
        if self.action == "revoke":
            if self.password or self.days or self.revision:
                raise ValueError("Revoke only the selected link")
        elif not self.days or bool(self.procedure_id) != bool(self.revision):
            raise ValueError("Verify the selected approval and duration")
        if self.password and (not self.password.get_secret_value().strip() or "\0" in self.password.get_secret_value()):
            raise ValueError("Choose a unique password")
        return self


class PostedAddress(Model):
    url: str
    grid: tuple[Annotated[str, Field(pattern="^[01]{21,85}$")], ...]


class PostStatus(LeanResponse):
    version: Cursor
    origin: str | None
    active: bool
    revision: Revision | None = None
    available: bool
    protected: bool
    expires_at: str | None = None
    token: PostId | None = None
    links: dict[str, PostedAddress] = Field(default_factory=dict)
    count: int = 0
    reason: str | None = None


class ReadPost(Model):
    token: PostId = Field(repr=False)
    view: Literal["steps", "pdf", "folder", "media", "status"]
    revision: Revision | None = None
    language: Language | None = None
    password: Annotated[SecretStr, Field(min_length=1, max_length=128)] | None = Field(default=None, repr=False)
    session: AccessKey | None = Field(default=None, repr=False)
    sha256: SopDigest | None = None

    @model_validator(mode="after")
    def on_target(self):
        if self.password and self.session:
            raise ValueError("Choose a password or a session")
        if self.view == "media" and not (self.sha256 and self.revision):
            raise ValueError("Choose an exact illustration")
        if self.view != "media" and self.sha256:
            raise ValueError("Unexpected illustration")
        if self.view == "folder" and (self.language or self.revision):
            raise ValueError("Open the current folder")
        return self


class PublicItem(Model):
    title: LeanLabel
    token: PostId
    protected: bool
    revision: Revision
    printable: bool


class PublicGuide(Model):
    full_images: bool = Field(default=False, exclude_if=lambda value: not value)
    status: Literal["password", "folder", "pdf", "steps", "media", "status", "busy"]
    title: LeanLabel | None = None
    procedure_id: LeanId | None = None
    revision: Revision | None = None
    printable: bool = False
    items: tuple[PublicItem, ...] = ()
    steps: tuple[ProcedureStep, ...] = ()
    language: Language | None = None
    languages: tuple[Language, ...] = ()
    watermark: str | None = None
    name: str | None = None
    data: str | None = Field(default=None, repr=False)
    mime: str | None = None
    sha256: SopDigest | None = None
    session: AccessKey | None = Field(default=None, repr=False)
