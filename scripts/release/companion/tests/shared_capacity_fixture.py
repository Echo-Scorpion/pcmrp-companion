"""Detached-only service fixture for the employee capacity rehearsal.

Start from disposable PostgreSQL, copied sealed source generations and native
Companion workers. Never accepts a service address, DSN or writable pc/MRP path.
"""

import hashlib
import inspect
import json
import re
import secrets
import shutil
from contextlib import ExitStack, asynccontextmanager
from uuid import UUID, uuid4

from cryptography.hazmat.primitives.asymmetric import rsa
from employee_gateway_backend import TestDirectories, tls
from pilot_tests.conftest import _owned_postgres
from pilot_tests.test_service_policy import ADMIN, baseline
from pilot_tests.test_source_publication import generation
from shared_capacity_gateway import iis_gateway
from tests.test_source_generation import INSTANCE

from book_builder.bridge_runtime import loopback_https
from book_builder.service.api import InventoryOperations
from book_builder.service.document_execution import DocumentExecution
from book_builder.service.enrollment import Baseline, create_service_database
from book_builder.service.http import InventoryBackend
from book_builder.service.isolated_views import IsolatedInventoryViews
from book_builder.service.policy_values import PolicyValues
from book_builder.service.report_service import ReportService
from book_builder.service.runtime_documents import HostReports
from book_builder.service.source_publication import SourcePublications
from pcmrp.source_generation import PreparedSourceGeneration


def private_copy(source, root):
    source = source.resolve(strict=True)
    if source.drive.upper() == "L:" or source.drive.startswith("\\\\") or not source.is_dir():
        raise ValueError("Use an already detached local prepared source directory")
    target = root / uuid4().hex
    target.mkdir()
    (target / "source").mkdir()
    manifest = (source / "generation.json").read_bytes()
    data = json.loads(manifest)
    names = ["generation.json", "capture.json", "snapshot.db"]
    for entry in data["receipt"]["files"]:
        name = entry["name"]
        if not re.fullmatch(r"(PARTMAST|BOM|SALES|PURCHASE|INVOICE|RTMPLATE)\.(DBF|FPT|DBT)", name):
            raise ValueError("Unexpected filename in detached receipt")
        names.append("source/" + name)
    for name in names:
        selected = source / name
        if selected.resolve(strict=True) != selected or not selected.is_file():
            raise ValueError("Detached fixture inputs must be ordinary local files")
        shutil.copyfile(selected, target / name)
    descriptor = PreparedSourceGeneration(
        target,
        hashlib.sha256(manifest).hexdigest(),
        data["snapshotSha256"],
        data["receipt"]["receiptSha256"],
        data["capturedAtUtc"],
    )
    descriptor.metadata()
    return descriptor, UUID(data["receipt"]["instanceId"])


