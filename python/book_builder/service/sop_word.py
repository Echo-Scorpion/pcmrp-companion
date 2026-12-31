"""Editable copies of exact, approved Procedures. Never open Word on the service."""

import base64
from datetime import UTC, datetime
from io import BytesIO

from PIL import Image, ImageOps
from pydantic import Field

from .api_contract import Revision
from .lean_instructions import detail
from .lean_procedures import Language, ProcedureQuery
from .lean_values import LeanConflict, LeanLabel, LeanResponse
from .sop_formatting import SopMarks, marked_text
from .sop_media import retained_bytes
from .sop_values import SopPaper


class SopWordQuery(ProcedureQuery):
    revision: Revision
    language: Language
    expected_current: Revision
    held: bool
    serial: LeanLabel | None = None
    paper: SopPaper | None = None


class SopWord(LeanResponse):
    procedure_id: str
    revision: Revision
    language: Language | None = Field(default=None, exclude_if=lambda value: value is None)
    data: str


def _code(grid):
    """Rasterize exactly the approved station grid with its four-module quiet zone."""
    side = len(grid) + 8
    bitmap = Image.new("L", (side, side), 255)
    for y, line in enumerate(grid, 4):
        for x, module in enumerate(line, 4):
            if module == "1":
                bitmap.putpixel((x, y), 0)
    data = BytesIO()
    bitmap.resize((side * 8, side * 8), Image.Resampling.NEAREST).save(data, format="PNG")
    return data


def _formatted(document, text: str, marks: SopMarks, prefix: str = ""):
    if not marks:
        document.add_paragraph(prefix + text)
        return
    paragraph = document.add_paragraph(prefix)
    source = marked_text(text)
    offset = 0
    for mark in marks:
        if mark.start > offset:
            paragraph.add_run(source[offset : mark.start])
        offset = mark.start + len(mark.text)
        run = paragraph.add_run(source[mark.start : offset])
        run.bold = mark.style in ("bold", "both")
        run.italic = mark.style in ("italic", "both")
    if offset < len(source):
        paragraph.add_run(source[offset:])


def _image(document, data, width, height):
    from docx.shared import Inches

    with Image.open(BytesIO(data)) as original:
        w, h = original.size
        if original.mode not in ("L", "RGB") or original.getexif():
            # Office versions differ in how they apply a phone's rotation tags.
            image = ImageOps.exif_transpose(original)
            w, h = image.size
            image.info.pop("exif", None)
            converted = BytesIO()
            if original.format == "JPEG":
                image.convert("RGB").save(converted, format="JPEG", quality=94)
            else:
                image.convert("RGBA").save(converted, format="PNG")
            data = converted.getvalue()
    ratio = min(width / w, height / h)
    return document.add_picture(BytesIO(data), width=Inches(w * ratio), height=Inches(h * ratio))


def _approved_header(header, content, reference):
    """One-off layout settings cannot add or replace a reviewed company mark."""
    brand = content.paper.brand if content.paper else None
    if brand is None:
        header.text = f"UTEM    /    {reference}"
        return
    if brand.logo:
        badge = _image(header.add_run(), base64.b64decode(brand.logo.data), 0.85, 0.24)
        badge._inline.docPr.set("descr", brand.logo.alt)
        header.add_run("  ")
    if brand.name:
        header.add_run(brand.name + "    /    ")
    header.add_run(reference)


def _utc_date(timestamp):
    at = datetime.fromisoformat(timestamp)
    return (at.astimezone(UTC) if at.tzinfo else at).date().isoformat()


