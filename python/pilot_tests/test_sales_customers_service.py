"""Signed Sales directory and combined order register against fictional, owned data only."""

# ruff: noqa: F401, F811
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import ContextChanged
from book_builder.service.store import Forbidden
from pilot_tests.test_inventory_admission import admitted, signing_key
from pilot_tests.test_inventory_api import context, operations
from pilot_tests.test_optional_systems import configure
from pilot_tests.test_sales_domain import document, sales_data
from pilot_tests.test_service_enrollment import service_cluster
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies
from pilot_tests.test_service_sales import detail, sales
from pilot_tests.test_service_users import OTHER, users
from pilot_tests.test_source_publication import store
from tests.test_sales_customers import CUSTOMER, crm_files
from tests.test_source_generation import prepare

HEADER = dict(account_number="C-000001", customer="Pine Works", terms="Net 15", ship_via="Truck")
CONTACT = dict(name="Riley Pine", role="Buyer", email="buyer@example.test", phone="555-0101", fax="")
DOCK = dict(label="Receiving", purpose="shipping", address="42 Pine Rd\nDock 2")


def publish(policies, *rows):
    _, sources, root, _ = policies
    raw = crm_files(root.parent / uuid4().hex, *rows)
    raw["SALES.DBF"] = sales_data(root.parent / uuid4().hex)["SALES.DBF"]
    sealed = prepare(root / uuid4().hex, raw, capture=uuid4().hex)
    sources.publish(sealed, expected_generation=sources.current().generation.generation_id)
    return sealed.generation_id


def find(send, term="", **kwargs):
    code, page = send("/sales/customers", OPERATOR.sid, body={"query": term, **kwargs})
    assert code == 200
    return page


def profile(send, row):
    return find(send, customer_id=row["customer_id"])["detail"]


def write(operations, send, generation, previous=None, *, sid=OPERATOR.sid, key=None, **more):
    body = (
        dict(
            expected_context=context(operations, sid=sid),
            expected_generation=generation,
            expected_revision=previous["revision"] if previous else "0",
            customer_id=previous["customer_id"] if previous else None,
            header=HEADER,
            contacts=[CONTACT],
            addresses=[DOCK],
        )
        | more
    )
    return send("/sales/save-customer", sid, command_id=key or str(uuid4()), body=body)


def test_sales_customers_separate_permissions_and_preserve_order_evidence(sales, operations, policies):
    send, apply = sales
    generation = publish(policies, CUSTOMER, CUSTOMER | dict(ID="P02", NAME="Second supply", CONTACT="Morgan Green"))
    assert find(send)["total"] == 2
    assert find(send, "private")["items"] == []
    assert find(send, "north & river & jules & 0155")["total"] == 1
    assert find(send, "orders@example.test", limit=1, offset=1)["items"][0]["account_number"] == "P02"
    row = find(send, "P01")["items"][0]
    before = profile(send, row)
    assert before["origin"] == "imported" and before["revision"] == "0"
    assert before["primary_contact"]["name"] == "Jules North" and before["ship_via"] == "Ground"
    assert "Floor 2" in before["main_address"]
    assert write(operations, send, generation, row, sid=OTHER)[0] == 409
    cmd = str(uuid4())
    change = write(operations, send, generation, row, key=cmd, header=None)
    assert change[0] == 200
    assert write(operations, send, generation, row, key=cmd, header=None) == change
    assert write(operations, send, generation, row, key=cmd, header=None, contacts=[])[1] == {
        "error": "changed_command"
    }
    assert write(operations, send, generation, row, header=None)[1] == {"error": "customer_stale"}
    enhanced = profile(send, change[1])
    assert enhanced["addresses"] == [DOCK] and enhanced["contacts"] == [CONTACT]
    assert find(send, "P01 & pine & buyer")["total"] == 1
    assert enhanced["customer"] == before["customer"] and enhanced["main_address"] == before["main_address"]
    _, order = apply("save", document=document(ship_to=DOCK["address"], contact=CONTACT["name"]))
    with pytest.raises(Forbidden):
        write(operations, send, generation, enhanced, header=None, contacts=[])
    assert (
        write(
            operations,
            send,
            generation,
            enhanced,
            header=None,
            sid=OTHER,
            contacts=[],
            addresses=[DOCK | dict(address="West warehouse")],
        )[0]
        == 200
    )
    assert detail(send, order)["document"]["ship_to"] == DOCK["address"]
    assert detail(send, order)["document"]["contact"] == CONTACT["name"]
    # Existing additions follow this exact account, never a reused number under another name.
    publish(policies, CUSTOMER | dict(ADDRESS="14 Water Road"))
    assert profile(send, enhanced)["main_address"].startswith("Attention office\n14 Water Road")
    assert find(send, "West warehouse")["total"] == 1
    assert write(operations, send, generation, row, key=cmd, header=None) == change
    assert write(operations, send, generation, enhanced, header=None)[1] == {"error": "sales_source_changed"}
    publish(policies, CUSTOMER | dict(NAME="Different organization"))
    assert find(send, "West warehouse")["total"] == 0
    assert find(send, "P01")["items"][0]["customer_id"] != row["customer_id"]


