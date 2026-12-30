"""Search for violations of receipt and stock conservation in the real supply ledger.

Run this optional check with z3-solver in an isolated environment. The deployed
application and the normal regression suite have no dependency on the solver.
"""

from __future__ import annotations

from decimal import Decimal
from types import FunctionType

import z3
from pcmrp import production_planning as plan

UNIT = 1000
BOUND = 999_999_999
PART = "check"
DATE = "2026-02-01"


class Split(Exception):
    def __init__(self, predicate):
        super().__init__()
        self.predicate = predicate


def raw(value):
    if isinstance(value, Quantity):
        return value.expression
    if type(value) is int:
        return z3.IntVal(value * UNIT)
    if type(value) is Decimal and value == 0:
        return z3.IntVal(0)
    raise TypeError(f"unmodeled arithmetic input {type(value).__name__}")


class Quantity:
    """Exact thousandths replace Decimal operands, never their branch semantics."""

    def __init__(self, expression, choose):
        if not z3.is_int(expression):
            raise TypeError("expected linear integer arithmetic")
        self.expression = expression
        self.choose = choose

    def __bool__(self):
        return self.choose(self.expression != 0)

    def __eq__(self, other):
        return self.choose(self.expression == raw(other))

    def __gt__(self, other):
        return self.choose(self.expression > raw(other))

    def __lt__(self, other):
        return self.choose(self.expression < raw(other))

    def __le__(self, other):
        return self.choose(self.expression <= raw(other))

    def __ge__(self, other):
        return self.choose(self.expression >= raw(other))

    def __neg__(self):
        return Quantity(-self.expression, self.choose)

    def __add__(self, other):
        return Quantity(self.expression + raw(other), self.choose)

    __radd__ = __add__

    def __sub__(self, other):
        return Quantity(self.expression - raw(other), self.choose)

    def __rsub__(self, other):
        return Quantity(raw(other) - self.expression, self.choose)


def adapted(function, choose):
    """Reuse production bytecode. Replace numeric primitives in an isolated globals copy."""

    def decimal(value=0):
        if isinstance(value, str) and value.isdecimal():
            value = int(value)
        return value if isinstance(value, Quantity) else Quantity(raw(value), choose)

    def string(value):
        # Decimal(str(input)) parses a finite value with an exact three-place representation.
        return value if isinstance(value, Quantity) else str(value)

    def smaller(left, right):
        a, b = raw(left), raw(right)
        return Quantity(z3.If(a < b, a, b), choose)

    def larger(left, right):
        a, b = raw(left), raw(right)
        return Quantity(z3.If(a > b, a, b), choose)

    namespace = dict(
        function.__globals__, Decimal=decimal, str=string, min=smaller, max=larger
    )
    return FunctionType(
        function.__code__,
        namespace,
        function.__name__,
        function.__defaults__,
        function.__closure__,
    )


def positive(expr):
    return z3.If(expr > 0, expr, 0)


