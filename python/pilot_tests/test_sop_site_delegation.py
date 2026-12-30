"""Delegation is explicit per site. These policy checks need no database or external service."""

import pytest
from pydantic import ValidationError

from book_builder.service.sop_access import SopReadPolicy
from book_builder.service.sop_site_values import SopSite
from book_builder.service.sop_sites import Sites


def test_existing_site_snapshots_keep_their_bytes_and_delegate_no_management():
    site = SopSite(name="A", members=("reader",), supervisors=("lead",))
    assert site.model_dump(mode="json") == dict(name="A", members=["reader"], supervisors=["lead"], tags=[])
    sites = Sites(SopReadPolicy(sites=(site,)), {"admin"}, ())
    assert sites.managed("lead") == ()


@pytest.mark.parametrize(
    "changes",
    [
        {"managers": ("reader",)},
        {"managers": ("lead", "lead")},
        {"eligible_readers": ("lead",)},
        {"eligible_readers": ("reader", "reader")},
        {"eligible_readers": tuple(f"slot{i}" for i in range(500))},
    ],
)
def test_manager_must_already_supervise_and_central_reader_pool_is_distinct_and_bounded(changes):
    with pytest.raises(ValidationError):
        SopSite(name="A", members=("reader",), supervisors=("lead",), **changes)


def test_nomination_gives_no_access_and_one_site_manager_cannot_manage_a_supervised_peer():
    local = SopSite(
        name="A", members=("fixed",), supervisors=("lead",), managers=("lead",), eligible_readers=("candidate",)
    )
    policy = SopReadPolicy(sites=(local, SopSite(name="B", supervisors=("lead",))))
    sites = Sites(policy, {"admin"}, ())
    assert sites.managed("lead") == ("A",)
    assert sites.managed("fixed") == ()
    assert sites.names("candidate", False) == ()
    assert sites.names("lead", True) == ("A", "B")
    assert sites.people("lead", True) == {"fixed", "lead", "admin"}


def test_potential_memberships_stay_under_the_company_limit():
    with pytest.raises(ValidationError):
        SopReadPolicy(
            sites=tuple(
                SopSite(name=f"Area{i}", eligible_readers=tuple(f"user{j}" for j in range(450))) for i in range(5)
            )
        )