def test_create_concurrent_edit_access_and_append_only_storage(sales, operations, policies):
    send, _ = sales
    generation = publish(policies, CUSTOMER)
    assert write(operations, send, generation, header=HEADER | dict(account_number="p01 "))[1] == {
        "error": "customer_duplicate"
    }
    with pytest.raises(Rejected):
        write(operations, send, generation, header=HEADER | dict(customer=" "))
    with pytest.raises(Rejected):
        write(operations, send, generation, addresses=[DOCK, DOCK])
    with pytest.raises(ContextChanged):
        write(operations, send, generation, expected_context=context(operations))
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: write(operations, send, generation), range(2)))
    assert sorted(code for code, _ in results) == [200, 409]
    first = profile(send, find(send, "Pine")["items"][0])
    assert first["revision"] == "1" and first["origin"] == "companion"
    assert write(operations, send, generation, first, header=HEADER | dict(account_number="X"), sid=OTHER)[0] == 409
    newer = write(
        operations, send, generation, first, addresses=[DOCK, dict(label="Office", purpose="billing", address="6 Main")]
    )
    assert newer[1]["revision"] == "2" and find(send, "Office & 6 Main")["total"] == 1
    assert write(operations, send, generation, first)[1] == {"error": "customer_stale"}
    assert profile(send, first)["revision"] == "2"
    with pytest.raises(psycopg.errors.InsufficientPrivilege), operations.users.store.transaction(write=True) as db:
        db.execute("UPDATE companion_service.sales_customer_revisions SET revision=revision WHERE false")
    assert configure(send, operations, system="sales", mode="off", expected_revision="2", members=[])[0] == 200
    with pytest.raises(Forbidden):
        find(send)
    with pytest.raises(Forbidden):
        write(operations, send, generation)


def test_old_cuts_and_ambiguous_imports_do_not_merge_or_overwrite(sales, operations, policies):
    send, _ = sales
    page = find(send)
    assert not page["import_available"] and not page["items"]
    assert write(operations, send, page["generation_id"])[0] == 200
    generation = publish(
        policies,
        CUSTOMER,
        CUSTOMER | dict(NAME="Other"),
        CUSTOMER | dict(ID="P08", STATUS="DIS"),
        CUSTOMER | dict(ID="C-000001", NAME="Conflicting"),
    )
    page = find(send)
    assert page["import_available"] and page["total"] == 5 and all(row["warning"] for row in page["items"])
    assert len({row["customer_id"] for row in page["items"]}) == 5
    assert write(operations, send, generation, find(send, "P08")["items"][0], header=None)[0] == 409


