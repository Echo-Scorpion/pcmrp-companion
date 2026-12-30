"""Actual backend parent adapter waits for the retained frozen worker's Job."""

import json
import os
import threading
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.library_acquisition import LibraryAcquisition
from book_builder.service.library_resources import LibraryResource


def test_acquisition_parent_confirms_failed_frozen_worker_cleanup(tmp_path):
    host = Path(os.environ.get("PCMRP_LIBRARY_HOST", "missing-library-host"))
    worker = Path(os.environ.get("PCMRP_LIBRARY_WORKER_FROZEN", "missing-library-worker"))
    if os.name != "nt" or not host.is_file() or not worker.is_file():
        pytest.skip("Built native library host and frozen worker are required")
    instance = uuid4()
    resource = LibraryResource(str(uuid4()), "test-drive", "pdfs")
    value = {
        "schema": "companion-library-request-1",
        "attempt_id": uuid4().hex,
        "instance_id": str(instance),
        "resource_id": resource.resource_id,
        "drive_id": resource.drive_id,
        "folder_id": resource.folder_id,
        "download_host": "test.sharepoint.com",
        "tenant_id": str(uuid4()),
        "application_id": str(uuid4()),
        "certificate_thumbprint": "A" * 40,
        "certificate_sha256": "b" * 64,  # Synthetic pin; cannot admit an installed certificate.
        "deadline_seconds": 15,
    }
    owner = LibraryAcquisition(host, worker, tmp_path, instance_id=instance, resource=resource)
    receipt = owner.execute(json.dumps(value).encode(), threading.Event())
    assert receipt["job_empty"] is True and receipt["worker_started"] is True and receipt["exit_code"] == 1
    assert not receipt["forced_stop"] and not receipt["cancelled"] and not receipt["deadline_expired"]
    root = tmp_path / value["attempt_id"]
    failure = json.loads((root / "failed.json").read_bytes())
    assert failure["stage"] == "inventory"
    assert not (root / "completed.json").exists() and not (root / "generation").exists()
    assert not owner._unverified
