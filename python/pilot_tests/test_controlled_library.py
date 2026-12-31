"""Public list, approval and evidence routes against detached service data."""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from book_builder.bridge_assertions import Rejected
from book_builder.service.api_contract import parse_body
from book_builder.service.controlled_values import ControlledFormApproval, ControlledQuery
from book_builder.service.store import Forbidden
from pilot_tests.test_controlled_domain import CONTEXT, SCOPE, VALID, sample_pdf
from pilot_tests.test_controlled_service import TEMPLATE, answers, crew, upload  # noqa: F401
from pilot_tests.test_inventory_admission import admitted, signing_key  # noqa: F401
from pilot_tests.test_inventory_api import context, operations  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, OPERATOR, policies  # noqa: F401
from pilot_tests.test_service_users import OTHER, users  # noqa: F401
from pilot_tests.test_source_publication import store  # noqa: F401

GROUP = {"folder": "Final inspection", "tags": ["Lift", "Gauge"], "review_on": "2020-02-29"}


@pytest.mark.parametrize(
    "change",
    [
        {"tags": ["Line 1", " line 1 "]},
        {"tags": [""]},
        {"tags": [str(k) for k in range(13)]},
        {"tags": ["Lift, Gauge"]},
        {"folder": "Line/Work"},
        {"folder": "https://example.invalid"},
        {"folder": "X" * 61},
        {"tags": ["password=sample"]},
        {"review_on": "2025-02-29"},
        {"review_on": "20250630"},
        {"access": "Everyone"},
    ],
)
def test_library_metadata_cannot_supply_authority_paths_or_ambiguous_values(change):
    body = {"expected_context": CONTEXT, **TEMPLATE, "organization": GROUP | change}
    with pytest.raises(Rejected):
        parse_body(json.dumps(body).encode(), ControlledFormApproval)


def test_legacy_request_shape_replays_without_new_organization_and_queries_stay_bounded():
    body = {"expected_context": CONTEXT, **TEMPLATE}
    old = parse_body(json.dumps(body).encode(), ControlledFormApproval)
    assert "organization" not in json.loads(old.model_dump_json())
    current = parse_body(json.dumps(body | {"organization": GROUP}).encode(), ControlledFormApproval)
    assert current.model_dump(mode="json")["organization"] == GROUP
    for filters in (
        {"order": "anything"},
        {"view": "links", "revision": "1"},
        {"stage": "draft"},
        {"view": "links", "all_revisions": True},
        {"view": "links", "state": "withdrawn", "status": "open"},
        {"after": "2026-01-05", "before": "2026-01-01"},
        {"before": "bad"},
        {"folder": "/tmp"},
        {"tag": "first,second"},
    ):
        with pytest.raises(Rejected):
            parse_body(json.dumps({"expected_context": CONTEXT, **filters}).encode(), ControlledQuery)


