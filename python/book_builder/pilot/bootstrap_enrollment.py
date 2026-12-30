"""Fixed administrator enrollment shared by setup and synthetic maintenance."""

import json
import os
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from psycopg.conninfo import conninfo_to_dict

from book_builder.bridge_assertions import valid_sid

from .enrollment_files import read_bytes, read_text, unique_object

DATABASE_PORT = 18447
BOOTSTRAP_ROLE = "pcmrp_pilot_bootstrap"


@dataclass(frozen=True)
class BootstrapEnrollment:
    instance_id: UUID
    administrator_sid: str
    bootstrap_token: UUID = field(repr=False)
    owner_conninfo: str = field(repr=False)
    stockroom_sid: str | None = None


def preparation_claim(administrator_sid: str, stockroom_sid: str | None) -> bytes:
    """Bind the ordered pair before writing any cluster or credential inputs."""
    if not valid_sid(administrator_sid) or (
        stockroom_sid is not None and (not valid_sid(stockroom_sid) or stockroom_sid == administrator_sid)
    ):
        raise ValueError("Invalid pilot person enrollment")
    if stockroom_sid is None:
        return b"pilot-cluster-prepare-1"
    people = f"{administrator_sid}\n{stockroom_sid}".encode("ascii")
    return b"pilot-cluster-prepare-2:" + sha256(people).hexdigest().encode("ascii")


def _uuid(value):
    if not isinstance(value, str):
        raise ValueError("Invalid pilot enrollment identity")
    parsed = UUID(value)
    if not parsed.int or str(parsed) != value:
        raise ValueError("Invalid pilot enrollment identity")
    return parsed


def _verify_preparation(admin: Path, data: bytes, instance: UUID, paired: bool, claim: bytes) -> None:
    # The native Prepare result independently retains the cluster receipt hash.
    # Stand-alone legacy policy enrollments have no receipt or launch claim.
    path = admin / "cluster.complete.json"
    if not paired and not os.path.lexists(path) and not os.path.lexists(admin / "prepare.launch"):
        return
    if read_bytes(admin / "prepare.launch", 128) != claim:
        raise ValueError("Pilot people differ from the original preparation claim")
    receipt = json.loads(read_text(path, 4096), object_pairs_hook=unique_object)
    if (
        not isinstance(receipt, dict)
        or receipt.get("schema") != "pilot-cluster-prepared-1"
        or receipt.get("synthetic") is not True
        or receipt.get("instance_id") != str(instance)
        or ("bootstrapSha256" in receipt) != paired
        or ("claimSha256" in receipt) != paired
        or (paired and receipt["bootstrapSha256"] != sha256(data).hexdigest().upper())
        or (paired and receipt["claimSha256"] != sha256(claim).hexdigest().upper())
    ):
        raise ValueError("Pilot bootstrap differs from the prepared cluster")


def read_bootstrap(root: Path, *, port: int = DATABASE_PORT, role: str = BOOTSTRAP_ROLE) -> BootstrapEnrollment:
    """Read protected fixed files only; the caller establishes administrator ACLs."""
    admin = root / "admin"
    data = read_bytes(admin / "bootstrap.json", 16384)
    value = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_object)
    keys = {"schema", "synthetic", "instance_id", "bootstrap_token", "administrator_sid", "owner_conninfo"}
    paired = isinstance(value, dict) and value.get("schema") == "pilot-bootstrap-2"
    if paired:
        keys.add("stockroom_sid")
    if (
        not isinstance(value, dict)
        or set(value) != keys
        or (not paired and value["schema"] != "pilot-bootstrap-1")
        or (paired and value["stockroom_sid"] is None)
        or value["synthetic"] is not True
        or not isinstance(value["owner_conninfo"], str)
        or not 1 <= len(value["owner_conninfo"]) <= 4096
    ):
        raise ValueError("Invalid pilot bootstrap enrollment")
    claim = preparation_claim(value["administrator_sid"], value.get("stockroom_sid"))
    instance, token = _uuid(value["instance_id"]), _uuid(value["bootstrap_token"])
    if _uuid(read_text(admin / "cluster.id", 36)) != instance:
        raise ValueError("Bootstrap instance differs from the prepared cluster")
    _verify_preparation(admin, data, instance, paired, claim)
    target = conninfo_to_dict(value["owner_conninfo"])
    if (
        set(target) != {"host", "port", "dbname", "user", "password", "connect_timeout", "sslmode"}
        or target["host"] != "127.0.0.1"
        or target["port"] != str(port)
        or target["dbname"] != "postgres"
        or target["user"] != role
        or target["sslmode"] != "disable"
        or target["connect_timeout"] != "5"
        or len(target["password"]) < 32
    ):
        raise ValueError("Bootstrap must target the enrolled private pilot cluster")
    return BootstrapEnrollment(
        instance, value["administrator_sid"], token, value["owner_conninfo"], value.get("stockroom_sid")
    )
