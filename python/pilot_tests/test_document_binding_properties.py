"""Source identity belongs to the checked document revision, even when its file is reused."""

from base64 import b64decode
from hashlib import sha256
from itertools import product

from pilot_tests.test_controlled_domain import sample_image, sample_pdf
from pilot_tests.test_controlled_service import (  # noqa: F401
    admitted,
    crew,
    operations,
    policies,
    signing_key,
    store,
    upload,
    users,
)

_SOURCE = ("source", "reference", "source_version")


def _check_copy(request, code, revision, binding, original):
    status, detail = request("/documents/detail", code=code, revision=revision)
    assert status == 200 and detail["publication"]["revision"] == revision
    digest = sha256(original).hexdigest()
    for record in (detail["definition"], detail["card"]):
        assert tuple(record[key] for key in _SOURCE) == binding
        assert record["file"]["sha256"] == digest
        assert record["file"]["byte_length"] == len(original)
    status, content = request("/documents/content", code=code, revision=revision, sha256=digest)
    assert status == 200 and content["revision"] == revision
    assert b64decode(content["data_base64"], validate=True) == original


def test_reusing_a_checked_document_preserves_its_exact_source_item_version_and_bytes(crew):  # noqa: F811
    request, switch, save = crew
    save()
    switch("documents")

    # Source IDs and version strings are opaque. The numbers look alike deliberately.
    identities = (("Vault", "Item 0147", "004.20"), ("SharePoint", "Item 147", "4.20"))
    originals = (sample_pdf(), sample_image())
    retained = []
    for index, media_type in enumerate(("application/pdf", "image/png")):
        approval = upload(request, originals[index], media_type) | {
            **dict(zip(_SOURCE, identities[index], strict=True)),
            "label": ("A", "B")[index],
            "expected_revision": str(index),
        }
        status, receipt = request("/documents/approve", **approval)
        assert status == 200 and receipt["revision"] == str(index + 1)
        retained.append({key: value for key, value in approval.items() if key != "upload_id"})

    # Restore A over B, then B over the restored A. The current release always
    # belongs to the other source and must never supply a missing or changed field.
    for index, checked in enumerate(identities):
        code = retained[index]["code"]
        restore = retained[index] | {
            "reuse_revision": str(index + 1),
            "expected_revision": str(index + 2),
            "label": ("C", "D")[index],
        }
        for offered in product(*zip(*identities, strict=True)):
            if offered == checked:
                continue
            changed = restore | dict(zip(_SOURCE, offered, strict=True))
            assert request("/documents/approve", **changed) == (409, {"error": "source_mismatch"}), offered

        # A different valid managed file must also fail with the correct source metadata.
        wrong_file = restore | {"sha256": sha256(originals[1 - index]).hexdigest()}
        assert request("/documents/approve", **wrong_file)[0] == 409
        status, current = request("/documents/detail", code=code)
        assert status == 200 and current["publication"]["revision"] == restore["expected_revision"]
        assert tuple(current["definition"][key] for key in _SOURCE) == identities[1 - index]

        status, receipt = request("/documents/approve", **restore)
        assert status == 200 and receipt["revision"] == str(index + 3)
        for revision in (restore["reuse_revision"], receipt["revision"]):
            _check_copy(request, code, revision, checked, originals[index])
