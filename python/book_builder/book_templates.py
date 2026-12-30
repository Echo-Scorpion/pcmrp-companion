"""Select and retain the template resources used by one Production Book run."""

from collections.abc import Callable, Iterable
from pathlib import Path

from book_builder.checklist_manager import ChecklistManager
from book_builder.document_artifact import capture_pdf, read_verified_pdf
from book_builder.docx_artifact import capture_docx, capture_docx_bytes, read_verified_docx
from book_builder.pilot.enrollment_files import write_new

ChecklistConversion = Callable[[bytes, str, str, str], bytes]


def required_checklists(
    templates_path: str | None, models: Iterable[str], *, originals=None
) -> dict[str, tuple[str, Path]]:
    """Resolve requested checklists, rejecting any absent model/template together."""
    manager = ChecklistManager(templates_path) if templates_path else None
    selected = {}
    missing = []
    for model in dict.fromkeys(models):
        if originals is None:
            selection = manager.select_template(model) if manager else None
        else:
            base = ChecklistManager.base_filename(model)
            selection = (base, originals[base][0]) if base in originals else None
        if selection is None or selection[1] is None:
            missing.append(model or "unknown model")
        else:
            selected[model] = (selection[0], selection[1])
    if missing:
        raise ValueError(
            f"Missing Production Checklist template for: {', '.join(missing)}. "
            "Fix the template or deselect Production Checklist."
        )
    return selected


def shortage_template(templates_path: str | None) -> str | None:
    """Select the existing optional shortage sheet; absence keeps generated fallback."""
    if templates_path:
        source = Path(templates_path) / "Shortage list.pdf"
        if source.exists():
            return str(source)
    return None


def audit_template(templates_path: str | None, model: str) -> str | None:
    """Preserve the existing model-specific and shared audit-sheet precedence."""
    if templates_path:
        root = Path(templates_path)
        for source in (
            root / "Production Checklists" / f"{model} Audit Checklist.pdf",
            root / "Production Checklists" / "Audit Checklist.pdf",
            root / f"{model} Audit Checklist.pdf",
            root / "Audit Checklist.pdf",
        ):
            if source.is_file():
                return str(source)
    return None


class BookTemplateCapture:
    """Keep selected files independent of later changes to external templates."""

    def __init__(
        self,
        templates_path: str | None,
        run_dir: str,
        *,
        include_shortage: bool,
        checklist_models=(),
        verified_checklists=None,
    ):
        checklists = required_checklists(templates_path, checklist_models, originals=verified_checklists)
        self.manifest = {"version": 1, "files": []}
        self._files = {}
        self._directory = Path(run_dir) / "template_resources"
        self.shortage_path = None
        source = shortage_template(templates_path) if include_shortage else None
        if source:
            self.shortage_path = self._retain(source)["path"]
        self._manager = ChecklistManager(templates_path or "")
        self._convert_docx = None
        self._checklists = {}
        self._audits = {}
        for model, selection in checklists.items():
            original = verified_checklists[selection[0]][1] if verified_checklists is not None else None
            resource = self._retain(str(selection[1]), docx_bytes=original)
            selection = (selection[0], Path(resource["path"]))
            self._checklists[model] = selection, resource
            audit = audit_template(templates_path, model)
            self._audits[model] = self._retain(audit) if audit else None

    def _retain(self, source: str, *, docx_bytes: bytes | None = None) -> dict:
        key = Path(source).resolve()
        if key not in self._files:
            kind = "docx" if Path(source).suffix.lower() == ".docx" else "pdf"
            capture = capture_docx if kind == "docx" else capture_pdf
            if docx_bytes is None:
                path, artifact = capture(source, self._directory)
            else:
                path, artifact = capture_docx_bytes(docx_bytes, self._directory)
            resource = {"source": source, "path": path, "format": kind, "artifact": artifact}
            self._files[key] = resource
            self.manifest["files"].append(resource)
        return self._files[key]

    def prepared_state(self) -> dict:
        return {
            "manifest": self.manifest,
            "shortage_path": self.shortage_path,
            "checklists": {
                model: {"base": selection[0], "resource": resource}
                for model, (selection, resource) in self._checklists.items()
            },
            "audits": self._audits,
        }

    @classmethod
    def from_prepared(cls, state: dict, convert_docx: ChecklistConversion | None = None):
        captured = cls.__new__(cls)
        captured.manifest = state["manifest"]
        captured.shortage_path = state["shortage_path"]
        captured._manager = ChecklistManager("")
        captured._convert_docx = convert_docx
        captured._checklists = {
            model: ((value["base"], Path(value["resource"]["path"])), value["resource"])
            for model, value in state["checklists"].items()
        }
        captured._audits = state["audits"]
        return captured

    def fill_checklist(self, model: str, serial: str, output_dir: str) -> str | None:
        selection, resource = self._checklists[model]
        read = read_verified_docx if resource["format"] == "docx" else read_verified_pdf
        data = read(resource["path"], resource["artifact"])
        if resource["format"] == "docx" and self._convert_docx is not None:
            from uuid import uuid4

            path = Path(output_dir) / f"checklist-{uuid4().hex}.pdf"
            write_new(path, self._convert_docx(data, selection[0], model, serial))
            return str(path)
        return self._manager.fill_selected_checklist(selection, model, serial, output_dir, data=data)

    def audit(self, model: str) -> tuple[str, bytes] | None:
        resource = self._audits[model]
        if resource is None:
            return None
        return resource["path"], read_verified_pdf(resource["path"], resource["artifact"])
