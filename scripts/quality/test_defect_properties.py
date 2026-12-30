"""Properties for the defect-to-test ledger itself. Only source-linked runnable cases count."""

import json
import tempfile
import unittest
from pathlib import Path

from defect_properties import audit, discover, evidence, fix_rows


def mutation(original, **changes):
    return {**original, **changes}


class DefectLedger(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.props = self.base / "docs/quality/properties"
        self.props.mkdir(parents=True)
        self.case = self.base / "test_demand.py"
        self.case.write_text(
            "def test_stock():\n    for n in range(100):\n        assert net(n, n) == 0\n",
            encoding="utf-8",
        )
        self.record = {
            "property": "On-hand equal to demand leaves no material to order.",
            "domain": "All whole quantities in the closed interval [0, 99].",
            "method": "exhaustive",
            "test": "test_demand.py",
            "case": "test_stock",
            "ids": ["01234567", "gh:19"],
        }
        self.commits = [
            {
                "sha": sha.ljust(40, "0"),
                "subject": title,
                "files": ["test_demand.py"],
                "landed": merged,
            }
            for sha, title, merged in [
                ("01234567", "fix: net stock (#19)", True),
                ("97654321", "fix: net stock (#19)", False),
                ("abcdefab", "feat: inventory", True),
                ("0000000a", "test: prevent incorrect stock", True),
            ]
        ]
        self.issues = [
            {
                "number": 19,
                "title": "Net stock",
                "labels": [{"name": "bug"}],
                "state": "CLOSED",
            },
            {"number": 34, "title": "Audit", "labels": [], "state": "OPEN"},
        ]
        self.catalog = discover(self.commits, self.issues)

    def ledger(self, *entries):
        (self.props / "orders.json").write_text(json.dumps(entries), encoding="utf-8")
        return audit(self.base, self.catalog)

    def test_source_is_read_once_per_path_and_only_for_this_audit(self):
        import os
        from unittest.mock import patch

        import defect_properties

        sibling = mutation(
            self.record, property="A retry retains the requested quantity."
        )
        before = self.case.stat()
        with patch.object(
            defect_properties, "source_file", wraps=defect_properties.source_file
        ) as inspect:
            self.assertEqual(len(self.ledger(self.record, sibling)), 2)
            self.assertEqual(inspect.call_count, 1)
            original = self.case.read_bytes()
            self.case.write_bytes(original.replace(b"test_stock", b"test_stale"))
            os.utime(self.case, ns=(before.st_atime_ns, before.st_mtime_ns))
            with self.assertRaisesRegex(ValueError, "0 active cases"):
                self.ledger(self.record)
            self.assertEqual(inspect.call_count, 2)

    def test_prefix_lookup_matches_a_full_search_at_both_edges_and_in_the_middle(self):
        revisions = [f"{n:08x}" + "a" * 32 for n in (0, 1, 3, 0xFFFFFFFF)]
        revisions.extend(["00000003" + x * 32 for x in ("b", "c")])
        self.catalog = dict.fromkeys(reversed(revisions))
        for short in (
            "00000000",
            "00000001",
            "00000002",
            "00000003",
            "00000004",
            "fffffffe",
            "ffffffff",
            "00000003b",
            "00000003c",
            "00000003d",
            "00000003" + "c" * 32,
        ):
            matches = [rev for rev in revisions if rev.startswith(short)]
            claim = mutation(self.record, ids=[short])
            with self.subTest(short=short):
                if len(matches) == 1:
                    self.assertEqual(self.ledger(claim)[0]["ids"], matches)
                else:
                    with self.assertRaisesRegex(
                        ValueError, "ambiguous" if matches else "unknown"
                    ):
                        self.ledger(claim)

    def test_conflicting_evidence_in_another_report_fails_in_both_orders(self):
        self.case.write_text(
            "@pytest.mark.parametrize('n', [1, 3])\ndef test_stock(n): assert n in (1, 3)\n",
            encoding="utf-8",
        )
        claims = self.ledger(self.record)
        first = self.base / "first.xml"
        second = self.base / "second.xml"
        sample = '<testcase file="test_demand.py" name="test_stock[{}]">{}</testcase>'
        first.write_text(
            "<testsuite>" + sample.format(1, "") + "</testsuite>", encoding="utf-8"
        )
        for value, result, ok in (
            (1, "", False),
            (3, "", True),
            (3, "<failure/>", False),
            (3, "<error/>", False),
            (3, "<skipped/>", False),
        ):
            second.write_text(
                "<testsuite>" + sample.format(value, result) + "</testsuite>",
                encoding="utf-8",
            )
            for pair in ([first, second], [second, first]):
                self.assertEqual(bool(evidence(pair, claims)), ok)
        first.write_text(
            "<testsuite>"
            + sample.format(1, "")
            + sample.format(3, "")
            + "</testsuite>",
            encoding="utf-8",
        )
        for state in ("failure", "error", "skipped"):
            second.write_text(
                "<testsuite>" + sample.format(3, f"<{state}/>") + "</testsuite>",
                encoding="utf-8",
            )
            for pair in ([first, second], [second, first]):
                self.assertFalse(evidence(pair, claims))

    def test_scope_count_cannot_hide_one_missing_case_or_duplicate_a_link(self):
        from defect_properties import coverage_by_scope

        backup = mutation(self.record, property="A retry keeps the original quantity.")
        claims = self.ledger(self.record, backup)
        optional = {
            **claims[0],
            "scope": "planner",
            "case": "test_new_rule",
            "ids": [],
        }
        sibling = {**claims[0], "case": "test_quantity", "ids": [claims[0]["ids"][0]]}
        everything = [*claims, sibling, optional]
        passed = {(self.record["test"], self.record["case"])}
        rows = fix_rows(self.catalog, everything, passed)
        for order in (everything, everything[::-1]):
            totals = coverage_by_scope(rows, order, passed)
            self.assertEqual(
                totals["orders"],
                {
                    "properties": 3,
                    "passed": 2,
                    "cases": 2,
                    "cases_passed": 1,
                    "landed": 1,
                    "landed_verified": 0,
                    "issues": 1,
                    "issues_verified": 1,
                },
            )
            self.assertEqual(totals["planner"]["properties"], 1)
            self.assertEqual(totals["planner"]["passed"], 0)
            self.assertEqual(totals["planner"]["landed"], 0)
        passed.add((self.record["test"], "test_quantity"))
        updated = coverage_by_scope(
            fix_rows(self.catalog, everything, passed), everything, passed
        )
        self.assertEqual(updated["orders"]["landed_verified"], 1)
        self.assertEqual(updated["orders"]["cases_passed"], 2)
        self.assertEqual(updated["planner"]["passed"], 0)

    def test_mapping_never_counts_short_and_long_names_twice_or_shares_credit_between_commits(
        self,
    ):
        for length in range(8, 41):
            first = self.commits[0]["sha"]
            rows = fix_rows(
                self.catalog,
                self.ledger(mutation(self.record, ids=[first[:length], "gh:19"])),
            )
            self.assertEqual(len(rows), 4)
            self.assertEqual(
                {row["id"] for row in rows if row["cases"]}, {first, "gh:19"}
            )
            self.assertEqual(
                {row["kind"] for row in rows}, {"landed", "other-ref", "issue", "clue"}
            )
            self.assertFalse(any(row["verified"] for row in rows))

    def test_ambiguous_stale_unknown_or_duplicate_identifiers_cannot_gain_credit(self):
        first = self.commits[0]["sha"]
        for ids in [
            ["0123456"],
            ["deadbeef"],
            ["gh:1"],
            ["gh:019"],
            ["GH:19"],
            [19],
            [None],
            "gh:19",
            ["gh:19", "gh:19"],
            [first, first[:9]],
            ["01234567\n"],
        ]:
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                self.ledger(mutation(self.record, ids=ids))
        self.catalog = discover(
            [*self.commits, mutation(self.commits[0], sha="01234567e".ljust(40, "0"))],
            self.issues,
        )
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            self.ledger(self.record)

    def test_proactive_properties_survive_without_fabricating_a_historical_fix(self):
        props = self.ledger(mutation(self.record, ids=[]))
        self.assertEqual(len(props), 1)
        self.assertFalse(any(row["cases"] for row in fix_rows(self.catalog, props)))
        self.assertEqual([], fix_rows(self.catalog, props, kinds={"unrecognized"}))

    def test_missing_non_executable_or_escaping_tests_are_rejected(self):
        for path in [
            "",
            "README.md",
            "does-not-exist.ts",
            "docs/../test_demand.py",
            "C:/private/tests.py",
            "//server/work/test.py",
            "../test_demand.py",
            "tmp/test.py",
            "a\\..\\test_demand.py",
        ]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.ledger(mutation(self.record, test=path))
        for text in [
            "# def test_stock(): pass",
            "def test_stock_other(): pass",
            "def test_stock(): pass",
            "def helper():\n    def test_stock(): assert quantity == expected",
            "def test_stock():\n    ...",
            "def test_stock():\n    @pytest.mark.parametrize('n',[0])\n    def test_nested(n): assert n == 0",
            "def test_stock():\n    async def check(): assert False",
            "def test_stock():\n    class TestInner:\n        def test_inner(self): assert False",
            "def test_stock():\n    'docstring'",
            "def test_stock(): assert False\ndef test_stock(): assert True",
            "@pytest.mark.skip\ndef test_stock(): assert False",
        ]:
            self.case.write_text(text + "\n", encoding="utf-8")
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.ledger(self.record)

    def test_browser_routes_cannot_hide_a_live_registration_or_reveal_a_comment(self):
        title = "Capture a practice tab"
        test = f"test('{title}', async () => {{}});"
        filename = "chrome.browser.mjs"
        path = self.base / filename
        item = mutation(self.record, test=filename, case=title)
        for quote in ('"', "'", "\x60"):
            for glob in ("**/*", "https://example.invalid/*", "images/*"):
                route = f"await page.route({quote}{glob}{quote}, handler);"
                with self.subTest(quote=quote, glob=glob):
                    path.write_text("\n".join([route, test, route]), encoding="utf-8")
                    self.assertEqual(len(self.ledger(item)), 1)
                    for hidden in (f"/*\n{test}\n*/", f"// {test}"):
                        path.write_text(
                            "\n".join([route, hidden, route]), encoding="utf-8"
                        )
                        with self.assertRaises(ValueError):
                            self.ledger(item)

    def test_a_test_name_inside_a_comment_is_not_a_test_registration(self):
        for filename, name, source in [
            (
                "supply.spec.ts",
                "full supply",
                "test('full supply', () => { expect(net(1,1)).toBe(0); });",
            ),
            (
                "stock.rs",
                "test_stock",
                "#[test]\nfn test_stock() { assert_eq!(net(1,1), 0); }",
            ),
            (
                "inventory.Tests.ps1",
                "full supply",
                "It 'full supply' { Get-Net 1 1 | Should -Be 0 }",
            ),
        ]:
            file = self.base / filename
            entry = mutation(self.record, test=filename, case=name)
            for prefix in ["//", "  // ", "  # ", "/* "]:
                file.write_text(
                    prefix + source.replace("\n", " ") + " */", encoding="utf-8"
                )
                with (
                    self.subTest(filename=filename, prefix=prefix),
                    self.assertRaises(ValueError),
                ):
                    self.ledger(entry)
            file.write_text(source, encoding="utf-8")
            self.assertEqual(len(self.ledger(entry)), 1)

    def test_invalid_bounds_and_assumed_methods_are_not_evidence(self):
        for field in ["property", "domain", "case", "test", "method"]:
            for broken in [None, 2, False, " ", [], {}]:
                with (
                    self.subTest(field=field, value=broken),
                    self.assertRaises(ValueError),
                ):
                    self.ledger(mutation(self.record, **{field: broken}))
        for method in ["proved", "worked", "example", "pass"]:
            with self.assertRaises(ValueError):
                self.ledger(mutation(self.record, method=method))

    def test_vitest_classname_matches_a_full_relative_path_and_never_a_basename(self):
        root = "apps/aerial-book-builder/src/service/"
        linked = {"test": root + "report.test.ts", "case": "two bins"}
        fixture = self.base / "ui.xml"
        for path in (
            "src/service/report.test.ts",
            "src\\service\\report.test.ts",
            linked["test"],
        ):
            for title in ("two bins", "Report > two bins"):
                with self.subTest(path=path, title=title):
                    good = f'<testcase classname="{path}" name="{title}"/>'
                    fixture.write_text(
                        f"<testsuite>{good}</testsuite>", encoding="utf-8"
                    )
                    self.assertEqual(
                        evidence([fixture], [linked]), {(linked["test"], "two bins")}
                    )
                    bad = good.replace("/>", "><skipped/></testcase>")
                    fixture.write_text(
                        f"<testsuite>{good}{bad}</testsuite>", encoding="utf-8"
                    )
                    self.assertFalse(evidence([fixture], [linked]))
        for path in (
            "report.test.ts",
            "other/report.test.ts",
            "../src/service/report.test.ts",
        ):
            fixture.write_text(
                f'<testsuite><testcase classname="{path}" name="two bins"/></testsuite>',
                encoding="utf-8",
            )
            self.assertFalse(evidence([fixture], [linked]))

    def _scenario_ledger(self, grid):
        path = "apps/aerial-book-builder/tests/e2e/stockCases.ts"
        title = "Review ${scenario} stock @unattended"
        source = self.base / path
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_text(
            f"for (const scenario of {grid}) {{\n"
            f"  test(`{title}`, async () => {{ await reviewStock(scenario); }});\n"
            "}\n",
            encoding="utf-8",
        )
        return self.ledger(mutation(self.record, test=path, case=title)), (path, title)

    def test_readonly_scenario_list_still_requires_every_failure_mode(self):
        choices = "['capacity', 'unavailable']"
        expected, _ = self._scenario_ledger(choices)
        actual, _ = self._scenario_ledger(choices + " as const")
        self.assertEqual(actual, expected)
        self.assertEqual(actual[0]["variants"], 2)
        for invalid in (
            "['capacity', 'capacity'] as const",
            "['capacity', nextReason] as const",
            "['capacity', 'unavailable'] as string[]",
        ):
            with self.subTest(source=invalid), self.assertRaises(ValueError):
                self._scenario_ledger(invalid)

    def test_scenario_evidence_requires_every_exact_title_from_the_right_file(self):
        claims, key = self._scenario_ledger("""[
          'available',
          "on hold",
          'reserved',
        ]""")
        titles = [
            "Review available stock @unattended",
            "Review on hold stock @unattended",
            "Review reserved stock @unattended",
        ]

        def row(name, body="", path="tests/e2e/stockCases.ts"):
            return f'<testcase file="{path}" name="{name}">{body}</testcase>'

        def report(name, rows):
            path = self.base / name
            path.write_text(
                "<testsuite>" + "".join(rows) + "</testsuite>", encoding="utf-8"
            )
            return path

        with self.subTest(literal_placeholder=True):
            self.assertFalse(evidence([report("literal.xml", [row(key[1])])], claims))
        with self.subTest(complete=True):
            full = report("full.xml", [row(title) for title in titles])
            self.assertEqual(evidence([full], claims), {key})
        for missing in titles:
            rest = [row(title) for title in titles if title != missing]
            partial = report("partial.xml", rest)
            for replacement in (
                [],
                rest,
                [rest[0]],
                [row(key[1])],
                [row(missing, "<skipped/>")],
                [row(missing, path="other/stockCases.ts")],
                [row(missing + " extra")],
            ):
                with self.subTest(missing=missing, replacement=replacement):
                    other = report("other.xml", replacement)
                    self.assertFalse(evidence([partial, other], claims))
            with self.subTest(completed_by=missing):
                final = report("final.xml", [row(missing)])
                self.assertEqual(evidence([partial, final], claims), {key})

    def test_each_list_needs_every_named_variant_from_the_correct_source(self):
        path = "src/retention.test.ts"
        file = self.base / path
        file.parent.mkdir()
        title = "forget pending form on %s"
        file.write_text(
            "it.each([\n 'offline', \"disabled\", 'new employee',\n])(\n"
            f"  '{title}', async (loss) => {{ await review(loss); }});\n",
            encoding="utf-8",
        )
        claims = self.ledger(mutation(self.record, test=path, case=title))
        names = [title % value for value in ("offline", "disabled", "new employee")]
        self.assertEqual(claims[0]["titles"], names)
        self.assertEqual(claims[0]["variants"], 3)

        def emit(run, items, owner=path):
            target = self.base / f"report-{run}.xml"
            rows = "".join(
                f'<testcase classname="{owner}" name="Forms &gt; {name}">{body}</testcase>'
                for name, body in items
            )
            target.write_text(f"<testsuite>{rows}</testsuite>", encoding="utf-8")
            return target

        key = (path, title)
        for omit, missing in enumerate(names):
            partial = emit("a", [(t, "") for i, t in enumerate(names) if i != omit])
            for item in (
                (names[omit - 1], ""),
                (title, ""),
                (missing + " old", ""),
                (missing, "<failure/>"),
                (missing, "<skipped/>"),
            ):
                with self.subTest(missing=missing, substitute=item):
                    bad = emit("b", [item])
                    self.assertFalse(evidence([partial, bad], claims))
            other = emit("other", [(missing, "")], "src/else.test.ts")
            self.assertFalse(evidence([partial, other], claims))
            final = emit("c", [(missing, "")])
            self.assertEqual(evidence([partial, final], claims), {key})
            failed = emit("d", [(missing, "<failure/>")])
            self.assertFalse(evidence([partial, final, failed], claims))

    def test_vitest_each_rejects_unsafe_ambiguous_or_disabled_cases(self):
        path = "src/retention.test.ts"
        file = self.base / path
        file.parent.mkdir()
        title = "drop on %s"

        def check(code, name=title):
            file.write_text(code, encoding="utf-8")
            return self.ledger(mutation(self.record, test=path, case=name))

        row = "test.each(['hidden', 'lost'] as const)('drop on %s', (reason) => use(reason));"
        self.assertEqual(check(row)[0]["titles"], ["drop on hidden", "drop on lost"])
        for invalid in (
            row.replace("test.each", "test.skip.each"),
            row.replace("test.each", "test.only.each"),
            row.replace("['hidden', 'lost']", "cases"),
            row.replace("'lost'", "value"),
            row.replace("'lost'", "'hidden'"),
            row.replace("'lost'", "' hidden'"),
            row.replace("'lost'", "'lo' + 'st'"),
            row.replace("'lost'", "['lost']"),
            row.replace("'lost'", "'lo\\x73t'"),
            row.replace("['hidden', 'lost']", "[]"),
            "// " + row,
            "/*\n" + row + "\n*/",
            row + "\n" + row,
            row + "\ntest('drop on lost', () => other());",
            row + "\nit('drop on %s', () => other());",
        ):
            with self.subTest(source=invalid), self.assertRaises(ValueError):
                check(invalid)
        for invalid in ("drop on %s / %s", "drop on %s %d", "drop on %%s"):
            with self.subTest(title=invalid), self.assertRaises(ValueError):
                check(row.replace(title, invalid), name=invalid)

    def test_each_rows_cover_the_displayed_bom_state_and_revision(self):
        path = "src/report.test.ts"
        file = self.base / path
        file.parent.mkdir()

        def rows(body, title="use %s draft %d"):
            file.write_text(
                f"it.each([\n{body}\n] as const)(\n"
                f"  '{title}', (mode, draft, expected) => inspect(mode, draft, expected));",
                encoding="utf-8",
            )
            return self.ledger(mutation(self.record, test=path, case=title))[0]

        cases = rows("['captured', 4, 0], ['captured', 5, 5], ['draft', 4, 4],")
        self.assertEqual(
            cases["titles"],
            ["use captured draft 4", "use captured draft 5", "use draft draft 4"],
        )
        self.assertEqual(cases["variants"], 3)
        self.assertEqual(
            rows("['Wear gloves.', 'Use guantes.', ''],", "%s means %s")["titles"],
            ["Wear gloves. means Use guantes."],
        )
        for invalid in (
            "['draft', 4, 4],['draft', 4, 0]",
            "['draft', 4, 4],['other', 0]",
            "['draft']",
            "['draft', '4', 4]",
            "['draft', 4, compute()]",
            "['draft', 04, 4]",
            "[mode, 4, 4]",
            "['draft', 9007199254740992, 4]",
            "['draft', 4, 4],,['other', 4, 0]",
        ):
            with self.subTest(rows=invalid), self.assertRaises(ValueError):
                rows(invalid)

    def test_viewport_proof_needs_each_distinct_numeric_pair(self):
        path = "apps/aerial-book-builder/tests/e2e/stockCases.ts"
        title = "Replace stock at ${width}px @unattended"
        source = self.base / path
        source.parent.mkdir(parents=True, exist_ok=True)

        def read(rows, binding="width, height"):
            source.write_text(
                f"for (const [{binding}] of [\n{rows}\n]) {{\n"
                f"  test(`{title}`, async () => {{ await review(width, height); }});\n"
                "}\n",
                encoding="utf-8",
            )
            return self.ledger(mutation(self.record, test=path, case=title))

        props = read(" [1366, 768],\n [1024, 690],")
        report = self.base / "viewport.xml"
        for widths, complete in (
            ([1024], False),
            ([1366, 1366], False),
            ([1024, 1440], False),
            ([1024, 1366], True),
        ):
            with self.subTest(widths=widths):
                cases = "".join(
                    f'<testcase file="{path}" name="Replace stock at {width}px @unattended"/>'
                    for width in widths
                )
                report.write_text(f"<testsuite>{cases}</testsuite>", encoding="utf-8")
                self.assertEqual(
                    evidence([report], props), {(path, title)} if complete else set()
                )
        for rows in (
            "[800, 600], [800, 700]",
            "[800, chooseHeight()]",
            "[800, 600 + 1]",
            "[800, 600, 400]",
            "[800]",
            "[0800, 600]",
            "[800, 1e4]",
            "[9007199254740993, 600]",
            "[800, 600],, [1024, 690]",
        ):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                read(rows)
        for binding in ("width, width", "height, extra", "width, height = 768"):
            with self.subTest(binding=binding), self.assertRaises(ValueError):
                read("[800, 600]", binding)

    def test_scenario_audit_rejects_dynamic_computed_and_duplicate_grids(self):
        for grid in (
            "loadScenarios()",
            "['available', nextScenario]",
            "['available', 'on' + ' hold']",
            """['available', "available"]""",
        ):
            with self.subTest(grid=grid), self.assertRaises(ValueError):
                self._scenario_ledger(grid)

    def test_a_different_python_module_cannot_supply_misleading_evidence(self):
        props = self.ledger(self.record)
        path = self.base / "suite.xml"
        for module in (
            "test_demand.hidden",
            "tests.test_demand",
            "test_demand2",
            "test_demand.TestCase.nested",
        ):
            path.write_text(
                f'<testsuite><testcase classname="{module}" name="test_stock"/></testsuite>',
                encoding="utf-8",
            )
            self.assertFalse(evidence([path], props))

    def test_imported_backend_grid_must_pass_every_fault_even_after_duplicate_results(
        self,
    ):
        folder = self.base / "python/tests"
        folder.mkdir(parents=True)
        (folder / "test_publication.py").write_text(
            'raise RuntimeError("analysis must not import code")\n'
            '@pytest.fixture(params=["sqlite", "postgres"])\n'
            "def publication_backends(request): return request.param\n"
            "@pytest.fixture(params=[5,6,7], autouse=True)\n"
            "def unrelated(request): return request.param",
            encoding="utf-8",
        )
        item = mutation(self.record, test="python/tests/test_recovery.py")
        case = folder / "test_recovery.py"
        shared = (
            "from tests.test_publication import publication_backends as storage\n"
            "@pytest.fixture\n"
            "def service(storage): return storage\n"
        )
        case.write_text(
            shared
            + '@pytest.mark.parametrize("boundary", ["stage", "publication", "history"])\n'
            + '@pytest.mark.parametrize("committed", [False, True])\n'
            + "def test_stock(service, committed, boundary): assert recovers(service, committed, boundary)",
            encoding="utf-8",
        )
        claims = self.ledger(item)
        self.assertEqual(claims[0]["variants"], 12)
        xml = self.base / "both.xml"

        def run(rows):
            xml.write_text(
                "<testsuite>" + "".join(rows) + "</testsuite>", encoding="utf-8"
            )
            return bool(evidence([xml], claims))

        tests = [
            f'<testcase classname="tests.test_recovery" name="test_stock[{db}-{n}]"></testcase>'
            for db in ("sqlite", "postgres")
            for n in range(6)
        ]
        self.assertTrue(run(tests))
        self.assertFalse(run(tests[:6] * 2))
        for i, row in enumerate(tests):
            incomplete = tests[:i] + tests[i + 1 :]
            self.assertFalse(run(incomplete))
            self.assertFalse(run(incomplete + [row.replace("</", "<failure/></", 1)]))
        case.write_text(
            shared
            + '@pytest.mark.parametrize("storage", ["memory"])\n'
            + "def test_stock(storage, service): assert recovers(service)",
            encoding="utf-8",
        )
        self.assertEqual(self.ledger(item)[0]["variants"], 1)

    def test_ledger_does_not_follow_imports_into_application_data_or_external_packages(
        self,
    ):
        folder = self.base / "python/tests"
        folder.mkdir(parents=True)
        (folder / "test_local.py").write_text(
            "from external.test_support import unrelated\n"
            "from application import stock\n"
            "from data.pcmrp_copy.test_store import records\n"
            "def test_stock(): assert stock.checked()",
            encoding="utf-8",
        )
        item = mutation(self.record, test="python/tests/test_local.py")
        self.assertEqual(self.ledger(item)[0]["variants"], 1)
        (folder / "test_local.py").write_text(
            "from tests.test_missing import storage\n"
            "def test_stock(storage): assert storage.safe()",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "missing test"):
            self.ledger(item)

    def test_every_profile_must_cover_each_failure_even_when_a_fixture_is_reused(self):
        self.case.write_text(
            'raise RuntimeError("never import test sources")\n'
            '@pytest.fixture(name="bundle", params=["pilot", "companion"])\n'
            "def setup_files(request): return request.param\n"
            "@pytest.fixture\n"
            "def client(bundle): return Client(bundle)\n"
            '@pytest.mark.parametrize("fault", ["alias", "replace", "edit"])\n'
            "def test_stock(bundle, client, fault): assert client.refuses(fault)",
            encoding="utf-8",
        )
        claims = self.ledger(self.record)
        self.assertEqual(claims[0]["variants"], 6)
        report = self.base / "variants.xml"

        def accepted(rows):
            report.write_text(
                "<testsuite>"
                + "".join(
                    f'<testcase file="test_demand.py" name="test_stock[{key}]">{body}</testcase>'
                    for key, body in rows
                )
                + "</testsuite>",
                encoding="utf-8",
            )
            return bool(evidence([report], claims))

        full = [
            (f"{profile}-{fault}", "")
            for profile in ("pilot", "companion")
            for fault in ("alias", "replace", "edit")
        ]
        self.assertTrue(accepted(full))
        self.assertFalse(accepted(full[:3] * 2))
        for missing, (key, _) in enumerate(full):
            others = full[:missing] + full[missing + 1 :]
            with self.subTest(variant=key):
                self.assertFalse(accepted(others))
                self.assertFalse(accepted(others + others[:1]))
                self.assertFalse(accepted(others + [(key, "<failure/>")]))

    def test_transitive_and_automatic_fixtures_count_once_and_ignore_unused_grids(self):
        self.case.write_text(
            '@pytest.fixture(params=["a", "b"])\n'
            "def supplier(request): return request.param\n"
            "@pytest.fixture(params=(1, 2, 3), autouse=True)\n"
            "def policy(request, supplier): return request.param\n"
            "@pytest.fixture(params=unknown_profiles())\n"
            "def unused(request): return request.param\n"
            "def test_stock(): assert balance() >= 0",
            encoding="utf-8",
        )
        self.assertEqual(self.ledger(self.record)[0]["variants"], 6)

    def test_dynamic_fixture_grid_needs_an_explicit_reviewed_count(self):
        self.case.write_text(
            "@pytest.fixture(params=profiles())\n"
            "def company(request): return request.param\n"
            '@pytest.mark.parametrize("qty", [1, 2, 3])\n'
            "def test_stock(company, qty): assert company.available(qty)",
            encoding="utf-8",
        )
        for record in (self.record, mutation(self.record, variants=4)):
            with self.assertRaisesRegex(ValueError, "variants"):
                self.ledger(record)
        self.assertEqual(
            self.ledger(mutation(self.record, variants=6))[0]["variants"], 6
        )

    def test_direct_argument_and_usefixtures_do_not_multiply_shadowed_profiles(self):
        self.case.write_text(
            "@pytest.fixture(params=(1, 2, 3))\n"
            "def qty(request): return request.param\n"
            '@pytest.fixture(params=["red", "blue"])\n'
            "def supplier(request): return request.param\n"
            '@pytest.mark.usefixtures("supplier")\n'
            '@pytest.mark.parametrize("qty", [4, 5])\n'
            "def test_stock(qty): assert available(qty)",
            encoding="utf-8",
        )
        self.assertEqual(self.ledger(self.record)[0]["variants"], 4)

    def test_class_and_indirect_grids_preserve_dependencies_but_replace_defaults(self):
        self.case.write_text(
            "@pytest.fixture(params=(1, 2, 3))\n"
            "def kind(request): return request.param\n"
            '@pytest.mark.parametrize("size", [1, 2])\n'
            "class TestPurchase:\n"
            "    @pytest.fixture(params=(1, 2, 3))\n"
            "    def sku(self, request, kind): return request.param, kind\n"
            '    @pytest.mark.parametrize("sku", ["x", "y"], indirect=["sku"])\n'
            "    def test_stock(self, size, sku): assert can_order(size, sku)",
            encoding="utf-8",
        )
        self.assertEqual(self.ledger(self.record)[0]["variants"], 12)

    def test_defaulted_arguments_and_direct_overrides_do_not_pull_in_dependencies(self):
        self.case.write_text(
            "@pytest.fixture(params=(1, 2))\n"
            "def kind(request): return request.param\n"
            "@pytest.fixture(params=(1, 2, 3))\n"
            "def sku(request, kind): return request.param, kind\n"
            '@pytest.mark.parametrize("sku", ["a"])\n'
            "def test_stock(sku, kind=None): assert can_order(sku)",
            encoding="utf-8",
        )
        self.assertEqual(self.ledger(self.record)[0]["variants"], 1)

    def test_stacked_parameters_need_the_whole_grid_even_across_reports(self):
        self.case.write_text(
            '@pytest.mark.parametrize("buyer", ["a", "b"])\n'
            '@pytest.mark.parametrize("amount", [1, 2, 3])\n'
            "def test_stock(buyer, amount): assert quantity(buyer) == amount",
            encoding="utf-8",
        )
        claims = self.ledger(self.record)

        def run(name, cases):
            report = self.base / name
            report.write_text(
                "<testsuite>"
                + "".join(
                    f'<testcase file="test_demand.py" name="test_stock[{value}]"/>'
                    for value in cases
                )
                + "</testsuite>",
                encoding="utf-8",
            )
            return report

        full = [f"{amount}-{buyer}" for amount in (1, 2, 3) for buyer in "ab"]
        for missing in full:
            reduced = run("partial.xml", [v for v in full if v != missing])
            repeat = run("repeated.xml", [v for v in full if v != missing])
            with self.subTest(missing=missing):
                self.assertFalse(evidence([reduced, repeat], claims))
                complete = run("final.xml", [missing])
                self.assertTrue(evidence([reduced, repeat, complete], claims))

    def test_external_parameters_need_an_explicit_size_without_running_test_code(self):
        self.case.write_text(
            '@pytest.mark.parametrize("part", load_cases())\n'
            "def test_stock(part): assert quantity(part) >= 0",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "variants"):
            self.ledger(self.record)
        for wrong in (0, None, -1, 3.5, True):
            with (
                self.subTest(value=wrong),
                self.assertRaisesRegex(ValueError, "variants"),
            ):
                self.ledger(mutation(self.record, variants=wrong))
        claims = self.ledger(mutation(self.record, variants=2))
        report = self.base / "counts.xml"
        for size in (1, 2, 3):
            report.write_text(
                "<testsuite>"
                + "".join(
                    f'<testcase file="test_demand.py" name="test_stock[{i}]"/>'
                    for i in range(size)
                )
                + "</testsuite>",
                encoding="utf-8",
            )
            self.assertEqual(bool(evidence([report], claims)), size == 2)

    def test_declared_size_cannot_reduce_a_literal_parameter_grid(self):
        self.case.write_text(
            '@pytest.mark.parametrize("part", ("1", "2"))\n'
            "def test_stock(part): assert quantity(part) >= 0",
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "variants"):
            self.ledger(mutation(self.record, variants=1))

    def test_evidence_requires_a_unique_matching_file_and_case_and_all_variants_pass(
        self,
    ):
        properties = self.ledger(self.record)
        raw = '<testcase file="test_demand.py" name="test_stock[0]">{}</testcase>'
        for extra, verified in [
            ("", True),
            (raw.format(""), True),
            (raw.format("<skipped/>"), False),
            (raw.format("<failure/>"), False),
            (raw.format("<error/>"), False),
            (
                raw.replace("test_demand.py", "other/test_demand.py").format(
                    "<error/>"
                ),
                True,
            ),
        ]:
            report = self.base / "results.xml"
            report.write_text(
                "<testsuite>" + raw.format("") + extra + "</testsuite>",
                encoding="utf-8",
            )
            rows = fix_rows(self.catalog, properties, evidence([report], properties))
            self.assertEqual(sum(row["verified"] for row in rows), 2 if verified else 0)
            with self.subTest(extra=extra):
                empty = report.read_text(encoding="utf-8").replace(
                    "test_stock", "test_stock_extra"
                )
                report.write_text(empty, encoding="utf-8")
                self.assertFalse(
                    any(
                        row["verified"]
                        for row in fix_rows(
                            self.catalog, properties, evidence([report], properties)
                        )
                    )
                )

    def test_same_size_pytest_grid_replacement_requires_the_new_ids(self):
        def register(values):
            self.case.write_text(
                f"@pytest.mark.parametrize('value', {values!r})\n"
                "def test_stock(value): assert allowed(value)\n",
                encoding="utf-8",
            )
            return self.ledger(self.record)

        report = self.base / "stock.xml"

        def write(values):
            rows = "".join(
                f'<testcase file="test_demand.py" name="test_stock[{value}]"/>'
                for value in values
            )
            report.write_text(f"<testsuite>{rows}</testsuite>", encoding="utf-8")

        passed = {("test_demand.py", "test_stock")}
        for old, new in (
            ([0, 5], [0, 6]),
            (["bin", "saw"], ["bin", "cut"]),
            ([5], [6]),
        ):
            with self.subTest(old=old, new=new):
                write(old)
                self.assertEqual(evidence([report], register(old)), passed)
                current = register(new)
                self.assertFalse(evidence([report], current))
                write(new[::-1])
                self.assertEqual(evidence([report], current), passed)

    def test_literal_and_explicit_pytest_ids_keep_repeats_and_failures_distinct(self):
        def result(name, *ids, outcome=""):
            path = self.base / name
            rows = "".join(
                f'<testcase classname="test_demand" name="test_stock[{label}]">'
                f"{outcome}</testcase>"
                for label in ids
            )
            path.write_text(f"<testsuite>{rows}</testsuite>", encoding="utf-8")
            return path

        for arguments, left, right in (
            ("[0, 6]", "0", "6"),
            ("[0, 6], ids=['empty', 'full']", "empty", "full"),
            ("[pytest.param(0, id='low'), pytest.param(6, id='high')]", "low", "high"),
            ("[-2, 0], ids=[None, 'even']", "-2", "even"),
            ("[pytest.param(1, id='unit'), 0], ids=['old', 'zero']", "unit", "zero"),
        ):
            with self.subTest(arguments=arguments):
                self.case.write_text(
                    f"@pytest.mark.parametrize('n', {arguments})\n"
                    "def test_stock(n): assert net(n, n) == 0\n",
                    encoding="utf-8",
                )
                claims = self.ledger(self.record)
                partial = result("partial.xml", left, left)
                full = result("full.xml", right, left)
                stale = result("old.xml", left, "retired")
                self.assertFalse(evidence([stale], claims))
                self.assertFalse(evidence([partial, partial], claims))
                self.assertEqual(
                    evidence([partial, full], claims),
                    {("test_demand.py", "test_stock")},
                )
                for state in ("failure", "skipped", "error"):
                    bad = result("bad.xml", right, outcome=f"<{state}/>")
                    for reports in ([full, bad], [bad, full]):
                        with self.subTest(state=state, reports=reports):
                            self.assertFalse(evidence(reports, claims))

    def test_optional_id_lists_and_direct_aliases_match_real_pytest_names(self):
        report = self.base / "stock.xml"

        def verified(labels, claims):
            rows = "".join(
                f'<testcase file="test_demand.py" name="test_stock[{name}]"/>'
                for name in labels
            )
            report.write_text(f"<testsuite>{rows}</testsuite>", encoding="utf-8")
            return bool(evidence([report], claims))

        for prefix, wrapper in (
            ("import pytest", "pytest.param"),
            ("from pytest import param", "param"),
            ("from pytest import param as row", "row"),
            ("import pytest as pt", "pt.param"),
        ):
            for ids in ("None", "[]", "()", "['old', 'six']"):
                for explicit in (True, False):
                    first = f"{wrapper}(0, id='new')" if explicit else "0"
                    second = f"{wrapper}(6)" if explicit else "6"
                    with self.subTest(wrapper=wrapper, ids=ids, explicit=explicit):
                        self.case.write_text(
                            f"import pytest\n{prefix}\n"
                            f"@pytest.mark.parametrize('n', [{first}, {second}], ids={ids})\n"
                            "def test_stock(n): assert n >= 0\n",
                            encoding="utf-8",
                        )
                        claims = self.ledger(self.record)
                        left, right = ("old", "six") if "six" in ids else ("0", "6")
                        self.assertTrue(
                            verified(["new" if explicit else left, right], claims)
                        )
                        self.assertFalse(
                            verified(["old" if explicit else left, "retired"], claims)
                        )
                        if explicit:
                            self.assertFalse(verified(["old", right], claims))
