"""Reproducible local contract export; never call a deployed service."""

import argparse
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--surface", choices=("pilot", "service"), default="pilot")
    args = parser.parse_args()
    if args.surface == "pilot":
        from book_builder.pilot.api import openapi
    else:
        from book_builder.service.api import openapi
    target = (
        Path(__file__).resolve().parents[3]
        / "contracts"
        / args.surface
        / "openapi.json"
    )
    expected = json.dumps(openapi(), ensure_ascii=True, indent=2, sort_keys=True) + "\n"
    if args.check:
        if not target.is_file() or target.read_text(encoding="utf-8") != expected:
            raise SystemExit(
                f"{args.surface} OpenAPI differs from its runtime models; regenerate it"
            )
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(expected, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
