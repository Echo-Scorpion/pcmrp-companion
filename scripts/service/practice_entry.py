"""Signed single-file entry point for the local Engineering practice desktop."""

from multiprocessing import freeze_support

if __name__ == "__main__":
    freeze_support()
    from book_builder.service.practice_operator import main

    raise SystemExit(main())
