"""Order in the approved directory. Filing, posting and access paths stay canonical."""

import re
from collections import defaultdict
from dataclasses import dataclass
from hashlib import sha256
from json import dumps
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .lean_values import LeanBody, LeanConflict
from .policy_values import Model
from .sop_scope import normalized

Key = Annotated[str, Field(pattern=r"^(FOLDER/[A-F0-9]{20}|[A-Z0-9][A-Z0-9._-]{0,30})$")]
Stamp = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def folder_code(name):
    return "FOLDER/" + sha256(name.encode("utf-8")).hexdigest()[:20].upper()


def folders(value):
    parts = []
    for name in (value or "").split("/"):
        if name.strip():
            parts.append(name.strip())
            path = " / ".join(parts)
            yield folder_code(path), path


def _folder(key):
    return key.startswith("FOLDER/")


def _natural(text):
    return tuple(int(part) if n % 2 else normalized(part) for n, part in enumerate(re.split(r"([0-9]+)", text)))


class Move(Model):
    snapshot: Stamp
    item: Key
    action: Literal["before", "after", "promote"]
    anchor: Key | None = None

    @model_validator(mode="after")
    def check_move(self):
        if self.action == "promote":
            if self.anchor or not _folder(self.item):
                raise ValueError("Only a folder can move up a level")
        elif not self.anchor or self.anchor == self.item or _folder(self.anchor) != _folder(self.item):
            raise ValueError("Choose a different sibling")
        return self


class SopOrganize(Move, LeanBody):
    pass


class DirectoryOrder(Model):
    snapshot: Stamp | None = Field(default=None, exclude_if=lambda v: v is None)
    paths: dict[str, str]
    positions: dict[str, int]


@dataclass(frozen=True)
class Entry:
    key: str
    folder: str | None
    revision: int | None


@dataclass(frozen=True)
class Placement:
    item: str
    parent: str
    siblings: tuple[str, ...]
    promote: bool


class Library:
    """Build from active approvals and the latest order per branch. No media or step data."""

    def __init__(self, entries, history, hidden, *, sites=False, version=0):
        self.sites = sites
        self.version = version
        self.hidden = hidden
        self.parents = {}
        self.names = {}
        self.approved_paths = set()
        self.at_name = defaultdict(set)
        self.approved = {}
        editing = []
        self.scopes = defaultdict(set)
        self.pending = set()
        for row in entries:
            parent = ""
            for code, path in folders(row.folder):
                self.parents[code] = parent
                self.names[code] = path.rsplit(" / ", 1)[-1]
                self.at_name[parent, normalized(self.names[code])].add(code)
                if row.revision is not None:
                    self.approved_paths.add(code)
                parent = code
            if row.revision is None:
                editing.append((parent, row.key))
                self.pending.add(row.key)
            else:
                self.parents[row.key] = parent
                self.approved[row.key] = row.revision
        ranks = {}
        for change in history:
            if change.promote:
                self._restore(change)
            ranks[change.parent, _folder(change.item)] = {key: i for i, key in enumerate(change.siblings)}
        self.visible = self.approved.keys() - hidden
        active = set()
        self.displayed = set()
        for key in self.approved:
            for ancestor in self._chain(key):
                self.scopes[ancestor].add(key)
                active.add(ancestor)
                if key in self.visible:
                    self.displayed.add(ancestor)
        for parent, key in editing:
            for ancestor in self._chain(parent):
                self.scopes[ancestor].add(key)
        self.paths = {}
        self.children = defaultdict(list)
        self.positions = {}
        for key, parent in self.parents.items():
            if _folder(key):
                self.paths[key] = " / ".join(reversed([self.names[node] for node in self._chain(key)]))
            if key in active:
                self.children[parent, _folder(key)].append(key)
        for scope, children in self.children.items():
            order = ranks.get(scope, {})
            children.sort(key=lambda key: (order.get(key, len(order)), _natural(self.names.get(key, key)), key))
        self._number("")
        signature = [(key, self.approved.get(key), self.parents[key]) for key in self.positions]
        self.snapshot = sha256(dumps([version, sites, signature], separators=(",", ":")).encode()).hexdigest()

    def _chain(self, node):
        while node:
            yield node
            node = self.parents[node]

    def _number(self, parent):
        for is_folder in (False, True):
            for key in self.children[parent, is_folder]:
                if key not in self.displayed:
                    continue
                self.positions[key] = len(self.positions)
                if is_folder:
                    self._number(key)

    def _collision(self, item, destination, *, approved_only=False):
        name = normalized(self.names[item])
        same = self.at_name[destination, name] - {item}
        if approved_only:
            same.intersection_update(self.approved_paths)
        return next(iter(same), None)

    def _restore(self, change):
        # Source identities survive later approvals. Never merge a new physical
        # destination with an older promotion or bypass a newly enabled site root.
        item, parent = change.item, change.parent
        if item not in self.approved_paths or parent and parent not in self.approved_paths:
            return
        if self.sites and not parent:
            return
        if parent and parent not in self._chain(self.parents[item]):
            return
        if not self._collision(item, parent, approved_only=True):
            name = normalized(self.names[item])
            self.at_name[self.parents[item], name].discard(item)
            self.at_name[parent, name].add(item)
            self.parents[item] = parent

    def project(self, codes, keys, *, supervisor):
        if any(key not in self.visible for key in keys):
            raise LeanConflict("stale_lean")
        return DirectoryOrder(
            snapshot=self.snapshot if supervisor else None,
            paths={code: self.paths[code] for code in codes if code in self.paths},
            positions={key: self.positions[key] for key in (*codes, *keys) if key in self.positions},
        )

    def authorize(self, move):
        for key in (move.item, move.anchor):
            if key and (key not in self.positions or self.scopes[key].intersection(self.hidden)):
                raise LeanConflict("lean_missing")

    def change(self, move):
        self.authorize(move)
        item = move.item
        if move.snapshot != self.snapshot or any(
            self.scopes[key].intersection(self.pending) for key in (item, move.anchor) if key
        ):
            raise LeanConflict("stale_lean")
        parent = self.parents[item]
        promote = move.action == "promote"
        if promote:
            if not parent:
                raise LeanConflict("lean_transition")
            parent = self.parents[parent]
            if self.sites and not parent:
                raise LeanConflict("sop_site")
            if collision := self._collision(item, parent):
                if self.scopes[collision].intersection(self.hidden):
                    raise LeanConflict("lean_missing")
                raise LeanConflict("sop_order_conflict")
        elif self.parents[move.anchor] != parent:
            raise LeanConflict("lean_transition")
        previous = self.children[parent, _folder(item)]
        siblings = [key for key in previous if key != item]
        if promote:
            siblings.append(item)
        else:
            index = siblings.index(move.anchor) + int(move.action == "after")
            siblings.insert(index, item)
            if previous == siblings:
                raise LeanConflict("stale_lean")
        return Placement(item, parent, tuple(siblings), promote)
