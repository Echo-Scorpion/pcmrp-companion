"""Resolve the material required by one build, retaining each source BOM occurrence."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from decimal import Decimal

from pcmrp.models import bom_path_segments

Path = tuple[str, ...]
Visit = Callable[[str, Decimal, Path, str, float], Decimal]
ZERO = Decimal(0)


@dataclass(frozen=True, slots=True)
class RequirementLine:
    part_number: str
    item_number: str
    quantity_per: float | Decimal
    segment: str | None = None


@dataclass(frozen=True, slots=True)
class _Line:
    part: str
    item: str
    per: Decimal
    segment: str


@dataclass(slots=True)
class _Occurrence:
    line: _Line
    quantity: Decimal
    path: Path
    order: tuple[int, ...]
    ancestors: frozenset[str]


class BuildRequirements:
    """Share immutable BOM topology across builds. Quantities and corrections are local to walk()."""

    def __init__(self, children: Callable[[str], Iterable[RequirementLine]], is_assembly: Callable[[str], bool]):
        self._children = children
        self.can_build = is_assembly
        self._lines: dict[str, tuple[_Line, ...]] = {}
        self._signed: dict[str, bool] = {}
        self._groups: dict[str, list[list[str]]] = {}

    def fresh_walks(self, *, is_assembly: Callable[[str], bool] | None = None) -> BuildRequirements:
        """Share source lines only. Sourcing changes invalidate signed paths and component groups."""
        other = BuildRequirements(self._children, self.can_build if is_assembly is None else is_assembly)
        other._lines = self._lines
        return other

    def _rows(self, part: str) -> tuple[_Line, ...]:
        if part not in self._lines:
            lines = tuple(self._children(part))
            segments = bom_path_segments((row.item_number, row.part_number) for row in lines)
            self._lines[part] = tuple(
                _Line(row.part_number, row.item_number, Decimal(str(row.quantity_per)), row.segment or segment)
                for row, segment in zip(lines, segments, strict=True)
            )
        return self._lines[part]

    def has_adjustments(self, root: str) -> bool:
        if root not in self._signed:
            pending = [root]
            seen = {root}
            while pending:
                parent = pending.pop()
                if self._signed.get(parent):
                    self._signed[root] = True
                    break
                for row in self._rows(parent):
                    if row.per < 0:
                        self._signed[root] = True
                        break
                    if row.per and row.part not in seen and self.can_build(row.part):
                        seen.add(row.part)
                        if row.part not in self._signed:
                            pending.append(row.part)
                        elif self._signed[row.part]:
                            self._signed[root] = True
                            break
                if root in self._signed:
                    break
            else:
                self._signed.update(dict.fromkeys(seen, False))
        return self._signed[root]

    def _component_groups(self, root: str) -> list[list[str]]:
        if root in self._groups:
            return self._groups[root]
        # Negative rows constrain the target's turn, but only a positive path can
        # make that target and contribute its own components to the build.
        pending = [root]
        expanded = {root}
        children: dict[str, dict[str, None]] = {root: {}}
        parents: dict[str, dict[str, None]] = defaultdict(dict)
        while pending:
            parent = pending.pop()
            for row in self._rows(parent):
                if row.per == 0 or row.part == root:
                    continue  # Neither can drive another component's build quantity.
                children.setdefault(row.part, {})
                children[parent][row.part] = None
                parents[row.part][parent] = None
                if row.per > 0 and row.part not in expanded and self.can_build(row.part):
                    expanded.add(row.part)
                    pending.append(row.part)

        # Condense cycles so stocked or otherwise inactive cyclic branches can be
        # pruned by the same allocation callback as ordinary BOMs.
        finished = []
        seen = {root}
        stack = [(root, iter(children[root]))]
        while stack:
            parent, remaining = stack[-1]
            child = next(remaining, None)
            if child is None:
                finished.append(parent)
                stack.pop()
            elif child not in seen:
                seen.add(child)
                stack.append((child, iter(children[child])))
        groups = []
        while finished:
            part = finished.pop()
            if part not in seen:
                continue
            group = []
            pending = [part]
            seen.remove(part)
            while pending:
                member = pending.pop()
                group.append(member)
                for parent in parents[member]:
                    if parent in seen:
                        seen.remove(parent)
                        pending.append(parent)
            groups.append(group)
        self._groups[root] = groups
        return groups

    def walk(self, root: str, quantity: Decimal, visit: Visit, *, expand_root: bool = True) -> list[Path]:
        """Visit one root and its effective requirements. Return paths in original BOM depth-first order.

        visit allocates this occurrence and returns the quantity actually being built.
        A descriptive BOM visitor can simply return its effective required quantity.
        """
        build = visit(root, quantity, (), "", 1.0)
        if build <= 0 or not expand_root:
            return [()]
        if not self.has_adjustments(root):
            paths: list[Path] = [()]

            # A recursive local function forms a reference cycle through itself.
            # An explicit depth-first walk releases the visitor and its ledger as
            # soon as the walk ends, including when an allocation raises.
            stack = [(iter(self._rows(root)), build, (), frozenset({root}))]
            while stack:
                remaining, required, path, ancestors = stack[-1]
                line = next(remaining, None)
                if line is None:
                    stack.pop()
                    continue
                child_path = (*path, line.segment)
                paths.append(child_path)
                uncovered = visit(line.part, required * line.per, child_path, line.item, float(line.per))
                if uncovered > 0 and self.can_build(line.part):
                    if line.part in ancestors:
                        raise ValueError(f"BOM cycle detected at {line.part}")
                    stack.append((iter(self._rows(line.part)), uncovered, child_path, ancestors | {line.part}))
            return paths

        waiting: dict[str, list[_Occurrence]] = defaultdict(list)
        root_components: list[_Occurrence] = []
        ordered: list[tuple[tuple[int, ...], Path]] = [((), ())]

        def expand(parent: str, required: Decimal, path: Path, order: tuple[int, ...], ancestors: frozenset[str]):
            for index, line in enumerate(self._rows(parent)):
                child_path = (*path, line.segment)
                child_order = (*order, index)
                amount = required * line.per
                ordered.append((child_order, child_path))
                if amount == 0:
                    visit(line.part, ZERO, child_path, line.item, float(line.per))
                    continue
                # A correction can cancel a component with the same number as
                # the root, but never the actual ordered unit itself.
                bucket = root_components if line.part == root else waiting[line.part]
                bucket.append(_Occurrence(line, amount, child_path, child_order, ancestors))

        def apply(row: _Occurrence, required: Decimal):
            line = row.line
            uncovered = visit(line.part, required, row.path, line.item, float(line.per))
            if uncovered > 0 and self.can_build(line.part):
                if line.part in row.ancestors:
                    raise ValueError(f"BOM cycle detected at {line.part}")
                expand(line.part, uncovered, row.path, row.order, row.ancestors | {line.part})

        def settle(rows: list[_Occurrence]) -> dict[str, Decimal]:
            # Preserve the earlier positive occurrences; the correction removes
            # the later matching usages first. Excess removals never add stock.
            effective = defaultdict(Decimal)
            for row in rows:
                effective[row.line.part] += row.quantity
            for row in sorted(rows, key=lambda value: value.order):
                part = row.line.part
                required = max(ZERO, min(row.quantity, effective[part]))
                effective[part] -= required
                apply(row, required)
            return effective

        expand(root, build, (), (), frozenset({root}))
        for group in self._component_groups(root):
            # All contributions from upstream groups are now known.
            rows = [row for part in group for row in waiting.pop(part, ())]
            effective = settle(rows)
            # Active cyclic components can be fully covered by existing stock.
            # Never publish partial allocations when an active loop generates a
            # correction after the affected part has already been settled.
            while any(part in waiting for part in group):
                more = [row for part in group for row in waiting.pop(part, ())]
                for row in sorted(more, key=lambda value: value.order):
                    if row.quantity < 0:
                        raise ValueError(f"BOM cycle detected at {row.line.part}")
                    part = row.line.part
                    requirement = max(ZERO, row.quantity + min(ZERO, effective[part]))
                    effective[part] += row.quantity - requirement
                    apply(row, requirement)
        settle(root_components)
        return [path for _, path in sorted(ordered)]
