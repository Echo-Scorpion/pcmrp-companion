"""Fixed Companion installation child; never used by normal service startup."""

import argparse
import json
import os
from pathlib import Path
from uuid import UUID

from book_builder.pilot.enrollment_files import read_bytes, write_new
from book_builder.service.host_enrollment import (
    enroll,
    prepare_cluster,
    publish_initial,
)
from book_builder.service.host_history import prepare_boot
from book_builder.service.host_reports import upgrade_reports
from book_builder.service.host_source import prepare_capture
from book_builder.service.host_user_access import install_user_access
from book_builder.service.library_administration import publish_library


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument(
        "--mode",
        choices=(
            "Prepare",
            "Enroll",
            "PublishInitial",
            "PrepareSource",
            "PublishLibrary",
            "PrepareAppBoot",
            "PrepareDatabaseBoot",
            "UpgradeReports",
            "ReconcileReports",
            "InstallUserAccess",
        ),
        required=True,
    )
    parser.add_argument("--request", required=True)
    args = parser.parse_args()
    try:
        request = UUID(hex=args.request)
        if not request.int or request.hex != args.request:
            raise ValueError("Invalid installation request")
        operation = args.root / "admin/operations" / request.hex
        if read_bytes(operation / "setup.launch", 64) != b"companion-setup-1":
            raise ValueError("Missing native installation claim")
        result_path = operation / "operation.json"
        if os.path.lexists(result_path):
            raise ValueError("Installation operation already produced evidence")
        if args.mode == "Prepare":
            result = prepare_cluster(args.root)
        elif args.mode == "Enroll":
            result = enroll(args.root)
        elif args.mode == "PublishInitial":
            result = publish_initial(args.root)
        elif args.mode == "PrepareSource":
            result = prepare_capture(args.root, request.hex)
        elif args.mode == "PublishLibrary":
            result = publish_library(args.root, request.hex)
        elif args.mode == "InstallUserAccess":
            result = install_user_access(args.root, request.hex)
        elif args.mode in ("UpgradeReports", "ReconcileReports"):
            result = upgrade_reports(
                args.root, request.hex, reconcile_only=args.mode == "ReconcileReports"
            )
        else:
            result = prepare_boot(
                args.root, "app" if args.mode == "PrepareAppBoot" else "database"
            )
        write_new(result_path, json.dumps(result, indent=2).encode("utf-8"))
    except Exception:  # noqa: BLE001 -- never print DSN, credentials or arbitrary database diagnostics
        print(
            "Companion installation failed; retain the claim and inspect protected setup evidence."
        )
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