def simulate(values, choose, *, held, change_oracle=False):
    class Ledger(plan._SupplyLedger):
        pass

    for method in (
        "__init__",
        "consume",
        "_available",
        "is_eligible",
        "_ordered_sources",
    ):
        setattr(Ledger, method, adapted(getattr(plan._SupplyLedger, method), choose))

    class Purchase(plan.PurchaseSupplySnapshot):
        outstanding_quantity = property(
            adapted(plan.PurchaseSupplySnapshot.outstanding_quantity.fget, choose)
        )

    store, paint, ordered, received, floor, first, second = [
        Quantity(v, choose) for v in values
    ]
    snapshot = plan.PlanningSnapshot(
        "calculation",
        DATE,
        plan.InventoryAreaPolicy(
            "1",
            (
                plan.InventoryAreaRule("A", plan.AVAILABLE),
                plan.InventoryAreaRule("B", plan.AVAILABLE),
                plan.InventoryAreaRule("X", "HELD"),
            ),
        ),
        (plan.PartSnapshot(PART, "P", "", 0),),
        (),
        tuple(
            plan.InventoryAreaQuantity(PART, key, value)
            for key, value in (("A", store), ("B", paint), ("X", 701))
        ),
        (Purchase("PO", PART, ordered, received, DATE, "PARTIAL", held=held),),
        (),
    )
    ledger = Ledger(snapshot)
    total = used = cost = charged = 0
    area = raw(store) + raw(paint)
    inbound = 0 if held else positive(raw(ordered) - raw(received))
    checks = []
    for index, quantity in enumerate((floor, first, second)):
        demand = plan.DemandSnapshot(
            str(index),
            "",
            PART,
            quantity,
            DATE,
            stock_target="minimum_stock" if index == 0 else False,
        )
        row = ledger.consume(PART, quantity, demand)
        total += raw(quantity)
        cost += raw(row.to_make)
        charged += raw(row.inventory_deficit)
        used += sum(raw(amount) for _, amount in row.allocations)
        checks.extend(
            [
                cost
                == positive(total - area - inbound)
                + (1 if change_oracle and index == 1 else 0),
                charged == positive(-area),
                used + cost == total + charged,
                used >= 0,
                used <= positive(area) + inbound,
            ]
        )
        checks.extend(raw(amount) > 0 for _, amount in row.allocations)
        eligible = [
            src
            for src in ledger._sources_by_part[PART]
            if ledger.is_eligible(src, demand)
        ]
        left = raw(ledger._available(PART, eligible))
        checks.append(left == positive(area + inbound - total))
    return z3.And(*checks)


class Contradiction(AssertionError):
    pass


def prove(*, held, change_oracle=False):
    names = "store paint ordered received minimum first second"
    values = z3.Ints(names)
    solver = z3.SolverFor("QF_LIA")
    solver.set(timeout=15000)
    for index, value in enumerate(values):
        solver.add(value >= (-BOUND if index < 2 else 0), value <= BOUND)

    leaves = 0
    pruned = 0
    history = []

    def possible(*constraints):
        check = solver.check(*constraints)
        if check == z3.unknown:
            raise ArithmeticError(f"unverified solver query: {solver.reason_unknown()}")
        return check == z3.sat

    def visit():
        nonlocal leaves, pruned
        current = 0

        def choose(predicate):
            nonlocal current
            predicate = z3.simplify(predicate)
            if z3.is_true(predicate):
                return True
            if z3.is_false(predicate):
                return False
            if current == len(history):
                raise Split(predicate)
            prior, outcome = history[current]
            if not prior.eq(predicate):
                raise AssertionError("unstable branch order")
            current += 1
            return outcome

        try:
            expected = simulate(values, choose, held=held, change_oracle=change_oracle)
        except Split as step:
            for outcome in (True, False):
                solver.push()
                history.append((step.predicate, outcome))
                try:
                    solver.add(step.predicate if outcome else z3.Not(step.predicate))
                    if possible():
                        visit()
                    else:
                        pruned += 1
                finally:
                    history.pop()
                    solver.pop()
            return
        if current != len(history):
            raise AssertionError("incomplete execution path")
        leaves += 1
        solver.push()
        try:
            solver.add(z3.Not(expected))
            if possible():
                model = solver.model()
                witness = {
                    str(v): model.eval(v, model_completion=True).as_long()
                    for v in values
                }
                raise Contradiction(
                    f"held={held}, quantities in thousandths: {witness}"
                )
        finally:
            solver.pop()

    if not possible():
        raise AssertionError("unsatisfiable proof assumptions")
    visit()
    if not leaves:
        raise AssertionError("no complete paths checked")
    return leaves, pruned


def main():
    # Check the checker. A deliberately wrong shortage (one extra thousandth)
    # must fail even though the complete formula is expected to hold.
    try:
        prove(held=True, change_oracle=True)
    except Contradiction as example:
        print("Rejected 0.001 mutation", example, flush=True)
    else:
        raise AssertionError("deliberate mutation survived")
    print("Z3", z3.get_version_string(), flush=True)
    for held in (True, False):
        leaves, pruned = prove(held=held)
        print(
            f"held={held} no counterexample on {leaves} feasible paths, {pruned} inconsistent branches",
            flush=True,
        )


if __name__ == "__main__":
    main()
