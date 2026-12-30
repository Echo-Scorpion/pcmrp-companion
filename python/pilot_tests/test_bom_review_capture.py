"""Exercise the sealed source reader and the exact dated material plan on synthetic files."""

import json
from contextlib import closing
from datetime import date

import pytest

from book_builder.service import windows_accounts
from book_builder.service.bom_analysis import analysis
from book_builder.service.bom_analysis_values import BomAnalysisQuery
from book_builder.service.bom_dispatch_evidence import operation_options
from book_builder.service.bom_editor import source_structure
from book_builder.service.bom_job_instructions import job_instructions, routed_records
from book_builder.service.bom_occurrence import change_occurrence, resolve_occurrence
from book_builder.service.bom_occurrence_values import LinkInstruction, OccurrenceScope
from book_builder.service.bom_source import EngineeringSource
from book_builder.service.bom_workspace import read_workspace
from book_builder.service.bom_workspace_values import WorkspaceQuery, WorkspaceReadResponse
from pilot_tests.test_bom_occurrence_domain import ACTOR, Journal
from pilot_tests.test_engineering_bom import source
from pilot_tests.test_service_policy import baseline


def test_where_used_and_material_estimate_read_the_published_bom_and_its_sales_need(tmp_path):
    generations = tmp_path / "generations"
    generations.mkdir()
    generation = source(
        generations,
        quantity=1,
        assemblies=("UTLN-TEST",),
        stock_units={"SUB": "EA", "LEAF": "EA"},
        native_rows=[dict(BOMNO="UTLN-TEST", PARTNO="SUB", ITEMNO=1, QTY=4)],
    )
    day = date(2026, 12, 24)
    parent = "UTLN-TEST"
    with generation.open_reader() as (source_reader, purchases):
        reader = EngineeringSource(source_reader, generation.directory / "source" / "BOM.DBF")
        reader.purchases = purchases
        reader.select_policy(baseline())
        original, rows = source_structure(reader, parent, analysis_only=True)

        def read(**query):
            command = WorkspaceQuery.model_validate_json(json.dumps(dict(query=query)))
            result = read_workspace(None, reader, command.query)
            context = {"actor_sid": "S-1-5-21-1-2-3-1001", "instance_id": "11111111-1111-4111-8111-111111111111"}
            return WorkspaceReadResponse.model_validate_json(
                json.dumps(dict(contract="companion-v1", context=context, result=result))
            ).result

        status, where = analysis(
            reader, None, {}, None, BomAnalysisQuery(mode="where_used", parent_part_number="SUB", as_of=day)
        )
        assert status == 200, where
        (usage,) = where["analysis"]["parents"]
        assert (usage["part_number"], usage["quantity"], usage["unit"]) == (parent, 4, "EA")
        exposure = read(
            action="supply_exposure",
            part_number="SUB",
            as_of=day.isoformat(),
            source_fingerprint=source_structure(reader, "SUB", analysis_only=True)[0]["source_fingerprint"],
            omit=[usage],
        )
        assert (exposure.before_demand, exposure.after_demand) == (4, 0)
        plan = BomAnalysisQuery(
            mode="planning",
            parent_part_number=parent,
            as_of=day,
            lines=(rows[0].model_copy(update={"part_number": "LEAF"}),),
            source_fingerprint=original["source_fingerprint"],
        )
        status, body = analysis(reader, None, {}, None, plan)
        assert status == 200, body
        reviewed = read(
            action="material_estimate", analysis=plan.model_dump(mode="json"), expected=body["analysis"]["materials"]
        )
        assert not reviewed.prices_visible
        leaf = next(r for r in reviewed.rows if r.part_number == "LEAF")
        assert (leaf.after.quantity, leaf.unit, leaf.first_need) == (4, "EA", "2026-10-20")
        assert leaf.demand[0].sales_order == "SO1" and not leaf.after.offers
        assert source_structure(reader, parent, analysis_only=True) == (original, rows)
        assert rows[0].part_number == "SUB" and rows[0].quantity == 4