def select_parts(source, vary_items=False):
    with source.open_reader() as (reader, _supply):
        conn = reader.snapshot.conn
        row = conn.execute(
            "SELECT s.sono, s.partno FROM sales s JOIN partmast p ON p.partno=s.partno "
            "WHERE s.complete='N' AND s.qtyord>s.qtyfill AND p.part_assy='A' "
            "AND p.partno LIKE 'UT%' AND EXISTS(SELECT 1 FROM bom WHERE bomno=p.partno) "
            "ORDER BY s.sono DESC LIMIT 1"
        ).fetchone()
        if not row:
            raise RuntimeError("Detached data needs an open order for an aerial assembly")
        component = conn.execute(
            "SELECT partno FROM bom WHERE bomno=? AND partno<>'' ORDER BY itemno LIMIT 1", (row[1],)
        ).fetchone()[0]
        focus = {"order": row[0], "assembly": row[1], "component": component}
        if not vary_items:
            return focus, [focus]
        # Select roots across the distribution of direct component counts,
        # including small and large assemblies. Keep the Report/ECN collision
        # target fixed to allow the same identity and idempotency assertions.
        parents = conn.execute(
            "SELECT b.bomno,count(*) FROM bom b JOIN partmast p ON p.partno=b.bomno "
            "WHERE p.part_assy='A' AND EXISTS(SELECT 1 FROM partmast c WHERE c.partno=b.partno) "
            "GROUP BY b.bomno ORDER BY count(*),b.bomno"
        ).fetchall()
        orders = conn.execute(
            "SELECT DISTINCT sono FROM sales WHERE complete='N' AND qtyord>qtyfill ORDER BY sono DESC LIMIT 30"
        ).fetchall()
        count = min(30, len(parents))
        cases = []
        for i in range(count):
            root = parents[i * (len(parents) - 1) // max(count - 1, 1)][0]
            components = conn.execute(
                "SELECT DISTINCT b.partno FROM bom b JOIN partmast p ON p.partno=b.partno "
                "WHERE b.bomno=? ORDER BY b.partno",
                (root,),
            ).fetchall()
            case = {
                "assembly": root,
                "component": components[i % len(components)][0],
                "order": orders[i % len(orders)][0],
            }
            cases.append(case)
        if len(cases) < 2:
            raise RuntimeError("Variable-item stress requires multiple real assembly roots")
        return focus, cases


@asynccontextmanager
async def detached(directory, args):
    generations = directory / "generations"
    generations.mkdir()
    if args.first:
        first, source = private_copy(args.first, generations)
        second, next_source = private_copy(args.second, generations)
        if next_source != source or first.generation_id == second.generation_id:
            raise ValueError("Specify two distinct sealed generations of one detached source")
    else:
        source = UUID(INSTANCE)
        first, second = (generation(generations, stock=q) for q in (8, 7))
    parts, cases = select_parts(first, args.vary_items)
    keys = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    tls(directory)
    with ExitStack() as resources:
        cluster = resources.enter_context(_owned_postgres(TestDirectories(directory), kind="service"))
        values = PolicyValues.model_validate_json(args.policy.read_bytes()) if args.policy else baseline()
        database = create_service_database(
            cluster.conninfo,
            bootstrap_token=cluster.bootstrap_token,
            instance_id=uuid4(),
            source_instance=source,
            administrator_sid=ADMIN.sid,
            runtime_password=secrets.token_urlsafe(48),
            baseline=Baseline(source_id="detached-capacity", capture_sha256=values.digest, values=values),
        )
        pooled = resources.enter_context(database.pooled())
        document_db = resources.enter_context(database.pooled())
        sources = SourcePublications(pooled, generations=generations, source_instance=source)
        published = sources.publish(first, expected_generation=None)
        view_dir, doc_dir = directory / "v", directory / "d"
        view_dir.mkdir()
        doc_dir.mkdir()
        views = IsolatedInventoryViews(
            args.payload / "view-host/Pcmrp.InventoryViewHost.exe",
            args.payload / "view-worker/InventoryViewWorker.exe",
            view_dir,
        )
        resources.callback(views.close)
        execution = DocumentExecution(
            args.payload / "document-host/Pcmrp.DocumentWorkerHost.exe",
            args.payload / "document-worker/DocumentWorker.exe",
            doc_dir,
        )
        documents = HostReports(
            ReportService(
                document_db,
                source_instance=source,
                generations=generations,
                execution=execution,
                boot_id=uuid4(),
            ),
            directory / "stop.request",
        )
        documents.start()
        resources.callback(documents.close)
        if getattr(args, "document_standby", False):
            # Reproduce the installed coordinator, including its idle working
            # set and any cold fallback between immediate submissions.
            execution.enable_document_standby()
        ops = InventoryOperations(
            keys.public_key(),
            pooled,
            generations=generations,
            source_instance=source,
            views=views,
            reports=documents.service,
        )
        resources.callback(ops.close)
        ops.inventory.policy.upgrade_sub_assembly()
        selected = ops.inventory.prepare_current()
        (directory / "backend.pem").replace(directory / "tls.pem")
        (directory / "backend.key").replace(directory / "tls-key.pem")
        manager_args = {"companion": True} if "companion" in inspect.signature(loopback_https).parameters else {}
        applications = []

        def application(authority):
            app = InventoryBackend(ops, authority)
            applications.append(app)
            resources.callback(app.close)
            return app

        async with loopback_https(application, directory, 0, **manager_args) as listener:
            port = int(listener.endpoint.rsplit(":", 1)[1].rstrip("/"))
            ops.inventory.confirm_prepared(selected)
            gateway_port = (
                resources.enter_context(
                    iis_gateway(directory, args.gateway_bin, database.instance_id, keys, port, args.iis_profile)
                )
                if args.iis
                else None
            )
            yield ops, keys, port, parts, published, second, sources, cluster, applications[0], gateway_port, cases
