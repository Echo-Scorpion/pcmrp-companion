"""One owned capture in, one PDF out; no database, socket or operational reader."""

import json
from hashlib import sha256
from pathlib import Path

from .report import render_report


def main() -> int:
    try:
        path = Path("capture.json")
        if path.is_symlink() or not 1 <= path.stat().st_size <= 262144:
            return 65
        with path.open("rb") as stream:
            payload = stream.read(262145)
        if len(payload) > 262144:
            return 65
        artifact = render_report(json.loads(payload))
        with Path("report.pdf").open("xb") as output:
            output.write(artifact.content)
        with Path("artifact.json").open("x", encoding="utf-8") as output:
            json.dump(
                {
                    "sha256": artifact.sha256,
                    "size": artifact.size,
                    "pages": artifact.pages,
                    "capture_sha256": sha256(payload).hexdigest(),
                },
                output,
            )
        return 0
    except Exception:
        return 70


if __name__ == "__main__":
    raise SystemExit(main())
