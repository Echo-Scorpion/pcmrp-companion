"""Authenticated Companion routes for the three independent Production systems."""

from collections.abc import Callable
from hashlib import sha256
from typing import NamedTuple
from uuid import UUID

from psycopg.types.json import Jsonb

from . import (
    kanban_access,
    kanban_catalog,
    kanban_desk,
    kanban_phone,
    kanban_reorder,
    lean_cards,
    lean_instructions,
    lean_task_alerts,
    lean_task_store,
    lean_tasks,
    lean_training,
    skills_boards,
    skills_evidence,
    sop_access,
    sop_approval_pdfs,
    sop_approval_values,
    sop_brand,
    sop_capture,
    sop_copies,
    sop_feedback,
    sop_feedback_policy,
    sop_impact,
    sop_insights,
    sop_lifecycle,
    sop_media,
    sop_mobile,
    sop_order,
    sop_organize,
    sop_post_values,
    sop_posts,
    sop_protected_pdf,
    sop_review,
    sop_site_team,
    sop_sites,
    sop_sources,
    sop_staff_manual,
    sop_word,
)
from . import (
    sop_copy_values as paper,
)
from .api_contract import ContextChanged, parse_body
from .kanban_values import KanbanBulk, KanbanReview, KanbanSettingsChange
from .lean_kanban import CardsQuery, CardsResponse, ConfirmLabels, KanbanDesk, KanbanDeskQuery, RefillCommand, SaveCards
from .lean_procedures import (
    ProcedureLog,
    ProcedureLogQuery,
    ProcedureQuery,
    ProcedureRecord,
    ProcedureResponse,
    ProcedureReview,
    ProceduresQuery,
    ProceduresResponse,
    ResolveRecord,
    SaveProcedure,
    SopStart,
)
from .lean_skills import (
    RecordAssessment,
    SaveSkillTarget,
    SkillHistoryQuery,
    SkillHistoryResponse,
    SkillsQuery,
    SkillsResponse,
)
from .lean_task_values import (
    TaskAssignment,
    TaskBoard,
    TaskBoardQuery,
    TaskChange,
    TaskCommand,
    TaskDetail,
    TaskLookup,
    TaskOptions,
    TaskStart,
    TaskSubmission,
)
from .lean_values import LeanConflict, LeanQuery, LeanReceipt, stored
from .skills_routes import skills_access, skills_endpoints
from .sop_routing import SopReviewersQuery
from .systems import SystemId, require_system
from .users import authorize_permission


class _Endpoint(NamedTuple):
    name: str
    body: type
    response: type
    system: SystemId
    handle: Callable
    supervise: bool = False


