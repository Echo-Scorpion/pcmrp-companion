"""Bounded structural evidence owned by one immutable Engineering source.

The editor serializes access. Never retain a draft, design, policy, actor, SQL
connection or request here. A publication replaces the owning source.
"""

from collections import OrderedDict, defaultdict
from types import MappingProxyType

from pcmrp.source_dates import bom_line_effective


class AnalysisIndex:
    MAX_PARENTS = 512
    MAX_LINES = 12000
    MAX_TEXT = 2 * 1024 * 1024

    def __init__(self):
        self._entries = OrderedDict()
        self._lines = 0
        self._text = 0
        self._usage = None

    def occurrences(self, key, build):
        if key in self._entries:
            self._entries.move_to_end(key)
            return self._entries[key][0]
        # The tuple contains only frozen native lines and their fingerprint.
        result = build()
        lines = result[1]
        if len(lines) > self.MAX_LINES:
            return result
        text = sum(
            len(line.reference)
            + len(line.item_number)
            + len(line.part_number)
            + len(line.effective_from or "")
            + len(line.effective_to or "")
            for line in lines
        )
        if text > self.MAX_TEXT:
            return result
        while (
            len(self._entries) >= self.MAX_PARENTS
            or self._lines + len(lines) > self.MAX_LINES
            or self._text + text > self.MAX_TEXT
        ):
            _, (old, weight) = self._entries.popitem(last=False)
            self._lines -= len(old[1])
            self._text -= weight
        self._entries[key] = result, text
        self._lines += len(lines)
        self._text += text
        return result

    def usage(self, reader, as_of):
        if self._usage is None or self._usage[0] != as_of:
            parents = defaultdict(set)
            for parent, child, first, last in reader.usage_edges():
                if bom_line_effective(first, last, as_of):
                    parents[child.strip().upper()].add(parent.strip().upper())
            orders = defaultdict(set)
            for order in reader.open_sales_orders():
                if float(order.get("QTYORD") or 0) > float(order.get("QTYFILL") or 0):
                    orders[str(order["PARTNO"]).strip().upper()].add(str(order["SONO"]).strip())
            self._usage = (
                as_of,
                MappingProxyType({key: frozenset(values) for key, values in parents.items()}),
                MappingProxyType({key: tuple(sorted(values)) for key, values in orders.items()}),
            )
        return self._usage[1:]
