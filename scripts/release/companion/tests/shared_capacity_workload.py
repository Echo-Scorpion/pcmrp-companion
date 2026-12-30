"""Mixed employee workflows over actual loopback TLS with signed gateway assertions."""

import asyncio
import base64
import hashlib
import http.client
import json
import math
import random
import secrets
import ssl
from collections import Counter, defaultdict
from contextlib import contextmanager
from time import monotonic
from uuid import uuid4

from book_builder.bridge_assertions import BOOTSTRAP_SUBJECT
from book_builder.service.admission import CONTRACT, PLANNING_ROUTES, WRITE_ROUTES, ServiceRequest
from pcmrp.production_planning import planning_as_of_date
from pilot_tests.test_inventory_admission import sign
from pilot_tests.test_service_policy import ADMIN
from pilot_tests.test_service_users import FLAGS


class Workload:
    def __init__(self, ops, key, port, directory, parts, gateway_port=None, *, cases=None):
        self.ops, self.key, self.port, self.parts = ops, key, port, parts
        self.tls = ssl.create_default_context(cafile=str(directory / "tls.pem"))
        self.records = []
        self.attempts = []
        self.visible = {}
        self.refresh_tasks = set()
        self.refreshing = set()
        self.cases = cases or [parts]
        self.gateway_port = gateway_port
        self.tokens = {}
        self.fixture_credentials = []
        self.gateway_timings = []
        self.actors = []
        self.contexts = {}
        self.seen = {}
        self.errors = []
        self.finished = asyncio.Event()

    def new_connection(self, endpoint, path):
        return http.client.HTTPSConnection(
            "127.0.0.1", endpoint, context=self.tls, timeout=8 if path == "/auth/sign-in" else 45
        )

    @contextmanager
    def connection(self, endpoint, path):
        conn = self.new_connection(endpoint, path)
        try:
            yield conn
        finally:
            conn.close()

    def _exchange(self, subject, path, body, cursor, identity, event_seen=None):
        value = ServiceRequest(
            "POST" if body is not None else "GET",
            path,
            json.dumps(body, separators=(",", ":")).encode() if body is not None else b"",
            "application/json" if body is not None else "",
            CONTRACT,
            cursor,
            identity,
        )
        headers = {"X-Pcmrp-Contract": CONTRACT}
        endpoint = self.port
        target = path
        if self.gateway_port and subject != ADMIN.sid:
            endpoint = self.gateway_port
            target = "/employee" + path
            if subject != BOOTSTRAP_SUBJECT:
                headers["X-Companion-Session"] = self.tokens[subject]
        else:
            token = sign(self.key, self.ops.admission, value, changes={"sub": subject})
            headers["Authorization"] = "Bearer " + token
        if body is not None:
            headers.update({"Content-Type": "application/json", "Content-Length": str(len(value.body))})
        if identity:
            headers["X-Pcmrp-Command-ID"] = identity
        if cursor:
            headers["Last-Event-ID"] = cursor
        with self.connection(endpoint, path) as conn:
            conn.putrequest(value.method, target, skip_accept_encoding=True)
            for name, header in headers.items():
                conn.putheader(name, header)
            conn.endheaders(value.body or None)
            response = conn.getresponse()
            timing = response.getheader("Server-Timing")
            pressure = response.getheader("X-Companion-Pressure")
            if timing or pressure:
                self.gateway_timings.append((path, timing or "", pressure or ""))
            if path == "/events" and response.status == 200:
                for raw in response:
                    if raw.startswith(b"id: "):
                        event_seen(int(raw.split()[1]), monotonic())
                return response.status, {}
            raw = response.read()
            try:
                data = json.loads(raw)
            except (UnicodeError, ValueError):
                data = {"error": pressure or f"HTTP_{response.status}_non_JSON"}
            return response.status, data

    async def call(self, subject, name, path, body=None, *, phase, cursor="", identity="", event_seen=None):
        started = monotonic()
        if path in WRITE_ROUTES and not identity:
            identity = str(uuid4())
        # Match the installed desktop's narrow read retry rule. Mutating requests
        # and non-JSON infrastructure errors never get a transparent retry.
        catalog_read = path in PLANNING_ROUTES
        retryable_read = catalog_read or path in {
            "/users/access",
            "/engineering/bom/open",
            "/engineering/bom/workspace",
            "/reports/job-status",
            "/reports/pdf-content",
        }
        first_pause = 0
        for attempt in range(3):
            request_start = monotonic()
            try:
                status, result = await asyncio.to_thread(
                    self._exchange, subject, path, body, cursor, identity, event_seen
                )
            except (OSError, ValueError, http.client.HTTPException) as exc:
                status, result = 0, {"error": type(exc).__name__}
            reason = result.get("error") or result.get("reason") or ""
            self.attempts.append((phase, name, status, reason, monotonic() - request_start))
            if not (retryable_read and status == 503 and result == {"error": "capacity"} and attempt < 2):
                break
            if catalog_read and attempt == 1:
                # Match serviceFetch's total after two explicit busy responses.
                delay = random.uniform(0.8, 0.9) - first_pause
            else:
                delay = 0.2 * (attempt + 1) + random.uniform(0, 0.15)
                first_pause = delay
            await asyncio.sleep(delay)
        elapsed = monotonic() - started
        self.records.append((phase, name, status, result.get("error") or result.get("reason") or "", elapsed))
        if (
            status == 200
            and subject in self.contexts
            and result.get("context", self.contexts[subject]) != self.contexts[subject]
        ):
            raise RuntimeError("One employee received another session's context")
        return status, result

    async def provision(self, count, *, assign_types=False):
        for i in range(len(self.actors), count):
            username = f"benchemployee{i:02d}"
            temporary = secrets.token_urlsafe(32)
            permanent = secrets.token_urlsafe(32)
            payload = {
                "expected_context": self.ops._context(ADMIN).model_dump(),
                "username": username,
                "display_name": f"Fixture employee {i}",
                "temporary_password": temporary,
                "permissions": FLAGS | {"edit_bom_drafts": True, "assign_part_types": assign_types},
            }
            status, result = await self.call(ADMIN.sid, "create", "/users/create-managed", payload, phase="setup")
            if status != 200:
                raise RuntimeError(f"Detached employee provisioning failed ({status}, {result.get('error')})")
            status, result = await self.call(
                BOOTSTRAP_SUBJECT,
                "activate",
                "/auth/activate",
                {"username": username, "temporary_password": temporary, "new_password": permanent},
                phase="setup",
            )
            if status != 200 or result.get("status") != "signed_in":
                if status == 0:
                    raise RuntimeError(f"Detached employee activation transport failed ({result['error']})")
                raise RuntimeError(f"Detached employee activation failed ({status})")
            subject = "session:" + hashlib.sha256(result["session_token"].encode()).hexdigest()
            self.fixture_credentials.append((username, permanent))
            self.tokens[subject] = result["session_token"]
            self.actors.append(subject)
            self.contexts[subject] = result["context"]
        if len({c["actor_sid"] for c in self.contexts.values()}) != count:
            raise RuntimeError("Expected independent employees")

    async def sign_in_wave(self, *, shift_start=False):
        finished = asyncio.Event()
        foreground = []

        async def check_inventory(subject):
            while not finished.is_set():
                started = monotonic()
                status, _ = await self.call(
                    subject,
                    "Inventory during sign-ins",
                    "/inventory/detail",
                    {"part_number": self.parts["component"]},
                    phase="sign-in foreground",
                )
                foreground.append((status, monotonic() - started))
                await asyncio.sleep(0.12)

        async def login(i, credential):
            username, password = credential
            started = monotonic()
            jitter = random.Random(346 + i)
            delay = 0.5
            attempts = 0
            while True:
                attempts += 1
                status, result = await self.call(
                    BOOTSTRAP_SUBJECT,
                    "sign in",
                    "/auth/sign-in",
                    {"username": username, "password": password},
                    phase="simultaneous sign-in",
                )
                if attempts == 1:
                    first_status = status
                if not shift_start or status != 503 or result != {"error": "sign_in_busy"} or attempts >= 10:
                    break
                pause = jitter.uniform(0.5, 1.5) * delay
                # Reserve the native client's eight-second request budget.
                if monotonic() - started + pause + 8 > 20:
                    break
                await asyncio.sleep(pause)
                if monotonic() - started + 8 > 20:
                    break
                delay = min(2.5, delay + 0.25)
            if status == 200:
                old = self.actors[i]
                if result["status"] != "signed_in" or result["context"] != self.contexts[old]:
                    raise RuntimeError("Fresh sign-in returned an incorrect employee context")
                subject = "session:" + hashlib.sha256(result["session_token"].encode()).hexdigest()
                self.actors[i] = subject
                self.contexts[subject] = self.contexts[old]
                self.tokens[subject] = result["session_token"]
            return status, attempts, monotonic() - started, first_status

        readers = [asyncio.create_task(check_inventory(s)) for s in self.actors[:2]] if shift_start else []
        try:
            async with asyncio.TaskGroup() as group:
                logins = [group.create_task(login(i, c)) for i, c in enumerate(self.fixture_credentials)]
            outcomes = [task.result() for task in logins]
        finally:
            self.fixture_credentials.clear()
            finished.set()
            await asyncio.gather(*readers)
        statuses = [row[0] for row in outcomes]
        summary = {
            "succeeded": statuses.count(200),
            "total": len(statuses),
            "continued_on_activated_session": len(statuses) - statuses.count(200),
        }
        if shift_start:
            elapsed = sorted(row[2] for row in outcomes)
            foreground_times = sorted(t for status, t in foreground if status == 200)
            summary.update(
                attempts=sum(row[1] for row in outcomes),
                first_attempt_succeeded=sum(row[3] == 200 for row in outcomes),
                login_p95_s=round(elapsed[math.ceil(len(elapsed) * 0.95) - 1], 3),
                login_max_s=round(elapsed[-1], 3),
                foreground_requests=len(foreground),
                foreground_succeeded=len(foreground_times),
                foreground_p95_ms=round(foreground_times[math.ceil(len(foreground_times) * 0.95) - 1] * 1000, 1)
                if foreground_times
                else None,
            )
        return summary

    def action(self, item_index, action_index):
        p = self.cases[item_index % len(self.cases)]
        actions = [
            ("inventory search", "/inventory/query", {"search": p["component"], "limit": 50}),
            ("inventory detail", "/inventory/detail", {"part_number": p["component"]}),
            (
                "purchasing MRP",
                "/inventory/query",
                {
                    "include_purchase_sizing": True,
                    "include_demand_breakdown": True,
                    "column_filters": {"to_make": {"type": "numeric", "min": 0, "nonZero": True}},
                    "limit": 100,
                },
            ),
            ("engineering BOM", "/engineering/bom/open", {"parent_part_number": p["assembly"]}),
            ("work order components", "/inventory/work-order-components", {"part_number": p["assembly"]}),
            ("book sales orders", "/sales-orders/search", {"query": p["order"], "limit": 30}),
            ("production components", "/inventory/components", {"part_number": p["assembly"]}),
            ("inventory assemblies", "/inventory/assemblies", {"query": p["assembly"], "limit": 30}),
            ("employee access", "/users/access", {}),
            ("engineering BOM", "/engineering/bom/open", {"parent_part_number": p["assembly"]}),
        ]

        return actions[action_index % len(actions)]

    async def mixed(self, i, duration):
        rng = random.Random(346 + i)
        deadline = monotonic() + duration
        turn = 0
        await asyncio.sleep(rng.uniform(0.1, 1.9))
        while monotonic() < deadline:
            label, path, body = self.action(i + 7 * turn, i + turn)
            await self.call(self.actors[i], label, path, body, phase="mixed")
            await asyncio.sleep(rng.uniform(1.0, 3.0))
            turn += 1

    async def notices(self, i, mode, before, after, generation_id):
        cursor = before
        rng = random.Random(1346 + i)
        loop = asyncio.get_running_loop()

        async def refresh_page():
            status, data = await self.call(
                self.actors[i],
                "inventory after change",
                "/inventory/query",
                {"limit": 20},
                phase="event refresh",
            )
            if status == 200 and data["generation_id"] == generation_id:
                self.visible[i] = monotonic()

        def observed(position, instant):
            nonlocal cursor
            if self.finished.is_set():
                return
            cursor = max(position, cursor)
            if position >= after:
                self.seen.setdefault(i, instant)
                if i not in self.visible and i not in self.refreshing:
                    self.refreshing.add(i)
                    task = asyncio.create_task(refresh_page())
                    self.refresh_tasks.add(task)
                    task.add_done_callback(lambda _task: self.refreshing.discard(i))

        def seen(position, instant):
            loop.call_soon_threadsafe(observed, position, instant)

        failures = 0
        await asyncio.sleep(rng.uniform(0.1, 2.0))
        while not self.finished.is_set():
            if mode == "poll":
                delay = rng.uniform(4, 6) * 2 ** min(failures, 2)
            else:
                delay = 1.0 if not failures else 3.0
            try:
                await asyncio.wait_for(self.finished.wait(), delay)
                return
            except TimeoutError:
                pass
            if mode == "poll":
                status, body = await self.call(
                    self.actors[i], "events poll", "/events/poll", phase="events", cursor=str(cursor)
                )
                if status == 200:
                    observed(int(body["next_cursor"]), monotonic())
            else:
                status, _ = await self.call(
                    self.actors[i],
                    "events stream",
                    "/events",
                    phase="events",
                    cursor=str(cursor),
                    event_seen=seen,
                )
                if not self.finished.is_set():
                    await self.call(
                        self.actors[i],
                        "SSE renewal inventory",
                        "/inventory/query",
                        {"limit": 20},
                        phase="renewal",
                    )
            failures = failures + 1 if status != 200 else 0

    async def scheduled_probes(self, seconds):
        # An established employee's independent action every two seconds.
        # Never let a delayed arrival disappear from the denominator.
        start = monotonic()
        arrivals = math.ceil(seconds / 2)
        lateness = []
        pending = set()
        issued = []
        dropped = 0
        for i in range(arrivals):
            due = start + 2 * i
            await asyncio.sleep(max(0, due - monotonic()))
            late = monotonic() - due
            lateness.append(late)
            if late > 1 or len(pending) >= 4:
                dropped += 1
                continue
            actor = self.actors[i % len(self.actors)]
            task = asyncio.create_task(
                self.call(
                    actor,
                    "scheduled inventory search",
                    "/inventory/query",
                    {"search": self.cases[i % len(self.cases)]["component"], "limit": 20},
                    phase="scheduled",
                )
            )
            pending.add(task)
            issued.append(task)
            task.add_done_callback(pending.discard)
        await asyncio.gather(*issued)
        lateness.sort()
        return {
            "scheduled": arrivals,
            "dropped": dropped,
            "driver_p95_lateness_ms": round(1000 * lateness[math.ceil(len(lateness) * 0.95) - 1], 1),
        }

    async def report(self, source):
        actor, observer = self.actors[:2]

        async def perform(name, route, payload, *, expected=200, identity="", user=actor):
            status, data = await self.call(user, name, route, payload, phase="report", identity=identity)
            if status != expected:
                raise RuntimeError(f"{name}: {status} {data.get('error', '')}")
            return data

        job_times = {}

        async def wait(job):
            admitted_at = monotonic()
            deadline = admitted_at + 90
            while monotonic() < deadline:
                data = await perform("job status", "/reports/job-status", {"job_id": job})
                if data["state"] == "completed":
                    job_times[data["operation"]] = round(monotonic() - admitted_at, 3)
                    return data
                if data["state"] not in {"running", "queued"}:
                    raise RuntimeError(f"document job: {data['state']} {data['error']}")
                await asyncio.sleep(0.8)
            raise RuntimeError("document job exceeded 90 seconds")

        basis = {
            "expected_context": self.contexts[actor],
            "business_date": planning_as_of_date(),
            "generation_id": source.generation_id,
            "policy_revision": "1",
            "aerials": [self.parts["assembly"]],
        }
        data = await perform("queue table", "/reports/table", basis)
        table = await wait(data["job_id"])
        rows = table["table"]["items"]
        if not rows:
            raise RuntimeError("Report scope returned no material rows")
        data = await perform(
            "prepare report",
            "/reports/prepare",
            basis | {"table_id": table["table"]["table_id"], "visible_parts": [r["part_number"] for r in rows[:30]]},
        )
        preparation = await wait(data["preparation_id"])
        payload = {
            "expected_context": self.contexts[actor],
            "preparation_id": data["preparation_id"],
            "accepted_warning_ids": preparation["reviewed"]["warning_ids"],
        }
        cmd = str(uuid4())
        queued = await perform("generate report PDF", "/reports/generate", payload, identity=cmd)
        replay = await perform("reopen submitted command", "/reports/generate", payload, identity=cmd)
        if replay["job_id"] != queued["job_id"]:
            raise RuntimeError("Retry created a duplicate document job")
        result = await wait(queued["job_id"])
        artifact = result["pdf"]["artifact"]
        selection = {
            "job_id": queued["job_id"],
            "artifact_id": artifact["artifact_id"],
            "sha256": artifact["sha256"],
        }
        await perform("other employee PDF denied", "/reports/pdf-content", selection, expected=404, user=observer)
        pdf = bytearray()
        while True:
            response = await perform("PDF delivery", "/reports/pdf-content", selection)
            pdf.extend(base64.b64decode(response["data_base64"], validate=True))
            if response["next_offset"] is None:
                break
            selection["offset"] = response["next_offset"]
        if (
            len(pdf) != artifact["byte_length"]
            or hashlib.sha256(pdf).hexdigest() != artifact["sha256"]
            or not pdf.startswith(b"%PDF")
        ):
            raise RuntimeError("Downloaded PDF fails validation")
        return {
            "report_rows_reviewed": len(rows[:30]),
            "PDF_bytes_verified": len(pdf),
            "same_job_on_retry": True,
            "cross_employee_access_denied": True,
            "job_completion_seconds_including_poll": job_times,
        }


def percentile_ms(times, q):
    return round(times[math.ceil(len(times) * q) - 1] * 1000, 1) if times else None


def summarize(records):
    groups = defaultdict(list)
    for phase, name, status, reason, elapsed in records:
        if phase != "setup":
            groups[phase, name].append((status, reason, elapsed))
    summary = {}
    for (phase, name), values in sorted(groups.items()):
        times = sorted(v[2] for v in values if v[0] == 200)
        counts = Counter(str(status) + ("/" + reason if reason else "") for status, reason, _ in values)

        summary.setdefault(phase, {})[name] = {
            "responses": dict(counts),
            "p50_ms": percentile_ms(times, 0.5),
            "p95_ms": percentile_ms(times, 0.95),
            "p99_ms": percentile_ms(times, 0.99),
            "max_ms": percentile_ms(times, 1),
        }
    return summary
