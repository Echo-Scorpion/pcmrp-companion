"""Real metadata publication with narrowly injected Windows replacement errors."""

import os
import subprocess

import pytest

from pilot_tests.test_service_supervisor import service_fixture  # noqa: F401


@pytest.mark.parametrize(
    "scenario",
    [
        "transient-1175",
        "transient-32",
        "transient-33",
        "bounded-1175",
        "reject-1176",
        "reject-1177",
        "reject-5",
        "retained",
    ],
)
def test_shutdown_receipt_publication(service_fixture, tmp_path, scenario):  # noqa: F811
    (tmp_path / "synthetic.marker").write_text("owned fixture")
    result = subprocess.run(
        [str(service_fixture), "publication", str(tmp_path), scenario],
        capture_output=True,
        timeout=8,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    assert result.returncode == 0, result.stderr.decode()