# Only printed prompts are localized here. The procedure and notes retain their approved text.
_LABELS = {
    "good": ("Good", "Correcto", "Conforme"),
    "bad": ("Bad", "Incorrecto", "Non conforme"),
    "video": ("Watch video in Procedures", "Ver vídeo en Procedures", "Voir la vidéo dans Procedures"),
    "pass": ("Pass / Fail", "Cumple / No cumple", "Conforme / Non conforme"),
    "confirm": ("☐ Confirm", "☐ Confirmar", "☐ Confirmer"),
    "text": ("Written result", "Resultado escrito", "Résultat écrit"),
    "revision": ("Revision", "Revisión", "Révision"),
    "approved": ("Approved", "Aprobado", "Approuvé"),
    "footer": (
        "Editable copy. Check the approved revision before use.",
        "Copia editable. Verifique la revisión aprobada.",
        "Copie modifiable. Vérifiez la révision approuvée avant utilisation.",
    ),
    "current": ("Current revision", "Revisión vigente", "Révision en vigueur"),
    "held": ("Hold. Stop work.", "En espera. Deténgase.", "Opération bloquée. Arrêtez le travail."),
    "scan": ("Scan for current", "Versión vigente", "Scanner pour la version en vigueur"),
    "critical": ("Critical", "Crítico", "Critique"),
    "warning": ("Warning", "Advertencia", "Avertissement"),
    "part": ("part", "pieza", "pièce"),
    "expected": ("Expected result", "Resultado esperado", "Résultat attendu"),
    "review": ("Review", "Revisar", "À réviser"),
    "photo": ("Attach a photo.", "Adjunte una foto.", "Joignez une photo."),
    "sign": ("Performed by", "Realizado por", "Réalisé par"),
    "date": ("Date", "Fecha", "Date"),
    "job": ("Job", "Trabajo", "Travail"),
    "operation": ("Operation", "Operación", "Opération"),
    "serial": ("Serial", "Serie", "Série"),
    "check": ("Required check", "Verificación obligatoria", "Contrôle obligatoire"),
    "exceptions": ("Exceptions", "Excepciones", "Exceptions"),
    "step": ("Step", "Paso", "Étape"),
    "steps": ("Steps", "Pasos", "Étapes"),
    "author": ("Author", "Autor", "Auteur"),
    "unnamed": ("Name unavailable", "Nombre no disponible", "Nom indisponible"),
    "signatures": ("Signatures", "Firmas", "Signatures"),
    "review_by": ("Review by", "Revisar antes del", "À vérifier avant le"),
    "signed": ("Signed by", "Firmado por", "Signé par"),
    "supplement": (
        "Cover notes · Follow the numbered steps.",
        "Notas de portada · Siga los pasos numerados.",
        "Notes de couverture · Suivez les étapes numérotées.",
    ),
    "original": (
        "Cover notes are only available in the original language",
        "Notas de portada disponibles solo en el idioma original",
        "Notes de couverture disponibles uniquement dans la langue d’origine",
    ),
    "history": ("Earlier approvals", "Aprobaciones anteriores", "Approbations antérieures"),
    "history_code": ("Revision history", "Historial de revisiones", "Historique des révisions"),
    "raised": ("Date raised", "Fecha de creación", "Date de création"),
    "saved": ("Revision saved", "Revisión guardada", "Révision enregistrée"),
    "history_more": (
        "See Procedures for the full history.",
        "Consulte el historial completo en Procedures.",
        "Consultez l’historique complet dans Procedures.",
    ),
    "pinned": ("Linked revision", "Revisión vinculada", "Révision associée"),
    "training": (
        "This revision requires reassessment of linked skills.",
        "Esta revisión exige reevaluar las competencias vinculadas.",
        "Cette révision exige une réévaluation des compétences associées.",
    ),
}


def _media(connection, doc, step, local, paper, labels):
    roles = {"show": "", "good": labels["good"], "bad": labels["bad"]}
    width, height = (6, 4 if paper.orientation == "landscape" else 5.5) if paper.full_images else (3.8, 3)
    if step.photo:
        _image(doc, base64.b64decode(step.photo.data), width, height)
        caption = local.captions[0] if local.captions else step.photo.alt
        doc.add_paragraph(" · ".join(filter(None, (roles[step.photo_role or "show"], caption))), style="Caption")
    for n, media in enumerate(step.media, int(step.photo is not None)):
        caption = local.captions[n] if local.captions else media.alt
        if media.duration_ms:
            label = labels["video"]
            doc.add_paragraph(f"{label} · {media.duration_ms / 1000:g} s · {caption}", style="Caption")
        else:
            _image(doc, retained_bytes(connection, media), width, height)
            doc.add_paragraph(" · ".join(filter(None, (roles[media.role], caption))), style="Caption")


def _check(step, local, labels):
    check = step.check
    if check.kind == "measure":
        return f"{check.minimum} – {check.maximum} {check.unit}"
    if check.kind == "choice":
        return " / ".join(local.choices or check.options)
    return labels[check.kind]


def _changed_revision(info, link):
    return next(
        (
            item.revision
            for item in info["links_changed"]
            if item.procedure_id == link.procedure_id and item.revision != link.revision
        ),
        None,
    )


