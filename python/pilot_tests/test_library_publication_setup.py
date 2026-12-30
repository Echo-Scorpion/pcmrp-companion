"""Frozen publication runs beneath the actual native installation owner."""

import hashlib
import json
import os
import subprocess
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from pilot_tests.frozen_package import copy_frozen_package
from tests import test_service_library_administration as fixtures

attempt = fixtures.attempt
completed_attempt = fixtures.completed_attempt
selected = fixtures.selected


@pytest.fixture
def tmp_path(tmp_path_factory):
    # The native owner verifies a deeply nested generation manifest. Keep its
    # path independent of the descriptive test name inside pytest's private root.
    return tmp_path_factory.mktemp("pub")


@pytest.mark.parametrize("changed", [False, True])
def test_frozen_library_publication_has_verified_native_cleanup(selected, changed):
    executable = os.environ.get("PCMRP_COMPANION_ENROLLMENT_FROZEN")
    setup = (
        Path(__file__).resolve().parents[2] / "scripts/service/setup-host/bin/Release/net481/Pcmrp.CompanionSetup.exe"
    )
    if os.name != "nt" or not executable or not setup.is_file():
        pytest.skip("Rebuilt frozen enrollment and native setup required")
    root, _, selection = selected
    manifest = root / "library/generations" / selection["generation_id"] / "generation/generation.json"
    path_units = len(str(manifest).encode("utf-16-le")) // 2
    assert path_units < 260, "Use a shorter private --basetemp for the native host"
    cluster, source = str(uuid4()), str(uuid4())
    (root / "database").mkdir()
    for name, value in (
        ("admin/cluster.id", cluster),
        ("database/instance.id", cluster),
        ("admin/source-instance.id", source),
    ):
        (root / name).write_text(value)
    copy_frozen_package(executable, root / "enrollment", expected="CompanionEnrollment.exe")
    if changed:
        selection["generation_id"] = "f" * 64
        (root / "admin/library-publication.json").write_text(json.dumps(selection))
    request = uuid4().hex
    result = subprocess.run(
        [str(setup), "--root", str(root), "--operation", "PublishLibrary", "--request", request],
        capture_output=True,
        timeout=80,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == int(changed), result.stderr.decode()
    operation = root / "admin/operations" / request
    evidence = json.loads((operation / "setup.result.json").read_bytes())
    assert evidence["jobEmpty"] is True and evidence["forcedStop"] is False
    assert evidence["operationVerified"] is not changed
    if changed:
        assert not (root / "library/active.json").exists()
        assert not (operation / "operation.json").exists()
    else:
        raw = (operation / "operation.json").read_bytes()
        assert evidence["operationSha256"] == hashlib.sha256(raw).hexdigest().upper()
        value = json.loads(raw)
        assert value["generationId"] == selection["generation_id"]
        assert value["requestId"] == request and value["pdfCount"] == 1
        active = json.loads((root / "library/active.json").read_bytes())
        assert active["publication_id"] == str(UUID(hex=request))
    assert not (root / "database/data").exists()
