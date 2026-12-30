"""Portable module names for the desktop build and the practice browser."""

from pathlib import Path, PureWindowsPath
import unittest


SOURCE = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder/src"
MODULES = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"}


def conflicts(names):
    choices = {}
    for name in names:
        path = PureWindowsPath(name)
        if path.suffix.lower() not in MODULES or path.stem.endswith(".d"):
            continue
        choices.setdefault(path.with_suffix(""), set()).add(str(name))
    return [sorted(names) for names in choices.values() if len(names) > 1]


class WindowsModules(unittest.TestCase):
    def test_extensionless_imports_resolve_to_one_source_across_the_app(self):
        # Case-only distinctions and different TS extensions can coexist on
        # Linux but an extensionless import selects the wrong module on Windows.
        sources = [
            path.relative_to(SOURCE)
            for path in SOURCE.rglob("*")
            if path.suffix.lower() in MODULES and path.is_file()
        ]
        self.assertIn(Path("main.tsx"), sources)
        self.assertEqual(conflicts(sources), [])

    def test_case_and_extension_collisions_in_both_original_panels_are_detected(self):
        for name in ("groupCopy", "companySystems"):
            panel = name[0].upper() + name[1:]
            for ext in MODULES:
                rules = f"one/{name}.ts"
                old = f"one/{panel}{ext}"
                current = f"one/{panel}Panel{ext}"
                with self.subTest(name=name, ext=ext):
                    self.assertEqual(conflicts([old, rules]), [sorted([old, rules])])
                    self.assertEqual(
                        conflicts(
                            [current, rules, f"two/{panel}{ext}", f"one/{name}.d.ts"]
                        ),
                        [],
                    )
