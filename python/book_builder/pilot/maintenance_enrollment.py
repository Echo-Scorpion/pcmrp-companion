"""Bind administrator maintenance to the already enrolled synthetic instance."""

from pathlib import Path

from psycopg.conninfo import conninfo_to_dict

from .bootstrap_enrollment import BOOTSTRAP_ROLE, DATABASE_PORT, read_bootstrap
from .enrollment_files import read_text
from .host_worker import enrolled_database


def read_maintenance(root: Path, *, port=DATABASE_PORT, role=BOOTSTRAP_ROLE):
    bootstrap = read_bootstrap(root, port=port, role=role)
    database = enrolled_database(root)
    target = conninfo_to_dict(database.conninfo)
    if (
        database.instance_id != bootstrap.instance_id
        or read_text(root / "backend/instance.id", 36) != str(bootstrap.instance_id)
        or read_text(root / "database/instance.id", 36) != str(bootstrap.instance_id)
        or target.get("host") != "127.0.0.1"
        or target.get("port") != str(port)
    ):
        raise ValueError("Maintenance differs from the enrolled synthetic instance")
    return bootstrap, database
