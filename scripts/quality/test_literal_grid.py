"""Only literal, unambiguous workspace scenarios can supply distinct evidence."""

import unittest
from pathlib import Path

from defect_properties import literal_titles


FILE = Path("apps/aerial-book-builder/tests/e2e/workspaceBackCases.ts")
STEM = (
    "Workspace Back restores Inventory checks, search, scroll and an open "
    "where-used after an absent parent "
)
TITLE = STEM + "(${width}, ${reducedMotion}) @unattended"
SOURCE = (
    """  for (const { width, height, reducedMotion } of [
    { width: 1440, height: 720, reducedMotion: 'reduce' },
    { width: 1024, height: 680, reducedMotion: 'reduce' },
    { width: 1440, height: 720, reducedMotion: 'no-preference' },
  ] as const) {
    test(`%s`, async ({ page }) => {});
  }"""
    % TITLE
)


class LiteralGrid(unittest.TestCase):
    def test_workspace_back_has_three_exact_titles_in_source_order(self):
        self.assertEqual(
            literal_titles(FILE, SOURCE, TITLE),
            [
                STEM + "(1440, reduce) @unattended",
                STEM + "(1024, reduce) @unattended",
                STEM + "(1440, no-preference) @unattended",
            ],
        )

    def test_ambiguous_or_computed_scenarios_cannot_supply_evidence(self):
        for fault, original, replacement in (
            ("duplicate key", "height: 720", "height: 720, height: 800"),
            # The second row still has a different height, absent from the title.
            ("duplicate title", "width: 1024", "width: 1440"),
            ("escaped value", "'reduce'", r"'re\u0064uce'"),
            ("variable", "width: 1024", "width: viewport"),
            ("expression", "height: 680", "height: 340 * 2"),
            ("unknown substitution", "${width}", "${size}"),
            ("computed substitution", "${width}", "${width + 1}"),
            ("alias", "width, height,", "width, height: h,"),
            ("array hole", "'reduce' },", "'reduce' },,"),
            ("extra statement", "    test(", "    if (!height) continue;\n    test("),
        ):
            with self.subTest(fault=fault):
                self.assertIn(original, SOURCE)
                source = SOURCE.replace(original, replacement, 1)
                title = TITLE.replace(original, replacement, 1)
                with self.assertRaises(ValueError):
                    literal_titles(FILE, source, title)
