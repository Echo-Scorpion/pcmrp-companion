"""Frozen entry point for the isolated policy/Report runtime."""

from book_builder.pilot.host_worker import main

if __name__ == "__main__":
    raise SystemExit(main())