_ENDPOINTS = {
    "/lean/cards": _Endpoint("listKanbanCards", CardsQuery, CardsResponse, "kanban", kanban_catalog.list_cards),
    "/lean/kanban-desk": _Endpoint("readKanbanDesk", KanbanDeskQuery, KanbanDesk, "kanban", kanban_desk.desk, True),
    "/lean/kanban-phone": _Endpoint(
        "kanbanPhone", kanban_phone.KanbanPhoneQuery, kanban_phone.KanbanPhoneView, "kanban", kanban_phone.read, True
    ),
    "/lean/kanban-phone-save": _Endpoint(
        "saveKanbanPhone", kanban_phone.KanbanPhoneSave, LeanReceipt, "kanban", kanban_phone.save, True
    ),
    "/lean/kanban-reorder": _Endpoint(
        "readKanbanReorder",
        kanban_reorder.KanbanReorderQuery,
        kanban_reorder.KanbanReorderView,
        "kanban",
        kanban_reorder.review,
        True,
    ),
    "/lean/kanban-reorder-send": _Endpoint(
        "sendKanbanReorder", kanban_reorder.KanbanReorderSend, LeanReceipt, "kanban", kanban_reorder.claim, True
    ),
    "/lean/kanban-settings": _Endpoint(
        "configureKanban", KanbanSettingsChange, LeanReceipt, "kanban", kanban_access.configure, True
    ),
    "/lean/kanban-review": _Endpoint("reviewKanbanCard", KanbanReview, LeanReceipt, "kanban", lean_cards.review, True),
    "/lean/kanban-bulk": _Endpoint("changeKanbanBatch", KanbanBulk, LeanReceipt, "kanban", lean_cards.bulk, True),
    "/lean/save-cards": _Endpoint("saveKanbanCards", SaveCards, LeanReceipt, "kanban", lean_cards.save, True),
    "/lean/confirm-labels": _Endpoint(
        "confirmKanbanLabels", ConfirmLabels, LeanReceipt, "kanban", lean_cards.confirm, True
    ),
    "/lean/refill": _Endpoint("changeKanbanRefill", RefillCommand, LeanReceipt, "kanban", lean_cards.refill),
    "/lean/procedures": _Endpoint(
        "listProcedures", ProceduresQuery, ProceduresResponse, "procedures", lean_instructions.catalog
    ),
    "/lean/procedure": _Endpoint(
        "readProcedure", ProcedureQuery, ProcedureResponse, "procedures", lean_instructions.detail
    ),
    "/lean/procedure-log": _Endpoint(
        "readProcedureLog", ProcedureLogQuery, ProcedureLog, "procedures", lean_instructions.log, True
    ),
    "/lean/save-procedure": _Endpoint(
        "saveProcedureDraft", SaveProcedure, LeanReceipt, "procedures", lean_instructions.save, True
    ),
    "/lean/review-procedure": _Endpoint(
        "reviewProcedure", ProcedureReview, LeanReceipt, "procedures", lean_instructions.review, True
    ),
    "/lean/record-procedure": _Endpoint(
        "recordProcedure", ProcedureRecord, LeanReceipt, "procedures", lean_instructions.record
    ),
    "/lean/resolve-record": _Endpoint(
        "resolveProcedureRecord", ResolveRecord, LeanReceipt, "procedures", lean_instructions.resolve, True
    ),
    "/lean/task-options": _Endpoint(
        "listTaskOptions", LeanQuery, TaskOptions, "procedures", lean_task_store.options, True
    ),
    "/lean/task-board": _Endpoint("listProcedureTasks", TaskBoardQuery, TaskBoard, "procedures", lean_task_store.board),
    "/lean/task-alerts": _Endpoint(
        "readTaskAlerts",
        lean_task_alerts.TaskAlertQuery,
        lean_task_alerts.TaskAlertReport,
        "procedures",
        lean_task_alerts.report,
    ),
    "/lean/task-set-alerts": _Endpoint(
        "setTaskAlerts", lean_task_alerts.TaskAlertChange, LeanReceipt, "procedures", lean_task_alerts.configure
    ),
    "/lean/task-detail": _Endpoint("readProcedureTask", TaskLookup, TaskDetail, "procedures", lean_task_store.detail),
    "/lean/task-assign": _Endpoint(
        "assignProcedureTask", TaskAssignment, LeanReceipt, "procedures", lean_tasks.assign, True
    ),
    "/lean/task-change": _Endpoint(
        "changeProcedureTask", TaskChange, LeanReceipt, "procedures", lean_tasks.change, True
    ),
    "/lean/task-start": _Endpoint("startProcedureTask", TaskStart, LeanReceipt, "procedures", lean_tasks.start),
    "/lean/task-submit": _Endpoint("submitProcedureTask", TaskSubmission, LeanReceipt, "procedures", lean_tasks.submit),
    **skills_endpoints(_Endpoint),
    **skills_boards.endpoints(_Endpoint),
    **sop_capture.endpoints(_Endpoint),
    **sop_mobile.endpoints(_Endpoint),
    "/lean/skills": _Endpoint("listSkillCoverage", SkillsQuery, SkillsResponse, "skills", lean_training.coverage, True),
    "/lean/skill-history": _Endpoint(
        "readSkillHistory", SkillHistoryQuery, SkillHistoryResponse, "skills", lean_training.history, True
    ),
    "/lean/save-target": _Endpoint(
        "saveSkillTarget", SaveSkillTarget, LeanReceipt, "skills", lean_training.save_target, True
    ),
    "/lean/assess": _Endpoint(
        "recordSkillAssessment", RecordAssessment, LeanReceipt, "skills", lean_training.assess, True
    ),
}

