"""Bounded synthetic ASGI endpoint, with no app/database/file-serving imports."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable

from admission import MAX_BODY_BYTES, Rejected, Request, Verifier

Receive = Callable[[], Awaitable[dict]]
Send = Callable[[dict], Awaitable[None]]
RESPONSE_LIMIT = 2048
REQUEST_SECONDS = 5
BODY_SECONDS = 2
SEND_SECONDS = 1


class ProofBackend:
    """One event loop, two streams and two short requests; excess work never queues."""

    def __init__(self, verifier: Verifier, authority: str, allowed_sid: str):
        self.verifier = verifier
        self._authority = authority.encode("ascii")
        self._allowed_sid = allowed_sid
        self._active = {"short": 0, "stream": 0}

    async def __call__(self, scope: dict, receive: Receive, send: Send):
        if scope["type"] == "lifespan":
            while True:
                message = await receive()
                if message["type"] == "lifespan.startup":
                    await send({"type": "lifespan.startup.complete"})
                elif message["type"] == "lifespan.shutdown":
                    await send({"type": "lifespan.shutdown.complete"})
                    return
        if scope["type"] != "http":
            return
        if scope.get("scheme") != "https" or scope.get("client", (None,))[0] not in ("127.0.0.1", "::1"):
            await self._error(send, 400, "private_transport_required")
            return
        headers = scope.get("headers", [])
        if [value for name, value in headers if name.lower() == b"host"] != [self._authority]:
            await self._error(send, 400, "private_authority_required")
            return
        lane = "stream" if scope.get("raw_path") == b"/events" else "short"
        if self._active[lane] >= 2:
            await self._error(send, 503, "proof_capacity")
            return
        # No await between admission and increment: this app uses one event loop.
        self._active[lane] += 1
        started = False
        try:
            async with asyncio.timeout(REQUEST_SECONDS):
                body = bytearray()
                async with asyncio.timeout(BODY_SECONDS):
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect":
                            return
                        if message["type"] != "http.request":
                            raise Rejected("request_message")
                        chunk = message.get("body", b"")
                        if not isinstance(chunk, bytes) or len(body) + len(chunk) > MAX_BODY_BYTES:
                            raise Rejected("request_body")
                        body.extend(chunk)
                        if not message.get("more_body", False):
                            break
                request, assertion = Request.from_wire(
                    scope["method"], scope.get("raw_path", b""), scope.get("query_string", b""), headers, bytes(body)
                )
                actor = self.verifier.admit(assertion, request)
                if actor.sid != self._allowed_sid:
                    await self._error(send, 403, "person_not_enrolled")
                    return
                media_type = b"text/event-stream" if request.path == "/events" else b"application/json"
                # Mark start before awaiting: after cancellation the wire outcome
                # can be unknown, so never attempt a second HTTP response start.
                started = True
                await self._send(
                    send,
                    {"type": "http.response.start", "status": 200, "headers": self._headers(media_type)},
                )
                if request.path == "/events":
                    await self._events(receive, send)
                else:
                    response = (
                        request.body
                        if request.path == "/echo"
                        else json.dumps(
                            {"synthetic": True, "authenticated": True, "sid": actor.sid}, separators=(",", ":")
                        ).encode()
                    )
                    if len(response) > RESPONSE_LIMIT:
                        raise Rejected("response_size")
                    await self._send(send, {"type": "http.response.body", "body": response})
        except (Rejected, TimeoutError) as exc:
            if not started:
                # Categorized only: no exception traceback, token, body or SID.
                code = "proof_timeout" if isinstance(exc, TimeoutError) else str(exc)
                await self._error(send, 401 if code.startswith("assertion_") else 400, code)
        except OSError:
            # ASGI disconnected-client sends may fail before receive observes it.
            return
        finally:
            self._active[lane] -= 1

    async def _events(self, receive: Receive, send: Send):
        async def disconnected():
            while (await receive())["type"] != "http.disconnect":
                await asyncio.sleep(0)

        disconnect = asyncio.create_task(disconnected())
        try:
            sent = 0
            for number in range(1, 4):
                if disconnect.done():
                    await disconnect
                    return
                frame = f'id: {number}\nevent: fixture\ndata: {{"synthetic":true}}\n\n'.encode()
                sent += len(frame)
                if sent > RESPONSE_LIMIT:
                    raise Rejected("response_size")
                await self._send(send, {"type": "http.response.body", "body": frame, "more_body": True})
                if number < 3:
                    await asyncio.wait({disconnect}, timeout=0.25)
            await self._send(send, {"type": "http.response.body", "body": b""})
        finally:
            disconnect.cancel()
            await asyncio.gather(disconnect, return_exceptions=True)

    @staticmethod
    def _headers(media_type: bytes):
        return [(b"content-type", media_type), (b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff")]

    @staticmethod
    async def _send(send: Send, message: dict):
        await asyncio.wait_for(send(message), timeout=SEND_SECONDS)

    async def _error(self, send: Send, status: int, code: str):
        try:
            await self._send(
                send, {"type": "http.response.start", "status": status, "headers": self._headers(b"application/json")}
            )
            await self._send(send, {"type": "http.response.body", "body": json.dumps({"error": code}).encode()})
        except (TimeoutError, OSError):
            return
