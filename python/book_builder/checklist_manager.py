"""Production checklist template fill with PDF overlay or Word COM.

Uses an explicit registry (not fuzzy matching) because checklist filenames
combine multiple models with inconsistent separators.

Two paths:
  - PDF overlay (fast): pre-converted PDF templates stamped via reportlab + pypdf.
  - Word COM (fallback): python-docx replaces serial/model text while preserving
    other content, then Word exports the filled document to PDF.
"""

import io
import json
import logging
import os
import re
import time
from pathlib import Path

logger = logging.getLogger("sidecar")

# Explicit model-to-checklist mapping (from design doc)
# Values are the base filename without extension — .pdf is preferred, .docx is fallback
CHECKLIST_REGISTRY: dict[str, str] = {
    "UTLN35A": "UTLN35A & UVN35A Production Checklist",
    "UVN35A": "UTLN35A & UVN35A Production Checklist",
    "UTLN41": "UTLN41 & UTLN46 Production Checklist",
    "UTLN46": "UTLN41 & UTLN46 Production Checklist",
    "UTLI35A": "UTLI35A & UVI35A Production Checklist",
    "UVI35A": "UTLI35A & UVI35A Production Checklist",
    "UTLI41A": "UTLI41A & UTLI46A Production Checklist",
    "UTLI46A": "UTLI41A & UTLI46A Production Checklist",
    "UVI35B": "UVI35B & UTLI35B Production Checklist",
    "UTLI35B": "UVI35B & UTLI35B Production Checklist",
    "UJI": "UJI & UJN Production Checklist",
    "UJN": "UJI & UJN Production Checklist",
    "UTN": "UTN & UTI Production Checklist",
    "UTI": "UTN & UTI Production Checklist",
    "ARP": "UTLN35A & UVN35A Production Checklist",
    "ASC": "UTLN35A & UVN35A Production Checklist",
    "ASP": "UTLN35A & UVN35A Production Checklist",
}

# Serial number overlay coordinates (x, y in points from bottom-left of page).
# Maps PDF template base filename -> (x, y). Default used when template not listed.
SERIAL_POSITIONS: dict[str, tuple[float, float]] = {
    "UTLN35A & UVN35A Production Checklist": (400, 740),
    "UTLN41 & UTLN46 Production Checklist": (400, 740),
    "UTLI35A & UVI35A Production Checklist": (400, 740),
    "UTLI41A & UTLI46A Production Checklist": (400, 740),
    "UVI35B & UTLI35B Production Checklist": (400, 740),
    "UJI & UJN Production Checklist": (400, 740),
    "UTN & UTI Production Checklist": (400, 740),
}
DEFAULT_SERIAL_POSITION = (400, 740)

# Hardcoded example values baked into each .docx template that need replacing.
# "serial" = the old UTEM S/N value; "model" = the old Model Number value (Pattern B only).
TEMPLATE_DEFAULTS: dict[str, dict[str, str]] = {
    "UTLN35A & UVN35A Production Checklist": {"serial": "UTLN34088"},
    "UTLN41 & UTLN46 Production Checklist": {"serial": "UTLN34070"},
    "UTLI35A & UVI35A Production Checklist": {"serial": "UVI34044"},
    "UTLI41A & UTLI46A Production Checklist": {"serial": "UTLI34081"},
    "UVI35B & UTLI35B Production Checklist": {"serial": "UTLI34043"},
    "UJI & UJN Production Checklist": {"serial": "UJI34060", "model": "UJN3416"},
    "UTN & UTI Production Checklist": {"serial": "UTI34034", "model": "UTI3424"},
}