_ENDPOINTS.update(
    {
        "/lean/sop-staff-manual": _Endpoint(
            "sopStaffManual",
            sop_staff_manual.SopStaffManualQuery,
            sop_staff_manual.SopStaffManual,
            "procedures",
            sop_staff_manual.read,
        ),
        "/lean/sop-lifecycle": _Endpoint(
            "sopLifecycle",
            sop_lifecycle.SopLifecycleQuery,
            sop_lifecycle.SopLifecycle,
            "procedures",
            sop_lifecycle.browse,
            True,
        ),
        "/lean/sop-set-archived": _Endpoint(
            "sopSetArchived", sop_lifecycle.SopSetArchived, LeanReceipt, "procedures", sop_lifecycle.decide, True
        ),
        "/lean/sop-impact": _Endpoint(
            "sopImpact", sop_impact.SopImpactQuery, sop_impact.SopImpact, "procedures", sop_impact.impact, True
        ),
        "/lean/sop-organize": _Endpoint(
            "sopOrganize", sop_order.SopOrganize, LeanReceipt, "procedures", sop_organize.organize, True
        ),
        "/lean/sop-reviewers": _Endpoint(
            "sopReviewers", SopReviewersQuery, sop_review.SopReviewers, "procedures", sop_mobile.desktop_reviewers, True
        ),
        "/lean/sop-request": _Endpoint(
            "sopRequest", sop_review.SopRequest, LeanReceipt, "procedures", sop_review.request
        ),
        "/lean/sop-decide": _Endpoint(
            "sopDecide", sop_review.SopDecision, LeanReceipt, "procedures", sop_review.decide, True
        ),
        "/lean/sop-requests": _Endpoint(
            "sopRequests", sop_review.SopRequestsQuery, sop_review.SopRequests, "procedures", sop_review.requests
        ),
        "/lean/sop-assign": _Endpoint(
            "sopAssign", sop_review.SopAssign, LeanReceipt, "procedures", sop_review.assign, True
        ),
        "/lean/sop-upload": _Endpoint("sopUpload", sop_media.SopUpload, LeanReceipt, "procedures", sop_media.upload),
        "/lean/sop-media": _Endpoint(
            "sopMedia", sop_media.SopMediaQuery, sop_media.SopMediaResponse, "procedures", sop_media.read_media
        ),
        "/lean/sop-start": _Endpoint("sopStart", SopStart, LeanReceipt, "procedures", lean_instructions.start),
        "/lean/sop-word": _Endpoint("sopWord", sop_word.SopWordQuery, sop_word.SopWord, "procedures", sop_word.export),
        "/lean/sop-approval-pdfs": _Endpoint(
            "sopApprovalPdfs",
            sop_approval_values.SopApprovalPdfsQuery,
            sop_approval_values.SopApprovalPdfs,
            "procedures",
            sop_approval_pdfs.read,
            True,
        ),
        "/lean/sop-protected-pdf": _Endpoint(
            "sopProtectedPdf",
            sop_protected_pdf.SopProtectedQuery,
            sop_protected_pdf.SopProtectedPdf,
            "procedures",
            sop_protected_pdf.read,
            True,
        ),
        "/lean/sop-copy": _Endpoint(
            "sopCopy", paper.SopCopyQuery, paper.SopCopyFile, "procedures", sop_copies.read, True
        ),
        "/lean/sop-copies": _Endpoint(
            "sopCopies", paper.SopCopiesQuery, paper.SopCopies, "procedures", sop_copies.copies, True
        ),
        "/lean/sop-issue": _Endpoint("sopIssue", paper.SopIssue, LeanReceipt, "procedures", sop_copies.issue, True),
        "/lean/sop-placement": _Endpoint(
            "sopPlacement", paper.SopPlacement, LeanReceipt, "procedures", sop_copies.place, True
        ),
        "/lean/sop-insights": _Endpoint(
            "sopInsights",
            sop_insights.SopInsightsQuery,
            sop_insights.SopInsights,
            "procedures",
            sop_insights.insights,
            True,
        ),
        "/lean/sop-posts": _Endpoint(
            "sopPosts", sop_post_values.ManagePost, sop_post_values.PostStatus, "procedures", sop_posts.status, True
        ),
        "/lean/sop-post": _Endpoint(
            "sopPost", sop_post_values.ChangePost, LeanReceipt, "procedures", sop_posts.change, True
        ),
        "/lean/sop-brand": _Endpoint(
            "sopBrand", sop_brand.SopBrandQuery, sop_brand.SopBrandPolicy, "procedures", sop_brand.report, True
        ),
        "/lean/sop-set-brand": _Endpoint(
            "sopSetBrand", sop_brand.SopBrandChange, LeanReceipt, "procedures", sop_brand.configure, True
        ),
        "/lean/sop-feedback-policy": _Endpoint(
            "sopFeedbackPolicy",
            sop_feedback_policy.SopFeedbackQuery,
            sop_feedback_policy.SopFeedbackPolicy,
            "procedures",
            sop_feedback_policy.report,
            True,
        ),
        "/lean/sop-set-feedback": _Endpoint(
            "sopSetFeedback",
            sop_feedback_policy.SopFeedbackChange,
            LeanReceipt,
            "procedures",
            sop_feedback_policy.configure,
            True,
        ),
        "/lean/sop-site-team": _Endpoint(
            "sopSiteTeam",
            sop_site_team.SopSiteTeamQuery,
            sop_site_team.SopSiteTeam,
            "procedures",
            sop_site_team.report,
            True,
        ),
        "/lean/sop-set-site-team": _Endpoint(
            "sopSetSiteTeam",
            sop_site_team.SopSiteTeamChange,
            LeanReceipt,
            "procedures",
            sop_site_team.configure,
            True,
        ),
        "/lean/sop-access": _Endpoint(
            "sopAccess", sop_access.SopAccessQuery, sop_access.SopAccessReport, "procedures", sop_access.report, True
        ),
        "/lean/sop-my-feedback": _Endpoint(
            "sopMyFeedback",
            sop_feedback.SopMyFeedbackQuery,
            sop_feedback.SopMyFeedback,
            "procedures",
            sop_feedback.mine,
        ),
        "/lean/sop-set-access": _Endpoint(
            "sopSetAccess", sop_access.SopAccessChange, LeanReceipt, "procedures", sop_access.configure, True
        ),
    }
)

