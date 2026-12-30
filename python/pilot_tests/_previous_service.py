"""Exercise only the archived service in a fresh, isolated interpreter."""

import json
import sys
from pathlib import Path
from uuid import UUID

from psycopg import connect
from psycopg.conninfo import conninfo_to_dict, make_conninfo


def main():
    tree = Path.cwd() / "python"
    sys.path.insert(0, str(tree))
    from book_builder.service import enrollment, user_schema
    from book_builder.service.api import InventoryOperations
    from book_builder.service.database import ServiceRuntimeDatabase
    from book_builder.service.source_publication import SourcePublications
    from pilot_tests.test_inventory_api import call, context
    from pilot_tests.test_service_admission import signing_key
    from pilot_tests.test_service_enrollment import INSTANCE, Baseline, baseline
    from pilot_tests.test_service_policy import ADMIN, OPERATOR
    from pilot_tests.test_source_publication import generation
    from pilot_tests.test_supplier_quotes import REQUEST, TERMS

    assert Path(enrollment.__file__).resolve().is_relative_to(tree)
    params = json.load(sys.stdin)
    trial = "bom_command" in params
    assert hasattr(user_schema, "create_systems_extension") is trial
    options = conninfo_to_dict(params["owner"])
    assert options["host"] == "127.0.0.1"
    assert options["dbname"] == "postgres" and options["user"] == "pcmrp_service_bootstrap"
    identity = UUID(params["identity"])
    source = UUID(INSTANCE)
    owner = make_conninfo(params["owner"], dbname="pcmrp_service_" + identity.hex)
    generations = Path.cwd() / "generations"
    creating = "request_id" not in params
    if creating:
        database = enrollment.create_service_database(
            params["owner"],
            bootstrap_token=UUID(params["token"]),
            instance_id=identity,
            source_instance=source,
            administrator_sid=ADMIN.sid,
            runtime_password=params["runtime_password"],
            baseline=Baseline(source_id="original", capture_sha256="a" * 64, values=baseline()),
        )
        with connect(owner) as connection:
            row = connection.execute(
                "SELECT companion_service.save_employee(%s,%s,NULL,%s,true,true,false,false,true,true,false)",
                (ADMIN.sid, OPERATOR.sid, r"EXAMPLE\FloorOperator"),
            ).fetchone()
            assert row[0] == 1
        generations.mkdir()
    else:
        runtime = make_conninfo(owner, user="service_runtime_" + identity.hex, password=params["runtime_password"])
        database = ServiceRuntimeDatabase(identity, source, runtime)
    with database.connect() as connection:
        user_schema.verify_users_extension(connection)
    key = signing_key.__wrapped__()
    with database.pooled() as pooled:
        if trial:
            pooled._pool.wait(timeout=15)
        if creating:
            store = SourcePublications(pooled, generations=generations, source_instance=source)
            store.publish(generation(generations, stock=-2), expected_generation=None)
        service = InventoryOperations(key.public_key(), pooled, generations=generations, source_instance=source)

        def request(path, body, command=""):
            status, result = call(service, key, path, body, sid=OPERATOR.sid, command_id=command)
            if status != 200:
                raise AssertionError(f"{path} returned {status}")
            return result

        try:
            assert "systems" not in request("/users/access", {})
            if trial:
                from pilot_tests.test_engineering_bom import change

                parent = {"parent_part_number": "UTLN-TEST"}
                if creating:
                    source = request("/engineering/bom/open", parent)["bom"]
                    assert source["draft"] is None
                    edit = change(source, expected_context=context(service, sid=OPERATOR.sid))
                    edit["lines"][0]["quantity"] = 3
                    request("/engineering/bom/save", edit, params["bom_command"])
                view = request("/engineering/bom/open", parent)["bom"]
                (component,) = view["source_lines"]
                draft = view["draft"]
                (line,) = draft["lines"]
                assert (component["part_number"], component["quantity"]) == ("COMP", 10)
                assert (line["part_number"], line["quantity"]) == ("COMP", 3)
                assert (draft["revision"], draft["actor_sid"]) == (1, OPERATOR.sid)
            if creating:
                buyer = {"expected_context": context(service, sid=OPERATOR.sid)}
                created = request("/quotes/create", buyer | REQUEST, params["create"])
                number = created["request"]["request_id"]
                line = {"request_id": number, "part_number": "007", "supplier_id": "V1", "expected_revision": None}
                request("/quotes/reply", buyer | line | TERMS, params["reply"])
            else:
                number = params["request_id"]
            quote = request("/quotes/detail", {"request_id": number})["request"]
            assert len(quote["replies"]) == 1 and quote["replies"][0]["quoted_total"] == "71.75"
            assert len(quote["lines"]) == 2 and quote["lines"][1]["part_number"] == "TUBE"
            assert request("/quotes/list", {"part_number": "007"})["requests"][0]["reply_count"] == 1
            print(json.dumps({"request_id": number}))
        finally:
            service.close()


if __name__ == "__main__":
    main()
