"""Initial source publication never adopts an active store or retries uncertainty."""

import json
from hashlib import sha256
from uuid import uuid4

import pytest
from psycopg.conninfo import conninfo_to_dict

from book_builder.service import host_enrollment as host
from book_builder.service.host_configuration import read_database_configuration
from book_builder.service.policy import PolicyService
from book_builder.service.source_publication import SourcePublications
from pilot_tests.test_companion_enrollment import files, load_entry, operation, selected  # noqa: F401
from pilot_tests.test_service_enrollment import service_cluster  # noqa: F401
from pilot_tests.test_service_policy import ADMIN, baseline, change
from pilot_tests.test_source_publication import generation


@pytest.fixture
def initial(selected, service_cluster, monkeypatch):  # noqa: F811
    monkeypatch.setattr(host, "DATABASE_PORT", int(conninfo_to_dict(service_cluster.conninfo)["port"]))
    host.prepare_cluster(selected)
    path = selected / "admin/bootstrap.json"
    bootstrap = json.loads(path.read_bytes())
    bootstrap["owner_conninfo"] = service_cluster.conninfo
    bootstrap["bootstrap_token"] = str(service_cluster.bootstrap_token)
    path.write_text(json.dumps(bootstrap), encoding="utf-8")
    host.enroll(selected)
    generations = selected / "generations"
    generations.mkdir()
    prepared = generation(generations, stock=-2)
    proposal = {
        "schema": "companion-initial-source-1",
        "storage_key": prepared.directory.name,
        "generation_id": prepared.generation_id,
    }
    (selected / "admin/initial-source.json").write_text(json.dumps(proposal), encoding="utf-8")
    database, _ = read_database_configuration(selected / "backend")
    sources = SourcePublications(database, generations=generations, source_instance=database.source_instance)
    return selected, prepared, sources, database


def test_initial_publication_preserves_baseline_and_records_no_invented_history(initial):
    root, prepared, sources, database = initial
    result = host.publish_initial(root)
    assert result["generationId"] == prepared.generation_id
    assert result["cursor"] == "1" and result["observationCount"] == 0
    assert result == json.loads((root / "admin/initial-source.complete.json").read_bytes())
    policy = PolicyService(database, source_instance=database.source_instance).read(ADMIN)
    assert policy.values == baseline() and policy.revision == 1 and policy.cursor == 1
    assert sources.current().generation == prepared
    before = files(root)
    with pytest.raises(ValueError, match="already attempted"):
        host.publish_initial(root)
    assert files(root) == before


@pytest.mark.parametrize("fault", ["active", "policy"])
def test_initial_publication_never_adopts_or_replaces_existing_application_state(initial, fault):
    root, prepared, sources, database = initial
    if fault == "active":
        sources.publish(prepared, expected_generation=None)
    else:
        PolicyService(database, source_instance=database.source_instance).change_type_default(ADMIN, change())
    before = PolicyService(database, source_instance=database.source_instance).for_refresh()
    with pytest.raises(ValueError, match="unchanged enrolled baseline"):
        host.publish_initial(root)
    assert PolicyService(database, source_instance=database.source_instance).for_refresh() == before
    assert not (root / "admin/initial-source.launch").exists()


@pytest.mark.parametrize(
    "fault",
    [
        "selection",
        "storage",
        "manifest",
        "source",
        "snapshot",
        "backend",
        "instance",
        "completion",
        "completion_files",
        "signer",
        "extra_file",
        "extra_directory",
    ],
)
def test_invalid_selected_artifacts_never_publish(initial, fault):
    root, prepared, sources, _ = initial
    path = root / "admin/initial-source.json"
    proposal = json.loads(path.read_bytes())
    if fault == "selection":
        proposal["path"] = "unapproved"
    elif fault == "storage":
        proposal["storage_key"] = "../escape"
    elif fault == "manifest":
        proposal["generation_id"] = "a" * 64
    elif fault == "source":
        metadata = json.loads((prepared.directory / "generation.json").read_bytes())
        metadata["receipt"]["instanceId"] = str(uuid4())
        encoded = json.dumps(metadata).encode()
        (prepared.directory / "generation.json").write_bytes(encoded)
        proposal["generation_id"] = sha256(encoded).hexdigest()
    elif fault == "snapshot":
        target = prepared.directory / "snapshot.db"
        value = bytearray(target.read_bytes())
        value[-1] ^= 1
        target.write_bytes(value)
    elif fault == "backend":
        config = json.loads((root / "backend/backend.json").read_bytes())
        config["source_instance_id"] = str(uuid4())
        (root / "backend/backend.json").write_text(json.dumps(config), encoding="utf-8")
    elif fault == "instance":
        (root / "backend/instance.id").write_text(str(uuid4()), encoding="ascii")
    elif fault == "signer":
        (root / "backend/signer-public.pem").write_text("changed", encoding="ascii")
    elif fault == "extra_file":
        (root / "backend/unlisted.json").write_text("{}", encoding="ascii")
    elif fault == "extra_directory":
        (root / "backend/unlisted").mkdir()
    else:
        record = json.loads((root / "admin/backend.complete.json").read_bytes())
        if fault == "completion":
            record["clusterId"] = str(uuid4())
        else:
            record["files"] = record["files"][:-1]
        (root / "admin/backend.complete.json").write_text(json.dumps(record), encoding="utf-8")
    path.write_text(json.dumps(proposal), encoding="utf-8")
    with pytest.raises((ValueError, KeyError)):
        host.publish_initial(root)
    assert sources.current() is None
    assert not (root / "admin/initial-source.complete.json").exists()


def test_lost_completion_keeps_committed_data_and_blocks_another_initial_attempt(initial, monkeypatch):
    root, prepared, sources, _ = initial
    original = host.write_new

    def interrupt(path, value):
        if path.name == "initial-source.complete.json":
            raise OSError("synthetic completion interruption")
        original(path, value)

    monkeypatch.setattr(host, "write_new", interrupt)
    with pytest.raises(OSError, match="synthetic"):
        host.publish_initial(root)
    assert sources.current().generation == prepared and sources.current().cursor == 1
    with pytest.raises(ValueError, match="already attempted"):
        host.publish_initial(root)
    assert sources.current().cursor == 1


def test_initial_cli_owns_one_result_without_printing_connection_details(initial, monkeypatch, capsys):
    root, prepared, _, _ = initial
    request = operation(root)
    monkeypatch.setattr("sys.argv", ["entry", "--root", str(root), "--mode", "PublishInitial", "--request", request])
    entry = load_entry()
    assert entry.main() == 0
    output = capsys.readouterr().out
    assert json.loads(output)["generationId"] == prepared.generation_id
    assert "password" not in output and "conninfo" not in output
    assert entry.main() == 1


def test_competing_initial_request_has_one_atomic_claim(initial, monkeypatch):
    root, prepared, sources, _ = initial
    original = SourcePublications.publish

    def publish(owner, proposal, **kwargs):
        with pytest.raises(ValueError, match="already attempted"):
            host.publish_initial(root)
        return original(owner, proposal, **kwargs)

    monkeypatch.setattr(SourcePublications, "publish", publish)
    host.publish_initial(root)
    assert sources.current().generation == prepared and sources.current().cursor == 1