def test_card_facets_scope_search_and_usage_follow_the_approved_revision(crew):  # noqa: F811
    request, switch, _ = crew
    switch("documents")
    first = upload(request, sample_pdf()) | {"organization": GROUP, "instructions": "Check the 50% notch."}
    command = str(uuid4())
    result = request("/documents/approve", key=command, **first)
    assert result[0] == 200
    assert request("/documents/approve", key=command, **first) == result
    assert request("/documents/approve", key=command, **(first | {"organization": {"tags": ["Other"]}})) == (
        409,
        {"error": "changed_command"},
    )
    link = request("/documents/pin", code="WELD", revision="1", scope=SCOPE, note="Tab on left.")[1]["link_id"]

    def listed(**filters):
        return request("/documents/list", OPERATOR.sid, include_summary=True, **filters)[1]

    library = listed(search="notch 50% lift", folder="Final inspection", tag="Gauge", source="SharePoint")
    card = library["items"][0]["card"]
    assert card["file"]["sha256"] == first["sha256"] and card["pages"] == 2 and card["work_count"] == 1
    assert (card["reference"], card["source_version"]) == (first["reference"], first["source_version"])
    assert card["organization"] == GROUP and card["review_due"] is True
    assert library["summary"]["counts"]["due"] == 1 and library["summary"]["folders"] == ["Final inspection"]
    assert set(library["summary"]["tags"]) == set(GROUP["tags"])
    assert not listed(search="50_")["items"]
    assert not listed(source="Vault")["items"]
    assert not listed(folder="")["items"]
    assert listed(state="due")["summary"]["total"] == 1
    with pytest.raises(Forbidden):
        listed(for_export=True)
    assert request("/documents/list", include_summary=True, for_export=True)[1]["summary"]["total"] == 1
    assert listed(view="links", search="left 23 notch")["items"][0]["link"]["link_id"] == link
    assert listed(view="links", search=link)["summary"]["total"] == 1
    with pytest.raises(Forbidden):
        request("/documents/list", OTHER, include_summary=True)
    new = {k: v for k, v in first.items() if k not in ("upload_id", "organization")}
    new.update(reuse_revision="1", label="B", expected_revision="1", title="Current drawing")
    assert request("/documents/approve", **new)[0] == 200
    assert listed(folder="")["items"][0]["publication"]["label"] == "B"
    assert listed(state="due")["summary"]["total"] == 0
    assert listed(all_revisions=True, state="superseded", tag="Gauge")["items"][0]["publication"]["label"] == "A"
    assert listed(view="links", code="WELD", revision="2")["items"] == []
    review = listed(view="links", code="WELD", revision="1", status="review")
    assert review["summary"]["total"] == 1 and review["items"][0]["card"]["review_due"] is False
    assert request("/documents/withdraw", code="WELD", revision="1", reason="Slot is obsolete")[0] == 200
    saved = request("/documents/detail", link_id=link)[1]
    assert saved["card"]["organization"] == GROUP and saved["publication"]["status"] == "withdrawn"
    assert saved["definition"]["instructions"] == first["instructions"]
    assert saved["definition"]["file"]["sha256"] == first["sha256"]
    assert listed(all_revisions=True, search="obsolete", state="withdrawn")["summary"]["total"] == 1


def test_form_groups_cover_all_pages_and_keep_drafts_distinct_from_signed_evidence(crew):  # noqa: F811
    request, switch, _ = crew
    switch("forms")
    assert request("/forms/approve", **(TEMPLATE | {"organization": GROUP}))[0] == 200
    for i in range(32):
        scope = SCOPE | {"serial": f"{i:03}"}
        link = request("/forms/issue", code="WELD", revision="1", scope=scope)[1]["link_id"]
        if i in (0, 31):
            values = VALID | {"surface": "Fail", "lot": "BATCH-044"} if i else {"side": "Right"}
            assert (
                request(
                    "/forms/respond",
                    OPERATOR.sid,
                    link_id=link,
                    stage="complete" if i else "draft",
                    expected_version="0",
                    signed=bool(i),
                    answers=answers(values),
                    note="Needs polishing" if i else "Unfinished",
                )[0]
                == 200
            )

    def issued(**filters):
        return request("/forms/list", OPERATOR.sid, view="links", include_summary=True, **filters)[1]

    first, second = issued(order="oldest"), issued(order="oldest", offset=30)
    assert len(first["items"]) == 30 and first["next_offset"] == 30
    assert len(second["items"]) == 2 and second["next_offset"] is None
    assert first["summary"] == second["summary"]
    assert first["items"][0]["link"]["scope"]["serial"] == "000"
    assert second["items"][-1]["link"]["scope"]["serial"] == "031"
    counts = first["summary"]["counts"]
    assert counts["all"] == 32 and counts["finished"] == 1 and counts["open"] == 31 and counts["exception"] == 1
    assert issued(stage="draft")["summary"]["total"] == 1
    assert issued(stage="issued")["summary"]["total"] == 30
    with pytest.raises(Forbidden):
        request("/forms/detail", OPERATOR.sid, link_id=link, for_export=True)
    assert request("/forms/detail", link_id=link, for_export=True)[1]["entry"]["version"] == "1"
    assert issued(status="finished")["summary"]["counts"] == counts
    assert issued(status="exception")["items"][0]["link"]["scope"]["serial"] == "031"
    assert issued(search="BATCH-044 polishing")["summary"]["total"] == 1
    assert issued(search="surface gauge")["summary"]["total"] == 32
    assert issued(search="Unfinished")["summary"]["total"] == 1
    tomorrow = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()
    assert issued(after=tomorrow)["summary"]["total"] == 0
    assert issued(before="2000-01-01")["summary"]["total"] == 0
    assert request("/forms/withdraw", code="WELD", revision="1", reason="Hold for recheck")[0] == 200
    closed = issued(status="open")["summary"]
    assert closed["total"] == 0 and closed["counts"]["review"] == 32 and closed["counts"]["finished"] == 1
    assert closed["snapshot"] != first["summary"]["snapshot"]
    assert len(issued(state="withdrawn", stage="draft")["items"]) == 1
    assert request("/forms/list", include_summary=True)[1]["items"][0]["card"]["field_count"] == len(TEMPLATE["fields"])


