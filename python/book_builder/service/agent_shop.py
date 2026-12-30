"""Explicit MCP projections over the live, authorized service records."""

from datetime import UTC, datetime
from time import monotonic

from book_builder.agent_protocol import (
    MAX_ANSWER_BYTES,
    MAX_ITEMS,
    AgentCard,
    AgentCoverage,
    AgentFindProcedures,
    AgentKanbanCard,
    AgentProcedure,
    AgentProcedurePage,
    AgentProcedures,
    AgentProcedureSteps,
    AgentShopAnswer,
    AgentShopSource,
    AgentSkillsCoverage,
    AgentStep,
)

from . import kanban_catalog, lean_instructions, lean_training, sop_access, sop_sites
from .lean_kanban import CardsQuery
from .lean_procedures import ProcedureQuery, ProceduresQuery
from .lean_skills import SkillsQuery
from .lean_values import LeanConflict
from .store import Forbidden, StoreConflict
from .systems import employee_systems, require_system

_MODULES = {
    "find_procedures": "procedures",
    "procedure_steps": "procedures",
    "skills_coverage": "skills",
    "kanban_card": "kanban",
}

# A system change ends the corresponding approval, even after access returns.
# The existing access_revision and agent-api revision checks remain independent.
LIVE_SCOPES = """NOT EXISTS (
  SELECT 1 FROM companion_service.system_changes s
  WHERE s.changed_at>=a.recorded_at AND (
    (s.system_id='procedures' AND a.scopes && ARRAY['find_procedures','procedure_steps']) OR
    (s.system_id='skills' AND 'skills_coverage'=ANY(a.scopes)) OR
    (s.system_id='kanban' AND 'kanban_card'=ANY(a.scopes))
  )
)"""


def require_scopes(db, actor, scopes):
    role = None
    for module in sorted({_MODULES[tool] for tool in scopes if tool in _MODULES}):
        role = require_system(db, actor, module, supervise=module == "skills")
        if module == "procedures":
            supervisor = "procedures" in employee_systems(db, actor, role).supervised
            if not sop_access.reader_print(db, supervisor):
                raise Forbidden("Procedures output unavailable")
    return role


def _reference(item):
    return AgentProcedure(
        procedure_id=item.procedure_id, revision=item.revision, title=item.title, station=item.station
    )


def _find(db, actor, context, query, role):
    selection = ProceduresQuery(expected_context=context, show="approved", search=query.query)
    sop_sites.authorize(db, actor, role, selection)
    page = lean_instructions.catalog(db, actor, selection, role)
    rows = page["items"]
    return AgentProcedures(
        items=tuple(_reference(row) for row in rows[:MAX_ITEMS]),
        truncated=len(rows) > MAX_ITEMS or page["next_offset"] is not None,
    )


def _step(step, number):
    return AgentStep(
        number=number,
        title=step.title,
        instruction=step.instruction,
        expected=step.expected,
        warning=step.warning,
        critical=step.critical,
        has_media=bool(step.photo or step.media),
        has_check=bool(step.check or step.require_photo),
        has_link=step.link is not None,
    )


def _steps(db, actor, context, query, role, source):
    key = query.procedure_id
    selection = ProcedureQuery(expected_context=context, procedure_id=key, revision=query.revision)
    sop_sites.authorize(db, actor, role, selection)
    sop_access.require_reader(db, actor, role, key, output=True)
    current = lean_instructions._latest(db, key, approved=True)
    if not current or current.revision != query.revision or lean_instructions._library_held(db, key):
        raise LeanConflict("lean_missing")
    content = lean_instructions._content(db, key, query.revision)
    if any(step.document_source for step in content.steps) or lean_instructions.changed_links(db, content):
        raise LeanConflict("lean_missing")
    return _page(current, content, query.start_step, source)


def _page(current, content, start_step, source):
    total = len(content.steps)
    if start_step > total:
        raise LeanConflict("lean_missing")
    first = start_step - 1
    steps = tuple(_step(step, n) for n, step in enumerate(content.steps[first : first + MAX_ITEMS], start_step))
    # A byte boundary never cuts off part of a step or a safety warning.
    while steps:
        last = steps[-1].number
        page = AgentProcedurePage(
            **_reference(current).model_dump(),
            language=content.language,
            steps=steps,
            total=total,
            next_step=last + 1 if last < total else None,
        )
        if len(AgentShopAnswer(source=source, records=page).model_dump_json().encode()) <= MAX_ANSWER_BYTES:
            return page
        steps = steps[:-1]
    raise StoreConflict("Procedure step exceeds the approved response size")


def _coverage(db, actor, context, query, role, deadline):
    targets = gaps = offset = 0
    while True:
        if monotonic() >= deadline:
            raise StoreConflict("Coverage deadline exceeded")
        page = lean_training.coverage(
            db,
            actor,
            SkillsQuery(expected_context=context, offset=offset),
            role,
            skill_id=query.skill_id,
        )
        targets += len(page["items"])
        gaps += sum(bool(item.gaps) for item in page["items"])
        if page["next_offset"] is None:
            break
        if targets >= 3000 or page["next_offset"] <= offset:
            raise StoreConflict("Coverage exceeds the bounded review")
        offset = page["next_offset"]
    if not targets:
        raise LeanConflict("lean_missing")
    return AgentCoverage(skill_id=query.skill_id, targets=targets, current=targets - gaps, gaps=gaps)


def _card(db, actor, context, query, role):
    selection = CardsQuery(expected_context=context, card_ids=(query.card_id,), show="active", summary_only=True)
    page = kanban_catalog.list_cards(db, actor, selection, role)
    if len(page["items"]) != 1:
        raise LeanConflict("lean_missing")
    view = page["items"][0]
    card = view.card
    if card.retired or card.card_id != query.card_id:
        raise LeanConflict("lean_missing")
    return AgentCard(
        card_id=card.card_id,
        version=view.version,
        part_number=card.part_number,
        area=card.area,
        bin=card.bin,
        stock_unit=card.stock_unit,
        trigger=card.trigger,
        refill=card.refill,
        needs_label=view.needs_label,
    )


def read(db, actor, context, query, deadline):
    role = require_scopes(db, actor, (query.tool,))
    source = AgentShopSource(observed_at=datetime.now(UTC))
    if isinstance(query, AgentFindProcedures):
        records = _find(db, actor, context, query, role)
    elif isinstance(query, AgentProcedureSteps):
        records = _steps(db, actor, context, query, role, source)
    elif isinstance(query, AgentSkillsCoverage):
        records = _coverage(db, actor, context, query, role, deadline)
    elif isinstance(query, AgentKanbanCard):
        records = _card(db, actor, context, query, role)
    else:
        raise Forbidden("Unknown shop record")
    answer = AgentShopAnswer(source=source, records=records)
    if len(answer.model_dump_json().encode()) > MAX_ANSWER_BYTES:
        raise StoreConflict("Agent response exceeds the limit")
    return answer
