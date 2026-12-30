"""Exercise the practice boundary with an empty, disposable company only."""

import base64
import hashlib
import os
import socket
from dataclasses import replace
from io import BytesIO
from uuid import uuid4

import pytest
from pypdf import PdfReader

from pcmrp.production_planning import planning_as_of_date
from pilot_tests.mrp_pilot import MISSING_DRAWING, PREVIEW_HOME, build_document_host, new_pilot
from pilot_tests.test_supplier_quotes import TERMS

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows practice session required")


def _check_access(pilot):
    with pytest.raises(ValueError, match="not enrolled"), pilot.session(wrong_operator=True):
        pytest.fail("Another Windows operator was admitted")
    with pilot.session() as desktop:
        identity = desktop.call("runtime.context", {})
        assert identity == {"mode": "practice", "enrolled": True, "instanceId": str(pilot.database.instance_id)}
        result = desktop.post("/inventory/query", {"search": "COMP", "include_session_info": True})
        assert result["context"] == desktop.context
        (part,) = result["result"]["items"]
        assert (part["partno"], part["to_make"], part["open_purchase_supply"]) == ("COMP", 7, 5)


def _verified_book(desktop, completed):
    (original,) = completed["delivery"]["originals"]
    assert "drawing_COMP" in original["section_names"]
    assert f"wo_{MISSING_DRAWING}" in original["section_names"]
    assert f"drawing_{MISSING_DRAWING}" not in original["section_names"]
    artifact = original["artifact"]
    query = {k: artifact[k] for k in ("artifact_id", "sha256")}
    payload = desktop.post("/books/pdf-content", {"job_id": completed["job_id"], **query})
    assert payload["next_offset"] is None
    pdf = base64.b64decode(payload["data_base64"], validate=True)
    assert len(pdf) == artifact["byte_length"] and hashlib.sha256(pdf).hexdigest() == artifact["sha256"]
    pages = PdfReader(BytesIO(pdf)).pages
    assert len(pages) == artifact["page_count"] and "PRODUCTION BOOK" in pages[0].extract_text()
    return pdf


def _drawing(desktop):
    selected = desktop.post("/library/status", {})
    assert selected["configured"]
    library = {key: selected[key] for key in ("resource_id", "generation_id")}
    (item,) = desktop.post("/library/query", library | {"query": "COMP"})["items"]
    assert item["filename"] == "COMP.pdf"
    original = desktop.call(
        "service.drawing.preview",
        {"context": desktop.context, **library, **{key: item[key] for key in ("item_id", "sha256", "byte_length")}},
    )
    raw = base64.b64decode(original["data"], validate=True)
    assert raw.startswith(b"%PDF-") and hashlib.sha256(raw).hexdigest() == item["sha256"]
    return library, item


def _book_warnings(preparation_id, review):
    assert review["preparation_id"] == preparation_id
    assert review["source"]["is_stale"] is False and review["source"]["offline"] is False
    assert review["missing_drawings"] == [MISSING_DRAWING]
    # preparation_view derives missing_drawings from these records. Allow only the intentional absence.
    assert review["drawing_problems"] == [{"part_number": MISSING_DRAWING, "filename": "", "reason": "no_association"}]
    expected = [f"{preparation_id}:drawings"]
    assert review["warning_ids"] == expected
    return expected


def _check_core(desktop):
    inventory = desktop.post("/inventory/query", {"search": "COMP", "include_session_info": True})
    assert inventory["source_check"]["outcome"] in ("published", "unchanged")
    assert inventory["source_check"]["overdue"] is False
    library, item = _drawing(desktop)
    basis = {
        "expected_context": desktop.context,
        "generation_id": inventory["generation_id"],
        "policy_revision": inventory["policy_revision"],
        "business_date": planning_as_of_date(),
    }
    table = desktop.run_job("reports", "table", basis | {"sales_order": ["SO1"]})
    assert any(row["part_number"] == "COMP" and row["net_needed"] == 7 for row in table["table"]["items"])
    work = desktop.run_job("work-orders", "bom", basis | {"part_number": "UTLN-TEST"})
    children = work["bom"]["root"]["children"]
    assert {row["part_number"]: row["qty_required"] for row in children} == {"COMP": 10, MISSING_DRAWING: 1}
    selection = basis | {
        "library": library,
        "sales_order": ["SO1"],
        "sections": {"checklist": False, "production_orders_report": True},
        "forced_work_order_part_numbers": [MISSING_DRAWING],
        "check_current_library": True,
    }
    book = desktop.run_job("books", "prepare", selection)
    assert book["reviewed"]["root_parts"] == ["UTLN-TEST"]
    warnings = _book_warnings(book["job_id"], book["reviewed"])
    completed = desktop.run_job(
        "books",
        "generate",
        {
            "expected_context": desktop.context,
            "preparation_id": book["job_id"],
            "accepted_warning_ids": warnings,
            "delivery_mode": "pdf",
        },
    )
    assert completed["delivery"]["preparation_id"] == book["job_id"]
    assert completed["delivery"]["delivery_mode"] == "pdf"
    jobs = [("reports", table), ("work-orders", work), ("books", book), ("books", completed)]
    return inventory["generation_id"], (library, item), jobs, _verified_book(desktop, completed)


