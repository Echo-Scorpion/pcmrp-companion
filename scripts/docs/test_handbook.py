"""Check the source selection, links and generated reference against the checkout."""

import json
import unittest
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

import yaml
from api_reference import build_reference, model_sections, operations
from handbook import REPOSITORY, ROOT, checkout, include, source_url


def local_pages(nav):
    for item in nav:
        for target in item.values():
            if isinstance(target, list):
                yield from local_pages(target)
            elif target.endswith(".md"):
                yield target


class Handbook(unittest.TestCase):
    def test_navigation_lists_each_tracked_page_once(self):
        config = yaml.safe_load(Path(__file__).with_name("handbook.yml").read_text(encoding="utf-8"))
        pages = [path for path in checkout()[0] if include(path) and path.endswith(".md")]
        self.assertCountEqual(local_pages(config["nav"]), pages)

    def test_only_pages_and_reviewed_asset_types_are_copied(self):
        for name in ("README.md", "docs/assets/demo.svg", "docs/assets/panel.png", "docs/assets/handbook.css"):
            self.assertTrue(include(name), name)
        for name in (
            ".github/PULL_REQUEST_TEMPLATE.md",
            "docs/.local/notes.md",
            "../notes.md",
            "/notes.md",
            "docs/assets/data.sqlite",
            "docs/assets/session.log",
            "local.png",
            "scripts/docs/handbook.py",
        ):
            self.assertFalse(include(name), name)

    def test_code_links_keep_revision_query_and_line_number(self):
        paths = {"python/sample input.py"}
        link = "../../python/sample%20input.py?plain=1#L4"
        url = source_url(link, "docs/open-source", paths, "abcd")
        self.assertEqual(url, f"{REPOSITORY}/blob/abcd/python/sample%20input.py?plain=1#L4")

    def test_pages_assets_and_unknown_paths_are_left_for_strict_validation(self):
        paths = {"README.md", "docs/assets/diagram.svg"}
        for link in ("../README.md#here", "assets/diagram.svg", "missing.rs", "#here", "https://example.org"):
            self.assertEqual(source_url(link, "docs", paths, "abcd"), link)


class ApiReference(unittest.TestCase):
    def test_every_operation_and_model_has_a_unique_destination(self):
        with TemporaryDirectory() as temp:
            for surface in ("service", "pilot"):
                base = Path("contracts", surface)
                doc = json.loads((ROOT / base / "openapi.json").read_bytes())
                nav = build_reference(ROOT, Path(temp), surface, surface.title())
                routes = [op["operationId"] for methods in doc["paths"].values() for op in methods.values()]
                models = list(doc["components"]["schemas"])
                self.assertEqual(len(set(map(str.lower, routes))), len(routes))
                self.assertEqual(len(set(map(str.lower, models))), len(models))
                headings = Counter()
                for page in local_pages(nav):
                    lines = (Path(temp) / page).read_text(encoding="utf-8").splitlines()
                    prefix = "### " if page.endswith("reference.md") else "## "
                    headings.update(line.removeprefix(prefix) for line in lines if line.startswith(prefix))
                self.assertEqual(headings, Counter(routes + models))

    def test_preview_and_command_show_different_requirements(self):
        doc = json.loads((ROOT / "contracts/service/openapi.json").read_bytes())
        text = "\n".join(operations(doc, "Service", model_sections(doc["components"]["schemas"])))
        self.assertIn("`POST /schedule/command` · **Command**", text)
        self.assertNotIn("`POST /schedule/preview` · **Command**", text)
        self.assertIn("[SchedulePreview](models/schedule.md#schedulepreview)", text)
        self.assertIn("`409` · [ScheduleProblem](models/schedule.md#scheduleproblem)", text)

    def test_large_model_families_share_a_page_independent_of_input_order(self):
        names = ["Column", "Context"] + [f"CourseItem{n}" for n in range(24)]
        sections = model_sections(names)
        self.assertEqual(sections, model_sections(reversed(names)))
        self.assertEqual(sections["CourseItem1"], "Course")
        self.assertEqual(sections["Context"], "C")
        with self.assertRaisesRegex(ValueError, "Unsupported model name"):
            model_sections(["../outside"])

    def test_missing_model_fails_the_build(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            directory = root / "contracts/pilot"
            directory.mkdir(parents=True)
            (directory / "openapi.json").write_text(
                '{"components":{"schemas":{}},"paths":{"$ref":"#/components/schemas/Unknown"}}', encoding="utf-8"
            )
            with self.assertRaisesRegex(ValueError, "Unknown"):
                build_reference(root, root / "out", "pilot", "Pilot")
