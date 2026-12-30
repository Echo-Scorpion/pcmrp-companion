"""Public interaction-handler behavior; no native renderer or credential use."""

from xml.etree import ElementTree

import pytest
from libreoffice_content_contract import WINDOWS_PATH, AbortRecorder, security_seed, verify_sidebar_settings


class Continuation:
    def __init__(self, kind):
        self.kind, self.selected = kind, False

    def select(self):
        self.selected = True


class Request:
    def __init__(self, continuations):
        self.continuations = continuations

    def getRequest(self):
        return "INERT request data must not enter the receipt"

    def getContinuations(self):
        return self.continuations


def test_handler_records_failure_and_selects_only_abort_not_approval():
    approve, abort = Continuation("approve"), Continuation("abort")
    handler = AbortRecorder(lambda item: item if item.kind == "abort" else None)
    handler.handle(Request((approve, abort)))
    assert handler.failed is True
    assert abort.selected is True
    assert approve.selected is False
    assert handler.events == [{"abortSelected": True, "requestType": "str", "continuations": 2}]


def test_handler_without_abort_never_selects_an_alternative_and_bounds_receipts():
    approve = Continuation("approve")
    handler = AbortRecorder(lambda _: None)
    for _ in range(20):
        handler.handle(Request((approve,)))
    assert handler.failed is True
    assert approve.selected is False
    assert len(handler.events) == 16
    assert handler.overflow is True


def test_unreadable_prompt_metadata_does_not_prevent_abort_selection():
    class Unreadable(Request):
        def getRequest(self):
            raise SystemError("Synthetic unavailable UNO request metadata")

    abort = Continuation("abort")
    handler = AbortRecorder(lambda item: item if item.kind == "abort" else None)
    handler.handle(Unreadable((abort,)))
    assert handler.failed is True
    assert abort.selected is True
    assert handler.events[0]["abortSelected"] is True
    assert handler.events[0]["requestMetadataErrorType"] == "SystemError"


class Configuration:
    """Minimal UNO configuration collection; no renderer is started."""

    def __init__(self, values):
        self.values = values

    def getElementNames(self):
        return tuple(self.values)

    def getByName(self, name):
        return self.values[name]

    def getPropertyValue(self, name):
        return self.values[name]


def sidebar(visible=False, user_data=()):
    return Configuration({"Visible": visible, "UserData": Configuration(dict.fromkeys(user_data))})


def test_sidebar_checks_writer_without_rejecting_other_modules_installed_defaults():
    windows = Configuration(
        {"10336": sidebar(), "swriter/10336": sidebar(), "scalc/10336": sidebar(True), "103360": object()}
    )
    assert verify_sidebar_settings(windows) == ["10336", "swriter/10336"]


@pytest.mark.parametrize("name", ["10336", "swriter/10336"])
@pytest.mark.parametrize("changed", [sidebar(True), sidebar(None), sidebar(user_data=("WindowState",))])
def test_sidebar_rejects_visibility_or_userdata_override_before_load(name, changed):
    windows = Configuration({"10336": sidebar(), "swriter/10336": sidebar()})
    windows.values[name] = changed
    with pytest.raises(RuntimeError, match="sidebar suppression differs"):
        verify_sidebar_settings(windows)


@pytest.mark.parametrize("missing", ["10336", "swriter/10336"])
def test_sidebar_requires_both_explicit_configurations(missing):
    values = {"10336": sidebar(), "swriter/10336": sidebar()}
    del values[missing]
    with pytest.raises(RuntimeError, match="sidebar configuration is missing"):
        verify_sidebar_settings(Configuration(values))


def test_seed_disables_installed_writer_override_as_well_as_generic_sidebar():
    root = ElementTree.fromstring(
        security_seed(b'<oor:items xmlns:oor="http://openoffice.org/2001/registry"></oor:items>')
    )
    key = "{http://openoffice.org/2001/registry}"
    windows = next(item for item in root if item.get(key + "path") == WINDOWS_PATH)
    values = {node.get(key + "name"): node.find("prop/value").text for node in windows}
    assert values == {"10336": "false", "swriter/10336": "false"}
