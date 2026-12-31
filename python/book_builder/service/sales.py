"""Feature-guarded Companion orders. This service has no native, invoice or accounting writer."""

from datetime import date
from hashlib import sha256
from uuid import UUID

from book_builder.bridge_assertions import Rejected
from pcmrp.production_planning import planning_as_of_date

from .api_contract import ContextChanged, parse_body
from .sales_customers import CustomerSource, customers, replay_customer, save_customer
from .sales_directory_values import DIRECTORY_ROUTES, SaveSalesCustomer
from .sales_register import order_register
from .sales_repository import apply_change, order_detail, order_list, replay, report
from .sales_source import SalesLookup
from .sales_values import SALES_ROUTES, SalesChange, SalesConflict, SalesPartPage, SalesSourcePage
from .source_publication import SourcePublications
from .store import ServiceStore
from .systems import require_system

_MODELS = {path: model for path, _, model, _ in (*SALES_ROUTES, *DIRECTORY_ROUTES)}


class ServiceSales:
    def __init__(self, database, *, generations, source_instance):
        self.store = ServiceStore(database, source_instance=source_instance)
        sources = SourcePublications(database, generations=generations, source_instance=source_instance)
        self.lookup = SalesLookup(sources)
        self.customers = SalesLookup(sources, CustomerSource)

    def execute(self, actor, context, request):
        body = parse_body(request.body, _MODELS[request.path])
        envelope = {"contract": "companion-v1", "context": context}
        try:
            if isinstance(body, SalesChange):
                if body.expected_context != context:
                    raise ContextChanged
                result = self._change(actor, envelope, body, UUID(request.command_id))
            elif isinstance(body, SaveSalesCustomer):
                if body.expected_context != context:
                    raise ContextChanged
                result = self._directory(actor, envelope, body, UUID(request.command_id))
            elif request.path in ("/sales/customers", "/sales/orders"):
                result = self._directory(actor, envelope, body, orders=request.path == "/sales/orders")
            elif request.path in ("/sales/source", "/sales/parts"):
                result = self._source(actor, envelope, request.path, body)
            else:
                with self.store.transaction() as connection:
                    state = self.store.state(connection)
                    require_system(connection, actor, "sales")
                    if request.path == "/sales/list":
                        result = order_list(connection, envelope, body)
                    elif request.path == "/sales/detail":
                        result = order_detail(connection, envelope, body, state["active_generation"])
                    else:
                        result = report(
                            connection,
                            envelope,
                            body,
                            date.fromisoformat(planning_as_of_date()),
                            state["active_generation"],
                        )
        except SalesConflict as error:
            return 409, {"error": error.code}
        return 200, result.model_dump(mode="json")

    def _directory(self, actor, envelope, query, command=None, *, orders=False):
        write = command is not None
        if write and not command.int:
            raise Rejected("request_command")
        digest = sha256(query.model_dump_json().encode()).hexdigest() if write else None
        with self.store.transaction() as db:
            generation = self.store.state(db)["active_generation"]
            require_system(db, actor, "sales")
            if write:
                prior = replay_customer(db, actor, command, digest, envelope)
                if prior:
                    return prior
                if generation != query.expected_generation:
                    raise SalesConflict("sales_source_changed")
        captured, source = (self.lookup if orders else self.customers).get(generation)
        with self.store.transaction(write=write) as db:
            current = self.store.state(db, lock=write)["active_generation"]
            require_system(db, actor, "sales")
            if write:
                prior = replay_customer(db, actor, command, digest, envelope)
                if prior:
                    return prior
            if current != generation:
                raise SalesConflict("sales_source_changed")
            if write:
                return save_customer(db, actor, envelope, source, query, command, digest)
            read = order_register if orders else customers
            return read(db, envelope, generation, captured, source, query)

    def _source(self, actor, envelope, path, query):
        with self.store.transaction() as connection:
            generation = self.store.state(connection)["active_generation"]
            require_system(connection, actor, "sales")
        captured, catalog = self.lookup.get(generation)
        if path == "/sales/source":
            model = SalesSourcePage
            total, items = catalog.search(query)
        else:
            model = SalesPartPage
            total, items = catalog.find_parts(query)
        with self.store.transaction() as connection:
            state = self.store.state(connection)
            require_system(connection, actor, "sales")
            if state["active_generation"] != generation:
                raise SalesConflict("sales_source_changed")
        return model(**envelope, generation_id=generation, captured_at=captured, total=total, items=items)

    def _change(self, actor, envelope, change, key):
        if not key.int:
            raise Rejected("request_command")
        supervise = change.action not in ("save", "duplicate")
        needs_source = change.action in ("confirm", "resume", "amend", "fulfill") or (
            change.template is not None and change.template.source == "pcmrp"
        )
        digest = sha256(change.model_dump_json().encode()).hexdigest()
        catalog = None
        if needs_source:
            # Verify access before loading a catalog. Recover an exact retry even after the source moved.
            with self.store.transaction() as connection:
                state = self.store.state(connection)
                require_system(connection, actor, "sales", supervise=supervise)
                prior = replay(connection, actor, key, digest, envelope)
                if prior:
                    return prior
                if change.expected_generation != state["active_generation"]:
                    raise SalesConflict("sales_source_changed")
            _, catalog = self.lookup.get(change.expected_generation)
        with self.store.transaction(write=True) as connection:
            state = self.store.state(connection, lock=True)
            require_system(connection, actor, "sales", supervise=supervise)
            prior = replay(connection, actor, key, digest, envelope)
            if prior:
                return prior
            if needs_source and state["active_generation"] != change.expected_generation:
                raise SalesConflict("sales_source_changed")
            return apply_change(
                connection, actor, envelope, change, key, digest, catalog, date.fromisoformat(planning_as_of_date())
            )