def test_work_order_and_bom_share_the_exact_captured_line_even_when_build_filters_an_earlier_row(tmp_path, monkeypatch):
    dispatch = pytest.importorskip("book_builder.service.dispatch_source", reason="Dispatch is integrated separately")
    from book_builder.service import bom_dispatch_evidence
    from book_builder.service.dispatch_values import DispatchOperation, DispatchRoute, DispatchSelection

    monkeypatch.setattr(windows_accounts, "name_for_sid", lambda sid: None)
    generations = tmp_path / "generations"
    generations.mkdir()
    parent = "UTLN-TEST"
    stamp = date(2026, 12, 24)
    generation = source(
        generations,
        quantity=1,
        assemblies=(parent,),
        stock_units={parent: "EA"},
        native_rows=[
            dict(BOMNO=parent, ITEMNO=1, PARTNO="COMP", QTY=1, EDATE=date(2025, 1, 1)),
            dict(BOMNO=parent, ITEMNO=2, PARTNO="COMP", QTY=1.25, REFDESMEMO="Check left edge", SDATE=date(2026, 1, 1)),
            dict(BOMNO=parent, ITEMNO=2, PARTNO="COMP", QTY=1.25, REFDESMEMO="Check right edge"),
        ],
        routing=[dict(BOMNO=parent, COMMENT1="Retain first comment", COMMENT20="Retain final comment")],
    )
    selection = DispatchSelection(
        part_number=parent,
        generation_id=generation.generation_id,
        policy_revision="1",
        reference="Training build",
        quantity="2",
        build_on=stamp,
        required_on=stamp,
    )
    folder = generation.directory / "source"
    before = {name: (folder / name).read_bytes() for name in ("BOM.DBF", "RTMPLATE.DBF")}
    db = Journal()
    with closing(db.connection), generation.open_reader() as (source_reader, _):
        reader = EngineeringSource(source_reader, folder / "BOM.DBF")
        header, native = source_structure(reader, parent, analysis_only=True)
        retained = dispatch.capture_source(reader, selection, "2026-12-22T12:00:00Z")
        left, right = retained.components
        assert (left.line_id, right.line_id) == (native[1].line_id, native[2].line_id)
        assert left.instruction == "Check left edge" and left.quantity == "2.5"
        assert (
            retained.native_comments[0] == "Retain first comment"
            and retained.native_comments[-1] == "Retain final comment"
        )
        step = DispatchOperation(
            name="Inspect", work_center="Bench A", worker_sids=(ACTOR.sid,), line_ids=(left.line_id,)
        )
        job = dict(
            job_id="WO-0000000000000042",
            source=retained.model_dump(mode="json"),
            route=DispatchRoute(revision="SHOP-2", operations=(step,)).model_dump(mode="json"),
            operations=[dict(operation_id=1)],
        )
        scope = OccurrenceScope(
            **header, parent_part_number=parent, revision=0, occurrence_path=(left.line_id,), component="COMP"
        )
        occurrence = resolve_occurrence(db, reader, scope)
        (option,) = operation_options([job], scope, occurrence)
        other = scope.model_copy(update={"occurrence_path": (right.line_id,)})
        assert not operation_options([job], other, resolve_occurrence(db, reader, other))
        monkeypatch.setattr(bom_dispatch_evidence, "visible_jobs", lambda *_args, **_kwargs: [job])
        request = LinkInstruction.model_validate_json(
            json.dumps(
                dict(
                    action="link_instruction",
                    scope=scope.model_dump(mode="json"),
                    expected_scope=occurrence.scope_hash,
                    reason="Confirm gauge",
                    operation="Inspect",
                    routing=option,
                    instruction_id="QA-402",
                    instruction_version="B",
                    fallback="Use the left-hand gauge",
                )
            )
        )
        change_occurrence(db, reader, ACTOR, request)
        records = routed_records(db, parent, [job])
        (link,), unresolved = job_instructions(job, records[job["job_id"]])
        assert not unresolved and link["instruction"]["routing"] == option
        assert occurrence.positions == [2] and link["positions"] == [1]
        assert dispatch.capture_source(reader, selection, "2026-12-22T12:00:00Z") == retained
    assert {name: (folder / name).read_bytes() for name in before} == before
