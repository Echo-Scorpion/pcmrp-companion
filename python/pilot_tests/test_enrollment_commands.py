"""Fixed installer commands retain per-invocation results without host changes."""

import json
from uuid import uuid4

import pytest
from pilot_tests.test_backend_enrollment import enrollment_tool  # noqa: F401
from pilot_tests.test_boot_history import stopped_host  # noqa: F401
from pilot_tests.test_cluster_preparation import SID, installation  # noqa: F401


def test_prepare_allows_only_the_native_operations_area_and_claims_before_writes(installation, enrollment_tool):  # noqa: F811
    (installation / "admin/temp").mkdir()
    (installation / "admin/operations").mkdir()
    result = enrollment_tool.prepare_cluster(installation, SID)
    assert (installation / "admin/prepare.launch").is_file()
    assert result["instance_id"] == (installation / "database/instance.id").read_text()


def test_partial_prepare_cannot_retry_even_before_identity_creation(installation, enrollment_tool, monkeypatch):  # noqa: F811
    original = enrollment_tool._write_new

    def fail(path, value):
        if path.name == "cluster.id":
            raise OSError("synthetic write failure")
        original(path, value)

    with monkeypatch.context() as patch:
        patch.setattr(enrollment_tool, "_write_new", fail)
        with pytest.raises(OSError, match="synthetic"):
            enrollment_tool.prepare_cluster(installation, SID)
    with pytest.raises(ValueError):
        enrollment_tool.prepare_cluster(installation, SID)
    assert not (installation / "admin/cluster.id").exists()


@pytest.mark.parametrize("profile", ["app", "database"])
def test_boot_command_retains_native_request_result(stopped_host, enrollment_tool, monkeypatch, capsys, profile):  # noqa: F811
    root, instance, _ = stopped_host
    request = uuid4().hex
    directory = root / "admin/operations" / request
    directory.mkdir(parents=True)
    (directory / "setup.launch").write_text(str(instance))
    monkeypatch.setattr(
        "sys.argv",
        ["enrollment", "--root", str(root), "--mode", "PrepareBoot", "--profile", profile, "--request", request],
    )
    assert enrollment_tool.main() == 0
    result = json.loads((directory / "operation.json").read_text())
    assert result["profile"] == profile and result["instanceId"] == str(instance)
    assert result == json.loads(capsys.readouterr().out)
    assert enrollment_tool.main() == 1


@pytest.mark.parametrize("argument", [["--profile", "app"], ["--request", "../escape"], ["--request", "A" * 32]])
def test_invalid_command_context_changes_nothing(installation, enrollment_tool, monkeypatch, argument):  # noqa: F811
    monkeypatch.setattr(
        "sys.argv", ["enrollment", "--root", str(installation), "--mode", "Prepare", "--allowed-sid", SID, *argument]
    )
    assert enrollment_tool.main() == 1
    assert not (installation / "admin/cluster.id").exists()