def _cover(document, info, local, language, labels):
    from docx.shared import Inches, Pt

    content = info["content"]
    # Layout overrides may add a cover but never supply procedure text.
    notes = content.paper.cover_notes if content.paper else None
    if notes and language == notes.language:
        document.add_heading(labels["supplement"], level=2)
        for item in sorted(notes.sections, key=lambda s: s.position):
            paragraph = document.add_paragraph()
            paragraph.add_run(item.heading).bold = True
            if item.quote:
                paragraph.add_run(f" · {labels['step']} {item.quote.step}").italic = True
            paragraph.add_run("\n" + item.text)
    elif notes:
        document.add_paragraph(f"{labels['original']} ({notes.language}).")

    if content.requires_reverification:
        document.add_paragraph(labels["training"])
    past = [
        row
        for row in info["history"]
        if row.status == "approved"
        and row.procedure_id == content.procedure_id
        and int(row.revision) < int(info["selected"].revision)
    ]
    if past:
        document.add_heading(labels["history"], level=2)
        for row in past[:3]:
            document.add_paragraph(
                f"{labels['revision']} {row.revision} · {_utc_date(row.changed_at)} · {row.languages[0]} · {row.revision_note}"
            )
    if len(past) > 3 or info.get("next_offset") is not None:
        document.add_paragraph(labels["history_more"])
    if info.get("history_grid"):
        reference = document.add_paragraph()
        reference.paragraph_format.keep_together = True
        reference.add_run().add_picture(_code(info["history_grid"]), width=Inches(0.95))
        reference.add_run(f"   {labels['history_code']} · HISTORY/{content.procedure_id}").bold = True

    document.add_heading(labels["steps"], level=2)
    for number, (step, text) in enumerate(zip(content.steps, local.steps, strict=True), 1):
        row = document.add_paragraph()
        row.paragraph_format.space_after = Pt(3)
        row.paragraph_format.keep_together = True
        row.add_run(f"{number} · {text.title}")
        if step.critical:
            row.add_run(" · " + labels["critical"]).bold = True
        if step.link:
            key = f"{step.link.procedure_id}/{step.link.revision}"
            grid = info.get("link_grids", {}).get(key)
            row.add_run(f"\n{labels['pinned']} · REV/{key}").bold = True
            changed = _changed_revision(info, step.link)
            if changed:
                row.add_run(f" · {labels['review']} → {labels['revision']} {changed}").bold = True
            if grid:
                row.add_run("\n").add_picture(_code(grid), width=Inches(0.95))


