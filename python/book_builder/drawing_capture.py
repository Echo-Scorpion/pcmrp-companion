"""Retain one generation run's Catalog-selected drawing resources."""

from collections.abc import Callable, Iterable
from dataclasses import asdict, replace
from pathlib import Path

from book_builder.document_artifact import capture_pdf
from book_builder.production_catalog import DrawingProblem, PrintPart, PrintResolution


class DrawingCapture:
    """Resolve and capture all selected drawings before any packet is rendered."""

    def __init__(
        self,
        parts: Iterable[PrintPart],
        resolve: Callable[[Iterable[PrintPart]], tuple[PrintResolution, ...]],
        run_dir: str,
    ):
        parts = tuple(dict.fromkeys(parts))
        selected = resolve(parts)
        files = {}
        self._resolutions = {}
        for part, resolution in zip(parts, selected, strict=True):
            retained_paths = []
            for source in resolution.files:
                key = Path(source).resolve()
                if key not in files:
                    path, artifact = capture_pdf(source, Path(run_dir) / "drawing_resources")
                    files[key] = {"source": source, "path": path, "artifact": artifact}
                retained_paths.append(files[key]["path"])
            self._resolutions[part] = replace(resolution, files=tuple(retained_paths))
        self.manifest = {"version": 1, "files": list(files.values())}

    def resolve_many(self, parts: Iterable[PrintPart]) -> tuple[PrintResolution, ...]:
        """Return only previously captured selections; never read a newer source."""
        return tuple(self._resolutions[part] for part in parts)

    def prepared_state(self) -> dict:
        return {
            "manifest": self.manifest,
            "selections": [
                {"part": asdict(part), "resolution": asdict(resolution)}
                for part, resolution in self._resolutions.items()
            ],
        }

    @classmethod
    def from_selections(cls, selections, files):
        captured = cls.__new__(cls)
        captured.manifest = {"version": 1, "files": files}
        captured._resolutions = dict(selections)
        return captured

    @classmethod
    def from_prepared(cls, state: dict):
        captured = cls.__new__(cls)
        captured.manifest = state["manifest"]
        captured._resolutions = {}
        for selection in state["selections"]:
            value = selection["resolution"]
            captured._resolutions[PrintPart(**selection["part"])] = PrintResolution(
                part_number=value["part_number"],
                files=tuple(value["files"]),
                exclusion=value["exclusion"],
                problems=tuple(DrawingProblem(**problem) for problem in value["problems"]),
            )
        return captured
