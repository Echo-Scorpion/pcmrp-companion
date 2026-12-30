"""Closed Report commands keep authority and unknown operation kinds out."""

from datetime import date
from uuid import uuid4

import pytest
from pydantic import ValidationError

from book_builder.service.report_work import (
    CalculateReportTable,
    GenerateReport,
    PrepareReport,
    decode_command,
    operation,
)


def basis():
    return {"command_id": uuid4(), "generation_id": "a" * 64, "policy_revision": 1, "business_date": date(2026, 11, 3)}


def test_three_request_types_round_trip_without_sql_or_actor():
    commands = (
        CalculateReportTable(**basis(), sales_order=("SO1",)),
        PrepareReport(**basis(), sales_order=("SO1",), table_id="b" * 64, visible_parts=()),
        GenerateReport(**basis(), preparation_id=uuid4(), preparation_result_sha256="c" * 64),
    )
    assert tuple(operation(command) for command in commands) == ("table", "prepare", "generate")
    for command in commands:
        assert decode_command(operation(command), command.model_dump_json().encode()) == command
    with pytest.raises(ValueError, match="Unknown"):
        decode_command("other", commands[0].model_dump_json().encode())


@pytest.mark.parametrize("field", ["actor_sid", "role", "quantity", "output_path", "conninfo"])
def test_table_request_cannot_smuggle_authority_or_quantities(field):
    with pytest.raises(ValidationError):
        CalculateReportTable(**basis(), sales_order=("SO1",), **{field: "untrusted"})
