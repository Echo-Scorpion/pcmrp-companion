"""Caller-only display preferences. Never an identity, role, history label or contact."""

import base64
import unicodedata
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Revision
from .policy_values import Model


def _name(value: str):
    if (
        value.strip() != value
        or not value.isprintable()
        or not any(letter.isalnum() for letter in value)
        or value != unicodedata.normalize("NFC", value)
    ):
        raise ValueError("Use a printable name")
    return value


# Exactly 128 x 128 x RGB8. No image formats, EXIF, links, scripts or filenames.
DisplayName = Annotated[str, Field(min_length=1, max_length=80), AfterValidator(_name)]
Picture = Annotated[str, Field(min_length=65536, max_length=65536, pattern=r"^[A-Za-z0-9+/]+$")]


class PersonalView(Model):
    revision: Revision
    display_name: DisplayName | None = Field(repr=False)
    picture: Picture | None = Field(repr=False)


class PersonalChange(Model):
    display_name: DisplayName | None = Field(repr=False)
    picture_action: Literal["keep", "replace", "remove"]
    picture: Picture | None = Field(default=None, repr=False)

    @model_validator(mode="after")
    def only_replacements_include_pixels(self):
        replace = self.picture_action == "replace"
        if replace != ("picture" in self.model_fields_set) or replace != (self.picture is not None):
            raise ValueError("Only a replacement includes picture pixels")
        return self


def read(db, sid):
    row = db.execute(
        "SELECT revision,display_name,picture FROM companion_service.account_personal WHERE sid=%s",
        (sid,),
    ).fetchone()
    if not row:
        return PersonalView(revision="1", display_name=None, picture=None)
    picture = base64.b64encode(row["picture"]).decode("ascii") if row["picture"] is not None else None
    return PersonalView(revision=str(row["revision"]), display_name=row["display_name"], picture=picture)


def save(db, actor, command_id, command, fingerprint):
    # The caller owns the enrollment lock. Contact and sign-in challenges have
    # their own revision, independent of replacing a picture.
    update = command.personal
    current = db.execute(
        "SELECT revision FROM companion_service.account_personal WHERE sid=%s FOR UPDATE", (actor.sid,)
    ).fetchone()
    revision = current["revision"] if current else 1
    status = "stale_profile"
    if str(revision) == command.expected_revision:
        picture = base64.b64decode(update.picture, validate=True) if update.picture else None
        # Cascade personal settings on retirement, including for accounts that
        # have never set up a contact address.
        db.execute(
            "INSERT INTO companion_service.account_profiles(sid,revision) VALUES(%s,1) ON CONFLICT(sid) DO NOTHING",
            (actor.sid,),
        )
        db.execute(
            "INSERT INTO companion_service.account_personal(sid,revision,display_name,picture) VALUES(%s,%s,%s,%s) "
            "ON CONFLICT(sid) DO UPDATE SET revision=excluded.revision, display_name=excluded.display_name, "
            "picture=CASE WHEN %s THEN account_personal.picture ELSE excluded.picture END",
            (actor.sid, revision + 1, update.display_name, picture, update.picture_action == "keep"),
        )
        status = "saved"
    db.execute(
        "INSERT INTO companion_service.account_personal_events(actor_sid,command_id,assertion_id,fingerprint,status) "
        "VALUES(%s,%s,%s,%s,%s)",
        (actor.sid, command_id, actor.assertion_id, fingerprint, status),
    )
    return status, None
