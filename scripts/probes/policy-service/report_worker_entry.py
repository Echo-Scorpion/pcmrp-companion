"""Frozen entry point for the bounded synthetic Report worker."""

from book_builder.pilot.report_worker import main

if __name__ == "__main__":
    raise SystemExit(main())