def _render(connection, query, info):
    from docx import Document
    from docx.enum.section import WD_ORIENT
    from docx.shared import Inches, RGBColor

    selected, content, current = info["selected"], info["content"], info["current"]
    paper = query.paper or content.paper or SopPaper()
    local = next((t for t in content.translations if t.language == query.language), content)
    index = {"es": 1, "fr": 2}.get(query.language.split("-")[0], 0)
    labels = {key: values[index] for key, values in _LABELS.items()}
    document = Document()
    document.core_properties.author = "UTEM Companion"
    document.core_properties.title = local.title
    section = document.sections[0]
    landscape = paper.orientation == "landscape"
    section.orientation = WD_ORIENT.LANDSCAPE if landscape else WD_ORIENT.PORTRAIT
    section.page_width = Inches(11 if landscape else 8.5)
    section.page_height = Inches(8.5 if landscape else 11)
    section.left_margin = section.right_margin = Inches(0.65)
    palette = {"navy": "16354C", "teal": "006761", "graphite": "3A4148", "burgundy": "822343"}
    for style in ("Title", "Heading 1", "Heading 2"):
        document.styles[style].font.color.rgb = RGBColor.from_string(palette[paper.colour])
    rev = labels["revision"]
    reference = f"{content.procedure_id} · {rev} {selected.revision} · {query.language}"
    header = section.header.paragraphs[0]
    _approved_header(header, content, reference)
    if current.revision != selected.revision:
        header.add_run(f" · {labels['current']} {current.revision}").bold = True
    if info["held"]:
        header.add_run(" · " + labels["held"]).bold = True
    section.header_distance = section.footer_distance = Inches(0.3)
    footer = labels["footer"]
    section.footer.paragraphs[0].text = " · ".join(filter(None, (footer, paper.watermark)))
    document.add_heading(local.title, level=0)
    document.add_paragraph(
        " · ".join(
            filter(
                None,
                (
                    reference,
                    content.station,
                    content.part_number,
                    content.occurrence,
                ),
            )
        )
    )
    context = [
        f"{labels['job']} {query.job}" if query.job else None,
        f"{labels['operation']} {query.operation_id}" if query.operation_id else None,
        query.operation or content.operation,
        f"{labels['serial']} {query.serial}" if query.serial else None,
    ]
    if any(context):
        document.add_paragraph(" · ".join(filter(None, context)))
    document.add_paragraph(
        f"{labels['approved']} {_utc_date(selected.changed_at)} · {content.language} · {content.revision_note}"
    )
    if info.get("raised_on") and info.get("saved_on"):
        document.add_paragraph(f"{labels['raised']} {info['raised_on']} · {labels['saved']} {info['saved_on']}")
    status = []
    if selected.review_on:
        status.append(f"{labels['review_by']} {selected.review_on}")
    if selected.signoffs:
        status.append(f"{labels['signatures']} {selected.approvals}/{selected.signoffs}")
    if status:
        document.add_paragraph(" · ".join(status))
    if current.revision != selected.revision:
        document.add_paragraph(labels["current"] + " · " + current.revision, style="Heading 2")
    if info["held"]:
        document.add_paragraph(labels["held"], style="Heading 2")
    if paper.cover and info.get("author"):
        document.add_paragraph(f"{labels['author']} · {info.get('author_name') or labels['unnamed']}")
    for reviewer in info["reviews"]:
        document.add_paragraph(
            f"{labels['signed']} · {reviewer.reviewer_name or labels['unnamed']} · {reviewer.reviewed_at}"
            + (" · " + reviewer.note if reviewer.note else "")
        )
    document.add_picture(_code(info["grid"]), width=Inches(1))
    document.add_paragraph("SOP/" + content.procedure_id + " · " + labels["scan"], style="Caption")
    if paper.cover:
        _cover(document, info, local, query.language, labels)
    for number, (step, text) in enumerate(zip(content.steps, local.steps, strict=True), 1):
        flag = " · " + labels["critical"] if step.critical else ""
        heading = document.add_heading(f"{number} · {text.title}{flag}", level=1)
        if (number == 1 and paper.cover) or (number > 1 and (number - 1) % paper.steps_per_page == 0):
            heading.paragraph_format.page_break_before = True
        if text.warning:
            document.add_paragraph().add_run(labels["warning"] + " · " + text.warning).bold = True
        _formatted(document, text.instruction, text.instruction_marks)
        if step.planned_seconds or step.seconds_per_part:
            unit = labels["part"]
            document.add_paragraph(f"{step.planned_seconds or 0} s + {step.seconds_per_part or 0} s/{unit}")
        for field in text.fields:
            document.add_paragraph().add_run(field.label).bold = True
            _formatted(document, field.text, field.marks)
        _media(connection, document, step, text, paper, labels)
        _formatted(document, text.expected, text.expected_marks, labels["expected"] + " · ")
        if step.link:
            prefix = labels["review"]
            changed = _changed_revision(info, step.link)
            suffix = f" · {prefix} → {changed}" if changed else ""
            document.add_paragraph(
                f"REV/{step.link.procedure_id}/{step.link.revision} · {rev} {step.link.revision}{suffix}"
            )
        if step.check:
            document.add_paragraph(
                labels["check"] + " · " + _check(step, text, labels) + "    ___________________________"
            )
        if step.require_photo:
            document.add_paragraph(labels["photo"])
    document.add_paragraph(f"{labels['sign']} ____________________  {labels['date']} __________")
    document.add_paragraph(f"{labels['exceptions']} _________________________________________")
    result = BytesIO()
    document.save(result)
    if result.tell() > 11 * 1024 * 1024:
        raise LeanConflict("sop_output")
    return base64.b64encode(result.getvalue()).decode("ascii")


def approved_word(connection, query, info):
    """Produce a copy only for the authorized revision and work state that was previewed."""
    if (
        info["selected"].status != "approved"
        or info["selected"].procedure_id != query.procedure_id
        or info["content"].procedure_id != query.procedure_id
        or info["selected"].revision != query.revision
        or not info["current"]
        or info["current"].revision != query.expected_current
        or info["held"] != query.held
        or query.language not in info["content"].languages()
    ):
        raise LeanConflict("stale_lean")
    return _render(connection, query, info)


def export(connection, actor, query, role):
    info = detail(connection, actor, query, role)
    return {
        "procedure_id": query.procedure_id,
        "revision": query.revision,
        "language": query.language,
        "data": approved_word(connection, query, info),
    }
