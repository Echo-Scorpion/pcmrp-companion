"""Receipt and streamed-byte contract; no operational files or Windows tasks."""

import copy
import hashlib
import io
import json

import pytest

from pcmrp.source_capture import CaptureError, review_capture

INSTANCE = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
CAPTURE = "a" * 32
SID = "S-1-5-21-1-2-3-1001"


@pytest.fixture
def capture():
    data = {
        name: (name + " synthetic").encode()
        for name in ("PARTMAST.DBF", "BOM.DBF", "SALES.DBF", "BOM.FPT", "PURCHASE.DBF")
    }
    receipt = {
        "schema": "pcmrp-source-capture-2",
        "instanceId": INSTANCE,
        "captureId": CAPTURE,
        "sid": SID,
        "logonType": 4,
        "sessionId": 0,
        "elevated": False,
        "sourceWriteAccessRequested": False,
        "twoReadPassesMatched": True,
        "transactionalSnapshot": False,
        "backendPublished": False,
        "capturedAtUtc": "2026-10-07T20:37:03.5965212Z",
        "limitation": "Observational capture",
        "files": [
            {
                "name": name,
                "bytes": len(value),
                "sha256": hashlib.sha256(value).hexdigest().upper(),
                "lastWriteUtcTicks": 639270019445714197,
            }
            for name, value in data.items()
        ],
    }
    return receipt, data


def review(receipt, data, **expected):
    return review_capture(
        json.dumps(receipt).encode(),
        {name: io.BytesIO(value) for name, value in data.items()},
        **(
            {
                "expected_instance": INSTANCE,
                "expected_capture": CAPTURE,
                "expected_sid": SID,
            }
            | expected
        ),
    )


def test_verified_bytes_remain_observational_and_not_published(capture):
    receipt, data = capture
    before = copy.deepcopy(receipt)
    result = review(receipt, data)
    assert result["storedByteIdentityVerified"] is True
    assert result["backendPublished"] is False
    assert result["transactionalSnapshot"] is False
    assert result["purchaseSourcePresent"] is True
    assert result["sourceSchema"] == "pcmrp-source-capture-2"
    assert result["bytes"] == sum(map(len, data.values()))
    assert result["receiptSha256"] == hashlib.sha256(json.dumps(receipt).encode()).hexdigest()
    assert receipt == before


@pytest.mark.parametrize(
    "field,value",
    [
        ("schema", "future"),
        ("instanceId", "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee"),
        ("captureId", "b" * 32),
        ("sid", "S-1-5-21-1-2-3-1002"),
        ("logonType", 2),
        ("sessionId", False),
        ("elevated", True),
        ("sourceWriteAccessRequested", 0),
        ("twoReadPassesMatched", 1),
        ("transactionalSnapshot", True),
        ("backendPublished", True),
        ("capturedAtUtc", "2026-10-07"),
        ("capturedAtUtc", "invalidZ"),
        ("limitation", ""),
        ("unrecognized", "no"),
    ],
)
def test_rejects_wrong_identity_unsafe_claims_and_unknown_fields(capture, field, value):
    receipt, data = capture
    receipt[field] = value
    with pytest.raises(CaptureError):
        review(receipt, data)


@pytest.mark.parametrize(
    "field,value",
    [
        ("name", "../PARTMAST.DBF"),
        ("name", "partmast.dbf"),
        ("bytes", True),
        ("bytes", 0),
        ("bytes", 256 * 1024 * 1024 + 1),
        ("sha256", "f" * 64),
        ("lastWriteUtcTicks", False),
        ("lastWriteUtcTicks", -1),
        ("extra", 1),
    ],
)
def test_rejects_malformed_file_descriptions_before_reading(capture, field, value):
    receipt, data = capture
    receipt["files"][0][field] = value
    with pytest.raises(CaptureError):
        review(receipt, data)


@pytest.mark.parametrize("mode", ["missing", "extra", "truncated", "grown", "changed", "duplicate", "orphan"])
def test_rejects_incomplete_or_mismatched_capture(capture, mode):
    receipt, data = capture
    if mode == "missing":
        data.pop("SALES.DBF")
    elif mode == "extra":
        data["unexpected"] = b"x"
    elif mode == "truncated":
        data["SALES.DBF"] = data["SALES.DBF"][:-1]
    elif mode == "grown":
        data["SALES.DBF"] += b"x"
    elif mode == "changed":
        data["SALES.DBF"] = b"x" * len(data["SALES.DBF"])
    elif mode == "duplicate":
        receipt["files"].append(receipt["files"][0])
    elif mode == "orphan":
        receipt["files"][-1]["name"] = "INVOICE.FPT"
        data["INVOICE.FPT"] = data.pop("BOM.FPT")
    with pytest.raises(CaptureError):
        review(receipt, data)


def test_rejects_duplicate_json_keys_and_oversized_receipt(capture):
    receipt, _ = capture
    raw = json.dumps(receipt).encode()
    for bad in (b'{"schema":"duplicate",' + raw[1:], b" " * 16385):
        with pytest.raises(CaptureError):
            review_capture(
                bad,
                {},
                expected_instance=INSTANCE,
                expected_capture=CAPTURE,
                expected_sid=SID,
            )


