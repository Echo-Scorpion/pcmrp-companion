"""Regression checks for retiring the dormant Decals workflow."""

from __future__ import annotations

import pytest

from book_builder.main import IPCHandler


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


def test_decals_ipc_methods_are_not_exposed(handler: IPCHandler) -> None:
    for method in ("get_decals", "send_decals"):
        assert method not in handler.handlers
        with pytest.raises(KeyError, match=f"Unknown method: {method}"):
            handler.handle_request(method, {})


def test_preflight_contract_has_no_decal_automation_fields(handler: IPCHandler) -> None:
    assert handler.handle_preflight_check({"aerials": []}) == {
        "missing_drawings": [],
    }
