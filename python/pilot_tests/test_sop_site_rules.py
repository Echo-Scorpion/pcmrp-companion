"""Location policy decisions with no external services or operational fixtures."""

import pytest
from pydantic import ValidationError

from book_builder.service.sop_access import SopReadPolicy
from book_builder.service.sop_site_values import SopSite
from book_builder.service.sop_sites import Sites

WEST = SopSite(name="West", members=("west-reader",), supervisors=("west-lead", "both"))
EAST = SopSite(name="East", members=("east-reader",), supervisors=("east-lead", "both"))


def ed(key, folder, revision=1, children=(), approved=True):
    return {
        "procedure_id": key,
        "folder": folder,
        "revision": revision,
        "children": children,
        "approved": approved,
        "tags": (),
        "selectors": (),
    }


def sample():
    return Sites(
        SopReadPolicy(sites=(WEST, EAST)),
        {"admin"},
        [
            ed("W", " WEST / Gages "),
            ed("E", "East/Paint"),
            ed("CENTRAL", None),
            ed("UNKNOWN", "Not West"),
            ed("OLD", "West"),
            ed("OLD", "East", 2),
            ed("PARENT", "West", children=["E"]),
            ed("CHAIN", "West", children=["PARENT"]),
            ed("DRAFT", "West", children=["E"], approved=False),
            ed("WIP", "West", approved=False),
            ed("LOOP1", "West", children=["LOOP2"]),
            ed("LOOP2", "West", children=["LOOP1", "E"]),
        ],
    )


def test_site_is_the_normalized_first_folder_with_all_revisions_and_transitive_children():
    sites = sample()
    expected = {"E", "CENTRAL", "UNKNOWN", "OLD", "PARENT", "CHAIN", "DRAFT", "LOOP1", "LOOP2"}
    assert sites.blocked("west-reader", False) == expected
    assert sites.blocked("west-lead", True) == expected
    assert sites.blocked("both", True) == {"CENTRAL", "UNKNOWN", "OLD"}
    assert sites.blocked("admin", True) == set()
    assert sites.blocked(None, False) == set(sites.roots)
    assert sites.blocked("west-reader", True) == set(sites.roots)
    assert sites.blocked("west-lead", False) == set(sites.roots)
    assert sites.blocked("unlisted", True) == set(sites.roots)


def test_old_policy_serialization_is_stable_and_memberships_are_role_specific():
    assert SopReadPolicy().model_dump(mode="json") == {"reader_print": True, "groups": []}
    with pytest.raises(ValidationError):
        SopReadPolicy(sites=(WEST, SopSite(name="wEST")))
    with pytest.raises(ValidationError):
        SopSite(name="East", members=("Lee",), supervisors=("Lee",))
    with pytest.raises(ValidationError):
        SopSite(name="East", members=("Lee", "Lee"))
    for name in ("..", "/West", "West / Area", r"West\Area"):
        with pytest.raises(ValidationError):
            SopSite(name=name)


def test_no_foreign_people_or_location_suggestions():
    sites = sample()
    assert sites.names("west-lead", True) == ("West",)
    assert sites.names("east-reader", False) == ("East",)
    assert set(sites.names("both", True)) == {"West", "East"}
    assert sites.people("west-lead", True) == {"west-reader", "west-lead", "both", "admin"}
    assert sites.people("both", True, folder="East/Gages") == {"east-reader", "east-lead", "both", "admin"}
    assert not sites.people("west-lead", True, folder="East/Gages")
