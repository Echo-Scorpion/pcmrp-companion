"""Exercise the signed collection, including older revisions and lost grants."""

from datetime import UTC, datetime

import pytest

from book_builder.bridge_assertions import Rejected
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import operations  # noqa: F401
from pilot_tests.test_lean_rules import procedure
from pilot_tests.test_lean_service import lean, publish  # noqa: F401
from pilot_tests.test_lean_tasks import link
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_sop_access import proposal
from pilot_tests.test_sop_rules import picture, visual_content
from pilot_tests.test_sop_service import save, stage
from pilot_tests.test_source_publication import store  # noqa: F401


def rows(call, sid=ADMIN.sid, **query):
    status, data = call("procedures", sid, finder=True, **query)
    assert status == 200
    return data["items"]


def test_find_exact_revision_by_creator_writer_date_step_and_print_header(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", supervisors=[OTHER])
    publish(call, folder="Shop / A", review_on="2031-04-01", paper={"colour": "teal"})
    current = procedure(
        title="Fixture owner",
        folder="Shop / B",
        review_on="2031-04-02",
        tags=["Helpers"],
        steps=[visual_content(media=[])],
        translations=[],
        paper={"colour": "teal", "header_colour": "#AAbbCC"},
    ).model_dump(mode="json")
    assert call("save-procedure", OTHER, expected_revision="1", expected_status="approved", content=current)[0] == 200
    query = dict(
        show="draft",
        kinds=["advanced", "checklist", "critical"],
        folder="shop",
        folder_scope="tree",
        tag="helpers",
        header_colour="#aabbcc",
        date_field="review",
        date_from="2031-04-02",
        date_to="2031-04-02",
        created_by="Riv",
        written_by="eMPloYee",
        steps_only=True,
        search="blue mark & mix-ups",
    )
    [found] = rows(call, **query)
    assert found["creator"] == "River" and found["writer"] == "Employee"
    assert found["revision"] == "2" and found["header_colour"] == "#aabbcc"
    day = datetime.fromisoformat(found["changed_at"]).astimezone(UTC).date().isoformat()
    assert rows(call, date_from=day, date_to=day)
    assert not rows(call, date_to="1900-01-01")
    for change in (
        {"header_colour": "#135d59"},
        {"folder_scope": "exact"},
        {"folder": "sho"},
        {"search": "Fixture owner"},
        {"search": "gauge"},
        {"created_by": "Employee"},
        {"written_by": "River"},
        {"date_to": "2031-04-01", "date_from": None},
        {"show": "reviewing"},
    ):
        assert rows(call, **(query | change)) == []
    assert not rows(call, OPERATOR.sid, search="blue mark")
    old = dict(steps_only=True, search="Face the label & medidor", header_colour="#135d59")
    assert rows(call, **old) == []
    [published] = rows(call, OPERATOR.sid, **old)
    assert published["revision"] == "1"
    assert "writer" not in published and "creator" not in published
    assert rows(call, show="approved", **old)[0]["revision"] == "1"
    for field in ("created_by", "written_by"):
        assert call("procedures", OPERATOR.sid, **{field: "River"}) == (409, {"error": "lean_missing"})
    enable("procedures", members=[OTHER])
    assert call("procedures", OTHER, **query) == (409, {"error": "lean_missing"})
    assert rows(call, OTHER, steps_only=True, search="blue mark") == []


def test_match_beyond_page_one_and_reject_ambiguous_filters(lean):  # noqa: F811
    call, enable = lean
    enable("procedures")
    for number in range(30):
        content = procedure(procedure_id=f"A-{number:02}", title="Alpha").model_dump(mode="json")
        assert save(call, content)[0] == 200
    stage(call, *picture("blue"))
    target = procedure(
        procedure_id="Z-FIND",
        title="Zulu",
        folder="Assembly / Bench",
        steps=[visual_content(media=[picture("blue")[0]])],
        translations=[],
        paper={"colour": "burgundy"},
    ).model_dump(mode="json")
    assert save(call, target)[0] == 200
    assert len(rows(call)) == 30
    for sorting in ("title_desc", "id_desc", "recent"):
        assert rows(call, sort=sorting)[0]["procedure_id"] == "Z-FIND"
    assert rows(call, sort="oldest")[0]["procedure_id"] == "A-00"
    assert rows(call, offset=30)[0]["procedure_id"] == "Z-FIND"
    query = dict(header_colour="#792D3B", kinds=["advanced", "photo", "critical"])
    [last] = rows(call, **query)
    assert last["procedure_id"] == "Z-FIND" and "thumbnail" not in last
    [grid] = rows(call, thumbnails=True, **query)
    assert rows(call, station="inspection", **query) == [last]
    assert not rows(call, station="Inspection 2", **query)
    assert grid["thumbnail"]["mime"] == "image/jpeg"
    assert grid["procedure_id"] == last["procedure_id"] and grid["folder"] == last["folder"]
    assert not rows(call, folder_scope="unfiled", **query)
    assert not rows(call, kinds=["advanced", "video"])
    for invalid in (
        dict(date_from="2031-05-01", date_to="2031-04-30"),
        dict(header_colour="blue"),
        dict(kinds=["critical", "critical"]),
        dict(kind="critical", kinds=["video"]),
        dict(folder_scope="tree"),
        dict(folder_scope="unfiled", folder="Shop"),
        dict(show="approved", directory=True, finder=True),
    ):
        with pytest.raises(Rejected):
            call("procedures", **invalid)


def test_nested_folder_access_and_tracked_revision_follow_current_scope(lean):  # noqa: F811
    call, enable = lean
    enable("procedures", members=[OTHER])
    publish(call, operation="Inspect", folder="Shop / Line / Gauge", tags=["Helpers"])
    query = dict(folder="Shop", folder_scope="tree", kind="tracked", search="Mida")
    assert not rows(call, **query)
    plan = dict(
        procedure_id="INS-10",
        revision="1",
        worker_sid=OPERATOR.sid,
        station="Bay 4",
        schedule=dict(first_on=datetime.now(UTC).date().isoformat(), due_time="23:55", zone="UTC"),
        instruction="Check one clip.",
    )
    link(call, plan)
    assert rows(call, OPERATOR.sid, **query)[0]["revision"] == "1"
    assert not rows(call, OTHER, **query)
    assert rows(call, **query)[0]["revision"] == "1"
    policy = dict(reader_print=True, groups=[dict(name="Leads", folders=["SHOP / line"], members=[OTHER])])
    assert call("sop-set-access", **proposal(call, policy))[0] == 200
    assert not rows(call, OPERATOR.sid, thumbnails=True, **query)
    assert not rows(call, OPERATOR.sid, folder="Shop", folder_scope="tree")
    assert rows(call, OTHER, tag="Helpers")[0]["procedure_id"] == "INS-10"
    publish(call, previous="1", operation="Inspect", folder="Shop / Line / Gauge")
    assert not rows(call, **query)
    assert rows(call, folder="Shop", folder_scope="tree")[0]["revision"] == "2"