def test_rejects_aggregate_byte_bound_before_streaming(capture):
    receipt, data = capture
    receipt["files"].append({**receipt["files"][0], "name": "INVOICE.DBF"})
    for item in receipt["files"]:
        item["bytes"] = 256 * 1024 * 1024
    with pytest.raises(CaptureError, match="Capture byte bound"):
        review(receipt, data)


def test_stream_error_uses_fixed_diagnostic(capture):
    receipt, data = capture

    class Broken(io.BytesIO):
        def read(self, *_args):
            raise OSError("private source path")

    streams = {name: io.BytesIO(value) for name, value in data.items()}
    streams["SALES.DBF"] = Broken()
    with pytest.raises(CaptureError, match="^Selected byte stream could not be verified$"):
        review_capture(
            json.dumps(receipt).encode(),
            streams,
            expected_instance=INSTANCE,
            expected_capture=CAPTURE,
            expected_sid=SID,
        )


@pytest.mark.parametrize(
    "field,value",
    [
        ("expected_instance", ""),
        ("expected_capture", "../capture"),
        ("expected_sid", "SYSTEM"),
    ],
)
def test_caller_must_select_explicit_enrollment(capture, field, value):
    receipt, data = capture
    with pytest.raises(CaptureError, match="Explicit enrollment"):
        review(receipt, data, **{field: value})


def test_required_table_cannot_be_omitted_from_both_manifest_and_streams(capture):
    receipt, data = capture
    receipt["files"] = [item for item in receipt["files"] if item["name"] != "SALES.DBF"]
    data.pop("SALES.DBF")
    with pytest.raises(CaptureError, match="Required table"):
        review(receipt, data)


def test_stream_must_start_at_zero(capture):
    receipt, data = capture
    streams = {name: io.BytesIO(value) for name, value in data.items()}
    streams["SALES.DBF"].seek(1)
    with pytest.raises(CaptureError, match="not at its start"):
        review_capture(
            json.dumps(receipt).encode(),
            streams,
            expected_instance=INSTANCE,
            expected_capture=CAPTURE,
            expected_sid=SID,
        )


def test_old_capture_requires_explicit_historical_selection(capture):
    receipt, data = capture
    receipt["schema"] = "pcmrp-source-capture-1"
    receipt["files"] = [f for f in receipt["files"] if f["name"] != "PURCHASE.DBF"]
    data.pop("PURCHASE.DBF")
    with pytest.raises(CaptureError):
        review(receipt, data)
    result = review(receipt, data, expected_schema="pcmrp-source-capture-1")
    assert result["purchaseSourcePresent"] is False
    assert result["sourceSchema"] == "pcmrp-source-capture-1"


def test_new_capture_cannot_silently_omit_purchase(capture):
    receipt, data = capture
    receipt["files"] = [f for f in receipt["files"] if f["name"] != "PURCHASE.DBF"]
    data.pop("PURCHASE.DBF")
    with pytest.raises(CaptureError, match="Required table"):
        review(receipt, data)


def test_legacy_schema_cannot_include_new_purchase_files(capture):
    receipt, data = capture
    receipt["schema"] = "pcmrp-source-capture-1"
    with pytest.raises(CaptureError, match="descriptor"):
        review(receipt, data, expected_schema="pcmrp-source-capture-1")


@pytest.mark.parametrize("schema", ["pcmrp-source-capture-1", "pcmrp-source-capture-2"])
def test_receipt_context_requires_exact_json_types_before_any_stream_read(capture, schema):
    """Exercise the two supported schemas with numeric lookalikes and a missing claim."""
    from itertools import product

    class Unreadable(io.BytesIO):
        def read(self, *args, **kwargs):
            pytest.fail("Invalid context reached a source stream")

    receipt, data = capture
    receipt["schema"] = schema
    if schema == "pcmrp-source-capture-1":
        receipt["files"] = [entry for entry in receipt["files"] if entry["name"] != "PURCHASE.DBF"]
        data.pop("PURCHASE.DBF")
    del receipt["elevated"]
    elevations = [
        ("clear", {"elevated": False}),
        ("raised", {"elevated": True}),
        ("integer", {"elevated": 0}),
        ("float", {"elevated": 0.0}),
        ("text", {"elevated": "false"}),
        ("null", {"elevated": None}),
        ("list", {"elevated": []}),
        ("object", {"elevated": {}}),
        ("missing", {}),
    ]
    sessions = [("zero", 0), ("float", 0.0), ("boolean", False)]
    logons = [("batch", 4), ("float", 4.0)]
    for (level, fields), (session, session_id), (logon, kind) in product(elevations, sessions, logons):
        claimed = receipt | fields | {"sessionId": session_id, "logonType": kind}
        if (level, session, logon) == ("clear", "zero", "batch"):
            result = review(claimed, data, expected_schema=schema)
            assert result["sourceSchema"] == schema and result["storedByteIdentityVerified"] is True
            continue
        message = "Receipt fields differ" if level == "missing" else "Receipt claims differ"
        with pytest.raises(CaptureError, match=message):
            review_capture(
                json.dumps(claimed).encode(),
                {name: Unreadable(value) for name, value in data.items()},
                expected_instance=INSTANCE,
                expected_capture=CAPTURE,
                expected_sid=SID,
                expected_schema=schema,
            )
