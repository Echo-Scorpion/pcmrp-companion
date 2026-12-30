"""Windows logon-local handoff. The desktop is always the client and never sends a credential."""

import os
import secrets
import struct
import time
from typing import Annotated

import anyio
import pywintypes
import win32api
import win32con
import win32file
import win32pipe
import win32security
import winerror
from pydantic import Field

from book_builder.agent_protocol import (
    MAX_ANSWER_BYTES,
    MAX_CALL_BYTES,
    MAX_SECONDS,
    AgentCall,
    AgentReply,
    AgentValue,
    ToolName,
)
from book_builder.contract_json import read_object

_FIRST_INSTANCE = 0x00080000
_REPLY_LIMIT = MAX_ANSWER_BYTES + 512
_PAIR_SECONDS = 120


class _Welcome(AgentValue):
    scopes: Annotated[tuple[ToolName, ...], Field(min_length=1, max_length=4)]


def _logon_only():
    token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), win32con.TOKEN_QUERY)
    try:
        groups = win32security.GetTokenInformation(token, win32security.TokenGroups)
    finally:
        token.Close()
    # SE_GROUP_LOGON_ID is signed in some pywin32 versions.
    (logon,) = [sid for sid, flags in groups if flags & 0xC0000000 == 0xC0000000]
    acl = win32security.ACL()
    acl.AddAccessAllowedAce(win32security.ACL_REVISION, win32con.GENERIC_READ | win32con.GENERIC_WRITE, logon)
    attributes = pywintypes.SECURITY_ATTRIBUTES()
    attributes.bInheritHandle = False
    attributes.SECURITY_DESCRIPTOR.SetSecurityDescriptorDacl(True, acl, False)
    return attributes


class LocalHandoff:
    """One first-instance pipe per public locator, one client, one in-flight call, no background listeners."""

    def __init__(self):
        self._pipe = None
        self._connected = False
        self._locator = ""
        self._expires = 0.0
        self._scopes = ()
        self._busy = False

    def close(self):
        if self._pipe is not None:
            self._pipe.Close()
        self._pipe = None
        self._scopes = ()
        self._connected = False
        self._locator = ""

    def _offer(self):
        self._locator = f"{os.getpid()}-{secrets.token_hex(6)}"
        self._pipe = win32pipe.CreateNamedPipe(
            rf"\\.\pipe\UTEM.Companion.Agent.1.{self._locator}",
            win32pipe.PIPE_ACCESS_DUPLEX | _FIRST_INSTANCE,
            win32pipe.PIPE_TYPE_BYTE | win32pipe.PIPE_NOWAIT | win32pipe.PIPE_REJECT_REMOTE_CLIENTS,
            1,
            MAX_CALL_BYTES + 4,
            _REPLY_LIMIT + 4,
            0,
            _logon_only(),
        )
        self._expires = time.monotonic() + _PAIR_SECONDS

    def _receive(self, limit):
        header, available, _ = win32pipe.PeekNamedPipe(self._pipe, 4)
        if len(header) < 4:
            return None
        (length,) = struct.unpack("<I", header)
        if not 0 < length <= limit:
            raise ValueError("Bad frame size")
        if available < length + 4:
            return None
        status, data = win32file.ReadFile(self._pipe, length + 4)
        if status or len(data) != length + 4:
            raise ValueError("Short frame")
        read_object(data[4:])
        return data[4:]

    def _refresh(self):
        if self._pipe is None:
            return
        if time.monotonic() >= self._expires:
            self.close()
            return
        try:
            if not self._connected:
                try:
                    status = win32pipe.ConnectNamedPipe(self._pipe, None)
                except pywintypes.error as error:
                    status = error.winerror
                if status == winerror.ERROR_PIPE_LISTENING:
                    return
                if status not in (0, None, winerror.ERROR_PIPE_CONNECTED):
                    raise ValueError("Local client unavailable")
                self._connected = True
            if self._scopes:
                # Check for a disconnected desktop even if no tool is running.
                win32pipe.PeekNamedPipe(self._pipe, 0)
            elif welcome := self._receive(256):
                self._scopes = _Welcome.model_validate_json(welcome).scopes
                self._expires = time.monotonic() + MAX_SECONDS
        except (pywintypes.error, ValueError, RecursionError):
            self.close()

    def info(self):
        if not self._busy:
            self._refresh()
            if self._pipe is None:
                self._offer()
        if self._scopes:
            return {"connected": True, "scopes": list(self._scopes)}
        return {
            "connected": False,
            "locator": self._locator,
            "instructions": (
                "In the signed-in Companion Connections page, enter this local process code within two minutes. "
                "Select the permitted reads and keep the page open. Never send a password or session key."
            ),
        }

    async def exchange(self, call: AgentCall):
        if self._busy:
            return AgentReply(request_id=call.request_id, answer=None, error="limited")
        self._refresh()
        if call.query.tool not in self._scopes:
            return AgentReply(request_id=call.request_id, answer=None, error="denied")
        payload = call.model_dump_json(exclude_none=True).encode()
        if len(payload) > MAX_CALL_BYTES:
            raise ValueError("Oversized call")
        self._busy = True
        complete = False
        try:
            frame = struct.pack("<I", len(payload)) + payload
            status, count = win32file.WriteFile(self._pipe, frame)
            if status or count != len(frame):
                raise ValueError("Short call")
            with anyio.fail_after(9):
                while True:
                    if time.monotonic() >= self._expires:
                        raise TimeoutError
                    if data := self._receive(_REPLY_LIMIT):
                        reply = AgentReply.model_validate_json(data)
                        if not reply.matches(call):
                            raise ValueError("Wrong request, tool, record or revision")
                        complete = reply.error not in ("denied", "unavailable")
                        return reply
                    await anyio.sleep(0.025)
        finally:
            # Cancellation, expiry and late replies cannot be carried across calls or employees.
            self._busy = False
            if not complete:
                self.close()