LEAN_ROUTES = tuple((path, spec.name, spec.body, spec.response) for path, spec in _ENDPOINTS.items())


def _require_active(connection, endpoint, body):
    # Archived approvals can be read as history. Issued copies keep the active-library rule.
    if isinstance(body, sop_protected_pdf.SopProtectedQuery) and body.file:
        return
    if endpoint.system != "procedures" or isinstance(
        body,
        (
            sop_lifecycle.SopLifecycleQuery,
            sop_lifecycle.SopSetArchived,
            sop_approval_values.SopApprovalPdfsQuery,
            ProcedureLogQuery,
            ResolveRecord,
        ),
    ):
        return
    key = body.content.procedure_id if isinstance(body, SaveProcedure) else getattr(body, "procedure_id", None)
    if key:
        sop_lifecycle.active(connection, key)


def _command(connection, actor, endpoint, command_id, body, role, prepared=()):
    if isinstance(body, TaskCommand):
        prepared = (lean_tasks.authorize_command(connection, actor, body, role),)
    # A lost reply can be recovered after later work, without replaying a closed pull or an assessment.
    # Pydantic masks SecretStr, so bind the verifier to a retry without storing the password.
    proof = prepared[0][1].hex() if isinstance(body, sop_post_values.ChangePost) and body.password else ""
    digest = sha256((endpoint.name + "\n" + body.model_dump_json() + proof).encode()).hexdigest()
    previous = connection.execute(
        "SELECT input_sha256,receipt FROM companion_service.lean_commands WHERE actor_sid=%s AND command_id=%s",
        (actor.sid, command_id),
    ).fetchone()
    if previous:
        if previous["input_sha256"] != digest:
            raise LeanConflict("changed_command")
        return stored(LeanReceipt, previous["receipt"])
    # A historical receipt describes the actor's own completed request. Only new work needs a live instruction.
    _require_active(connection, endpoint, body)
    result = endpoint.handle(connection, actor, body, *prepared)
    if isinstance(result, LeanReceipt):
        # Persist individual card submissions in the same transaction as the change.
        receipt = result
    else:
        outcome, revision, reference = result
        receipt = LeanReceipt(
            contract="companion-v1",
            context=body.expected_context,
            outcome=outcome,
            revision=str(revision),
            reference=reference,
        )
    connection.execute(
        "INSERT INTO companion_service.lean_commands(actor_sid,command_id,input_sha256,receipt) VALUES (%s,%s,%s,%s)",
        (actor.sid, command_id, digest, Jsonb(receipt.model_dump(mode="json"))),
    )
    return receipt


