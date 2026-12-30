"""Read-only preservation timings. Requires explicit PCMRP_DATA_PATH.

Writes only sanitized numeric evidence and isolated derived data under --output.
No printing, production profile access, or source DBF modifications.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import logging
import math
import os
import platform
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from book_builder.main import IPCHandler
from book_builder.production_planning_service import ProductionPlanning
from pcmrp.models import AERIAL_PREFIXES


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--warm-only", action="store_true")
    parser.add_argument("--uncached-samples", type=int, default=0)
    parser.add_argument("--force-table-reloads", action="store_true")
    parser.add_argument("--force-full-reloads", type=int, default=0)
    args = parser.parse_args()
    if args.force_full_reloads < 0:
        parser.error("--force-full-reloads must be nonnegative")
    source = Path(os.environ["PCMRP_DATA_PATH"]).resolve(strict=True)
    output = args.output.resolve()
    workspace_tmp = (Path(__file__).resolve().parents[1] / "tmp").resolve()
    if (
        not output.is_relative_to(workspace_tmp)
        or source.is_relative_to(output)
        or output.is_relative_to(source)
    ):
        raise ValueError(
            "Output must be isolated under repository tmp and outside source data"
        )
    output.mkdir(parents=True, exist_ok=True)
    logging.disable(logging.CRITICAL)
    evidence = {
        "python": platform.python_version(),
        "samples": {},
        "source_bytes": {
            name: (source / name).stat().st_size
            for name in ("PARTMAST.DBF", "BOM.DBF", "SALES.DBF", "INVOICE.DBF")
            if (source / name).exists()
        },
    }

    def save():
        (output / "timings.json").write_text(json.dumps(evidence, indent=2))

    def measure(name, fn, count=1):
        samples = []
        for _ in range(count):
            started = time.perf_counter()
            result = fn()
            samples.append(round(time.perf_counter() - started, 4))
        evidence["samples"][name] = {
            "seconds": samples,
            "p95_seconds": sorted(samples)[math.ceil(0.95 * len(samples)) - 1],
        }
        save()
        print(name, evidence["samples"][name], flush=True)
        return result

    with open(os.devnull, "w") as sink, contextlib.redirect_stderr(sink):
        handler = measure(
            "initialize",
            lambda: IPCHandler(
                pcmrp_data_path=str(source),
                db_path=str(output / "overrides.db"),
                snapshot_db_path=str(output / "snapshot.db"),
            ),
        )
        handler._pcmrp_snapshot._refresh_interval = 0
        handler._pcmrp_snapshot.start()  # Cancel polling while keeping manual refresh available.
        handler.db.set_config("output_path", str(output / "documents"))
        if not args.warm_only:
            measure("cold_refresh", lambda: handler.handle_refresh_data({}))
        measure("unchanged_refresh", lambda: handler.handle_refresh_data({}), 3)
        evidence["record_counts"] = handler.handle_get_snapshot_status({}).get(
            "record_counts", {}
        )
        roots = list(
            dict.fromkeys(
                row["PARTNO"].strip()
                for row in handler.snap_reader.get_open_sales_orders()
                if row["PARTNO"].strip().upper().startswith(AERIAL_PREFIXES)
            )
        )[:3]
        if roots:
            for size in (1, 3):
                if args.uncached_samples:
                    def uncached_request(size=size):
                        handler._production_planning = ProductionPlanning(
                            snapshot_reader=handler.snap_reader, db=handler.db
                        )
                        handler._production_order_plan_cache.clear()
                        return handler.handle_get_production_orders_data({"aerials": roots[:size]})

                    measure(f"production_orders_{size}_fresh_capture", uncached_request, args.uncached_samples)
            measure(
                "production_orders_one",
                lambda: handler.handle_get_production_orders_data(
                    {"aerials": roots[:1]}
                ),
                5,
            )
            measure(
                "production_orders_three",
                lambda: handler.handle_get_production_orders_data({"aerials": roots}),
                5,
            )
            measure(
                "bom_preview_one",
                lambda: handler.handle_explode_bom({"aerials": roots[:1]}),
                5,
            )
        measure(
            "inventory_search",
            lambda: handler.handle_query_inventory({"search": "UTL", "limit": 50}),
            5,
        )
        if args.force_full_reloads:
            def forced_full_refresh():
                # Only invalidate the isolated replica's metadata, never source
                # files. Include the normal refresh/override work in the RPC.
                handler.snapshot.conn.execute(
                    "DELETE FROM snapshot_meta WHERE key LIKE 'mtime_%'"
                )
                handler.snapshot.conn.commit()
                return handler.handle_refresh_data({})

            measure("forced_reload_all", forced_full_refresh, args.force_full_reloads)
        if args.force_table_reloads:
            # Invalidate only the isolated derived metadata. Source DBFs remain
            # read-only. This measures a forced reread of unchanged file contents,
            # not an observed live change or native responsiveness/atomicity.
            for table in ("PARTMAST", "BOM", "SALES", "INVOICE"):
                handler.snapshot.conn.execute(
                    "DELETE FROM snapshot_meta WHERE key = ?", (f"mtime_{table}",)
                )
                handler.snapshot.conn.commit()
                measure(f"forced_reload_{table.lower()}", lambda: handler.handle_refresh_data({}))
        save()
        handler.close()


if __name__ == "__main__":
    main()
