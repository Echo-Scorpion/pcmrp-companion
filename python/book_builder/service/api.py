"""Typed Inventory service surface and generated schema source.

The trusted gateway signs the exact request. Request bodies carry only values
and comparison preconditions, never authoritative identity, role or resource paths.
"""

import json
from dataclasses import asdict
from datetime import date
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, JsonValue, model_validator

from book_builder.api_schema import json_response, schema_components, schema_ref
from book_builder.bridge_assertions import Rejected
from pcmrp.source_dates import ShipStatus
from pcmrp.sourcing import SupplyMethod

from .account_profile import PROFILE_ROUTES, execute_profile
from .admission import CONTRACT, WRITE_ROUTES, ServiceAdmission, ServiceRequest
from .agent_access import execute_agent
from .agent_access_values import AGENT_ROUTES
from .api_contract import ContextChanged, Cursor, Digest, OriginalContentResponse, Revision, ServiceContext, parse_body
from .api_contract import DocumentNotFound as ReportNotFound
from .binder_api import BINDER_ROUTES, execute_binder
from .bom_analysis_values import ANALYSIS_ROUTES
from .bom_editor import ServiceBomEditor
from .bom_values import BOM_ROUTES
from .bom_workspace_values import WORKSPACE_ROUTES
from .book_api import BOOK_ROUTES, BookPrintClaimConflict, execute_book
from .book_readiness import BookUnitCheck
from .company_catalog import CATALOG_ROUTE, configure_catalog
from .controlled import execute_controlled
from .controlled_values import CONTROLLED_ROUTES, ControlledError
from .dispatch import execute_dispatch
from .dispatch_values import DISPATCH_ROUTES, DispatchErrorCode
from .employee_admin import ADMIN_ROUTES, execute_admin
from .employee_auth import AUTH_ROUTES, EmployeeAuth
from .employee_entry import ENTRY_ROUTES, manage_entry, public_help
from .events import ServiceEvents
from .identity_auth import IDENTITY_ROUTES, execute_identity
from .individual_api import INDIVIDUAL_ROUTES, IndividualConflictResponse, execute_individual
from .inventory import (
    AssemblySearchQuery,
    FilterValuesQuery,
    InventoryService,
    PartQuery,
    SalesOrderSearchQuery,
    WhereUsedQuery,
)
from .inventory import (
    InventoryQuery as InventoryViewQuery,
)
from .lean import LEAN_ROUTES, execute_lean
from .lean_values import LeanErrorCode
from .library import LibraryContentQuery, LibraryQuery, LibraryReadService, LibraryStatusQuery, ResourceIdentity
from .library_inventory import MAX_ITEMS
from .library_resources import CONTENT_CHUNK_BYTES, MAX_FILE_BYTES
from .lot_trace import read_lot_trace
from .lot_trace_values import LotTraceQuery, LotTraceResponse
from .observed_lead_values import LEAD_ROUTES
from .observed_leads import execute_observed_leads
from .operator_review import OPERATOR_ROUTES, execute_operator
from .part_types import CreatePartType, DeletePartType, TypeDefinition, TypePatch, UpdatePartType
from .picking import ServicePicking
from .picking_values import PICKING_ROUTES, PickErrorCode
from .plan_review import PlanReviewQuery
from .plan_review_service import PlanAction, PlanActionResponse, PlanReviewResult, PlanReviews
from .policy import ChangeTypeDefault, Classification, ClassifyParts, SetPartLead, TypeRegistry
from .policy_preview import PolicyImpact, PolicyPreviewQuery, PolicyPreviewResponse
from .policy_values import Identity, LeadDays, Model, PartNumber, PolicyValues
from .practice_lots import PracticeLotReader
from .promise_score import PromiseQuery, PromiseResponse, promise_report
from .purchase_read import BuyerReportPage, BuyerReportQuery, SupplierProjection
from .purchase_values import PURCHASE_ROUTES, PurchaseErrorCode
from .purchases import ServicePurchases
from .quote_values import QUOTE_ROUTES
from .quotes import ServiceQuotes
from .recount_values import RECOUNT_ROUTES
from .recounts import Recounts
from .report_allocation import ReportExplanation
from .report_artifacts import ReportContentQuery, ReportOriginalUnavailable
from .report_components import ReportComponentPage, ReportComponentQuery
from .report_jobs import ReportConflict
from .report_queries import ReportPreparationQuery, ReportScope
from .report_results import OriginalPDF, ReportSnapshot, ReportTableView, ResultIdentity, SourceFreshness
from .report_service import ReportService
from .report_work import OPERATION_ERRORS, CalculateReportTable, GenerateReport, Operation, PrepareReport
from .sales import ServiceSales
from .sales_directory_values import DIRECTORY_ROUTES
from .sales_values import SALES_ROUTES, SalesErrorCode
from .schedule_api import SCHEDULE_ROUTES, ScheduleProblem
from .skills_board_values import PostedMatrix, PostedMatrixQuery
from .sop_post_values import PublicGuide, ReadPost
from .source_check import SourceCheck, read_source_check
from .store import ServiceDatabase, StoreConflict
from .suggestions import SUGGESTION_ROUTES, ServiceSuggestions
from .supply_preview import SupplyPreview, SupplyPreviewQuery
from .systems import SYSTEM_ROUTES, execute_systems
from .users import USER_ROUTES, ServiceUsers, authorize_permission
from .work_order_components import WorkOrderComponentPage, WorkOrderComponentQuery
from .workspace_lookup import WORKSPACE_LOOKUP, lookup_workspace


class LibraryStatusResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    configured: bool
    resource_id: ResourceIdentity | None
    generation_id: Digest | None
    observed_at: Annotated[str, Field(max_length=64)] | None


class LibraryItem(Model):
    item_id: Annotated[str, Field(min_length=1, max_length=512)]
    filename: Annotated[str, Field(min_length=1, max_length=255)]
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_FILE_BYTES)]
    page_count: Annotated[int, Field(ge=1)]


class LibraryPageResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    resource_id: ResourceIdentity
    generation_id: Digest
    items: Annotated[tuple[LibraryItem, ...], Field(max_length=500)]
    total: Annotated[int, Field(ge=0, le=MAX_ITEMS)]
    next_offset: Annotated[int, Field(ge=1, le=MAX_ITEMS)] | None


class LibraryContentResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    resource_id: ResourceIdentity
    generation_id: Digest
    item_id: Annotated[str, Field(min_length=1, max_length=512)]
    sha256: Digest
    byte_length: Annotated[int, Field(ge=1, le=MAX_FILE_BYTES)]
    offset: Annotated[int, Field(ge=0, lt=MAX_FILE_BYTES, multiple_of=CONTENT_CHUNK_BYTES)]
    next_offset: (
        Annotated[int, Field(ge=CONTENT_CHUNK_BYTES, lt=MAX_FILE_BYTES, multiple_of=CONTENT_CHUNK_BYTES)] | None
    )
    data_base64: Annotated[str, Field(min_length=4, max_length=((CONTENT_CHUNK_BYTES + 2) // 3) * 4)]


class CommandBody(Model):
    expected_context: ServiceContext
    expected_revision: Revision


class ClassifyBody(CommandBody):
    parts: Annotated[tuple[Classification, ...], Field(min_length=1, max_length=500)]


class PartLeadBody(CommandBody):
    part_number: PartNumber
    days: Annotated[LeadDays, Field(ge=0, le=3650)] | None


class TypeDefaultBody(CommandBody):
    name: Identity
    days: Annotated[int, Field(ge=0, le=3650)]


class CreateTypeBody(CommandBody):
    value: TypeDefinition


class UpdateTypeBody(CommandBody):
    name: Identity
    changes: TypePatch


class DeleteTypeBody(CommandBody):
    name: Identity


class Freshness(Model):
    last_load: str | None
    is_stale: bool
    offline: bool


def _preparation_id(value):
    if not UUID(hex=value).int:
        raise ValueError("Nonzero preparation identity required")
    return value


PreparationIdentity = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$"), AfterValidator(_preparation_id)]


class PrepareReportBody(ReportPreparationQuery):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    table_id: Digest


class ReportStatusQuery(Model):
    preparation_id: PreparationIdentity


class ReportReview(Model):
    preparation_id: PreparationIdentity
    source: Freshness
    warning_ids: Annotated[tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:source$")], ...], Field(max_length=1)]
    missing_drawings: tuple[()]
    drawing_problems: tuple[()]

    @model_validator(mode="after")
    def warnings_match(self):
        expected = (self.preparation_id + ":source",) if self.source.is_stale or self.source.offline else ()
        if self.warning_ids != expected:
            raise ValueError("Report warning identity differs")
        return self


class ReportPreparationResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    preparation_id: PreparationIdentity
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    state: Literal["queued", "running", "completed", "failed", "uncertain", "cancelled"]
    state_revision: Revision
    error: (
        Literal[
            "worker_lost",
            "deadline_exceeded",
            "preparation_failed",
            "invalid_result",
            "cleanup_unverified",
            "no_units",
            "stale_table",
            "invalid_rows",
        ]
        | None
    )
    reviewed: ReportReview | None

    @model_validator(mode="after")
    def outcome_matches(self):
        if (
            (self.state == "completed") != (self.reviewed is not None)
            or (self.reviewed is not None and self.reviewed.preparation_id != self.preparation_id)
            or ((self.state in {"failed", "uncertain"}) != (self.error is not None))
        ):
            raise ValueError("Report outcome differs from its state")
        return self


class ReportConflictResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    reason: Literal["changed_command", "stale_basis"]


class ReportTableBody(ReportScope):
    expected_context: ServiceContext
    generation_id: Digest
    policy_revision: Revision
    business_date: date


class GenerateReportBody(Model):
    expected_context: ServiceContext
    preparation_id: ResultIdentity
    accepted_warning_ids: Annotated[
        tuple[Annotated[str, Field(pattern=r"^[a-f0-9]{32}:source$")], ...], Field(max_length=1)
    ] = ()


class ReportJobStatusQuery(Model):
    job_id: ResultIdentity
    explain_part: PartNumber | None = None
    include_snapshot: bool = False


class ReportPDFView(Model):
    preparation_id: ResultIdentity
    source: SourceFreshness
    artifact: OriginalPDF


class ReportWorkResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    job_id: ResultIdentity
    operation: Operation
    generation_id: Digest
    policy_revision: Revision
    business_date: date
    state: Literal["queued", "running", "completed", "failed", "uncertain", "cancelled"]
    state_revision: Revision
    error: (
        Literal[
            "worker_lost",
            "deadline_exceeded",
            "invalid_result",
            "cleanup_unverified",
            "preparation_failed",
            "no_units",
            "stale_table",
            "invalid_rows",
            "table_failed",
            "table_limit",
            "generation_failed",
            "preparation_unavailable",
            "warnings_changed",
            "source_now_stale",
            "artifact_limit",
        ]
        | None
    )
    table: ReportTableView | None
    reviewed: ReportReview | None
    pdf: ReportPDFView | None
    explanation: ReportExplanation | None = None
    snapshot: ReportSnapshot | None = None

    @model_validator(mode="after")
    def matching_outcome(self):
        present = tuple(name for name in ("table", "reviewed", "pdf") if getattr(self, name) is not None)
        expected = (
            ({"table": "table", "prepare": "reviewed", "generate": "pdf"}[self.operation],)
            if self.state == "completed"
            else ()
        )
        if (
            present != expected
            or ((self.state in {"failed", "uncertain"}) != (self.error is not None))
            or (self.error is not None and self.error not in OPERATION_ERRORS[self.operation])
            or (self.reviewed is not None and self.reviewed.preparation_id != self.job_id)
        ):
            raise ValueError("Report operation outcome differs")
        return self


class ReportWorkConflictResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    reason: Literal["changed_command", "stale_basis", "preparation_unavailable"]


class ReportContentResponse(OriginalContentResponse):
    pass


class PlanningMetadata(Model):
    mode: Literal["canonical"]
    authoritative_path: Literal["canonical"]
    writes_permitted: Literal[False]
    snapshot_id: str
    as_of_date: str
    policy_version: str


class PurchaseSizing(Model):
    status: Literal[
        "sized", "unknown_pack", "review_supply", "review_units", "no_shortage", "make_in_house", "review_sourcing"
    ]
    stock_unit: str | None
    purchase_unit: str | None
    stock_per_purchase_unit: float | None
    order_multiple_stock: float | None
    standard_order_stock: float | None = Field(default=None, exclude_if=lambda value: value is None)
    above_maximum_stock: Annotated[float, Field(gt=0)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    rounded_stock_quantity: float | None
    purchase_quantity: float | None
    source: Literal["pcmrp_order_multiple", "pcmrp_purchase_package"] | None
    review_reasons: tuple[str, ...]


class StockTargets(Model):
    minimum: Annotated[float, Field(ge=0)]
    maximum: Annotated[float, Field(gt=0)] | None
    shortage_to_minimum: Annotated[float, Field(ge=0)]
    replenishment_quantity: Annotated[float, Field(ge=0)]


class ReplenishmentBasis(Model):
    # Keep the published ordering stable across Python's Literal/Union caches.
    part_assy: Literal["P", "A"] | None
    sourcing: SupplyMethod
    first_order_need: date | None
    has_undated_order: bool


class AffectedDemand(Model):
    demand_id: str
    planning_demand_id: str
    kind: Literal["minimum_stock", "inventory_deficit"] | None
    need_by_date: date | None
    inventory_deficit: float | None = Field(default=None, gt=0, exclude_if=lambda value: value is None)
    required_quantity: float | None = Field(default=None, gt=0, exclude_if=lambda value: value is None)


class DeliveryRisk(Model):
    mrp_date_locked: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)
    allocated_purchase_supply: Annotated[float, Field(ge=0)]
    after_need: Annotated[float, Field(ge=0)]
    overdue: Annotated[float, Field(ge=0)]
    unknown_date: Annotated[float, Field(ge=0)]
    held: Annotated[float, Field(ge=0)]
    first_demand: AffectedDemand | None


class InventoryRow(Model):
    replenishment_basis: ReplenishmentBasis | None = Field(default=None, exclude_if=lambda value: value is None)
    delivery_risk: DeliveryRisk | None = Field(default=None, exclude_if=lambda value: value is None)
    order_demand: float | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="Direct and component demand from open orders.",
    )
    shelf_demand: float | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="Gross demand from stocking targets, including components needed to replenish parent parts.",
    )
    purchase_sizing: PurchaseSizing | None = Field(default=None, exclude_if=lambda value: value is None)
    planning_eligible_on_hand: float | None = Field(default=None, exclude_if=lambda value: value is None)
    stock_targets: StockTargets | None = Field(default=None, exclude_if=lambda value: value is None)
    partno: str
    descript: str | None
    parttype: str
    onhand: float | None
    onorder: float | None
    avail: float
    area2qty: float | None
    locate: str | None
    ltime: float | None
    lead_days: float
    lead_source: Literal["override", "pcmrp", "type_default", "global_default"]
    system_demand: float
    allocated_supply: float
    open_purchase_supply: float
    to_make: float


class Aggregates(Model):
    onhand: float
    onorder: float
    avail: float
    area2qty: float
    system_demand: float
    allocated_supply: float
    open_purchase_supply: float
    to_make: float


class InventoryPage(Model):
    items: tuple[InventoryRow, ...]
    total: Annotated[int, Field(ge=0)]
    aggregates: Aggregates
    planning: PlanningMetadata


class Evidence(Model):
    # Canonical evidence evolves independently of the outer contract, matching
    # the existing desktop's extensible evidence records. Quantities and envelope
    # identities remain explicit; these records are display-only JSON values.
    demands: tuple[dict[str, JsonValue], ...]
    supply: tuple[dict[str, JsonValue], ...]
    allocations: tuple[dict[str, JsonValue], ...]
    shortages: tuple[dict[str, JsonValue], ...]
    inventory_deficits: tuple[dict[str, JsonValue], ...]


class PlanningDetail(PlanningMetadata):
    stock_targets: StockTargets | None = Field(default=None, exclude_if=lambda value: value is None)
    system_demand: float
    effective_available: float
    net_needed: float
    on_hand: float
    on_order: float
    open_purchase_supply: float
    allocated_supply: float
    allocated_purchase_supply: float
    inventory_deficit: float
    evidence: Evidence
    freshness: Freshness


class SelectionResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    role: Literal["Administrator", "Operator"]
    generation_id: Digest
    policy_revision: Revision
    cursor: Cursor
    freshness: Freshness


class BuyerReportResponse(SelectionResponse):
    result: BuyerReportPage


class SupplyPreviewResponse(SelectionResponse):
    result: SupplyPreview


class PlanReviewResponse(SelectionResponse):
    result: PlanReviewResult


class InventoryQuery(InventoryViewQuery):
    include_source_check: bool = False
    include_session_info: bool = False


class InventoryResponse(SelectionResponse):
    supplier_terms: SupplierProjection | None = Field(default=None, exclude_if=lambda value: value is None)
    result: InventoryPage
    source_check: SourceCheck | None = Field(default=None, exclude_if=lambda value: value is None)
    type_registry: TypeRegistry | None = Field(default=None, exclude_if=lambda value: value is None)


class AssemblyRow(Model):
    stock_targets: StockTargets | None = Field(default=None, exclude_if=lambda value: value is None)
    partno: PartNumber
    descript: str | None
    part_assy: Literal["A"]
    parttype: str
    onhand: float | None
    area2qty: float | None


class SalesOrderLine(Model):
    sales_order: str
    customer: str
    part_number: str
    description: str
    due_date: date | None = Field(default=None, exclude_if=lambda value: value is None)
    ship_status: ShipStatus | None = Field(default=None, exclude_if=lambda value: value is None)


class SalesOrderPage(Model):
    items: Annotated[tuple[SalesOrderLine, ...], Field(max_length=500)]
    total: Annotated[int, Field(ge=0)]


class ReportComponentsResponse(SelectionResponse):
    result: ReportComponentPage


class WorkOrderComponentsResponse(SelectionResponse):
    result: WorkOrderComponentPage


class SalesOrderResponse(SelectionResponse):
    result: SalesOrderPage


class AssemblyPage(Model):
    items: Annotated[tuple[AssemblyRow, ...], Field(max_length=500)]
    unit_checks: Annotated[tuple[BookUnitCheck, ...], Field(max_length=500)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    total: Annotated[int, Field(ge=0)]
    business_date: date


class AssemblyResponse(SelectionResponse):
    result: AssemblyPage


class DetailResponse(SelectionResponse):
    result: PlanningDetail


class FilterPage(Model):
    items: tuple[str | float, ...]
    total: Annotated[int, Field(ge=0)]


class FilterResponse(SelectionResponse):
    result: FilterPage


class Usage(Model):
    part_number: str
    description: str


class UsagePage(Model):
    items: tuple[Usage, ...]
    total: Annotated[int, Field(ge=0)]


class UsageResponse(SelectionResponse):
    result: UsagePage


class PolicyResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    role: Literal["Administrator", "Operator"]
    generation_id: Digest | None
    policy_revision: Revision
    cursor: Cursor
    values: PolicyValues
    workflow_settings: bool = False
    bom_destinations: Annotated[tuple[Identity, ...], Field(max_length=20000)] | None = None
    quote_destinations: Annotated[tuple[Identity, ...], Field(max_length=20000)] | None = None


class ChangeResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    status: Literal["applied", "stale_revision", "changed_command", "invalid_change"]
    policy_revision: Revision
    cursor: Cursor
    reason: (
        Literal[
            "duplicate_part",
            "unknown_part_type",
            "policy_limit",
            "duplicate_part_type",
            "builtin_part_type",
            "part_type_in_use",
            "source_part_type_in_use",
            "source_changed",
        ]
        | None
    )


class EventView(Model):
    cursor: Cursor
    kind: Literal["source_published", "policy_changed"]
    generation_id: Digest | None
    policy_revision: Revision | None


class EventNotice(EventView):
    contract: Literal["companion-v1"]
    context: ServiceContext


class EventsResponse(Model):
    contract: Literal["companion-v1"]
    context: ServiceContext
    cursor: Cursor
    next_cursor: Cursor
    generation_id: Digest | None
    policy_revision: Revision | None
    events: tuple[EventView, ...]
    resync: bool


class ErrorResponse(Model):
    error: Literal[
        "credentials_unavailable",
        "mfa_required",
        "identity_unavailable",
        "sign_in_busy",
        "access_unavailable",
        "password_policy",
        "try_later",
        "unauthorized",
        "forbidden",
        "invalid",
        "incompatible_contract",
        "unavailable",
        "capacity",
        "not_found",
        "context_changed",
        "review_conflict",
        "stale_inventory",
        "count_already_open",
        "count_unavailable",
        "stale_suggestion",
        "stale_menu",
        "stale_language",
        "invalid_suggestion_link",
        "outcome_unavailable",
        PurchaseErrorCode,
        DispatchErrorCode,
        SalesErrorCode,
        ControlledError,
        LeanErrorCode,
        PickErrorCode,
        "stale_systems",
        "stale_catalog",
        "unlisted_tag",
        "stale_lead",
        "no_lead_sample",
        "agent_changed",
        "agent_replay",
        "stale_bom",
        "invalid_bom_transition",
        "bom_readback_pending",
        "bom_in_use",
        "bom_analysis_limit",
        "bom_native_export_unsupported",
        "bom_invalid_item_numbers",
        "bom_native_group_ambiguous",
        "bom_number_exists",
        "bom_number_offer_unavailable",
        "invalid_design_identity",
        "bom_release_unavailable",
        "bom_capture_pending",
        "part_review_changed",
        "part_review_required",
        "ecn_correction_open",
        "ecn_decline_review",
        "ecn_correction_changed",
        "invalid_ecn_correction",
        "bom_warnings_unconfirmed",
        "bom_disposition_required",
        "bom_repeat_unconfirmed",
        "bom_unit_confirmation",
        "invalid_bom_component",
        "recursive_bom",
    ]


class InventoryOperations:
    def __init__(
        self,
        public_key,
        database: ServiceDatabase,
        *,
        generations: Path,
        source_instance: UUID,
        views=None,
        library_publications=None,
        reports: ReportService | None = None,
        source_check_file: Path | None = None,
        recovery_directory: Path | None = None,
        bom_writer=None,
        practice_lots: PracticeLotReader | None = None,
    ):
        # Construct every owner from the same enrollment; callers cannot compose
        # authentication against one instance with reads/writes to another.
        self.admission = ServiceAdmission(public_key, database, source_instance=source_instance)
        if reports is not None and (
            not isinstance(reports, ReportService)
            or reports.instance_id != database.instance_id
            or reports.source_instance != source_instance
        ):
            raise ValueError("Report owner differs from service enrollment")
        if practice_lots is not None and (
            not isinstance(practice_lots, PracticeLotReader)
            or reports is None
            or practice_lots.instance_id != database.instance_id
            or practice_lots.source_instance != source_instance
            or practice_lots.source_check != source_check_file
            or practice_lots.backend.parent / "generations" != generations
        ):
            raise ValueError("Detached lot reader differs from practice enrollment")
        self.practice_lots = practice_lots
        self.reports = reports
        self.source_check_file = source_check_file
        self.recovery_directory = recovery_directory
        self.source_instance = source_instance
        self.inventory = InventoryService(
            database, generations=generations, source_instance=source_instance, views=views
        )
        self.users = ServiceUsers(database, source_instance=source_instance)
        self.plan_reviews = PlanReviews(self.inventory, self.users.store)
        self.employee_auth = EmployeeAuth(self.users.store)
        self.bom_editor = ServiceBomEditor(
            database,
            generations=generations,
            source_instance=source_instance,
            source_check_file=source_check_file,
            versions_from=self.inventory.policy,
            material_impact=self.inventory.material_impact,
        )
        from .ecn_plan_ledger import EcnPlanLedger

        self.inventory.plan_observer = EcnPlanLedger(self.bom_editor.store, self.bom_editor.sources)
        if bom_writer is not None:
            if bom_writer.service_id != str(database.instance_id) or bom_writer.source_id != str(source_instance):
                raise ValueError("BOM writer differs from service enrollment")
            self.bom_editor.release_writer = bom_writer
        self.quotes = ServiceQuotes(database, source_instance=source_instance, recommendations=self.inventory.query)
        self.purchases = ServicePurchases(
            database,
            source_instance=source_instance,
            source_check_file=source_check_file,
            writer=bom_writer,
            supplier_lookup=self.inventory.verify_purchase_supplier,
            catalog=self.inventory.purchase_catalog,
            projection=self.inventory.purchase_projection,
        )
        self.picking = ServicePicking(
            database, source_instance=source_instance, generations=generations, source_check_file=source_check_file
        )
        self.suggestions = ServiceSuggestions(database, source_instance=source_instance)
        self.recounts = Recounts(database, source_instance=source_instance, position=self.inventory.count_position)
        self.sales = ServiceSales(database, generations=generations, source_instance=source_instance)
        self.events = ServiceEvents(database, source_instance=source_instance)
        self.library = LibraryReadService(database, source_instance=source_instance, publications=library_publications)
        self.bom_editor.drawing_library = self.library

    def close(self):
        self.picking.close()
        self.bom_editor.close()
        self.inventory.close()

    def _context(self, actor):
        return ServiceContext(instance_id=str(self.admission.instance_id), actor_sid=actor.sid)

    def _buyer_report(self, actor, query):
        with self.users.store.transaction() as connection:
            authorize_permission(connection, actor, "purchasing")
        read = self.inventory.supply_preview if isinstance(query, SupplyPreviewQuery) else self.inventory.buyer_report
        page = read(actor, query)
        with self.users.store.transaction() as connection:
            authorize_permission(connection, actor, "purchasing")
        return page

    def _query_inventory(self, actor, query):
        if query.require_purchasing:
            # The desktop opens its local terms file only after this check.
            with self.users.store.transaction() as connection:
                authorize_permission(connection, actor, "purchasing")
        view_query = InventoryViewQuery.model_validate(
            query.model_dump(exclude={"include_source_check", "include_session_info"})
        )
        if query.include_session_info:
            value = self.inventory.query(actor, view_query, include_registry=True)
        else:
            value = self.inventory.query(actor, view_query)
        if query.require_purchasing:
            with self.users.store.transaction() as connection:
                authorize_permission(connection, actor, "purchasing")
        if query.include_source_check or query.include_session_info:
            check = read_source_check(
                self.source_check_file,
                self.admission.instance_id,
                self.source_instance,
                value["generation_id"],
                value["cursor"],
            )
            value["source_check"] = check.model_dump()
        return value

    def execute(self, token: str, request: ServiceRequest):
        actor = self.admission.admit(token, request)
        if request.path == "/posted/current":
            from .sop_post_reader import execute_post

            return execute_post(self.users.store, parse_body(request.body, ReadPost))
        if request.path == "/posted/matrix":
            from .skills_boards import display

            return display(self.users.store, parse_body(request.body, PostedMatrixQuery))
        if request.path.startswith("/auth/company-"):
            return execute_identity(self.users.store, actor, request)
        if request.path in {"/auth/request-code", "/auth/use-code"}:
            return public_help(self.employee_auth, actor, request)
        if request.path.startswith("/auth/"):
            return self.employee_auth.execute(actor, request)
        context = self._context(actor)
        if request.path == "/inventory/plan-action":
            return self.plan_reviews.write(actor, context, request)
        if request.path in {"/operations/binder-check", "/operations/binder-history"}:
            return execute_binder(self.reports, actor, context, request)
        if request.path.startswith("/operations/"):
            return execute_operator(self, actor, context, request)
        if request.path.startswith(("/documents/", "/forms/")):
            return execute_controlled(self.users.store, actor, context, request)
        if request.path.startswith("/lean/"):
            return execute_lean(self.users.store, actor, context, request)
        if request.path.startswith("/agent-tools/"):
            return execute_agent(self.users.store, self.inventory, actor, context, request)
        if request.path.startswith("/schedule/"):
            from .schedule import execute_schedule

            return execute_schedule(self.users.store, self.inventory, self.source_check_file, actor, context, request)
        if request.path in {"/users/create-managed", "/users/reset-password"}:
            return execute_admin(self.users.store, actor, context, request)
        if request.path.startswith("/dispatch/"):
            return execute_dispatch(self.bom_editor, self.reports, actor, context, request)
        if request.path.startswith("/engineering/bom/"):
            return self.bom_editor.execute(actor, context, request)
        if request.path == "/purchase-orders/promise-score":
            score = promise_report(self.users.store, actor, context, parse_body(request.body, PromiseQuery))
            return 200, score.model_dump(mode="json")
        if request.path.startswith("/purchase-orders/") and request.path != "/purchase-orders/report":
            return self.purchases.execute(actor, context, request)
        if request.path.startswith("/picking/"):
            return self.picking.execute(actor, context, request)
        if request.path.startswith("/lead-times/"):
            return execute_observed_leads(self.users.store, self.inventory, actor, context, request)
        if request.path.startswith("/quotes/"):
            return self.quotes.execute(actor, context, request)
        if request.path.startswith("/sales/"):
            return self.sales.execute(actor, context, request)
        if request.path.startswith("/suggestions/"):
            return self.suggestions.execute(actor, context, request)
        if request.path == "/workspace/lookup":
            return lookup_workspace(self.users.store, actor, context, request)
        if request.path == CATALOG_ROUTE[0]:
            return configure_catalog(self.users.store, actor, context, request)
        if request.path in {"/users/systems", "/users/configure-systems"}:
            return execute_systems(self.users.store, actor, context, request)
        if request.path in {"/inventory/count-reviews", "/inventory/recount"}:
            return self.recounts.execute(actor, context, request)
        if request.path == "/inventory/lot-trace":
            return read_lot_trace(self.users.store, actor, context, request, practice=self.practice_lots)
        if request.path == "/inventory/policy-preview":
            query = parse_body(request.body, PolicyPreviewQuery)
            if query.expected_context != context:
                raise ContextChanged
            impact = self.inventory.preview_policy(actor, query)
            if impact is None:
                return 409, {"error": "stale_inventory"}
            return 200, PolicyPreviewResponse(
                contract=CONTRACT,
                context=context,
                generation_id=query.generation_id,
                policy_revision=query.policy_revision,
                impact=PolicyImpact.model_validate_json(json.dumps(impact)),
            ).model_dump(mode="json")
        if request.path.startswith("/profile/"):
            return execute_profile(self.users.store, actor, context, request)
        if request.path in {"/users/requests", "/users/decide-request"}:
            return manage_entry(self.users.store, actor, context, request)
        if request.path.startswith("/users/"):
            return self.users.execute(actor, context, request)
        if request.path.startswith("/books/"):
            return execute_book(self.reports, actor, context, request)
        if request.path.startswith("/work-orders/"):
            return execute_individual(self.reports, actor, context, request)
        if request.path.startswith("/reports/"):
            if request.path in {"/reports/prepare", "/reports/status"}:
                return self._report(actor, context, request)
            return self._report_work(actor, context, request)
        reads = {
            "/purchase-orders/report": (BuyerReportQuery, self._buyer_report, BuyerReportResponse),
            "/inventory/supply-preview": (SupplyPreviewQuery, self._buyer_report, SupplyPreviewResponse),
            "/inventory/plan-review": (PlanReviewQuery, self.plan_reviews.read, PlanReviewResponse),
            "/inventory/assemblies": (AssemblySearchQuery, self.inventory.assemblies, AssemblyResponse),
            "/inventory/components": (ReportComponentQuery, self.inventory.report_components, ReportComponentsResponse),
            "/inventory/work-order-components": (
                WorkOrderComponentQuery,
                self.inventory.work_order_components,
                WorkOrderComponentsResponse,
            ),
            "/sales-orders/search": (SalesOrderSearchQuery, self.inventory.sales_orders, SalesOrderResponse),
            "/inventory/query": (InventoryQuery, self._query_inventory, InventoryResponse),
            "/inventory/detail": (PartQuery, self.inventory.detail, DetailResponse),
            "/inventory/filters": (FilterValuesQuery, self.inventory.filter_values, FilterResponse),
            "/inventory/where-used": (WhereUsedQuery, self.inventory.where_used, UsageResponse),
            "/library/status": (LibraryStatusQuery, self.library.status, LibraryStatusResponse),
            "/library/query": (LibraryQuery, self.library.query, LibraryPageResponse),
            "/library/content": (LibraryContentQuery, self.library.content, LibraryContentResponse),
        }
        if request.path in reads:
            model, operation, response = reads[request.path]
            value = operation(actor, parse_body(request.body, model))
            # Validate emitted data too; no arbitrary sidecar payload becomes a
            # typed service response merely by passing through this router.
            result = response.model_validate_json(
                json.dumps(value | {"contract": CONTRACT, "context": context.model_dump()})
            )
            return 200, result.model_dump(mode="json")
        if request.path == "/policy":
            value = self.inventory.policy.read(actor, include_workflows=True)
            return 200, PolicyResponse(
                contract=CONTRACT,
                context=context,
                generation_id=value.generation_id,
                policy_revision=str(value.revision),
                cursor=str(value.cursor),
                values=value.values.model_copy(update={"accepted_arrivals": ()}),
                role=value.role,
                workflow_settings=True,
                quote_destinations=value.quote_destinations,
                bom_destinations=value.bom_destinations,
            ).model_dump(mode="json")
        if request.path in ("/events", "/events/poll"):
            return 200, self.event_batch(actor, after=int(request.cursor) if request.cursor else None).model_dump(
                mode="json"
            )
        writes = {
            "/policy/classifications": (ClassifyBody, ClassifyParts, self.inventory.policy.classify),
            "/policy/part-lead": (PartLeadBody, SetPartLead, self.inventory.policy.set_lead),
            "/policy/type-default": (TypeDefaultBody, ChangeTypeDefault, self.inventory.policy.change_type_default),
            "/policy/part-types/create": (CreateTypeBody, CreatePartType, self.inventory.policy.create_type),
            "/policy/part-types/update": (UpdateTypeBody, UpdatePartType, self.inventory.policy.update_type),
            "/policy/part-types/delete": (DeleteTypeBody, DeletePartType, self.inventory.policy.delete_type),
        }
        model, command_type, operation = writes[request.path]
        value = parse_body(request.body, model)
        if value.expected_context != context:
            raise ContextChanged
        fields = value.model_dump(exclude={"expected_context", "expected_revision"}, exclude_unset=True)
        command = command_type(
            command_id=UUID(request.command_id), expected_revision=int(value.expected_revision), **fields
        )
        changed = operation(actor, command)
        result = ChangeResponse(
            contract=CONTRACT,
            context=context,
            status=changed.status,
            policy_revision=str(changed.revision),
            cursor=str(changed.cursor),
            reason=changed.reason,
        )
        return (200 if changed.status == "applied" else 409), result.model_dump(mode="json")

    def _report(self, actor, context, request):
        if self.reports is None:
            raise StoreConflict("Report runtime is not enrolled")
        if request.path == "/reports/prepare":
            value = parse_body(request.body, PrepareReportBody)
            if value.expected_context != context:
                raise ContextChanged
            command_id = UUID(request.command_id)
            if not command_id.int:
                raise Rejected("request_command")
            fields = value.model_dump(exclude={"expected_context", "policy_revision"})
            command = PrepareReport(command_id=command_id, policy_revision=int(value.policy_revision), **fields)
            try:
                job = self.reports.admit(actor, command)
            except ReportConflict as error:
                return 409, ReportConflictResponse(contract=CONTRACT, context=context, reason=error.code).model_dump(
                    mode="json"
                )
        else:
            query = parse_body(request.body, ReportStatusQuery)
            try:
                job = self.reports.read(actor, UUID(hex=query.preparation_id), document_kind="report")
            except KeyError as error:
                raise ReportNotFound from error
        if job.operation != "prepare":
            raise ReportNotFound
        reviewed = None
        if job.state == "completed":
            reviewed = ReportReview.model_validate_json(json.dumps(self.reports.reviewed(actor, job.job_id)))
        fields = {key: value for key, value in asdict(job).items() if key not in {"job_id", "operation"}} | {
            "preparation_id": job.job_id.hex,
            "policy_revision": str(job.policy_revision),
            "state_revision": str(job.state_revision),
        }
        return 200, ReportPreparationResponse(
            contract=CONTRACT, context=context, reviewed=reviewed, **fields
        ).model_dump(mode="json")

    def _report_work(self, actor, context, request):
        if self.reports is None:
            raise StoreConflict("Report runtime is not enrolled")
        explain_part = None
        include_snapshot = False
        try:
            if request.path == "/reports/pdf-content":
                value = self.reports.content(actor, parse_body(request.body, ReportContentQuery))
                response = ReportContentResponse.model_validate_json(
                    json.dumps(value | {"contract": CONTRACT, "context": context.model_dump()})
                )
                return 200, response.model_dump(mode="json")
            if request.path in {"/reports/table", "/reports/generate"}:
                model = ReportTableBody if request.path == "/reports/table" else GenerateReportBody
                value = parse_body(request.body, model)
                if value.expected_context != context:
                    raise ContextChanged
                command_id = UUID(request.command_id)
                if not command_id.int:
                    raise Rejected("request_command")
                if isinstance(value, ReportTableBody):
                    command = CalculateReportTable(
                        command_id=command_id,
                        policy_revision=int(value.policy_revision),
                        **value.model_dump(exclude={"expected_context", "policy_revision"}),
                    )
                else:
                    basis, digest = self.reports.preparation_basis(actor, UUID(hex=value.preparation_id))
                    command = GenerateReport(
                        command_id=command_id,
                        generation_id=basis.generation_id,
                        policy_revision=basis.policy_revision,
                        business_date=basis.business_date,
                        preparation_id=basis.job_id,
                        preparation_result_sha256=digest,
                        accepted_warning_ids=value.accepted_warning_ids,
                    )
                try:
                    job = self.reports.admit(actor, command)
                except ReportConflict as error:
                    return 409, ReportWorkConflictResponse(
                        contract=CONTRACT,
                        context=context,
                        reason=error.code,
                    ).model_dump(mode="json")
            else:
                query = parse_body(request.body, ReportJobStatusQuery)
                job = self.reports.read(actor, UUID(hex=query.job_id), document_kind="report")
                explain_part = query.explain_part
                include_snapshot = query.include_snapshot
            table, reviewed, pdf, explanation, snapshot = None, None, None, None, None
            if job.state == "completed":
                if include_snapshot:
                    result, snapshot = self.reports.report_with_snapshot(actor, job.job_id)
                else:
                    result = self.reports.result(actor, job.job_id)
                if job.operation == "table":
                    table = ReportTableView.model_validate_json(json.dumps(result["view"]))
                    if explain_part is not None:
                        if not any(row.part_number == explain_part for row in table.items):
                            raise ReportNotFound
                        detail = result.get("explanations", {}).get(explain_part)
                        if detail is not None:
                            explanation = ReportExplanation.model_validate_json(json.dumps(detail))
                elif job.operation == "prepare":
                    reviewed = ReportReview.model_validate_json(json.dumps(result["view"]))
                else:
                    pdf = ReportPDFView.model_validate_json(
                        json.dumps({key: result[key] for key in ("preparation_id", "source", "artifact")})
                    )
            if (explain_part is not None and table is None) or (include_snapshot and snapshot is None):
                raise ReportNotFound
            fields = asdict(job) | {
                "job_id": job.job_id.hex,
                "policy_revision": str(job.policy_revision),
                "state_revision": str(job.state_revision),
            }
            omitted = set()
            if explain_part is None:
                omitted.add("explanation")
            if not include_snapshot:
                omitted.add("snapshot")
            return 200, ReportWorkResponse(
                contract=CONTRACT,
                context=context,
                table=table,
                reviewed=reviewed,
                pdf=pdf,
                explanation=explanation,
                snapshot=snapshot,
                **fields,
            ).model_dump(mode="json", exclude=omitted)
        except (KeyError, ReportOriginalUnavailable) as error:
            raise ReportNotFound from error

    def event_batch(self, actor, *, after):
        batch = self.events.read(actor, after=after)
        return EventsResponse(
            contract=CONTRACT,
            context=self._context(actor),
            cursor=str(batch.cursor),
            next_cursor=str(batch.next_cursor),
            generation_id=batch.generation_id,
            policy_revision=str(batch.policy_revision) if batch.policy_revision else None,
            events=tuple(
                EventView(
                    cursor=str(row.cursor),
                    kind=row.kind,
                    generation_id=row.generation_id,
                    policy_revision=str(row.policy_revision) if row.policy_revision else None,
                )
                for row in batch.events
            ),
            resync=batch.resync,
        )


def openapi():
    """Published request and response schemas from the validating runtime models."""
    routes = (
        *DISPATCH_ROUTES,
        *SCHEDULE_ROUTES,
        *BOM_ROUTES,
        *WORKSPACE_ROUTES,
        *ANALYSIS_ROUTES,
        *QUOTE_ROUTES,
        *PURCHASE_ROUTES,
        *SALES_ROUTES,
        *DIRECTORY_ROUTES,
        *PICKING_ROUTES,
        *LEAD_ROUTES,
        ("/purchase-orders/report", "readBuyerReport", BuyerReportQuery, BuyerReportResponse),
        ("/purchase-orders/promise-score", "scorePurchasePromises", PromiseQuery, PromiseResponse),
        ("/inventory/supply-preview", "previewSupply", SupplyPreviewQuery, SupplyPreviewResponse),
        ("/inventory/plan-review", "readPlanReview", PlanReviewQuery, PlanReviewResponse),
        ("/inventory/plan-action", "savePlanAction", PlanAction, PlanActionResponse),
        *USER_ROUTES,
        *PROFILE_ROUTES,
        *SYSTEM_ROUTES,
        CATALOG_ROUTE,
        WORKSPACE_LOOKUP,
        *CONTROLLED_ROUTES,
        *LEAN_ROUTES,
        ("/posted/current", "readPostedProcedure", ReadPost, PublicGuide),
        ("/posted/matrix", "readPostedMatrix", PostedMatrixQuery, PostedMatrix),
        *AGENT_ROUTES,
        *AUTH_ROUTES,
        *ENTRY_ROUTES,
        *IDENTITY_ROUTES,
        *ADMIN_ROUTES,
        *SUGGESTION_ROUTES,
        *RECOUNT_ROUTES,
        ("/inventory/lot-trace", "readLotTrace", LotTraceQuery, LotTraceResponse),
        ("/inventory/policy-preview", "previewInventoryPolicy", PolicyPreviewQuery, PolicyPreviewResponse),
        *OPERATOR_ROUTES,
        *BINDER_ROUTES,
        *INDIVIDUAL_ROUTES,
        *BOOK_ROUTES,
        ("/inventory/query", "queryInventory", InventoryQuery, InventoryResponse),
        ("/inventory/assemblies", "searchServiceAssemblies", AssemblySearchQuery, AssemblyResponse),
        ("/inventory/components", "readReportComponents", ReportComponentQuery, ReportComponentsResponse),
        (
            "/inventory/work-order-components",
            "readWorkOrderComponents",
            WorkOrderComponentQuery,
            WorkOrderComponentsResponse,
        ),
        ("/sales-orders/search", "searchOpenSalesOrders", SalesOrderSearchQuery, SalesOrderResponse),
        ("/inventory/detail", "readPartPlanning", PartQuery, DetailResponse),
        ("/inventory/filters", "listInventoryFilterValues", FilterValuesQuery, FilterResponse),
        ("/inventory/where-used", "readWhereUsed", WhereUsedQuery, UsageResponse),
        ("/library/status", "readLibraryStatus", LibraryStatusQuery, LibraryStatusResponse),
        ("/library/query", "queryLibrary", LibraryQuery, LibraryPageResponse),
        ("/library/content", "readLibraryContent", LibraryContentQuery, LibraryContentResponse),
        ("/reports/prepare", "prepareServiceReport", PrepareReportBody, ReportPreparationResponse),
        ("/reports/status", "readServiceReportPreparation", ReportStatusQuery, ReportPreparationResponse),
        ("/reports/table", "calculateServiceReportTable", ReportTableBody, ReportWorkResponse),
        ("/reports/generate", "generateServiceReport", GenerateReportBody, ReportWorkResponse),
        ("/reports/job-status", "readServiceReportJob", ReportJobStatusQuery, ReportWorkResponse),
        ("/reports/pdf-content", "readServiceReportPDF", ReportContentQuery, ReportContentResponse),
        ("/policy", "readServicePolicy", None, PolicyResponse),
        ("/policy/classifications", "classifyParts", ClassifyBody, ChangeResponse),
        ("/policy/part-lead", "setPartLead", PartLeadBody, ChangeResponse),
        ("/policy/type-default", "changeTypeDefault", TypeDefaultBody, ChangeResponse),
        ("/policy/part-types/create", "createPartType", CreateTypeBody, ChangeResponse),
        ("/policy/part-types/update", "updatePartType", UpdateTypeBody, ChangeResponse),
        ("/policy/part-types/delete", "deletePartType", DeleteTypeBody, ChangeResponse),
    )
    schemas = schema_components(
        tuple(dict.fromkeys(model for row in routes for model in row[2:] if model is not None))
        + (
            EventsResponse,
            EventNotice,
            ErrorResponse,
            ReportConflictResponse,
            ReportWorkConflictResponse,
            IndividualConflictResponse,
            BookPrintClaimConflict,
            ScheduleProblem,
        )
    )
    contract = {
        "name": "X-PCMRP-Contract",
        "in": "header",
        "required": True,
        "schema": {"type": "string", "const": CONTRACT},
    }
    command = {
        "name": "X-PCMRP-Command-Id",
        "in": "header",
        "required": True,
        "schema": {"type": "string", "format": "uuid"},
    }
    paths = {}
    for path, name, body, response in routes:
        write = path in WRITE_ROUTES
        operation = {
            "operationId": name,
            "parameters": [contract, *([command] if write else [])],
            "responses": {"200": json_response(response.__name__), "default": json_response("ErrorResponse")},
        }
        if path == "/profile/change":
            operation["responses"]["409"] = json_response("ProfileResult")
        elif path == "/users/decide-request":
            operation["responses"]["409"] = json_response("WorkDecisionResult")
        elif path == "/profile/require-mfa":
            operation["responses"]["409"] = json_response("MfaActivationResult")
        elif path.startswith("/schedule/"):
            operation["responses"]["409"] = json_response("ScheduleProblem")
        elif path == "/books/print-claim":
            operation["responses"]["409"] = json_response("BookPrintClaimConflict")
        elif path.startswith(("/dispatch/", "/lean/")) or path in (
            "/agent-tools/connections",
            "/agent-tools/connect",
            "/agent-tools/revoke",
            "/agent-tools/read",
            "/suggestions/submit",
            "/users/configure-systems",
            "/users/configure-catalog",
            "/inventory/plan-action",
            "/inventory/count-reviews",
            "/inventory/lot-trace",
            "/inventory/recount",
            "/inventory/policy-preview",
            "/suggestions/review",
            "/users/navigation",
            "/users/language",
            "/operations/binder-check",
            "/documents/upload",
            "/documents/approve",
            "/documents/withdraw",
            "/documents/pin",
            "/forms/approve",
            "/forms/withdraw",
            "/forms/issue",
            "/forms/respond",
            "/quotes/create",
            "/quotes/create-batch",
            "/quotes/reply",
            "/quotes/reply-batch",
            "/purchase-orders/save",
            "/purchase-orders/command",
            "/sales/change",
            "/sales/save-customer",
            "/sales/customers",
            "/sales/orders",
            "/picking/command",
            "/lead-times/review",
            "/engineering/bom/save",
            "/engineering/bom/command",
        ):
            operation["responses"]["409"] = json_response("ErrorResponse")
        elif write:
            operation["responses"]["409"] = {
                "description": "Command conflict or changed service context",
                "content": {
                    "application/json": {
                        "schema": {
                            "oneOf": [
                                schema_ref(
                                    "SaveUserResponse"
                                    if path == "/users/save"
                                    else "EmployeeCommandResult"
                                    if path in {"/users/create-managed", "/users/reset-password"}
                                    else "IndividualConflictResponse"
                                    if path
                                    in {
                                        "/work-orders/bom",
                                        "/work-orders/prepare",
                                        "/work-orders/generate",
                                        "/books/prepare",
                                        "/books/generate",
                                    }
                                    else "ReportConflictResponse"
                                    if path == "/reports/prepare"
                                    else "ReportWorkConflictResponse"
                                    if path in {"/reports/table", "/reports/generate"}
                                    else "ChangeResponse"
                                ),
                                schema_ref("ErrorResponse"),
                            ]
                        }
                    }
                },
            }
        if body:
            operation["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": schema_ref(body.__name__)}},
            }
        paths[path] = {"post" if body else "get": operation}
    event_parameters = [
        contract,
        {
            "name": "Last-Event-ID",
            "in": "header",
            "required": False,
            "schema": schemas["EventView"]["properties"]["cursor"],
        },
    ]
    paths["/events/poll"] = {
        "get": {
            "operationId": "pollInventoryEvents",
            "parameters": event_parameters,
            "responses": {"200": json_response("EventsResponse"), "default": json_response("ErrorResponse")},
        }
    }
    paths["/events"] = {
        "get": {
            "operationId": "subscribeInventory",
            "parameters": event_parameters,
            "responses": {
                "200": {
                    "description": "Finite SSE; reload canonical state after source or policy change",
                    "content": {
                        "text/event-stream": {
                            "schema": {"oneOf": [schema_ref("EventNotice"), schema_ref("EventsResponse")]}
                        }
                    },
                },
                "default": json_response("ErrorResponse"),
            },
            "x-event-schemas": {
                "source_published": schema_ref("EventNotice"),
                "policy_changed": schema_ref("EventNotice"),
                "resync": schema_ref("EventsResponse"),
            },
        }
    }
    return {
        "openapi": "3.1.0",
        "info": {"title": "PCMRP Inventory service", "version": CONTRACT},
        "paths": paths,
        "components": {"schemas": schemas},
    }
