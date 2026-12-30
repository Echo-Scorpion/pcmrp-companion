"""Join exact material changes to affected demand and eligible, dated RFQ replies."""

from datetime import date

from .bom_analysis import (
    MATERIAL_FIELDS,
    AnalysisLimit,
    BomGraph,
    IncompatibleUnit,
    StaleDraft,
    _material_lines,
    project,
    select_graph_versions,
)
from .bom_exposure import by_demand, describe_demand, purchase_rows, scenarios
from .bom_quote_estimate import estimate_side, reply_evidence
from .bom_workspace import reject


def _overlay(db, graph, query):
    root, day = query.parent_part_number, query.as_of
    source = graph.source(root)
    if not source or query.source_fingerprint != source[0]["source_fingerprint"]:
        reject()
    try:
        select_graph_versions(graph, db, query)
        _, after, warnings = project(graph, root, day, query.build_quantity, True, structure=False)
        _, _, previous = project(graph, root, day, query.build_quantity, False, structure=False)
    except IncompatibleUnit:
        reject(409, "bom_unit_confirmation")
    except StaleDraft:
        reject()
    except AnalysisLimit:
        reject(400, "bom_analysis_limit")
    visible = {n: rows for n, rows in graph.overlays.items() if n == root or n in after}
    return _material_lines(visible, day), sorted(warnings | previous)


def _affected(before, after, demands, number):
    old = by_demand(before)
    new = by_demand(after)
    changed = []
    for key in old.keys() | new.keys():
        difference = new.get(key, 0) - old.get(key, 0)
        if difference:
            changed.append(describe_demand(demands, key, difference, number))
    changed.sort(key=lambda row: (row["need_by"] or "9999-12-31", row["reference"]))
    # Do not pass off the first *known* date as the first affected build if any are missing.
    sales = [row for row in changed if row["kind"] == "sale"]
    need = None
    if sales and all(r["need_by"] for r in sales):
        need = date.fromisoformat(sales[0]["need_by"])
    return changed, need


def _check_comparison(graph, expected, baseline, before, proposed, after):
    changed = {
        n
        for n in before
        if baseline.sourcing[n] != proposed.sourcing[n]
        or any(before[n][field] != after[n][field] for field in MATERIAL_FIELDS)
    }
    if changed != set(expected):
        reject()
    graph.stock_units(changed)
    for n, change in expected.items():
        if graph.units[n] != change.unit:
            reject()
        for submitted, computed, source in (
            (change.before, before[n], baseline.sourcing[n]),
            (change.after, after[n], proposed.sourcing[n]),
        ):
            if submitted.method != source or any(getattr(submitted, k) != computed[k] for k in MATERIAL_FIELDS):
                reject()


def material_estimate(db, reader, actor, q):
    graph = BomGraph(reader, {}, {})
    day = q.analysis.as_of
    lines, warnings = _overlay(db, graph, q.analysis)
    expected = {r.part_number: r for r in q.expected}
    baseline, before, proposed, after = scenarios(reader, day, lines, expected)
    _check_comparison(graph, expected, baseline, before, proposed, after)
    numbers = sorted(n for n in expected if (baseline.sourcing[n], proposed.sourcing[n]) != ("make", "make"))
    replies = reply_evidence(db, actor, numbers)
    terms = reader.order_terms(numbers) if replies is not None else {}
    demands = {d.demand_id: d for d in proposed.demands}
    rows = []
    count = 0
    for number in numbers:
        affected, need = _affected(before[number], after[number], demands, number)
        purchases = list(purchase_rows(after[number]))
        count += len(affected) + len(purchases)
        if count > 20000:
            reject(400, "bom_analysis_limit")
        offers = None if replies is None else replies.get(number, [])
        row = dict(
            part_number=number,
            unit=graph.units[number],
            first_need=need.isoformat() if need else None,
            demand=affected,
            purchases=purchases,
        )
        for label, position, sourcing in (
            ("before", before[number], baseline.sourcing[number]),
            ("after", after[number], proposed.sourcing[number]),
        ):
            row[label] = estimate_side(position, sourcing, terms.get(number), offers, need, day)
        rows.append(row)
    return dict(
        action=q.action, prices_visible=replies is not None, as_of=day.isoformat(), warnings=warnings, rows=rows
    )
