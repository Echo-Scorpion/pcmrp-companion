"""The scan must find each printed Code 128 in the original case."""

import unittest

from scan_kanban_labels import require_counts


class ReadBackTests(unittest.TestCase):
    def test_label_text_or_one_of_two_labels_cannot_establish_success(self):
        code = b"BRKT/a-5.01"
        for count in (1, 2):
            require_counts([code] * count, count)
            for values in (
                [code] * (count - 1),
                [code] * (count + 1),
                [code.upper()] * count,
                [code[:-1]] * count,
                [b"KB/BIN-24/2"] * count,
            ):
                with (
                    self.subTest(expected=count, actual=values),
                    self.assertRaises(ValueError),
                ):
                    require_counts(values, count)
