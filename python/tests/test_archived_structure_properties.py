"""Archived work breakdowns use occurrence IDs for nesting and task IDs for timing."""

from itertools import product

from tests.retired_function import retired_functions

SOURCE = "python/book_builder/work_breakdown.py"
SCOPED = "5ff29c0a41909a94b2e3af0f3b6ce5424c8b469e"
TOP_LEVEL = "bd20ace712eae5da3af38e11e3a17c7307970429"
BOTH_KINDS = "00c7ef5fc00089106a0541fc6896d4cecf63dc66"


def _graph(revision):
    return retired_functions(
        revision, SOURCE, "_safe_int", "_iter_nodes_with_parent", "_build_workflow_edges"
    )._build_workflow_edges


def _tree(orders, repeats, nested):
    # Compute expected occurrences as the tree is constructed. Never derive
    # them by parsing a node ID or joining on the old task number.
    roots, structural, timing = [], set(), set()
    for identifier in ("O1", "O11", "O2")[:orders]:
        kit = {"id": identifier + "-kit", "level": "aerial_kit", "children": []}
        roots.append({"id": identifier, "level": "order", "children": [kit]})
        parents, children = [], []
        for i in range(repeats):
            parent, child = f"{identifier}-{i}-a", f"{identifier}-{i}-b"
            parents.append(parent)
            children.append(child)
            leaf = {"id": child, "task_id": 19, "level": "task_operation"}
            if nested:
                leaf = {"id": child + "-non-task", "level": "part", "children": [leaf]}
            kit["children"].append(
                {
                    "id": parent,
                    "task_id": 15,
                    "level": "task_operation",
                    "children": [leaf],
                }
            )
            structural.add((child, parent))
            structural.add((parent, kit["id"]))
        timing.update(product(children, parents))
    return roots, structural, timing


def _pairs(edges, kind):
    selected = [e for e in edges if e["edge_kind"] == kind]
    pairs = {(e["predecessor_node_id"], e["successor_node_id"]) for e in selected}
    assert len(pairs) == len(selected)
    return pairs


def test_reused_task_numbers_connect_only_inside_the_same_order_even_with_similar_prefixes():
    graph = _graph(SCOPED)
    direct = dict(predecessor_id=19, successor_id=15)
    for orders, copies, nested, path in product(range(1, 4), (1, 2), (True, False), ([], [19], [15], [19, 15])):
        tree, _, timing = _tree(orders, copies, nested)
        invalid = [{"predecessor_id": 13, "successor_id": 15}, {}, dict(direct, successor_id="unknown")]
        edges = graph(tree, [direct, *invalid, dict(direct)], path)
        assert _pairs(edges, "schedule_dependency") == timing
        for edge in edges:
            if edge["edge_kind"] == "schedule_dependency":
                assert edge["is_executable_path"]
                assert edge["is_critical_path"] is (len(path) == 2)


def test_top_level_work_belongs_to_its_kit_and_the_nearest_operation_owns_nested_work():
    graph = _graph(TOP_LEVEL)
    for orders, copies, nested in product(range(1, 4), (1, 2), (True, False)):
        tree, expected, _ = _tree(orders, copies, nested)
        edges = graph(tree, [], [19, 15])
        assert _pairs(edges, "bom_hierarchy") == expected
        assert not _pairs(edges, "schedule_dependency")
        for edge in edges:
            assert not edge["is_critical_path"]
            assert edge["is_executable_path"] is (edge["successor_task_id"] is not None)


def test_a_timing_edge_used_to_hide_the_physical_branch_until_edge_kind_was_preserved():
    earlier = _graph(TOP_LEVEL)
    corrected = _graph(BOTH_KINDS)
    direct = dict(predecessor_id=19, successor_id=15)
    for orders, copies, nested in product(range(1, 4), (1, 2), (True, False)):
        tree, expected, timing = _tree(orders, copies, nested)
        before = earlier(tree, [direct], [19, 15])
        assert _pairs(before, "bom_hierarchy") == expected - timing
        assert expected & timing
        for requests in ([direct], [direct, dict(direct)]):
            edges = corrected(tree, requests, [19, 15])
            assert _pairs(edges, "bom_hierarchy") == expected
            assert _pairs(edges, "schedule_dependency") == timing
            assert len(set(e["id"] for e in edges)) == len(expected) + len(timing)
            assert all(e["is_critical_path"] == (e["edge_kind"] == "schedule_dependency") for e in edges)