class ChecklistManager:
    def __init__(self, templates_path: str):
        self.templates_path = Path(templates_path)

    @staticmethod
    def base_filename(model_prefix: str) -> str | None:
        """Look up the checklist base filename (no extension) for a model prefix.

        Tries exact match first, then progressively shorter prefixes to handle
        model variants like 'UJI4321' matching registry key 'UJI'.
        """
        original = model_prefix.upper()
        key = original
        while key:
            if key in CHECKLIST_REGISTRY:
                # These standalone equipment codes can also begin unrelated words.
                if key in {"ARP", "ASC", "ASP"} and original.removeprefix(key)[:1].isalpha():
                    return None
                return CHECKLIST_REGISTRY[key]
            key = key[:-1]
        return None

    @classmethod
    def source_model(cls, description: str, model_number: str) -> str:
        """Prefer the explicit model, then the leading model or one unambiguous registry token."""
        if cls.base_filename(model_number):
            return model_number
        words = description.split()
        if not words:
            return model_number
        first = words[0].strip("(),.;:[]")
        if cls.base_filename(first):
            return first
        if model_number:
            return model_number
        tokens = {word.strip("(),.;:[]").upper() for word in words}
        matches = tokens.intersection(CHECKLIST_REGISTRY)
        return matches.pop() if len(matches) == 1 else first

    def select_template(self, model_prefix: str) -> tuple[str, Path | None] | None:
        """Resolve the registry and format preference once, without rendering."""
        base_filename = self.base_filename(model_prefix)
        if not base_filename:
            return None
        checklist_dir = self.templates_path / "Production Checklists"
        for extension in (".pdf", ".docx"):
            source = checklist_dir / (base_filename + extension)
            if source.exists():
                return base_filename, source
        return base_filename, None

    def fill_checklist(self, model_prefix: str, serial_number: str, output_dir: str) -> str | None:
        """Fill in a production checklist with serial number and model.

        Prefers PDF overlay (fast, mergeable) when a .pdf template exists.
        Falls back to Word COM fill+export when only .docx is available.

        Returns path to output PDF, or None if no template found.
        """
        return self.fill_selected_checklist(self.select_template(model_prefix), model_prefix, serial_number, output_dir)

    def fill_selected_checklist(
        self,
        selection: tuple[str, Path | None] | None,
        model_prefix: str,
        serial_number: str,
        output_dir: str,
        *,
        data: bytes | None = None,
    ) -> str | None:
        """Render the supplied selection without resolving a newer template."""
        t0 = time.perf_counter()
        if selection is None:
            return None
        base_filename, template = selection
        result = None
        template_used = str(template) if template is not None else None
        if template is not None:
            if template.suffix.lower() == ".pdf":
                result = self._stamp_pdf(template, base_filename, serial_number, output_dir, data=data)
            else:
                result = self._fill_docx(template, base_filename, serial_number, model_prefix, output_dir, data=data)

        from book_builder.logging_context import get_request_id

        logger.info(
            json.dumps(
                {
                    "event": "checklist_generate",
                    "request_id": get_request_id(),
                    "aerial": serial_number,
                    "template_path": template_used,
                    "output_path": result,
                    "duration_ms": round((time.perf_counter() - t0) * 1000, 1),
                }
            )
        )

        return result

    def _stamp_pdf(
        self, template_pdf: Path, base_filename: str, serial_number: str, output_dir: str, *, data: bytes | None = None
    ) -> str:
        """Stamp serial number onto a PDF template using reportlab overlay + pypdf merge."""
        output_path = os.path.join(output_dir, f"CHECKLIST_{serial_number}.pdf")
        return self.stamp_serial_on_pdf(
            io.BytesIO(data) if data is not None else str(template_pdf),
            serial_number,
            output_path,
            SERIAL_POSITIONS.get(base_filename, DEFAULT_SERIAL_POSITION),
        )

    def _fill_docx(
        self,
        template_path: Path,
        base_filename: str,
        serial_number: str,
        model_prefix: str,
        output_dir: str,
        *,
        data: bytes | None = None,
    ) -> str:
        """Fill .docx template serial/model via python-docx, then export to PDF via Word COM.

        python-docx handles the text replacement reliably (no COM range bugs).
        Word COM is used only for the final .docx → PDF conversion.
        """
        tmp_docx = os.path.join(output_dir, f"CHECKLIST_{serial_number}.docx")
        pdf_path = os.path.join(output_dir, f"CHECKLIST_{serial_number}.pdf")

        defaults = TEMPLATE_DEFAULTS.get(base_filename, {})

        logger.info(
            json.dumps(
                {
                    "event": "checklist_fill_docx",
                    "base_filename": base_filename,
                    "serial_number": serial_number,
                    "model_prefix": model_prefix,
                    "template_path": str(template_path),
                    "defaults": defaults,
                }
            )
        )

        # Step 1: Replace text using python-docx
        from docx import Document

        doc = Document(io.BytesIO(data) if data is not None else str(template_path))
        replacements = {}

        old_serial = defaults.get("serial")
        if old_serial:
            count = self._docx_replace(doc, old_serial, serial_number)
            replacements[old_serial] = count

        old_model = defaults.get("model")
        if old_model and model_prefix:
            count = self._docx_replace(doc, old_model, model_prefix, field_label="Model Number:")
            if count != 1:
                raise ValueError(
                    "Checklist template must contain exactly one Model Number field with its expected value"
                )
            replacements[old_model] = count

        doc.save(tmp_docx)

        logger.info(
            json.dumps(
                {
                    "event": "checklist_text_replaced",
                    "replacements": replacements,
                }
            )
        )

        # Step 2: Convert .docx → PDF via Word COM (no Find/Replace needed)
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        word = None
        wdoc = None
        try:
            # Own an independent instance; never hide or quit the user's Word session.
            word = win32com.client.DispatchEx("Word.Application")
            word.Visible = False
            wdoc = word.Documents.Open(os.path.abspath(tmp_docx))
            wdoc.SaveAs(os.path.abspath(pdf_path), FileFormat=17)  # wdFormatPDF
            wdoc.Close(False)
            wdoc = None
        finally:
            try:
                if wdoc is not None:
                    wdoc.Close(False)
            except Exception:
                pass
            try:
                if word is not None:
                    word.Quit()
            except Exception:
                pass
            del word
            pythoncom.CoUninitialize()

        # Clean up intermediate .docx
        if os.path.exists(tmp_docx):
            os.remove(tmp_docx)

        return pdf_path

    @staticmethod
    def _docx_replace(doc, find_text: str, replace_text: str, *, field_label: str | None = None) -> int:
        """Replace text in a python-docx Document across paragraphs, tables, headers, and footers.

        Handles text split across runs without resetting run content: drawings,
        field markers and unrelated breaks stay in their original XML positions.
        A field label requires exactly one complete field at a paragraph, line
        or tab boundary. Missing/ambiguous fields return zero without editing.
        """
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn

        if not find_text:
            return 0
        field_pattern = (
            re.compile(r"(?:^|[\t\r\n])[ \t]*" + re.escape(field_label) + r"[ \t]*(?P<value>[^\t\r\n]*)")
            if field_label is not None
            else None
        )
        count = 0
        field_count = 0
        visited = set()
        edits = []

        def _collect_paragraph(paragraph):
            nonlocal count, field_count
            # Merged table cells can expose the same physical paragraph twice.
            if paragraph._p in visited:
                return
            visited.add(paragraph._p)
            if field_pattern is None and find_text not in paragraph.text:
                return
            # Match the same visible text as Run.text, retaining each XML node.
            # Other children (pictures, fields, etc.) must never be rewritten.
            nodes = [
                node
                for run in paragraph.runs
                for node in run._r.xpath("w:br | w:cr | w:noBreakHyphen | w:ptab | w:t | w:tab")
            ]
            original = [str(node) for node in nodes]
            joined = "".join(original)
            matches = []
            if field_pattern is not None:
                for field in field_pattern.finditer(joined):
                    field_count += 1
                    if field["value"].rstrip(" ") == find_text:
                        matches.append(field.start("value"))
            else:
                idx = joined.find(find_text)
                while idx != -1:
                    matches.append(idx)
                    idx = joined.find(find_text, idx + len(find_text))

            count += len(matches)
            if matches:
                edits.append((nodes, original, matches))

        # Collect first, so an ambiguous field never changes any paragraph.
        for p in doc.paragraphs:
            _collect_paragraph(p)
        for table in doc.tables:
            for row in table.rows:
                for cell in row.cells:
                    for p in cell.paragraphs:
                        _collect_paragraph(p)
        for section in doc.sections:
            for header in (section.header, section.first_page_header, section.even_page_header):
                if header and not header.is_linked_to_previous:
                    for p in header.paragraphs:
                        _collect_paragraph(p)
            for footer in (section.footer, section.first_page_footer, section.even_page_footer):
                if footer and not footer.is_linked_to_previous:
                    for p in footer.paragraphs:
                        _collect_paragraph(p)

        if field_pattern is not None and (field_count != 1 or count != 1):
            return 0
        if find_text == replace_text:
            return count
        for nodes, original, matches in edits:
            values = list(original)
            # Right-to-left edits keep earlier offsets valid even when the new
            # serial has a different length or contains the old serial itself.
            for idx in reversed(matches):
                end = idx + len(find_text)
                char_pos = 0
                for index, text in enumerate(original):
                    node_end = char_pos + len(text)
                    if char_pos < end and idx < node_end:
                        start_offset = max(0, idx - char_pos)
                        end_offset = min(len(text), end - char_pos)
                        insertion = replace_text if char_pos <= idx else ""
                        values[index] = values[index][:start_offset] + insertion + values[index][end_offset:]
                    char_pos = node_end
            for node, old, value in zip(nodes, original, values, strict=True):
                if value == old:
                    continue
                if node.tag == qn("w:t") and not any(char in value for char in "\t\n\r"):
                    node.text = value
                    if value.strip() != value:
                        node.set(qn("xml:space"), "preserve")
                else:
                    # Use python-docx's tab/newline mapping only on a new run,
                    # then replace this matched node, never the existing run.
                    replacement = OxmlElement("w:r")
                    replacement.text = value
                    for child in list(replacement):
                        node.addprevious(child)
                    node.getparent().remove(node)

        return count

    @staticmethod
    def stamp_serial_on_pdf(
        template_pdf_path: str, serial_number: str, output_path: str, position: tuple[float, float] | None = None
    ) -> str:
        """Standalone function to stamp a serial number onto any PDF template.

        Args:
            template_pdf_path: Path to the source PDF template.
            serial_number: Serial number text to overlay.
            output_path: Path for the stamped output PDF.
            position: (x, y) coordinates in points from bottom-left. Defaults to (400, 740).

        Returns:
            The output_path of the created PDF.
        """
        from pypdf import PdfReader, PdfWriter
        from reportlab.lib.pagesizes import letter
        from reportlab.pdfgen import canvas

        x, y = position or DEFAULT_SERIAL_POSITION

        overlay_buf = io.BytesIO()
        c = canvas.Canvas(overlay_buf, pagesize=letter)
        c.setFont("Helvetica-Bold", 12)
        c.drawString(x, y, serial_number)
        c.save()
        overlay_buf.seek(0)

        overlay_reader = PdfReader(overlay_buf)
        overlay_page = overlay_reader.pages[0]

        # Clone template into writer, then merge overlay onto each page
        writer = PdfWriter(clone_from=template_pdf_path)
        for page in writer.pages:
            page.merge_page(overlay_page)

        with open(output_path, "wb") as f:
            writer.write(f)

        return output_path
