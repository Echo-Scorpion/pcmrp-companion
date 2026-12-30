import hashlib
import json

import pytest

from check_installed_book_renderer import pinned, prepare, verify_observation


def baseline():
    return {
        "host": "RENDER-QA",
        "serviceSid": "S-1-5-80-100-101-102-103-104",
        "instance": "11111111-2222-3333-4444-555555555555",
        "productCode": "{11111111-2222-3333-4444-555555555556}",
        "build": "1" * 40,
        "rendererSha256": "2" * 64,
        "templateSha256": "3" * 64,
        "featureStates": {"gm_Root": 3, "gm_o_Quickstart": 2},
        "officeDefaults": {
            k: "Office.Fixture"
            for k in (".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".rtf")
        },
    }


def test_reviewed_inputs_are_required_before_opening_a_connection(tmp_path):
    reference = tmp_path / "reference.json"
    reference.write_text(json.dumps(baseline()), encoding="utf-8")
    before = reference.read_bytes()
    digest = hashlib.sha256(before).hexdigest()
    assert pinned(reference, digest, 32_768) == before
    assert b"Test-InstalledBookRenderer" in prepare(
        b"function Test-InstalledBookRenderer {}", before
    )
    reference.write_bytes(before + b" ")
    with pytest.raises(ValueError, match="digest"):
        pinned(reference, digest, 32_768)
    with pytest.raises(ValueError, match="bounded"):
        pinned(reference, digest, 1)


@pytest.mark.parametrize(
    "key,value",
    [
        ("host", ""),
        ("instance", "other"),
        ("serviceSid", "unbound"),
        ("productCode", "missing-product"),
        ("rendererSha256", "unknown"),
        ("featureStates", {"gm_Root": 0}),
        ("officeDefaults", {".doc": "changed"}),
    ],
)
def test_incomplete_witness_cannot_select_a_host_or_registration(key, value):
    with pytest.raises(ValueError):
        prepare(b"", json.dumps(baseline() | {key: value}).encode())


def test_release_receipt_requires_every_checked_part_of_the_rehearsal():
    reference = json.dumps(baseline()).encode()
    observation = {
        "schema": "existing-book-renderer-1",
        "verified": True,
        "rendererSha256": "2" * 64,
        "vendorFiles": 7,
        "templates": 8,
        "featureStates": 2,
        "officeDefaults": 14,
        "vendorRegistrationChecks": 12,
        "serviceIdentityMatched": True,
        "session": 0,
    }
    verify_observation(observation, reference)
    for key in observation:
        incomplete = observation.copy()
        del incomplete[key]
        with pytest.raises(ValueError, match="scope"):
            verify_observation(incomplete, reference)
    with pytest.raises(ValueError, match="scope"):
        verify_observation(observation | {"serviceIdentityMatched": 1}, reference)
