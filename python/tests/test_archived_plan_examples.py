"""Check two retired design examples. Neither plan establishes deployed Companion behavior."""

import ast
import inspect
import json
import re
import sqlite3
from contextlib import closing
from graphlib import TopologicalSorter
from itertools import groupby, pairwise, product
from types import SimpleNamespace

from tests.retired_function import pinned_blob


def _effective_onhand(db, snap_reader, part_number, query):
    snapshot_onhand = float((snap_reader.get_part(part_number) or {}).get("ONHAND", 0) or 0)
    delta = db.conn.execute(query, (part_number,)).fetchone()[0]
    return snapshot_onhand + delta


def _onhand_query(plan):
    # Check the local adapter against the entire example body, substituting only
    # the SQL literal. Never compile or execute Python or commands from Markdown.
    section = plan.split("### 3.3 Effective On-Hand Utility", 1)[1]
    source = section.split("```python\n", 1)[1].split("```", 1)[0]
    (example,) = ast.parse(source).body
    assert example.name == "get_effective_onhand" and ast.get_docstring(example)
    (execute,) = [
        node for node in ast.walk(example) if isinstance(node, ast.Call) and ast.unparse(node.func) == "db.conn.execute"
    ]
    literal = execute.args[0]
    assert isinstance(literal, ast.Constant) and literal.value.startswith("SELECT ")
    execute.args[0] = ast.Name(id="query", ctx=ast.Load())
    (adapter,) = ast.parse(inspect.getsource(_effective_onhand)).body
    assert [ast.dump(s) for s in example.body[1:]] == [ast.dump(s) for s in adapter.body]
    return literal.value


def test_planning_example_applies_signed_changes_per_part_to_the_snapshot():
    plan = (
        pinned_blob(
            "d06884536e85d510027d4a499ea10653732012ca",
            "docs/plans/2026-02-25-production-planning-system-design.md",
        )
        .decode()
        .replace("\r\n", "\n")
    )
    query = _onhand_query(plan)
    # The complete_task response supplies actual example signs and quantities.
    completion, _ = json.JSONDecoder().raw_decode(plan.split('"inventory_transactions":', 1)[1].lstrip())
    changes = [(row["part_number"], row["qty_change"]) for row in completion]
    assert changes == [("TURRET-X", 10), ("PLATE-A", -20), ("TUBE-B", -10)]
    snapshot = {
        "TURRET-X": {"ONHAND": "4.5"},
        "PLATE-A": {"ONHAND": 12},
        "TUBE-B": {"ONHAND": None},
        "UNTOUCHED": {"ONHAND": 7},
        "EMPTY": {},
    }
    reader = SimpleNamespace(get_part=snapshot.get)
    for issued, returned in product((0, 3.5, 12), (0, 1.5, 12)):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.execute("CREATE TABLE inventory_transactions (part_number TEXT, qty_change REAL NOT NULL)")
            conn.executemany(
                "INSERT INTO inventory_transactions VALUES (?, ?)",
                [*changes, ("PLATE-A", -issued), ("PLATE-A", returned), ("NEW", 2)],
            )
            conn.execute("PRAGMA query_only = ON")
            expected = {
                "TURRET-X": 14.5,
                "PLATE-A": -8 - issued + returned,
                "TUBE-B": -10,
                "UNTOUCHED": 7,
                "EMPTY": 0,
                "NEW": 2,
                "MISSING": 0,
            }
            db = SimpleNamespace(conn=conn)
            actual = {part: _effective_onhand(db, reader, part, query) for part in expected}
            assert actual == expected, (issued, returned)


