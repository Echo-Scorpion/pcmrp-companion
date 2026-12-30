"""Regression checks for retiring batch rename and hot-folder automation."""

from __future__ import annotations

from pathlib import Path

import pytest

from book_builder.main import IPCHandler

MIGRATIONS_DIR = Path(__file__).parents[1] / "pcmrp" / "migrations"


@pytest.fixture
def handler(tmp_path) -> IPCHandler:
    instance = IPCHandler(
        pcmrp_data_path=None,
        db_path=str(tmp_path / "companion.db"),
        snapshot_db_path=str(tmp_path / "snapshot.db"),
    )
    try:
        yield instance
    finally:
        instance.db.close()
        instance.snapshot.close()


def test_batch_rename_and_hot_folder_ipc_methods_are_not_exposed(handler: IPCHandler) -> None:
    retired_methods = (
        "preview_drawing_renames",
        "apply_drawing_renames",
        "get_rename_queue_status",
        "queue_rename",
        "scan_drawing_inbox",
        "get_hot_folder_status",
        "set_hot_folder_path",
    )

    for method in retired_methods:
        assert method not in handler.handlers
        with pytest.raises(KeyError, match=f"Unknown method: {method}"):
            handler.handle_request(method, {})


def test_forward_migration_drops_legacy_rename_queue() -> None:
    migration = MIGRATIONS_DIR / "025_drop_rename_queue.sql"

    sql = migration.read_text(encoding="utf-8").lower()

    assert "drop table if exists rename_queue" in sql


def test_drawing_lookup_keeps_configured_path_and_does_not_rename_files(
    handler: IPCHandler,
    tmp_path,
) -> None:
    drawings_path = tmp_path / "drawings"
    drawings_path.mkdir()
    drawing = drawings_path / "UTLN34085-MAIN-FRAME.pdf"
    drawing.touch()
    handler.handle_request(
        "set_config",
        {"key": "drawings_path", "value": str(drawings_path)},
    )

    result = handler.handle_request("list_drawings", {})

    assert [item["filename"] for item in result] == [drawing.name]
    assert drawing.exists()
    assert list(drawings_path.iterdir()) == [drawing]
