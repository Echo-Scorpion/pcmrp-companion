"""Real source/frozen service entry inside the existing Windows Job fixture."""

import base64
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest

from book_builder.service.database import migration_files
from book_builder.service.host_history import prepare_boot, read_terminal_cleanup
from pilot_tests.companion_host_admission import read_host_receipt
from pilot_tests.frozen_package import copy_frozen_package
from pilot_tests.test_framework_signer import framework_signer  # noqa: F401
from pilot_tests.test_inventory_admission import signing_key  # noqa: F401
from pilot_tests.test_inventory_gateway import request
from pilot_tests.test_isolated_inventory_views import HOST, ROOT
from pilot_tests.test_runtime_refresh import write_request
from pilot_tests.test_service_enrollment import service_cluster, service_database  # noqa: F401
from pilot_tests.test_service_runtime import runtime_config  # noqa: F401
from pilot_tests.test_source_publication import generation


def _exercise_frozen_shop(sign, publication):
    """Read the image and code back from the actual onedir process on disposable data."""
    from io import BytesIO

    from PIL import Image

    from book_builder.service.admission import WRITE_ROUTES
    from book_builder.service.lean_values import scan_grid
    from pilot_tests.test_lean_rules import procedure
    from pilot_tests.test_lean_service import CARD

    def send(path, **body):
        command = str(uuid4()) if path in WRITE_ROUTES else ""
        reply = sign(
            request(path, json.dumps(body).encode(), command=command),
            publication["audience"],
            surface="service",
            binary=True,
            endpoint=publication["endpoint"],
            certificate_sha256=publication["certificate_sha256"],
        )
        assert reply.returncode == 0, reply.stderr.decode()
        header, _, data = reply.stdout.partition(b"\n")
        assert json.loads(header)["status"] == 200, (path, data[:120])
        return json.loads(data)

    systems = send("/users/systems")
    assert systems["revision"] == "0" and not systems["settings"]
    context = systems["context"]
    for system in ("procedures", "kanban"):
        systems = send(
            "/users/configure-systems",
            expected_context=context,
            expected_revision=systems["revision"],
            system=system,
            mode="pilot",
            members=[context["actor_sid"]],
            supervisors=[],
        )
    content = procedure().model_dump(mode="json")
    for step, fmt in zip(content["steps"], ("PNG", "JPEG"), strict=True):
        buffer = BytesIO()
        Image.new("RGB", (6, 4), "yellow").save(buffer, format=fmt)
        step["photo"] = dict(mime=f"image/{fmt.lower()}", data=base64.b64encode(buffer.getvalue()).decode(), alt=fmt)
    saved = send(
        "/lean/save-procedure", expected_context=context, expected_revision="0", expected_status=None, content=content
    )
    result = send(
        "/lean/procedure",
        expected_context=context,
        procedure_id=content["procedure_id"],
        revision=saved["revision"],
    )
    assert [s["photo"] for s in result["content"]["steps"]] == [s["photo"] for s in content["steps"]]
    assert tuple(result["grid"]) == scan_grid("SOP/" + content["procedure_id"])
    send("/lean/save-cards", expected_context=context, rows=[{"expected_version": "0", "card": CARD}])
    (card,) = send("/lean/cards", expected_context=context)["items"]
    assert tuple(card["grid"]) == scan_grid(f"KB/{CARD['card_id']}/1")