def test_document_number_and_folder_suggestions_use_approved_history_and_keep_stale_checks(crew):  # noqa: F811
    request, enable, _ = crew
    enable("documents")
    enable("forms")

    def catalog(system="documents", **options):
        return request(f"/{system}/list", include_summary=True, **options)[1]["summary"]

    assert catalog()["next_code"] == "DOC-000001"
    assert catalog()["allow_blank_reason"] is True
    assert catalog("forms")["allow_blank_reason"] is False
    assert "next_code" not in catalog("forms")
    first = upload(request, sample_pdf()) | {"code": "DOC-000001", "organization": GROUP, "reason": ""}
    key = str(uuid4())
    accepted = request("/documents/approve", key=key, **first)
    assert accepted[0] == 200 and request("/documents/approve", key=key, **first) == accepted
    other_upload = upload(request, sample_pdf())
    second = other_upload | {"code": first["code"], "reason": ""}
    assert request("/documents/approve", **second) == (409, {"error": "stale_publication"})
    assert catalog(search="will not match")["next_code"] == "DOC-000002"
    assert catalog(folder_search="INSP")["folders"] == ["Final inspection"]
    assert catalog(folder_search="%")["folders"] == []
    assert catalog("forms", folder_search="INSP")["folders"] == []
    assert request("/documents/detail", code=first["code"])[1]["publication"]["reason"] == ""
    with pytest.raises(Rejected):
        request("/documents/withdraw", code=first["code"], revision="1", reason="")
    assert request("/documents/withdraw", code=first["code"], revision="1", reason="Replaced")[0] == 200
    assert catalog()["next_code"] == "DOC-000002"
    other = upload(request, sample_pdf()) | {"code": "DOC-000010", "organization": {"folder": "Plant › Press"}}
    del other["reason"]
    assert request("/documents/approve", **other)[0] == 200
    assert catalog()["next_code"] == "DOC-000011"
    assert request("/forms/approve", **TEMPLATE, organization={"folder": "Plant › Press"})[0] == 200
    assert catalog("forms", folder_search="press")["folders"] == ["Plant › Press"]