def test_orders_include_each_imported_number_once_and_preserve_details(sales, policies):
    send, apply = sales
    generation = publish(policies, CUSTOMER)
    assert apply("save", document=document())[0] == 200

    def orders(**query):
        return send("/sales/orders", OPERATOR.sid, body=query)[1]

    page = orders(query="north")
    assert page["total"] == 2 and page["generation_id"] == generation
    assert {row["status"] for row in page["items"]} == {"draft", "open"}
    (imported,) = orders(query="SN-42", origin="imported")["items"]
    assert imported["line_count"] == 2 and imported["order_number"] == "SO-10"
    assert orders(query="SO-11")["total"] == 0
    assert orders(status="draft", origin="imported")["items"] == []
    assert orders(origin="companion")["total"] == 1
    assert orders(offset=1, limit=1)["items"] == page["items"][1:]
    assert send("/sales/source", body={"order_number": "SO-10"})[1]["total"] == 2
    assert send("/sales/list")[1]["total"] == 1


def test_directory_installs_once_over_an_existing_service_without_replacing_enrollment(service_cluster, monkeypatch):
    from book_builder.service import enrollment, user_schema
    from book_builder.service.sales_directory_schema import has_directory, verify_directory
    from pilot_tests.test_service_enrollment import INSTANCE, UUID, Baseline, baseline

    with monkeypatch.context() as old:
        old.setattr(user_schema, "install_directory", lambda *_: False)
        runtime = enrollment.create_service_database(
            service_cluster.conninfo,
            bootstrap_token=service_cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=UUID(INSTANCE),
            administrator_sid=ADMIN.sid,
            runtime_password="fixture-password" * 4,
            baseline=Baseline(source_id="old", capture_sha256="a" * 64, values=baseline()),
        )
    with runtime.connect() as db:
        assert not has_directory(db)
        previous = db.execute("SELECT * FROM companion_service.enrollment").fetchone()
        user_schema.verify_users_extension(db)
    for first in (True, False):
        receipt = user_schema.install_users_schema(
            service_cluster.conninfo, bootstrap_token=service_cluster.bootstrap_token, runtime=runtime
        )
        assert receipt["installed"] is first
    with runtime.connect() as db:
        assert has_directory(db)
        verify_directory(db)
        assert db.execute("SELECT * FROM companion_service.enrollment").fetchone() == previous
        assert db.execute("SELECT count(*) AS n FROM companion_service.sales_customer_revisions").fetchone()["n"] == 0


def test_nonprinting_contact_does_not_disable_unrelated_orders_or_accounts(sales, policies, operations):
    send, _ = sales
    generation = publish(policies, CUSTOMER, CUSTOMER | dict(ID="P09", CONTACT="Invalid\x07name"))
    assert find(send, "P01")["items"][0]["warning"] == ""
    suspect = find(send, "P09")["items"][0]
    assert "unsupported" in suspect["warning"]
    assert profile(send, suspect)["primary_contact"] is None
    assert write(operations, send, generation, suspect, header=None)[0] == 409
    assert send("/sales/orders", OPERATOR.sid, body={})[0] == 200


def test_sales_gateway_and_service_share_the_same_read_and_command_routes():
    from pathlib import Path

    from book_builder.service.admission import CONTRACT, READ_ROUTES, WRITE_ROUTES, ServiceRequest
    from book_builder.service.api import openapi

    reads = {"/sales/" + kind for kind in ("customers", "orders", "source", "parts", "list", "detail", "report")}
    writes = {"/sales/change", "/sales/save-customer"}
    paths = {path: data["post"] for path, data in openapi()["paths"].items() if path.startswith("/sales/")}
    assert set(paths) == reads | writes
    assert paths.keys() & READ_ROUTES == reads
    assert paths.keys() & WRITE_ROUTES == writes
    gateway = (Path(__file__).resolve().parents[2] / "scripts/service/gateway/ServiceRequest.cs").read_text()
    read_map, write_map = gateway.split("Reads =")[1].split("Writes =")
    for path, definition in paths.items():
        command = path in writes
        assert (f'"{path}"' in read_map) is not command
        assert (f'"{path}"' in write_map.split("internal ServiceRequest")[0]) is command
        assert any(p["name"] == "X-PCMRP-Command-Id" for p in definition["parameters"]) is command
        args = ("POST", path, b"{}", "application/json", CONTRACT, "")
        ServiceRequest(*args, str(uuid4()) if command else "").validate()
        with pytest.raises(Rejected):
            ServiceRequest(*args, "" if command else str(uuid4())).validate()