# The outer watchdog covers the unchanged 35-second readiness assertion,
# optional 35-second stream completion and verified shutdown. It must not kill
# the test before those bounded checks can fail and clean up their owned work.
@pytest.mark.timeout(90, func_only=True)
@pytest.mark.parametrize(
    "mode", ["source", "frozen", "capacity", "frozen-stream", "frozen-refresh", "frozen-library", "frozen-shop"]
)
def test_enrolled_host_starts_and_stops_with_nested_process_cleanup(
    runtime_config,  # noqa: F811
    framework_signer,  # noqa: F811
    tmp_path,
    monkeypatch,
    mode,
):
    frozen = mode == "frozen" or mode.startswith("frozen-")
    view = os.environ.get("PCMRP_SERVICE_VIEW_FROZEN")
    worker = Path(os.environ.get("PCMRP_SERVICE_HOST_FROZEN", "missing-service-worker"))
    owner = ROOT / "scripts/service/host-tests/bin/Release/net481/Pcmrp.CompanionHostTests.exe"
    if not view or not owner.is_file() or (frozen and not worker.is_file()):
        pytest.skip("Built view, service and Windows Job fixture required for host parity")
    if frozen:
        for migration in migration_files():
            packaged = worker.parent / "_internal/book_builder/service/migrations" / migration.name
            assert packaged.read_bytes() == migration.read_bytes(), "Packaged database schema differs"
    config, _ = runtime_config
    root = tmp_path / "host"
    (root / "runtime/views").mkdir(parents=True)
    (root / "runtime/temp").mkdir()
    (root / "view-host").mkdir()
    (root / "admin").mkdir()
    (root / "site").mkdir()
    (root / "admin/cluster.id").write_text(str(uuid4()), encoding="ascii")
    (root / "site/audience.txt").write_text("urn:pcmrp:companion:" + config.database.instance_id.hex, encoding="ascii")
    shutil.copytree(config.enrollment, root / "backend")
    shutil.copytree(config.generations, root / "generations")
    shutil.copyfile(HOST, root / "view-host/Pcmrp.InventoryViewHost.exe")
    copy_frozen_package(view, root / "view-worker", expected="InventoryViewWorker.exe")
    (root / "synthetic.marker").write_text("owned service fixture", encoding="ascii")
    (root / "runtime/boot.id").write_text(config.boot_id.hex, encoding="ascii")
    for name, identity in (
        ("instance.id", config.database.instance_id),
        ("source-instance.id", config.database.source_instance),
    ):
        (root / "backend" / name).write_text(str(identity), encoding="ascii")
        (root / "admin" / ("service.id" if name == "instance.id" else name)).write_text(str(identity), encoding="ascii")
    port = 18450
    with socket.socket() as selected_port:
        try:
            selected_port.bind(("127.0.0.1", port))
        except OSError:
            pytest.skip("Fixed service fixture port occupied; existing listeners remain untouched")
    (root / "backend/backend.json").write_text(
        json.dumps(
            {
                "schema": "companion-host-1",
                "instance_id": str(config.database.instance_id),
                "source_instance_id": str(config.database.source_instance),
                "conninfo": config.database.conninfo,
                "port": port,
            }
        ),
        encoding="utf-8",
    )
    entry = ROOT / "scripts/service/worker_entry.py"
    library_generation = None
    if mode == "frozen-library":
        from book_builder.service.library_publication import LibraryPublications
        from tests import test_service_library_worker as library_fixtures

        fixture_root = tmp_path / "library-fixture"
        fixture_root.mkdir()
        attempt, _, calls, reader = library_fixtures.attempt.__wrapped__(fixture_root, monkeypatch)
        value = json.loads((attempt / "request.json").read_bytes())
        value["instance_id"] = str(config.database.instance_id)
        raw = json.dumps(value).encode()
        (attempt / "request.json").write_bytes(raw)
        completed = library_fixtures.completed_attempt.__wrapped__(
            (attempt, hashlib.sha256(raw).hexdigest(), calls, reader)
        )
        for name in ("library/generations", "library/publications"):
            (root / name).mkdir(parents=True)
        library = LibraryPublications(root / "library", instance_id=config.database.instance_id, resource=completed[3])
        library_generation = library.publish(attempt, completed[1], publication_id=uuid4(), expected_generation=None)
        (root / "backend/library.json").write_text(
            json.dumps(
                {
                    "schema": "companion-library-enrollment-1",
                    "instance_id": str(config.database.instance_id),
                    "resource_id": completed[3].resource_id,
                    "drive_id": completed[3].drive_id,
                    "folder_id": completed[3].folder_id,
                }
            )
        )
    if mode == "capacity":
        entry = tmp_path / "held_views.py"
        entry.write_text(
            "import asyncio, sys\n"
            "from pathlib import Path\n"
            "from contextlib import ExitStack\n"
            "from datetime import date, timedelta\n"
            "from book_builder.service.host_worker import configuration\n"
            "from book_builder.service import runtime\n"
            "from book_builder.service.isolated_views import IsolatedInventoryViews\n"
            "from book_builder.service.policy import PolicyService\n"
            "from book_builder.service.source_publication import SourcePublications\n"
            "config = configuration(Path(sys.argv[-1]))\n"
            "factory = IsolatedInventoryViews(config.view_host, config.view_executable, config.view_workspace)\n"
            "sources = SourcePublications(config.database, generations=config.generations, source_instance=config.database.source_instance)\n"
            "selected = PolicyService(config.database, source_instance=config.database.source_instance).for_refresh()\n"
            "generation = sources.retained(selected.generation_id).generation\n"
            "try:\n"
            "    with ExitStack() as held:\n"
            "        for number in range(6):\n"
            "            held.enter_context(factory.open(generation, selected.values, date(2026,10,8) + timedelta(days=number)))\n"
            "        runtime.IsolatedInventoryViews = lambda *args: factory\n"
            "        asyncio.run(runtime.serve(config))\n"
            "finally:\n"
            "    factory.close()\n",
            encoding="utf-8",
        )
    # A venv redirector is a different process from the actual Python worker.
    # The native profile deliberately binds readiness to its exact child.
    code = (
        f"import site,sys,runpy; site.addsitedir({str(Path(sys.prefix) / 'Lib/site-packages')!r}); "
        f"sys.path.insert(0, {str(ROOT / 'python')!r}); runpy.run_path({str(entry)!r},run_name='__main__')"
    )
    command = [str(worker)] if frozen else [sys._base_executable, "-I", "-c", code]
    process = subprocess.Popen(
        [
            str(owner),
            "runtime",
            str(root),
            command[0],
            subprocess.list2cmdline([*command[1:], "--root", str(root)]),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    work = root / "runtime"
    try:
        deadline = time.monotonic() + 35
        while not (root / "host-ready").exists():
            assert process.poll() is None, "Enrolled service exited before readiness"
            assert time.monotonic() < deadline, "Enrolled service readiness deadline"
            time.sleep(0.02)
        publication = json.loads((work / "ready.json").read_bytes())
        assert publication["contract"] == "companion-v1"
        assert publication["boot_id"] == str(config.boot_id)
        assert publication["endpoint"] == f"https://127.0.0.1:{port}/"
        assert read_host_receipt(root, "app", "Ready", publication["certificate_sha256"]) == publication
        response = framework_signer(
            request("/inventory/query", b'{"search":"COMP"}'),
            publication["audience"],
            surface="service",
            binary=True,
            endpoint=publication["endpoint"],
            certificate_sha256=publication["certificate_sha256"],
        )
        assert response.returncode == 0, response.stderr.decode()
        head, _, content = response.stdout.partition(b"\n")
        assert json.loads(head)["status"] == 200
        assert json.loads(content)["result"]["items"][0]["to_make"] == 7
        if mode == "frozen-shop":
            _exercise_frozen_shop(framework_signer, publication)
        if library_generation is not None:

            def send_library(path, body):
                response = framework_signer(
                    request(path, json.dumps(body).encode()),
                    publication["audience"],
                    surface="service",
                    binary=True,
                    endpoint=publication["endpoint"],
                    certificate_sha256=publication["certificate_sha256"],
                )
                assert response.returncode == 0
                head, _, content = response.stdout.partition(b"\n")
                assert json.loads(head)["status"] == 200
                return json.loads(content)

            status = send_library("/library/status", {})
            assert status["configured"] and status["generation_id"] == library_generation.generation_id
            selection = {"resource_id": status["resource_id"], "generation_id": status["generation_id"]}
            page = send_library("/library/query", selection)
            item = page["items"][0]
            original = library_generation.read_pdf(item["item_id"])
            content = send_library(
                "/library/content", {**selection, "item_id": item["item_id"], "sha256": item["sha256"], "offset": 0}
            )
            assert base64.b64decode(content["data_base64"], validate=True) == original
            assert content["sha256"] == hashlib.sha256(original).hexdigest()
            assert content["next_offset"] is None
        refresh_receipt = None
        if mode == "frozen-refresh":
            candidate = generation(root / "generations", stock=4)
            write_request(
                replace(config, enrollment=root / "backend", runtime=work, generations=root / "generations"),
                candidate,
                publication["generation_id"],
            )
            deadline = time.monotonic() + 15
            while not (work / "source-refresh.json").exists():
                assert process.poll() is None, "Service ended before refresh completion"
                assert time.monotonic() < deadline, "Frozen refresh completion deadline"
                time.sleep(0.02)
            refresh_receipt = (work / "source-refresh.json").read_bytes()
            result = json.loads(refresh_receipt)
            assert result["outcome"] == "published" and result["cursor"] == "2"
            response = framework_signer(
                request("/inventory/query", b'{"search":"COMP"}'),
                publication["audience"],
                surface="service",
                binary=True,
                endpoint=publication["endpoint"],
                certificate_sha256=publication["certificate_sha256"],
            )
            assert response.returncode == 0, response.stderr.decode()
            head, _, content = response.stdout.partition(b"\n")
            assert json.loads(head)["status"] == 200
            assert json.loads(content)["generation_id"] == candidate.generation_id
            assert json.loads(content)["result"]["items"][0]["to_make"] == 1
        if mode == "frozen-stream":
            stream = framework_signer(
                request("/events", cursor="0"),
                publication["audience"],
                surface="service",
                binary=True,
                launch=True,
                endpoint=publication["endpoint"],
                certificate_sha256=publication["certificate_sha256"],
            )
            try:
                output, error = stream.communicate(timeout=35)
                assert stream.returncode == 0, "Frozen lease did not complete cleanly: " + error.decode()
                metadata, _, frames = output.partition(b"\n")
                assert json.loads(metadata)["status"] == 200
                assert b"event: source_published" in frames and b": heartbeat\n\n" in frames
            finally:
                if stream.poll() is None:
                    stream.kill()  # Exact fixture process; the service owner is separate.
                stream.wait(timeout=5)
                stream.stdout.close()
                stream.stderr.close()
        (work / "stop.request").write_text("stop", encoding="ascii")
        _, error = process.communicate(timeout=10)
        assert process.returncode == 0, error.decode()
        assert not (work / "ready.json").exists() and not (work / "audience.txt").exists()
        terminal = json.loads((work / "supervisor.json").read_bytes())
        assert terminal["schema"] == "companion-supervisor-1" and "synthetic" not in terminal
        assert terminal["instanceId"] == str(config.database.instance_id)
        assert terminal["sourceInstanceId"] == str(config.database.source_instance)
        assert terminal["jobEmpty"] and not terminal["forcedStop"] and terminal["workerExitCode"] == 0
        assert read_host_receipt(root, "app", "Cleanup") == terminal
        receipts = [json.loads(path.read_bytes()) for path in (work / "views").glob("*/process.json")]
        assert len(receipts) == (7 if mode == "capacity" else 2 if mode == "frozen-refresh" else 1)
        assert all(row["jobEmpty"] and not row["forcedStop"] and row["exitCode"] == 0 for row in receipts)
        assert read_terminal_cleanup(root, "app").boot_id == config.boot_id
        archived = prepare_boot(root, "app")
        assert archived["previousBoot"] == config.boot_id.hex
        assert (root / "admin/boots/app" / config.boot_id.hex / "complete.json").is_file()
        if refresh_receipt is not None:
            assert (
                root / "admin/boots/app" / config.boot_id.hex / "source-refresh.json"
            ).read_bytes() == refresh_receipt
            assert not (work / "source-refresh.json").exists()
        assert len(list((work / "views").glob("*/process.json"))) == len(receipts)
    finally:
        if process.poll() is None:
            (work / "stop.request").write_text("stop", encoding="ascii")
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()  # Exact owner handle; closes its creation-time Job.
                process.wait(timeout=3)
        process.stdout.close()
        process.stderr.close()