def _phase_four_tasks(plan):
    tasks, schedule = plan.split("## 6. Phase 4:", 1)[1].split("### Phase 4 Parallel Execution Plan", 1)
    teams, pages = {}, {}
    for task, body in re.findall(r"^### (P4-T\d+):(.+?)(?=^---)", tasks, re.MULTILINE | re.DOTALL):
        teams[task] = body.split("**Teammate:**", 1)[1].split()[0]
        # T02 names its files in the extraction table instead of repeating them.
        files = body if task == "P4-T02" else body.split("**Files touched:**", 1)[1].splitlines()[0]
        pages[task] = set(re.findall(r"`(?:pages/(?:schedule/)?)?(\w+\.tsx)`", files))
    lanes = {}
    before = {task: set() for task in teams}
    for lane, owner, steps in re.findall(r"^Lane (\d+) \(([\w-]+)\):(.+)$", schedule.split("```")[1], re.MULTILINE):
        chain = re.findall(r"P4-T\d+", steps)
        for task in chain:
            assert task not in lanes and teams[task] == re.sub(r"-[ABC]$", "", owner), task
            lanes[task] = lane
        for first, second in pairwise(chain):
            before[second].add(first)
    assert len(lanes) == len(teams) == 16
    return teams, pages, lanes, before


def test_audit_plan_orders_the_corrected_page_handoffs_but_leaves_cross_link_edits_unordered():
    plan = (
        pinned_blob(
            "e26ae8323fdfa869561c6a394df64617f03f6f65",
            "docs/plans/2026-02-24-audit-remediation-implementation-plan.md",
        )
        .decode()
        .replace("\r\n", "\n")
    )
    teams, pages, lanes, before = _phase_four_tasks(plan)
    table = plan.split("### Phase 4 Ownership", 1)[1].split("### main.py", 1)[0]
    handoffs = {}
    reminders = []
    for page, owners, steps in re.findall(r"^\| `(\w+\.tsx)` \| ([^|]+) \| ([^|]+) \|$", table, re.MULTILINE):
        if reminder := re.fullmatch(r"([\w-]+) \(after (P4-T\d+)\)", owners):
            owner, prior = reminder.groups()
            task = steps.split()[0]
            assert teams[task] == owner and page in pages[task], (page, task)
            reminders.append((page, prior, task))
        if " -> " not in owners:
            continue
        assert steps.endswith(" — sequential") and page not in handoffs, page
        chain = [step.split()[0] for step in steps.split(", then ")]
        assert [team for team, _ in groupby(teams[t] for t in chain)] == owners.split(" -> "), page
        for task, lane in re.findall(r"(P4-T\d+) \([^)]*Lane (\d+)", steps):
            assert lanes[task] == lane, (page, task)
        assert all(page in pages[t] for t in chain), (page, chain)
        for first, second in pairwise(chain):
            before[second].add(first)
        handoffs[page] = chain
    assert handoffs == {
        "ReleaseReadiness.tsx": ["P4-T02", "P4-T05", "P4-T14"],
        "Replanning.tsx": ["P4-T02", "P4-T15"],
    }

    # The extra row for the governance team reiterates an existing dependency.
    assert reminders == [("ReleaseReadiness.tsx", "P4-T05", "P4-T14")]
    assert all(prior in before[task] for _, prior, task in reminders)

    # Counterexample in the archived plan. T11 also edits all six governance
    # pages. Even after transitively applying lane and file ordering, these
    # pairs can overlap. A named handoff alone does not cover every writer.
    for task in TopologicalSorter(before).static_order():
        for predecessor in tuple(before[task]):
            before[task].update(before[predecessor])
    unordered = {
        (page, quality, governance)
        for quality, governance in product(teams, repeat=2)
        if teams[quality] == "quality-team" and teams[governance] == "gov-team"
        if quality not in before[governance] and governance not in before[quality]
        for page in pages[quality] & pages[governance]
    }
    assert unordered == {
        ("AuditLineage.tsx", "P4-T04", "P4-T11"),
        ("ChangeTrace.tsx", "P4-T01", "P4-T11"),
        ("ConsistencyWorkspace.tsx", "P4-T04", "P4-T11"),
        ("ExceptionManagement.tsx", "P4-T02", "P4-T11"),
        ("ExceptionManagement.tsx", "P4-T03", "P4-T11"),
        ("MismatchResolution.tsx", "P4-T02", "P4-T11"),
        ("ReleaseReadiness.tsx", "P4-T02", "P4-T11"),
        ("ReleaseReadiness.tsx", "P4-T05", "P4-T11"),
    }
