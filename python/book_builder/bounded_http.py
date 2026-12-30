"""Private HTTPS request limits shared by enrolled service surfaces.

The surface owns routes, typed operations and event payloads. This owner only
admits canonical loopback framing and bounds native workers, clients and sends.
"""

import asyncio
import json
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor

import psycopg

from book_builder.bridge_assertions import MAX_TOKEN_BYTES, Rejected

_HEADERS = {
    b"host",
    b"connection",
    b"authorization",
    b"content-length",
    b"content-type",
    b"x-pcmrp-contract",
    b"x-pcmrp-command-id",
    b"last-event-id",
}
SEND_SECONDS = 1
REQUEST_SECONDS = 8
# Finish a normal lease before the native/IIS/forwarding 30-second deadlines.
# Those clocks start earlier; reserve their 8-second header budget plus our
# bounded final send so a healthy EOF is not turned into a transport failure.
STREAM_SECONDS = 20
SHUTDOWN_SECONDS = 8
# Move a single waiter into service. Keep at most 30 short requests
# outstanding and 27 planning requests, including those still waiting.
COMPANION_SHORT_SLOTS = 5
COMPANION_SHORT_WAITERS = 30 - COMPANION_SHORT_SLOTS
COMPANION_PLAN_SLOTS = COMPANION_SHORT_SLOTS - 1
COMPANION_PLAN_WAITERS = COMPANION_SHORT_WAITERS - 2


class Capacity(RuntimeError):
    pass


class Workers:
    """No queue. A cancelled waiter holds its slot until native work finishes."""

    def __init__(self, maximum=4):
        if type(maximum) is not int or maximum not in (2, 4, COMPANION_SHORT_SLOTS + 2):
            raise ValueError("Explicit bounded worker capacity required")
        self._maximum = maximum
        self._pool = ThreadPoolExecutor(max_workers=maximum, thread_name_prefix="service-db")
        self._lock = threading.Lock()
        self._active = 0
        self._closed = False

    async def run(self, operation):
        with self._lock:
            if self._closed or self._active >= self._maximum:
                raise Capacity
            self._active += 1
        try:
            future = self._pool.submit(operation)
        except BaseException:
            self._release(None)
            raise
        future.add_done_callback(self._release)
        return await asyncio.wrap_future(future)

    def _release(self, _future):
        with self._lock:
            self._active -= 1

    @property
    def settled(self):
        with self._lock:
            return self._active == 0

    def close(self, *, wait=True):
        with self._lock:
            self._closed = True
        self._pool.shutdown(wait=wait, cancel_futures=True)


def bound_request(scope, body: bytes, request_type):
    if scope.get("query_string"):
        raise Rejected("request_route")
    headers = scope.get("headers", [])
    if len(headers) > len(_HEADERS):
        raise Rejected("request_headers")
    fields = {}
    for key, raw in headers:
        key = key.lower()
        if key not in _HEADERS or key in fields or len(raw) > MAX_TOKEN_BYTES + 7:
            raise Rejected("request_headers")
        try:
            value = raw.decode("ascii")
        except UnicodeError as error:
            raise Rejected("request_headers") from error
        if value.strip() != value or any(ord(char) < 32 or ord(char) > 126 for char in value):
            raise Rejected("request_headers")
        fields[key] = value
    try:
        path = scope.get("raw_path", b"").decode("ascii")
    except UnicodeError as error:
        raise Rejected("request_route") from error
    length = fields.get(b"content-length")
    if (length is not None and length != str(len(body))) or (scope["method"] == "POST" and length is None):
        raise Rejected("request_length")
    request = request_type(
        scope["method"],
        path,
        body,
        fields.get(b"content-type", ""),
        fields.get(b"x-pcmrp-contract", ""),
        fields.get(b"last-event-id", ""),
        fields.get(b"x-pcmrp-command-id", ""),
    )
    request.validate()
    token = fields.get(b"authorization", "")
    if not token.startswith("Bearer "):
        raise Rejected("assertion_missing")
    return request, token[7:]


