"""Pilot request binding and durable assertion admission before any operation."""

import re
from uuid import UUID

from psycopg.pq import TransactionStatus

from book_builder.assertion_replay import REPLAY_CAPACITY, reserve_assertion  # noqa: F401
from book_builder.bridge_assertions import AssertionProfile, Rejected, RequestBinding, SignedAssertions

from .policy import Actor
from .schema import RuntimeDatabase

ISSUER = "urn:pcmrp:windows-pilot"
MAX_BODY_BYTES = 4096
CONTRACTS = ("pilot-v1", "pilot-v2")
AREA_PATH = "/inventory-areas"
AREA_HISTORY = AREA_PATH + "/history/"
_REPORT_ID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"


def report_route(method: str, path: str) -> bool:
    return bool(
        (method == "POST" and path == "/reports")
        or (method == "GET" and re.fullmatch(rf"/reports/{_REPORT_ID}(/artifact)?", path))
        or (method == "POST" and re.fullmatch(rf"/reports/{_REPORT_ID}/retry", path))
    )


class BoundRequest(RequestBinding):
    def validate(self):
        if not all(
            type(value) is str
            for value in (self.method, self.path, self.content_type, self.contract, self.cursor, self.command_id)
        ):
            raise Rejected("request_fields")
        if self.contract not in CONTRACTS:
            raise Rejected("request_contract")
        areas = self.contract == "pilot-v2" and (
            (self.path == AREA_PATH and self.method in ("GET", "POST"))
            or (self.method == "GET" and re.fullmatch(AREA_HISTORY + r"[1-9][0-9]{0,17}", self.path))
        )
        if (
            not areas
            and not report_route(self.method, self.path)
            and (self.method, self.path)
            not in {
                ("GET", "/policy"),
                ("POST", "/policy"),
                ("GET", "/events"),
            }
        ):
            raise Rejected("request_route")
        if type(self.body) is not bytes or len(self.body) > MAX_BODY_BYTES:
            raise Rejected("request_body")
        if self.method == "POST":
            if self.content_type != "application/json" or not self.body or self.cursor:
                raise Rejected("request_fields")
            try:
                if str(UUID(self.command_id)) != self.command_id:
                    raise ValueError
            except ValueError as error:
                raise Rejected("request_command") from error
        elif self.body or self.content_type or self.command_id:
            raise Rejected("request_fields")
        if self.cursor and (
            self.path != "/events"
            or not re.fullmatch(r"0|[1-9][0-9]{0,18}", self.cursor)
            or int(self.cursor) > 0x7FFFFFFFFFFFFFFF
        ):
            raise Rejected("request_cursor")


class PilotAdmission:
    @property
    def database(self) -> RuntimeDatabase:
        return self._database

    @property
    def instance_id(self) -> UUID:
        return self._database.instance_id

    def __init__(self, public_key, database: RuntimeDatabase):
        self._database = database
        self.audience = f"urn:pcmrp:policy:{database.instance_id.hex}"
        self._signatures = SignedAssertions(
            public_key, AssertionProfile(ISSUER, self.audience, "pcmrp-pilot+jwt", "pilot-rsa-1")
        )

    def admit(self, token: str, request: BoundRequest) -> Actor:
        request.validate()
        verified = self._signatures.verify(token, request.bindings())
        with self._database.connect() as connection:
            if connection.info.transaction_status != TransactionStatus.IDLE:
                raise ValueError("Assertion admission requires an idle database lease")
            with connection.transaction():
                connection.execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
                connection.execute("SET LOCAL synchronous_commit=on")
                rejection = reserve_assertion(connection, "pilot", ISSUER, verified)
        # A detected clock rollback must remain latched even on rejection.
        if rejection:
            raise Rejected(rejection)
        return Actor(verified.sid, UUID(hex=verified.assertion_id))
