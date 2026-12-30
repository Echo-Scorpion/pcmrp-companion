"""Group real assembly structures after relabeling assembly and component IDs."""

from collections import Counter, defaultdict
from pathlib import Path
import argparse
import json


EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "bom-structure.json"


def groups(rows):
    """Treat lines as a multiset. A repeated component must remain repeated."""
    signatures = defaultdict(list)
    for assembly, lines in rows.items():
        signatures[tuple(sorted(lines))].append(assembly)
    return sorted((sorted(ids) for ids in signatures.values()), key=lambda ids: (-len(ids), ids))


def difference(left, right):
    return sorted((Counter(left) - Counter(right)).elements())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path, default=EXAMPLE)
    parser.add_argument("--compare", nargs=2, metavar=("LEFT", "RIGHT"))
    args = parser.parse_args()
    rows = json.loads(args.input.read_text(encoding="utf-8"))
    if not isinstance(rows, dict) or any(
        not isinstance(row, list) or not all(isinstance(part, str) and part for part in row)
        for row in rows.values()
    ):
        parser.error("Expected an object mapping assembly IDs to lists of component IDs.")
    found = groups(rows)
    print(f"{len(rows)} assemblies, {sum(map(len, rows.values()))} lines, "
          f"{len({part for row in rows.values() for part in row})} component IDs")
    print(f"{len(found)} distinct structures")
    for group in found:
        if len(group) > 1:
            print("Same structure: " + ", ".join(group))
    if args.compare:
        if not all(key in rows for key in args.compare):
            parser.error("Unknown assembly ID.")
        a, b = args.compare
        for x, y in ((a, b), (b, a)):
            missing = difference(rows[x], rows[y])
            print(f"Only in {x}: " + (", ".join(missing) or "none"))


if __name__ == "__main__":
    main()
