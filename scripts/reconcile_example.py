"""Print a fictional accounting handoff. No files, connections or posting."""

from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal


@dataclass(frozen=True)
class Line:
    reference: str
    activity: str
    units: int
    unit_price: Decimal
    adjusts: str = ""

    @property
    def amount(self):
        return (self.units * self.unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


RECEIPT = Line("R-11", "PO-47/1", 3, Decimal("4.125"))
CREDIT = Line("SC-12", "PO-47/1", -1, Decimal("4.125"), "R-11")
INVOICE = Line("I-21", "SHIP-52/1", 3, Decimal("9.995"))
CORRECTION = Line("CR-22", "SHIP-52/1", -1, Decimal("9.995"), "I-21")
HANDOFF = (RECEIPT, CREDIT, INVOICE, CORRECTION, CREDIT)


def review(lines):
    """One line per document, with adjustments after their original."""
    documents = {}
    totals = {}
    output = []
    for line in lines:
        if line.reference in documents:
            if line != documents[line.reference]:
                raise ValueError(f"Conflicting copy of {line.reference}")
            output.append(f"{line.reference} replay ignored")
            continue
        if line.adjusts:
            original = documents.get(line.adjusts)
            if original is None or original.activity != line.activity or original.adjusts:
                raise ValueError(f"Check original {line.adjusts} for {line.reference}")
        documents[line.reference] = line
        totals[line.activity] = totals.get(line.activity, Decimal(0)) + line.amount
        link = f" against {line.adjusts}" if line.adjusts else ""
        output.append(f"{line.reference} {line.activity} {line.amount:+.2f}{link}")
    for activity, amount in totals.items():
        output.append(f"{activity} total USD {amount:.2f}")
    return "\n".join(output)


if __name__ == "__main__":
    print(review(HANDOFF))
