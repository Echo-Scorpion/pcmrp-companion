"""A kiosk ticket, a desk credential and an ordinary training code are distinct."""

import json

import pytest
from pydantic import ValidationError

from book_builder.service.skills_station_values import StationEntry, StationPass
from book_builder.service.skills_values import SkillsPlan

CONTEXT = {"instance_id": "11111111-1111-4111-8111-111111111111", "actor_sid": "S-1-5-21-1-2-3-1100"}
PLAN = dict(expected_context=CONTEXT, employees=["PERSON"], course_id="JOB", revision="1")
ENTRY = dict(expected_context=CONTEXT, station="A" * 32, ticket="B" * 32)


def model(kind, body):
    return kind.model_validate_json(json.dumps(body))


def test_an_ordinary_save_retains_its_existing_fingerprint_and_defaults_to_staff_access():
    assert "station_pass" not in model(SkillsPlan, PLAN).model_dump()
    assert model(SkillsPlan, PLAN | {"station_pass": True}).station_pass
    with pytest.raises(ValidationError):
        model(SkillsPlan, PLAN | {"station_pass": True, "targets_only": True})


@pytest.mark.parametrize("field", ["station", "ticket"])
@pytest.mark.parametrize("raw", ["", "A" * 12, "A" * 31, "A" * 33, "A" * 31 + "G", "TR/" + "1" * 12, "A" * 32 + "\n"])
def test_station_codes_are_typed_and_never_reinterpret_ordinary_assignments(field, raw):
    assert model(StationEntry, ENTRY)
    with pytest.raises(ValidationError):
        model(StationEntry, ENTRY | {field: raw})


def test_supervisors_manage_digests_and_never_store_the_ticket_in_the_command():
    body = dict(expected_context=CONTEXT, subject="STATION", expected_version="0", fingerprint="0" * 64)
    assert model(StationPass, body)
    for change in ({"fingerprint": "0" * 32}, {"subject": "TR/AABBCCDDEEFF"}, {"token": "ABC"}, {"expires": "forever"}):
        with pytest.raises(ValidationError):
            model(StationPass, body | change)


@pytest.mark.parametrize(
    "url",
    [
        "http://site",
        "https://user@server",
        "https://server/extra",
        "https://other?token",
        "https://test#hello",
        "https://server:65536",
        "https://server:bad",
        "https://",
        "",
    ],
)
def test_only_an_enrolled_https_origin_can_be_offered_as_a_station_link(monkeypatch, url):
    from book_builder.service.skills_station import training_origin

    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", url)
    assert training_origin() is None
    monkeypatch.setenv("PCMRP_TRAINING_ORIGIN", "https://work.example:8443")
    assert training_origin() == "https://work.example:8443"