def test_signed_pilot_refuses_a_normal_or_ambiguous_profile(tmp_path, monkeypatch):
    monkeypatch.setenv("TEMP", str(tmp_path))
    for root in (tmp_path / "ordinary", tmp_path / "previous" / PREVIEW_HOME):
        root.parent.mkdir(exist_ok=True, parents=True)
        with pytest.raises(ValueError, match="fresh preview"), new_pilot(root, signed=True):
            pytest.fail("Cannot reuse a practice profile")
        assert not root.exists()


def test_signed_pilot_never_joins_an_occupied_instance(tmp_path, monkeypatch):
    monkeypatch.setenv("TEMP", str(tmp_path))
    root = tmp_path / "mrp-0123456789ab" / PREVIEW_HOME
    root.parent.mkdir(parents=True)
    called = []

    def busy(_, address):
        called.append(address)
        raise OSError("occupied")

    monkeypatch.setattr(socket.socket, "bind", busy)
    with pytest.raises(OSError, match="occupied"), new_pilot(root, signed=True):
        pytest.fail("Cannot share the occupied preview port")
    assert called == [("127.0.0.1", 15443)]
    assert not list(root.rglob("initial-password"))
    assert not list(root.rglob("backend.json"))
    assert not list(root.rglob("PG_VERSION"))


def test_refuse_an_existing_directory_without_touching_it(tmp_path):
    marker = tmp_path / "keep"
    marker.write_text("preserved", encoding="utf-8")
    with pytest.raises(FileExistsError), new_pilot(tmp_path):
        pytest.fail("The pilot adopted an existing path")
    assert list(tmp_path.iterdir()) == [marker] and marker.read_text(encoding="utf-8") == "preserved"


def test_refuse_an_ambiguous_windows_path_before_creating_the_profile(tmp_path):
    existing = tmp_path / "pilot~1"
    existing.mkdir()
    with pytest.raises(ValueError, match="ordinary local"), new_pilot(existing):
        pytest.fail("The pilot accepted an ambiguous Windows path")
    assert not list(existing.iterdir())


def save_draft(desktop):
    def write(route, **fields):
        return desktop.post(route, {"expected_context": desktop.context, **fields}, command_id=str(uuid4()))

    inventory = desktop.post("/inventory/query", {"search": "COMP", "require_purchasing": True})
    supplier = inventory["supplier_terms"]["options"][0]
    assert supplier["selectable"] and supplier["supplier_id"] == "V1"
    request = write(
        "/quotes/create",
        lines=[{"part_number": "COMP", "description": "Fixture", "quantity": "7", "stock_unit": "EA"}],
        suppliers=[{"supplier_id": "V1", "name": "Sample supplier"}],
    )["request"]
    line = {"request_id": request["request_id"], "part_number": "COMP"}
    write("/quotes/reply", **line, supplier_id="V1", expected_revision=None, **(TERMS | {"valid_until": "2090-01-05"}))
    return write(
        "/purchase-orders/save",
        supplier_id="V1",
        terms="Net 30",
        ship_to="Practice",
        delivery_date="2089-12-31",
        lines=[line | {"reply_revision": "1"}],
    )["order"]


