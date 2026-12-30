"""Source/frozen synthetic backend fixture. This is not a Windows service installer."""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from runtime import RuntimeConfig
from runtime import serve as serve_runtime


async def serve(root: Path):
    """Only fixed loopback resources inside the caller-created synthetic directory."""
    config_path = root / "fixture.json"
    if config_path.stat().st_size > 1024 or (root / "ready.json").exists() or (root / "stop.request").exists():
        raise ValueError("invalid fixture enrollment")
    manifest = json.loads(config_path.read_text(encoding="utf-8"))
    if set(manifest) != {"synthetic", "allowed_sid"} or manifest["synthetic"] is not True:
        raise ValueError("invalid fixture enrollment")
    await serve_runtime(RuntimeConfig(root, root, manifest["allowed_sid"], 0, 60))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    try:
        asyncio.run(serve(args.root.resolve(strict=True)))
    except Exception:
        print('{"error":"synthetic_fixture_failed"}')
        return 1
    print('{"synthetic":true,"shutdown_complete":true}')
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
