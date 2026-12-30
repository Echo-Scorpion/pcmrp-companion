"""Offline assembly rejects changed or aliased inputs before publishing a bundle."""

import hashlib
import importlib.util
import json
import re
from pathlib import Path

import pytest


def test_companion_service_locks_cover_shop_images_and_codes_without_document_worker():
    # The service loads the shop models at startup, even when every pilot is off.
    # Its isolated build cannot rely on packages used only for rendering Books.
    root = Path(__file__).resolve().parents[2] / "scripts/service"

    def pins(name):
        text = (root / name).read_text(encoding="utf-8")
        return dict(re.findall(r"^([\w.-]+)==(\S+)", text.lower(), re.MULTILINE))

    runtime = pins("requirements.lock")
    build = pins("requirements-build.lock")
    assert {"pillow", "reportlab"} <= runtime.keys()
    assert runtime.items() <= build.items()


def digest(value):
    return hashlib.sha256(value).hexdigest().upper()


@pytest.fixture(params=["pilot", "companion"])
def bundle_inputs(tmp_path, monkeypatch, request):
    path = Path(__file__).resolve().parents[2] / "scripts/probes/policy-service/bundle_payload.py"
    spec = importlib.util.spec_from_file_location("bundle_payload", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    repository = tmp_path / "repository"
    repository.mkdir()
    profile = request.param
    frozen_names = module.FROZEN if profile == "pilot" else module.COMPANION_FROZEN
    framework = module.FRAMEWORK if profile == "pilot" else module.COMPANION_FRAMEWORK
    frozen = {}
    for group, executable in frozen_names.items():
        folder = tmp_path / group
        (folder / "_internal").mkdir(parents=True)
        (folder / executable).write_bytes(b"inert fixture")
        (folder / "_internal/python313.dll").write_bytes(b"inert runtime")
        frozen[group] = folder
    monkeypatch.setattr(
        module, "PYTHON", {"version": "fixture", "frozenFiles": {"python313.dll": digest(b"inert runtime")}}
    )
    for directory, executable in framework.values():
        folder = repository / directory
        folder.mkdir(parents=True)
        (folder / executable).write_bytes(b"inert framework fixture")
        (folder / "debug.pdb").write_bytes(b"not shipped")
    stage = tmp_path / "postgres"
    (stage / "pgsql/bin").mkdir(parents=True)
    (stage / "pgsql/bin/postgres.exe").write_bytes(b"inert postgres")
    pin = {"version": "fixture", "runtimeFiles": 1, "runtimeBytes": len(b"inert postgres")}
    inventory = [{"path": "pgsql/bin/postgres.exe", "bytes": pin["runtimeBytes"], "sha256": digest(b"inert postgres")}]
    pin["runtimeInventorySha256"] = digest(json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode())
    monkeypatch.setattr(module, "POSTGRES", pin)
    (stage / "staging.json").write_text(
        json.dumps(
            {
                "schema": "postgresql-stage-1",
                "distribution": pin,
                "files": inventory,
            }
        )
    )
    return module, repository, stage, frozen, tmp_path / "bundle", profile


def test_payload_binds_all_bytes_and_never_overwrites_a_prior_bundle(bundle_inputs):
    module, repository, stage, frozen, output, profile = bundle_inputs
    result = module.bundle(repository, stage, frozen, output, profile=profile)
    path = output / "payload-manifest.json"
    manifest = json.loads(path.read_text())
    assert result["manifestSha256"] == digest(path.read_bytes())
    assert result["files"] == 12 and manifest["stage"] == "inputs-only"
    database = "Pcmrp.PilotDatabase.exe" if profile == "pilot" else "Pcmrp.CompanionDatabase.exe"
    assert (output / "payload/database-service" / database).is_file()
    assert manifest["schema"] == ("pilot-payload-1" if profile == "pilot" else "companion-payload-1")
    assert ("synthetic" in manifest) == (profile == "pilot")
    assert not list(output.rglob("*.pdb"))
    for item in manifest["files"]:
        data = (output / "payload" / item["path"]).read_bytes()
        assert item["bytes"] == len(data) and item["sha256"] == digest(data)
    before = path.read_bytes()
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert path.read_bytes() == before


@pytest.mark.parametrize(
    "fault",
    [
        "changed_postgres",
        "extra_postgres",
        "missing_postgres",
        "stage_pin",
        "aliased_worker",
        "old_python",
        "missing_worker",
        "nested_framework",
        "output_inside_input",
    ],
)
def test_bad_payload_input_fails_before_creating_output(bundle_inputs, fault):
    module, repository, stage, frozen, output, profile = bundle_inputs
    if fault == "changed_postgres":
        (stage / "pgsql/bin/postgres.exe").write_bytes(b"changed")
    elif fault == "extra_postgres":
        (stage / "pgsql/extra").write_bytes(b"extra")
    elif fault == "missing_postgres":
        (stage / "pgsql/bin/postgres.exe").unlink()
    elif fault == "stage_pin":
        path = stage / "staging.json"
        value = json.loads(path.read_text())
        value["distribution"]["version"] = "another"
        path.write_text(json.dumps(value))
    elif fault == "aliased_worker":
        (frozen["worker"] / "alias").hardlink_to(
            frozen["worker"] / ("PilotServiceWorker.exe" if profile == "pilot" else "InventoryServiceWorker.exe")
        )
    elif fault == "old_python":
        (frozen["worker"] / "_internal/python313.dll").write_bytes(b"old runtime")
    elif fault == "missing_worker":
        (frozen["worker"] / ("PilotServiceWorker.exe" if profile == "pilot" else "InventoryServiceWorker.exe")).unlink()
    elif fault == "nested_framework":
        folder = (
            repository
            / (module.FRAMEWORK if profile == "pilot" else module.COMPANION_FRAMEWORK)["service"][0]
            / "unexpected"
        )
        folder.mkdir()
        (folder / "extra.dll").write_bytes(b"extra")
    elif fault == "output_inside_input":
        output = frozen["worker"] / "output"
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert not output.exists()


@pytest.mark.parametrize("fault", ["uppercase_python", "changed_validated_input", "forged_inventory"])
def test_pins_survive_windows_aliases_input_changes_and_rewritten_receipts(bundle_inputs, monkeypatch, fault):
    module, repository, stage, frozen, output, profile = bundle_inputs
    if fault == "uppercase_python":
        original = frozen["worker"] / "_internal/python313.dll"
        original.write_bytes(b"old runtime")
        original.rename(original.with_name("PYTHON313.dll"))
    elif fault == "changed_validated_input":
        original = module._postgres_files

        def change_after_validation(path):
            result = original(path)
            (path / "pgsql/bin/postgres.exe").write_bytes(b"evill postgres")
            return result

        monkeypatch.setattr(module, "_postgres_files", change_after_validation)
    else:
        changed = b"evill postgres"
        (stage / "pgsql/bin/postgres.exe").write_bytes(changed)
        path = stage / "staging.json"
        receipt = json.loads(path.read_text())
        receipt["files"][0]["sha256"] = digest(changed)
        assert len(changed) == receipt["files"][0]["bytes"]
        path.write_text(json.dumps(receipt))
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert not output.exists()


@pytest.mark.parametrize("profile", ["unknown", "pilot", "companion"])
def test_payload_profile_cannot_adopt_other_fixed_worker_set(bundle_inputs, profile):
    module, repository, stage, frozen, output, selected = bundle_inputs
    if profile == selected:
        frozen = dict(frozen)
        frozen["extra-worker"] = frozen["worker"]
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert not output.exists()


OPTIONAL_WORKERS = {
    "document": ("DocumentWorker.exe", "Pcmrp.DocumentWorkerHost.exe", "document-worker"),
    "library": ("LibraryWorker.exe", "Pcmrp.LibraryWorkerHost.exe", "library-worker"),
}


def add_optional_inputs(repository, frozen, capabilities):
    for name in capabilities:
        executable, host, group = OPTIONAL_WORKERS[name]
        worker = repository.parent / group
        (worker / "_internal").mkdir(parents=True)
        (worker / executable).write_bytes(b"inert optional worker")
        (worker / "_internal/python313.dll").write_bytes(b"inert runtime")
        frozen[group] = worker
        folder = repository / "scripts/service" / group / "bin/Release/net481"
        folder.mkdir(parents=True)
        (folder / host).write_bytes(b"inert optional host")
        (folder / (host + ".config")).write_bytes(b"inert host configuration")
        (folder / "debug.pdb").write_bytes(b"not shipped")


@pytest.mark.parametrize("bundle_inputs", ["companion"], indirect=True)
@pytest.mark.parametrize("capabilities", [("document",), ("library",), ("document", "library")])
def test_companion_bundles_complete_independent_optional_workers(bundle_inputs, capabilities):
    module, repository, stage, frozen, output, profile = bundle_inputs
    add_optional_inputs(repository, frozen, capabilities)
    result = module.bundle(repository, stage, frozen, output, profile=profile)
    assert result["files"] == 12 + 4 * len(capabilities)
    manifest = json.loads((output / "payload-manifest.json").read_bytes())
    for name in capabilities:
        executable, host, group = OPTIONAL_WORKERS[name]
        assert (output / "payload" / group / executable).read_bytes() == b"inert optional worker"
        assert (output / "payload" / (name + "-host") / host).read_bytes() == b"inert optional host"
    assert not list(output.rglob("*.pdb"))
    for item in manifest["files"]:
        value = (output / "payload" / item["path"]).read_bytes()
        assert item["bytes"] == len(value) and item["sha256"] == digest(value)


@pytest.mark.parametrize("bundle_inputs", ["companion"], indirect=True)
@pytest.mark.parametrize("fault", ["host", "config", "worker", "runtime", "link", "nested"])
def test_incomplete_or_changed_document_payload_never_creates_output(bundle_inputs, fault):
    module, repository, stage, frozen, output, profile = bundle_inputs
    add_optional_inputs(repository, frozen, ["document"])
    host = repository / "scripts/service/document-worker/bin/Release/net481"
    if fault == "host":
        (host / "Pcmrp.DocumentWorkerHost.exe").unlink()
    elif fault == "config":
        (host / "Pcmrp.DocumentWorkerHost.exe.config").unlink()
    elif fault == "worker":
        (frozen["document-worker"] / "DocumentWorker.exe").unlink()
    elif fault == "runtime":
        (frozen["document-worker"] / "_internal/python313.dll").write_bytes(b"changed runtime")
    elif fault == "link":
        (frozen["document-worker"] / "alias").hardlink_to(frozen["document-worker"] / "DocumentWorker.exe")
    else:
        (host / "nested").mkdir()
        (host / "nested/extra.dll").write_bytes(b"unlisted nested input")
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert not output.exists()


@pytest.mark.parametrize("bundle_inputs", ["pilot"], indirect=True)
@pytest.mark.parametrize("capability", ["document", "library"])
def test_pilot_never_adopts_companion_optional_workers(bundle_inputs, capability):
    module, repository, stage, frozen, output, profile = bundle_inputs
    add_optional_inputs(repository, frozen, [capability])
    with pytest.raises(ValueError):
        module.bundle(repository, stage, frozen, output, profile=profile)
    assert not output.exists()
