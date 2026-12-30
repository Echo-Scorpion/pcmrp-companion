"""Check the distribution, sample assemblies and fictional handoff offline."""

import hashlib
import json
import subprocess
import sys
import unittest
from dataclasses import replace
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from bom_analysis import EXAMPLE, difference, groups  # noqa: E402
from reconcile_example import CORRECTION, CREDIT, HANDOFF, INVOICE, RECEIPT, review  # noqa: E402


def local_input(name):
    """Check portable paths even on a case-sensitive runner or after git add -f."""
    path = PurePosixPath(name.casefold())
    blocked = {
        ".agents",
        ".claude",
        ".codex",
        ".opencode",
        "_bmad",
        "qa-screenshots",
        "node_modules",
        ".venv",
        ".pytest_cache",
        "__pycache__",
        "coverage",
    }
    suffixes = {
        ".dbf",
        ".cdx",
        ".fpt",
        ".pfx",
        ".key",
        ".pem",
        ".log",
        ".p12",
        ".cer",
        ".bak",
        ".db",
        ".sqlite",
        ".sqlite3",
    }
    return (
        path.parts[0] in {"data", "private", "local-data", "work", "tmp"}
        or bool(blocked.intersection(path.parts))
        or path.suffix in suffixes
        or any(
            path.name.endswith(db + extra)
            for db in (".db", ".sqlite", ".sqlite3")
            for extra in ("-wal", "-shm", "-journal")
        )
        or (path.name.startswith(".env") and path.name != ".env.example")
        or path.name in {".coverage", "test_output.txt", "agents.local.md"}
    )


class Assemblies(unittest.TestCase):
    def test_group_members_and_comparison(self):
        rows = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        self.assertEqual(set(rows), {f"A{i:02d}" for i in range(1, 26)})
        self.assertEqual(sum(map(len, rows.values())), 452)
        self.assertEqual({part for row in rows.values() for part in row}, {f"C{i:03d}" for i in range(1, 115)})
        result = groups(rows)
        self.assertEqual(len(result), 21)
        self.assertEqual([g for g in result if len(g) > 1], [["A17", "A18", "A20", "A23"], ["A24", "A25"]])
        self.assertEqual(difference(rows["A01"], rows["A02"]), ["C005", "C007", "C018"])
        self.assertEqual(difference(rows["A02"], rows["A01"]), ["C019", "C020", "C021", "C022"])
        self.assertEqual(difference(rows["A17"], rows["A23"]), [])

    def test_repeated_components_survive_sorting(self):
        rows = {"A": ["B", "C", "B"], "B": ["B", "B", "C"], "C": ["B", "C"]}
        self.assertEqual(groups(rows), [["A", "B"], ["C"]])
        self.assertEqual(difference(rows["A"], rows["C"]), ["B"])
        self.assertEqual(difference(rows["C"], rows["A"]), [])


class Handoff(unittest.TestCase):
    def test_guide_matches_document_totals_and_replay(self):
        guide = (ROOT / "docs/open-source/reconciliation.md").read_text(encoding="utf-8")
        output = review(HANDOFF)
        self.assertIn(f"```text\n{output}\n```", guide)
        self.assertIn("SC-12 replay ignored", output)
        self.assertEqual(output.splitlines()[-2:], ["PO-47/1 total USD 8.25", "SHIP-52/1 total USD 19.99"])
        self.assertEqual(review(HANDOFF[:-1]), output.replace("SC-12 replay ignored\n", ""))

    def test_reused_reference_with_a_changed_quantity_stops_review(self):
        with self.assertRaisesRegex(ValueError, "Conflicting copy of SC-12"):
            review((*HANDOFF, replace(CREDIT, units=-2)))

    def test_missing_or_mismatched_original_stops_review(self):
        for lines in [(CORRECTION,), (RECEIPT, INVOICE, replace(CORRECTION, adjusts="R-11"))]:
            with self.subTest(lines=lines), self.assertRaisesRegex(ValueError, "Check original"):
                review(lines)


class Distribution(unittest.TestCase):
    def test_local_file_patterns_are_case_insensitive(self):
        for name in (
            "data/part.json",
            "app/.ENV.local",
            "site.CER",
            "doc.db",
            "folder/store.SQLite3-wal",
            "snapshot.sqlite-shm",
            "copy.BAK",
            "tmp/walkthrough.png",
            "Data/part.DBF",
            "out/section.pfx",
        ):
            with self.subTest(name=name):
                self.assertTrue(local_input(name))
        for name in (".env.example", "docs/README.md", "docs/assets/receipt.png", "python/pcmrp/db.py"):
            with self.subTest(name=name):
                self.assertFalse(local_input(name))

    def test_license_and_included_notices(self):
        self.assertEqual(
            hashlib.sha256((ROOT / "LICENSE").read_bytes().replace(b"\r\n", b"\n")).hexdigest(),
            "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
        )
        for path in (
            "NOTICE",
            "apps/aerial-book-builder/public/licenses/Manrope-OFL.txt",
            "apps/aerial-book-builder/public/licenses/jsqr.txt",
            "scripts/release/companion/dbfread-LICENSE.txt",
        ):
            self.assertGreater((ROOT / path).stat().st_size, 100)

    def test_workflow_cases_refer_to_available_sources(self):
        cases = json.loads((ROOT / "docs/quality/public-workflows.json").read_bytes())
        self.assertTrue(cases)
        for row in cases:
            path = (ROOT / row["test"]).resolve()
            self.assertTrue(path.is_relative_to(ROOT) and path.is_file(), row["test"])
            self.assertTrue(row["steps"] and row["case"].strip())

    @unittest.skipUnless((ROOT / ".git").exists(), "Index check requires a Git checkout")
    def test_private_inputs_are_untracked(self):
        raw = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
        names = [name for name in raw.decode().split("\0") if name]
        self.assertIn("README.md", names)
        invalid = [name for name in names if local_input(name)]
        self.assertEqual(invalid, [], "Review local inputs before including them in source.")


if __name__ == "__main__":
    unittest.main(verbosity=2)