def execute_lean(store, actor, context, request):
    endpoint = _ENDPOINTS[request.path]
    body = parse_body(request.body, endpoint.body)
    if body.expected_context != context:
        raise ContextChanged
    write = endpoint.response is LeanReceipt
    approved_media = isinstance(body, sop_media.SopMediaQuery) and body.approved_only is True
    # Employees can follow an exact, current approval without gaining access to supervisor hold checks.
    require_approval = approved_media or (isinstance(body, ProcedureQuery) and body.require_current_approval is True)
    supervise = (
        endpoint.supervise
        or approved_media
        or (isinstance(body, RefillCommand) and body.action in ("reorder", "update_supply", "cancel"))
        or (isinstance(body, sop_media.SopUpload) and body.purpose == "instruction")
    )
    try:
        prepared = (sop_copies.prepare_issue(store, actor, body),) if isinstance(body, paper.SopIssue) else ()
        if isinstance(body, sop_protected_pdf.SopProtectedQuery):
            prepared = (sop_protected_pdf.prepare(store, actor, body),)
        if isinstance(body, ProcedureReview) and body.decision == "approve":
            prepared = (sop_approval_pdfs.prepare(store, actor, body, UUID(request.command_id)),)
        if isinstance(body, skills_evidence.SkillsUpload):
            prepared = (skills_evidence.prepare_upload(store, actor, body),)
        if isinstance(body, sop_post_values.ChangePost):
            prepared = (sop_posts.prepare(store, actor, body, UUID(request.command_id)),)
        if isinstance(body, kanban_reorder.KanbanReorderSend):
            prepared = (kanban_reorder.Attempt(UUID(request.command_id), kanban_reorder.bound(store)),)
        elif isinstance(body, kanban_reorder.KanbanReorderQuery):
            prepared = (kanban_reorder.bound(store),)
        with store.transaction(write=write) as connection:
            store.state(connection, lock=write)
            # Only the two typed, self-only training preferences may use Skills here.
            training_alerts = (
                isinstance(body, (lean_task_alerts.TaskAlertQuery, lean_task_alerts.TaskAlertChange))
                and body.training_only
            )
            system = "skills" if training_alerts else endpoint.system
            role = require_system(connection, actor, system, supervise=supervise)
            if system == "procedures":
                if paired_revision := sop_mobile.authorize(connection, actor, role, body):
                    prepared = (paired_revision,)
                sop_sites.authorize(connection, actor, role, body)
                sop_site_team.authorize(connection, actor, body)
                if not write:
                    _require_active(connection, endpoint, body)
                sop_brand.authorize(role, body)
                if isinstance(body, sop_order.SopOrganize):
                    prepared = (sop_organize.authorize(connection, actor, body),)
                sop_capture.authorize(connection, actor, role, body)
            if isinstance(body, (SaveProcedure, ProcedureReview)):
                sop_sources.authorize(connection, actor, role, body)
            if isinstance(body, (kanban_phone.KanbanPhoneQuery, kanban_phone.KanbanPhoneSave)):
                kanban_phone.authorize(connection, actor, body)
            if isinstance(body, kanban_reorder.KanbanReorderQuery):
                kanban_reorder.authorize(connection, actor)
            if write and endpoint.system == "kanban":
                kanban_access.authorize_command(connection, actor, role, body)
            if request.path.startswith("/lean/skills-"):
                skills_access(connection, actor, body)
                skills_boards.authorize(connection, actor, role, body)
            if isinstance(body, (SaveSkillTarget, RecordAssessment)):
                lean_training.authorize_site(connection, actor, body)
            if isinstance(body, RecordAssessment) and (
                body.assessment.certificate or body.assessment.signatures or body.witness_pair_id
            ):
                skills_evidence.authorize_upload(connection, actor, body)
            if isinstance(body, (sop_access.SopAccessChange, sop_post_values.ManagePost)):
                sop_access.require_manager(connection, actor)
            if isinstance(
                body, (ProcedureRecord, ProcedureQuery, SopStart, sop_word.SopWordQuery, sop_media.SopMediaQuery)
            ):
                sop_access.require_reader(
                    connection,
                    actor,
                    role,
                    body.procedure_id,
                    output=require_approval or isinstance(body, sop_word.SopWordQuery),
                )
            if require_approval:
                lean_instructions.require_approved_media(connection, body)
            if isinstance(body, (ProcedureRecord, ProcedureQuery, SopStart, sop_word.SopWordQuery)):
                lean_instructions.verify_operation(connection, actor, body)
            if isinstance(body, (ResolveRecord, sop_review.SopAssign)):
                sop_access.require_visible_record(connection, actor, role, body)
            if isinstance(body, sop_review.SopAssign):
                sop_review.require_assignee(connection, body)
            if isinstance(body, lean_task_alerts.TaskAlertChange):
                lean_task_alerts.authorize(connection, actor, body, role)
            if isinstance(body, TaskAssignment):
                lean_tasks.authorize_assignment(connection, actor, body, role)
            # Recheck purchasing access even when replaying a saved response after a lost connection.
            if isinstance(body, RefillCommand) and (body.reference or body.expected_date):
                authorize_permission(connection, actor, "purchasing")
            if write:
                result = _command(connection, actor, endpoint, UUID(request.command_id), body, role, prepared)
            else:
                values = endpoint.handle(connection, actor, body, role, *prepared)
                if isinstance(body, lean_task_alerts.TaskAlertQuery):
                    recipient = getattr(store, "task_recipient", None)
                    values["relay_bound"] = getattr(store, "task_alerts_bound", False) and (
                        recipient is None or recipient(connection, actor.sid)
                    )
                result = endpoint.response(contract="companion-v1", context=context, **values)
        if isinstance(body, kanban_reorder.KanbanReorderSend):
            kanban_reorder.deliver(store, actor, body, prepared[0])
    except LeanConflict as error:
        return 409, {"error": str(error)}
    return 200, result.model_dump(mode="json")