def test_document_types_are_admin_managed_and_known_at_approval(crew, users, operations):  # noqa: F811
    request, enable, _ = crew
    enable("documents")
    send = users[0]

    def choices():
        return send("/users/access", OPERATOR.sid, body={"include_systems": True})[1]["company_catalog"][
            "document_types"
        ]

    def save(items, revision="0", sid=ADMIN.sid, command=None):
        return send(
            "/users/configure-catalog",
            sid,
            command_id=command or str(uuid4()),
            body=dict(
                expected_context=context(operations, sid=sid),
                expected_revision=revision,
                catalog="document_types",
                choices=items,
            ),
        )

    prior = choices()
    assert prior["revision"] == "0" and [item["id"] for item in prior["choices"]] == ["drawing", "sop", "checklist"]
    extra = {"id": str(uuid4()), "name": "Quality record", "kind": "drawing"}
    items = [*prior["choices"], extra]
    with pytest.raises(Forbidden):
        save(items, sid=OPERATOR.sid)
    with pytest.raises(Rejected):
        save([*items, dict(extra, id=str(uuid4()), name="QUALITY RECORD")])
    with pytest.raises(Rejected):
        save([*items, dict(extra, id=str(uuid4()), name="www.example.invalid")])
    first = upload(request, sample_pdf()) | {"organization": {"document_type": extra}, "reason": ""}
    stale = (409, {"error": "stale_document_type"})
    assert request("/documents/approve", **first) == stale
    key = str(uuid4())
    result = save(items, command=key)
    assert result[0] == 200 and save(items, command=key) == result
    assert save(items) == (409, {"error": "stale_catalog"})
    assert choices()["choices"] == items
    assert request("/documents/approve", **(first | {"kind": "sop"})) == stale
    assert request("/documents/approve", **first)[0] == 200
    hit = request("/documents/list", type_id=extra["id"], search="quality", include_summary=True)[1]
    assert hit["items"][0]["publication"]["document_type"] == extra
    assert not request("/documents/list", type_id="drawing")[1]["items"]
    renamed = dict(extra, name="Inspection report")
    assert save([*items[:-1], dict(renamed, kind="sop")], "1") == (409, {"error": "stale_catalog"})
    assert save(items[:-1], "1") == (409, {"error": "stale_catalog"})
    assert save([*items[:-1], renamed], "1")[0] == 200
    assert request("/documents/detail", code=first["code"])[1]["publication"]["document_type"] == extra
    replacement = {k: v for k, v in first.items() if k not in ("upload_id", "organization")}
    replacement.update(reuse_revision="1", label="B", expected_revision="1")
    assert request("/documents/approve", **replacement) == stale
    assert request("/documents/approve", **replacement, organization={"document_type": extra}) == stale
    assert request("/documents/approve", **replacement, organization={"document_type": renamed})[0] == 200


def test_simultaneous_suggestions_cannot_overwrite_the_winner_and_the_other_upload_still_works(crew):  # noqa: F811
    from concurrent.futures import ThreadPoolExecutor

    request, enable, register = crew
    register()
    enable("documents", members=[OPERATOR.sid, OTHER], supervisors=[OTHER])
    suggestions = [
        request("/documents/list", sid, include_summary=True)[1]["summary"]["next_code"] for sid in (ADMIN.sid, OTHER)
    ]
    assert suggestions == ["DOC-000001", "DOC-000001"]
    authors = [ADMIN.sid, OTHER]
    drafts = [
        upload(request, sample_pdf(), sid=sid) | {"code": code, "reason": "", "title": f"Print {i}"}
        for i, (sid, code) in enumerate(zip(authors, suggestions, strict=True))
    ]
    with ThreadPoolExecutor(2) as pool:
        jobs = [
            pool.submit(request, "/documents/approve", sid, **draft) for sid, draft in zip(authors, drafts, strict=True)
        ]
        outcomes = [job.result() for job in jobs]
    assert sorted(reply[0] for reply in outcomes) == [200, 409]
    loser = outcomes.index((409, {"error": "stale_publication"}))
    next_number = request("/documents/list", authors[loser], include_summary=True)[1]["summary"]["next_code"]
    assert next_number == "DOC-000002"
    assert request("/documents/approve", authors[loser], **(drafts[loser] | {"code": next_number}))[0] == 200
    for i, code in enumerate(("DOC-000001", next_number)):
        found = request("/documents/detail", code=code)[1]
        wanted = drafts[loser if i else 1 - loser]
        assert found["publication"]["revision"] == "1" and found["publication"]["title"] == wanted["title"]
        assert found["definition"]["file"]["sha256"] == wanted["sha256"]


def test_searchable_folder_index_matches_beyond_first_hundred_without_crossing_systems(crew):  # noqa: F811
    request, enable, _ = crew
    enable("forms")
    enable("documents")
    for i in range(102):
        record = TEMPLATE | {"code": f"REV-{i:03}", "organization": {"folder": f"Station {i:03}"}}
        assert request("/forms/approve", **record)[0] == 200
    first = request("/forms/list", include_summary=True)[1]["summary"]
    assert len(first["folders"]) == 100 and first["more_folders"]
    assert "Station 101" not in first["folders"]
    found = request("/forms/list", include_summary=True, folder_search="TION 101")[1]["summary"]
    assert found["folders"] == ["Station 101"] and not found["more_folders"]
    assert request("/documents/list", include_summary=True, folder_search="101")[1]["summary"]["folders"] == []
