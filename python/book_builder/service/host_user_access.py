"""Explicit installation of employee access on the selected private database."""

from pathlib import Path

from book_builder.pilot.enrollment_files import read_text

from .host_configuration import read_database_configuration
from .host_enrollment import _bootstrap, selected_inputs
from .identity_config import read_identity
from .user_schema import install_users_schema


def install_user_access(root: Path, request_id: str) -> dict:
    selected = selected_inputs(root)
    bootstrap = _bootstrap(root, selected)
    runtime, _ = read_database_configuration(root / "backend")
    if (
        runtime.instance_id != bootstrap.service
        or runtime.source_instance != selected.source_instance
        or read_text(root / "backend/instance.id", 36) != str(bootstrap.service)
        or read_text(root / "backend/source-instance.id", 36) != str(selected.source_instance)
    ):
        raise ValueError("Employee access setup differs from the enrolled service")
    receipt = install_users_schema(
        bootstrap.owner_conninfo,
        bootstrap_token=bootstrap.token,
        runtime=runtime,
        company_identity=read_identity(root / "backend", runtime.instance_id),
    )
    return {**receipt, "request_id": request_id, "source_instance_id": str(selected.source_instance)}
