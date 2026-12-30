"""Case-specific witness assertions; a generic failure never proves a fault case."""

from checklist_fixture import checklist_bytes
from checklist_reference import REFERENCE_CASES
from libreoffice_content_contract import verify_reference_font_inventory
from libreoffice_live import digest, verify_no_crash_dump
from libreoffice_witness import receipt


def verify_case(folder, case, result, *, reference_identity=None, reference_fill=False):
    if case == "missing-font" and reference_identity is None:
        raise RuntimeError("Missing-font witness requires its requested original identity")
    if reference_fill and reference_identity is None:
        raise RuntimeError("Filled reference witness requires its requested original identity")
    # The surviving witness calls this after every converter descendant exits,
    # including faults that intentionally kill the renderer's own supervisor.
    verify_no_crash_dump(folder / "profile")
    loaded = receipt(folder / "controller/loaded.json")
    controller = receipt(folder / "controller/controller-result.json")
    renderer = receipt(folder / "renderer-result.json")
    if reference_identity is not None:
        from checklist_reference_fill import verify_filled_reference

        prepared = receipt(folder / "prepared.json")
        expected_kind = "accepted-reference-filled" if reference_fill else "accepted-reference"
        if (
            case not in REFERENCE_CASES
            or not prepared
            or prepared.get("sourceKind") != expected_kind
            or prepared.get("inputSha256") != reference_identity
            or digest(folder / "input.docx") != reference_identity
        ):
            raise RuntimeError("Witness did not convert the requested exact reference")
        if reference_fill:
            with (folder / "input.docx").open("rb") as source, (folder / "filled.docx").open("rb") as filled:
                evidence = verify_filled_reference(source.read(16 * 1024 * 1024 + 1), filled.read(16 * 1024 * 1024 + 1))
            if any(prepared.get(name) != value for name, value in evidence.items()):
                raise RuntimeError("Witness filled reference receipt differs")
        elif prepared.get("filledSha256") != reference_identity or digest(folder / "filled.docx") != reference_identity:
            raise RuntimeError("Witness did not convert the requested exact reference")
        verify_reference_font_inventory(
            receipt(folder / "controller/font-check.json"), missing_test=case == "missing-font"
        )
        if case == "success" and (not result or result.get("pdf", {}).get("fidelityAccepted") is not False):
            raise RuntimeError("Reference parseability must not claim fidelity acceptance")
    if case != "success":
        if (folder / "validated.json").exists():
            raise RuntimeError("Fault case retained validated output")
        allowed = {"input.pdf"} if case in {"partial-output", "export-failure"} else set()
        if {path.name for path in (folder / "out").iterdir()} != allowed:
            raise RuntimeError("Fault case retained unexpected output")
    if case == "parent-death":
        if loaded is None or result is not None:
            raise RuntimeError("Parent death did not occur after admitted loading")
        prepared = receipt(folder / "prepared.json")
        with (folder / "input.docx").open("rb") as stream:
            original = stream.read(16 * 1024 * 1024 + 1)
        if (
            (reference_identity is None and original != checklist_bytes())
            or not prepared
            or digest(folder / "filled.docx") != prepared["filledSha256"]
        ):
            raise RuntimeError("Parent death changed retained input")
        return
    if (
        not result
        or not result["cleanupVerified"]
        or not result["inputPreserved"]
        or not result["personalProfilesAbsent"]
    ):
        raise RuntimeError("Content proof did not retain input and verified cleanup")
    if result["published"]:
        raise RuntimeError("A private content candidate was unexpectedly published")
    if case != "changed-input" and not result["filledInputPreserved"]:
        raise RuntimeError("Filled content changed unexpectedly")
    if case == "success":
        if result["outcome"] != "passed" or not controller or controller["interactions"] or loaded is None:
            raise RuntimeError("Content success did not establish interaction-free loading and validation")
        return
    if result["outcome"] != "failed" or "pdf" in result:
        raise RuntimeError("Fault case reported validated success")
    if case == "missing-font":
        if (
            loaded is not None
            or not controller
            or controller["stage"] != "font-preflight"
            or controller["error"] != "Required checklist font unavailable"
        ):
            raise RuntimeError("Required font absence was not established before loading")
    elif case in {"timeout", "cancel"}:
        expected = "timeout" if case == "timeout" else "cancelled"
        if loaded is None or result["conversion"]["outcome"] != expected:
            raise RuntimeError("Loaded content did not reach the intended timeout/cancellation")
    elif case == "helper-death":
        if loaded is None or not renderer or renderer.get("controllerExitCode") != 88 or controller is not None:
            raise RuntimeError("Abrupt helper death was not established")
    elif case == "changed-input":
        if (
            loaded is not None
            or not controller
            or controller["stage"] != "preload"
            or controller["error"] != "Admitted input identity changed before loading"
            or result["filledInputPreserved"]
        ):
            raise RuntimeError("Changed input was not refused before loading")
    elif case in {"load-failure", "export-failure", "partial-output"}:
        stage = "load" if case == "load-failure" else "export"
        if not controller or controller["stage"] != stage or controller["outcome"] != "failed":
            raise RuntimeError("The intended native operation did not fail")
        if (case == "load-failure") != (loaded is None):
            raise RuntimeError("Fault loading state differs")
        candidate = folder / "out/input.pdf"
        if case == "partial-output" and candidate.read_bytes() != b"%PDF-1.7\nINERT partial candidate":
            raise RuntimeError("Partial candidate was not retained unchanged")
        if case == "export-failure" and (not candidate.is_dir() or any(candidate.iterdir())):
            raise RuntimeError("Export fault target was not the empty owned directory")
    else:
        raise RuntimeError("Unknown content proof case")