def approve_draft(desktop, draft):
    assert desktop.post("/purchase-orders/detail", {"order_id": draft["order_id"]})["order"] == draft
    submitted = desktop.post(
        "/purchase-orders/command",
        {
            "expected_context": desktop.context,
            "order_id": draft["order_id"],
            "expected_revision": draft["revision"],
            "action": "submit",
        },
        command_id=str(uuid4()),
    )["order"]
    approval = {
        "expected_context": desktop.context,
        "order_id": submitted["order_id"],
        "expected_revision": submitted["revision"],
        "action": "approve",
    }
    key = str(uuid4())
    order = desktop.post("/purchase-orders/command", approval, command_id=key)["order"]
    assert order["status"] == "approved" and order["po_number"] is None
    return order, approval, key


def _retain_order(pilot):
    with pilot.session() as desktop:
        assert desktop.post("/purchase-orders/list", {"queue": "all"})["orders"] == []
        draft = save_draft(desktop)
    with pilot.session() as desktop:
        order, approval, key = approve_draft(desktop, draft)
        refusal = desktop.post(
            "/purchase-orders/command",
            approval | {"action": "issue", "expected_revision": order["revision"]},
            command_id=str(uuid4()),
            status=409,
        )
        assert refusal == {"error": "delivery_unavailable"}
    with pilot.session() as desktop:
        assert desktop.post("/purchase-orders/detail", {"order_id": order["order_id"]})["order"] == order
        assert desktop.post("/purchase-orders/command", approval, command_id=key)["order"] == order
        assert len(desktop.post("/purchase-orders/list", {"queue": "all"})["orders"]) == 1

    return order, approval, key


@pytest.mark.timeout(840, func_only=True)
def test_clean_reset_and_separate_restore_retain_only_approved_work(tmp_path_factory):
    base = tmp_path_factory.getbasetemp()
    host = build_document_host(tmp_path_factory.mktemp("host"))
    with new_pilot(base / "original") as original:
        inputs = original.input_hashes()
        _check_access(original)
        order, approval, key = _retain_order(original)
        with original.documents(host), original.session() as desktop:
            generation, drawing, jobs, pdf = _check_core(desktop)
        assert original.input_hashes() == inputs
        archive = original.backup()
    with pytest.raises(ValueError, match="has ended"), original.session():
        pytest.fail("Reopened the expired profile")
    with pytest.raises(ValueError, match="has ended"):
        original.backup()
    with pytest.raises(ValueError, match="has ended"), original.documents(host):
        pytest.fail("Started document jobs on the closed profile")
    with (
        pytest.raises(ValueError, match="backup changed"),
        new_pilot(base / "invalid", restore=replace(archive, files={})),
    ):
        pytest.fail("Restored a backup with an incorrect manifest")
    with new_pilot(base / "reset") as reset, reset.session() as desktop:
        assert reset.database.instance_id != original.database.instance_id
        assert reset.database.source_instance != original.database.source_instance
        assert desktop.post("/purchase-orders/list", {"queue": "all"})["orders"] == []
        refusal = desktop.post("/purchase-orders/command", approval, command_id=key, status=409)
        assert refusal == {"error": "context_changed"}
        assert desktop.post("/inventory/query", {"search": "COMP"})["result"]["items"][0]["to_make"] == 7
        (stock,) = desktop.post("/inventory/query", {"search": "PILOT-STOCK"})["result"]["items"]
        assert stock["area2qty"] == 3 and stock["onhand"] == 12
    with (
        new_pilot(base / "recovered", restore=archive) as recovered,
        recovered.documents(host),
        recovered.session() as desktop,
    ):
        assert recovered.database.instance_id == original.database.instance_id
        assert recovered.database.source_instance == original.database.source_instance
        assert desktop.post("/purchase-orders/detail", {"order_id": order["order_id"]})["order"] == order
        assert desktop.post("/purchase-orders/command", approval, command_id=key)["order"] == order
        assert len(desktop.post("/purchase-orders/list", {"queue": "all"})["orders"]) == 1
        assert recovered.input_hashes() == inputs
        inventory = desktop.post("/inventory/query", {"search": "COMP"})
        assert inventory["generation_id"] == generation
        (part,) = inventory["result"]["items"]
        assert (part["to_make"], part["open_purchase_supply"]) == (7, 5)
        assert _drawing(desktop) == drawing
        for section, result in jobs:
            assert desktop.post(f"/{section}/job-status", {"job_id": result["job_id"]}) == result
        assert _verified_book(desktop, jobs[-1][1]) == pdf
