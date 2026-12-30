"""Administrator-defined top-level Procedures folders. Membership never grants system access."""

from pydantic import Field, model_validator

from .api_contract import Revision
from .lean_values import LeanId, LeanLabel
from .policy_values import Identity, Model
from .sop_scope import normalized, path
from .sop_values import SopDigest, SopLink


def root(folder):
    return path(folder).split("/", 1)[0] if folder else ""


class SopReaderTags(Model):
    sid: Identity
    tags: tuple[LeanLabel, ...] = Field(min_length=1, max_length=20)


class SopSite(Model):
    name: LeanLabel
    members: tuple[Identity, ...] = Field(default=(), max_length=500)
    supervisors: tuple[Identity, ...] = Field(default=(), max_length=500)
    tags: tuple[LeanLabel, ...] = Field(default=(), max_length=20)
    managers: tuple[Identity, ...] = Field(default=(), max_length=500, exclude_if=lambda value: not value)
    eligible_readers: tuple[Identity, ...] = Field(default=(), max_length=500, exclude_if=lambda value: not value)
    reader_tags: tuple[SopReaderTags, ...] | None = Field(
        default=None, max_length=500, exclude_if=lambda value: value is None
    )

    @property
    def reader_slots(self):
        return set(self.members).union(self.eligible_readers)

    @model_validator(mode="after")
    def distinct(self):
        if self.name in (".", "..") or "/" in self.name or "\\" in self.name:
            raise ValueError("Use one top-level folder per site")
        if len(set(self.members + self.supervisors)) != len(self.members) + len(self.supervisors):
            raise ValueError("Choose a person once per site")
        if len(set(self.managers)) != len(self.managers) or not set(self.managers) <= set(self.supervisors):
            raise ValueError("Choose each delegated manager once from this site's supervisors")
        if (
            len(set(self.eligible_readers)) != len(self.eligible_readers)
            or len(self.reader_slots) > 500
            or not self.reader_slots.isdisjoint(self.supervisors)
        ):
            raise ValueError("Choose up to 500 distinct current or eligible site readers")
        if len({normalized(tag) for tag in self.tags}) != len(self.tags) or any("," in tag for tag in self.tags):
            raise ValueError("Use distinct individual site tags")
        limits = self.reader_tags or ()
        if len({row.sid for row in limits}) != len(limits) or any(
            row.sid not in self.members or len(set(row.tags)) != len(row.tags) or not set(row.tags) <= set(self.tags)
            for row in limits
        ):
            raise ValueError("Choose distinct current readers and tags from this site")
        return self


class SopSiteTotals(Model):
    name: LeanLabel
    instructions: int
    released: int
    pending: int
    examples: tuple[LeanId, ...] = Field(default=(), max_length=12)


class SopSiteInventory(Model):
    sites: tuple[SopSiteTotals, ...]
    central_only: int
    central_examples: tuple[LeanId, ...]
    visitor_links: int
    linked_passes: int = Field(default=0, exclude_if=lambda value: not value)


class SopSiteCopy(Model):
    source: SopLink
    reviewed: SopDigest


class SopSiteOrigin(Model):
    source: SopLink
    source_site: LeanLabel
    destination_site: LeanLabel
    policy_revision: Revision


class SopSiteCopyPreview(SopSiteOrigin):
    digest: SopDigest
    title: LeanLabel
    readers: int
    supervisors: int
    attachments: int
