"""Fixed source/frozen document entry; no ambient import paths in production."""

import sys
from pathlib import Path

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "python"))
from book_builder.service.document_worker import main

raise SystemExit(main())