class Backend:
    """Bound interactive requests independently of streams and document downloads."""

    def __init__(
        self,
        operations,
        authority: str,
        *,
        request_type,
        max_body_bytes: int,
        max_response_bytes: int,
        file_routes: frozenset[str] = frozenset(),
        sign_in_route: str | None = None,
        interactive_slots: int = 2,
        queued_requests: int = 0,
        planning_routes: frozenset[str] = frozenset(),
    ):
        if not re.fullmatch(r"127\.0\.0\.1:[1-9][0-9]{0,4}", authority) or int(authority.split(":")[1]) > 65535:
            raise ValueError("Service authority must be a canonical loopback address and port")
        self._operations = operations
        self._authority = authority.encode("ascii")
        self._request_type = request_type
        self._max_body = max_body_bytes
        self._max_response = max_response_bytes
        if (interactive_slots, queued_requests) not in ((2, 0), (COMPANION_SHORT_SLOTS, COMPANION_SHORT_WAITERS)):
            raise ValueError("Explicit bounded request capacity required")
        self._workers = Workers(interactive_slots + 2)
        self._short_slots = asyncio.BoundedSemaphore(interactive_slots)
        if planning_routes and interactive_slots != COMPANION_SHORT_SLOTS:
            raise ValueError("Shared planning requires the Companion request limits")
        self._planning_routes = frozenset(route.encode("ascii") for route in planning_routes)
        self._planning_slots = asyncio.BoundedSemaphore(COMPANION_PLAN_SLOTS)
        self._planning_waiting = 0
        self._queue_limit = queued_requests
        self._waiting = 0
        self._file_routes = frozenset(path.encode("ascii") for path in file_routes)
        self._sign_in_route = sign_in_route.encode("ascii") if sign_in_route else None
        self._lane_workers = {"short": self._workers}
        self._active = {"short": 0, "stream": 0}
        if file_routes:
            self._active["file"] = 0
            self._lane_workers["file"] = Workers(2)
        if sign_in_route:
            self._active["sign-in"] = 0
            self._lane_workers["sign-in"] = Workers(2)

    def close(self):
        for workers in self._lane_workers.values():
            workers.close()

    async def finish(self):
        """Withdraw admission; a timeout never claims native work has stopped."""
        for workers in self._lane_workers.values():
            workers.close(wait=False)
        async with asyncio.timeout(SHUTDOWN_SECONDS):
            while not all(workers.settled for workers in self._lane_workers.values()):
                await asyncio.sleep(0.02)

    def _execute_and_encode(self, token, request):
        # Retain the permit through encoding. Once a write has committed a
        # second capacity decision could otherwise discard a valid receipt.
        status, response = self._operations.execute(token, request)
        encoded, headers = self.encode(response)
        return status, encoded, headers

    def encode(self, response):
        encoded = json.dumps(response, separators=(",", ":"), allow_nan=False).encode()
        if len(encoded) > self._max_response:
            raise Capacity
        return encoded, self._headers(b"application/json")

    def failure(self, error):
        if isinstance(error, Rejected):
            return {
                "request_contract": (426, "incompatible_contract"),
                "assertion_capacity": (503, "capacity"),
                "assertion_clock": (503, "unavailable"),
            }.get(str(error), (401, "unauthorized") if str(error).startswith("assertion_") else (400, "invalid"))
        if isinstance(error, Capacity):
            return 503, "capacity"
        if isinstance(error, (TimeoutError, psycopg.Error)):
            return 503, "unavailable"
        return None

    def read_events(self, actor, cursor):
        raise NotImplementedError

    def authorize_stream(self, actor):
        raise NotImplementedError

    def event_frames(self, batch):
        """Yield (event name, typed payload, cursor), including a resync frame."""
        raise NotImplementedError

    async def send_events(self, actor, cursor, batch, receive, send):
        async def disconnected():
            while (await receive())["type"] != "http.disconnect":
                await asyncio.sleep(0)

        disconnect = asyncio.create_task(disconnected())
        sent = 0
        try:
            while not disconnect.done():
                frames = tuple(self.event_frames(batch))
                if frames:
                    for kind, model, identity in frames:
                        if disconnect.done():
                            return
                        await self._workers.run(lambda: self.authorize_stream(actor))
                        body = f"id: {identity}\nevent: {kind}\ndata: {model.model_dump_json()}\n\n".encode()
                        sent += len(body)
                        if sent > 65536:
                            raise Capacity
                        await self._send(send, {"type": "http.response.body", "body": body, "more_body": True})
                        cursor = int(identity)
                else:
                    await self._workers.run(lambda: self.authorize_stream(actor))
                    body = b": heartbeat\n\n"
                    sent += len(body)
                    if sent > 65536:
                        raise Capacity
                    await self._send(send, {"type": "http.response.body", "body": body, "more_body": True})
                if len(batch.events) < 128:
                    await asyncio.wait({disconnect}, timeout=0.25)
                if disconnect.done():
                    await disconnect
                    return
                batch = await self._workers.run(lambda after=cursor: self.read_events(actor, after))
        finally:
            disconnect.cancel()
            await asyncio.gather(disconnect, return_exceptions=True)

    async def _admit_short(self, planning, arrived):
        """One bounded queue. Never borrow the last slot for a shared plan."""
        queued = self._short_slots.locked() or (planning and self._planning_slots.locked())
        if queued:
            if self._waiting >= self._queue_limit or (planning and self._planning_waiting >= COMPANION_PLAN_WAITERS):
                return "short_queue_full"
            self._waiting += 1
            self._planning_waiting += int(planning)
        try:
            async with asyncio.timeout_at(arrived + 1.5):
                if planning:
                    await self._planning_slots.acquire()
                try:
                    await self._short_slots.acquire()
                except BaseException:
                    if planning:
                        self._planning_slots.release()
                    raise
        except TimeoutError:
            return "short_queue_timeout"
        finally:
            if queued:
                self._waiting -= 1
                self._planning_waiting -= int(planning)
        return None

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            while True:
                message = await receive()
                if message["type"] == "lifespan.startup":
                    await send({"type": "lifespan.startup.complete"})
                elif message["type"] == "lifespan.shutdown":
                    await self.finish()
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        if scope["type"] != "http":
            return
        if (
            scope.get("scheme") != "https"
            or scope.get("client", (None,))[0] != "127.0.0.1"
            or [v for k, v in scope.get("headers", []) if k.lower() == b"host"] != [self._authority]
        ):
            await self._error(send, 400, "invalid")
            return
        path = scope.get("raw_path", b"")
        lane = "stream" if path == b"/events" else "short"
        if scope.get("method") == "POST":
            if path in self._file_routes:
                lane = "file"
            elif path == self._sign_in_route and self._sign_in_route is not None:
                lane = "sign-in"
        clock = asyncio.get_running_loop().time
        arrived = clock()
        deadline = arrived + (STREAM_SECONDS if lane == "stream" else REQUEST_SECONDS)
        planning = scope.get("method") == "POST" and path in self._planning_routes
        if lane == "short":
            reason = await self._admit_short(planning, arrived)
            if reason:
                await self._capacity(send, lane, reason, clock() - arrived)
                return
        elif self._active[lane] >= 2:
            await self._capacity(send, lane, lane + "_full", clock() - arrived)
            return
        admitted = clock()
        self._active[lane] += 1
        started = False
        try:
            async with asyncio.timeout_at(deadline):
                body = bytearray()
                async with asyncio.timeout(2):
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect":
                            return
                        if message["type"] != "http.request":
                            raise Rejected("request_message")
                        chunk = message.get("body", b"")
                        if type(chunk) is not bytes or len(body) + len(chunk) > self._max_body:
                            raise Rejected("request_body")
                        body.extend(chunk)
                        if not message.get("more_body", False):
                            break
                request, token = bound_request(scope, bytes(body), self._request_type)
                if lane == "stream":
                    actor = await self._workers.run(lambda: self._operations.admission.admit(token, request))
                    cursor = int(request.cursor) if request.cursor else None
                    batch = await self._workers.run(lambda: self.read_events(actor, cursor))
                    started = True
                    await self._send(
                        send,
                        {"type": "http.response.start", "status": 200, "headers": self._headers(b"text/event-stream")},
                    )
                    await self.send_events(actor, cursor, batch, receive, send)
                    return
                workers = self._lane_workers[lane]
                status, encoded, headers = await workers.run(lambda: self._execute_and_encode(token, request))
                started = True
                await self._send(send, {"type": "http.response.start", "status": status, "headers": headers})
                await self._send(send, {"type": "http.response.body", "body": encoded})
        except Exception as error:
            # TimeoutError is an OSError too; classify it before disconnects.
            failure = self.failure(error)
            if failure:
                if not started:
                    if failure[0] == 503:
                        # Class names describe the exhausted resource without logging
                        # SQL, principals, request bodies or employee credentials.
                        reason = str(error) if isinstance(error, Rejected) else type(error).__name__
                        logging.getLogger(__name__).warning(
                            "service_503 lane=%s reason=%s queue_ms=%.1f processing_ms=%.1f",
                            lane,
                            reason,
                            (admitted - arrived) * 1000,
                            (clock() - admitted) * 1000,
                        )
                    await self._error(send, *failure)
            elif not isinstance(error, OSError):
                raise
        finally:
            try:
                if started and lane == "stream":
                    try:
                        await self._send(send, {"type": "http.response.body", "body": b""})
                    except (TimeoutError, OSError):
                        pass
            finally:
                self._active[lane] -= 1
                if lane == "short":
                    self._short_slots.release()
                    if planning:
                        self._planning_slots.release()

    async def _capacity(self, send, lane, reason, wait):
        logging.getLogger(__name__).warning(
            "service_503 lane=%s reason=%s queue_ms=%.1f processing_ms=0", lane, reason, wait * 1000
        )
        # A client may retry only a sign-in that never reached the password
        # verifier. Failures inside an admitted call retain their ordinary code.
        await self._error(send, 503, "sign_in_busy" if lane == "sign-in" else "capacity")

    @staticmethod
    def _headers(media):
        return [(b"content-type", media), (b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff")]

    @staticmethod
    async def _send(send, message):
        await asyncio.wait_for(send(message), timeout=SEND_SECONDS)

    async def _error(self, send, status, code):
        try:
            await self._send(
                send, {"type": "http.response.start", "status": status, "headers": self._headers(b"application/json")}
            )
            await self._send(send, {"type": "http.response.body", "body": json.dumps({"error": code}).encode()})
        except (TimeoutError, OSError):
            pass
