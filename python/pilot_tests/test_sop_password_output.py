"""Offline interoperability and size limits of a protected procedure download."""

import json
import shutil
import subprocess
from io import BytesIO
from pathlib import Path
from random import Random
from secrets import token_urlsafe

import pytest
from PIL import Image
from pydantic import SecretStr, ValidationError
from pypdf import PdfReader
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from book_builder.service.admission import CONTRACT, ServiceRequest
from book_builder.service.lean_values import LeanConflict
from book_builder.service.sop_protected_pdf import MAX_PROTECTED, SopProtectedQuery, protect


def illustrated(side=38):
    pixels = Image.frombytes("RGB", (side, side), Random(657).randbytes(side * side * 3))
    result = BytesIO()
    page = Canvas(result, pagesize=(360, 450), invariant=1)
    page.setTitle("Synthetic training sheet")
    page.drawString(16, 404, "APPROVED - AUDIT COPY - NOT FOR STATION USE")
    page.drawImage(ImageReader(pixels), 30, 100, width=290, height=290)
    page.showPage()
    page.drawString(25, 330, "Stop and report a damaged clamp.")
    page.drawString(25, 40, "Page 2 of 2 - INS-10")
    page.save()
    return result.getvalue()


def test_each_download_requires_its_own_password_and_retains_every_page():
    raw = illustrated()
    secret = SecretStr(token_urlsafe(22))
    protected, pages = protect(raw, secret)
    assert pages == 2 and protected != raw
    assert protected.startswith(b"%PDF-2.0")
    assert b"/Encrypt" in protected and b"damaged clamp" not in protected
    assert secret.get_secret_value().encode() not in protected
    reader = PdfReader(BytesIO(protected))
    assert reader.is_encrypted
    assert reader.trailer["/Encrypt"]["/Length"] == 256
    assert reader.trailer["/Encrypt"]["/R"] == 6
    assert not reader.decrypt("") and not reader.decrypt(token_urlsafe(22))
    assert reader.decrypt(secret.get_secret_value())
    original = PdfReader(BytesIO(raw))
    assert [p.extract_text() for p in reader.pages] == [p.extract_text() for p in original.pages]
    assert reader.pages[0].images[0].data == original.pages[0].images[0].data
    assert protect(raw, secret)[0] != protected
    assert not original.is_encrypted


@pytest.mark.timeout(90)
def test_independent_offline_reader_shows_the_same_marks_illustrations_and_text(tmp_path):
    """Read saved files in the desktop's independent PDF.js runtime, never a live application."""
    desktop = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder"
    node = shutil.which("node")
    if not node or not (desktop / "node_modules/pdfjs-dist/legacy/build/pdf.mjs").is_file():
        pytest.skip("Install-free interoperability check needs the desktop Node and PDF.js tools")
    raw = illustrated()
    secret = SecretStr(token_urlsafe(22))
    protected, _ = protect(raw, secret)
    original = tmp_path / "original.pdf"
    copy = tmp_path / "offline.pdf"
    original.write_bytes(raw)
    copy.write_bytes(protected)
    from book_builder.service.sop_approval_render import render
    from pilot_tests.test_lean_rules import procedure
    from pilot_tests.test_sop_rules import picture, visual_content

    # Also cover the real approval renderer, its embedded fonts and both examples.
    step = visual_content()
    good, bad = step["media"]
    [audit] = render(
        procedure(steps=[step], translations=[]),
        "7",
        "b" * 64,
        {good["sha256"]: picture()[1], bad["sha256"]: picture("orange")[1]},
    )
    record = tmp_path / "approval.pdf"
    offline = tmp_path / "audit.pdf"
    record.write_bytes(audit.data)
    offline.write_bytes(protect(audit.data, secret)[0])
    # Only the script travels on the command line. Pass the temporary test password on stdin.
    result = subprocess.run(
        [node, "--input-type=module", "-e", _OFFLINE_READER],
        input=json.dumps([str(original), str(copy), str(record), str(offline), secret.get_secret_value()]),
        text=True,
        cwd=desktop,
        capture_output=True,
        timeout=60,
        check=False,
    )
    assert secret.get_secret_value() not in result.stdout + result.stderr
    assert result.returncode == 0, result.stderr
    assert "2 pages and approval verified" in result.stdout


_OFFLINE_READER = """
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {getDocument, PasswordResponses, OPS} from 'pdfjs-dist/legacy/build/pdf.mjs';
const [original, copy, record, offline, key] = JSON.parse(readFileSync(0, 'utf8'));
async function read(file, password) {
  const task = getDocument({
    data: Uint8Array.from(readFileSync(file)), password, useSystemFonts: true, verbosity: 0
  });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; ++i) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({scale: 1.25});
      const surface = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({canvas: surface.canvas, viewport}).promise;
      pages.push({
        text: (await page.getTextContent()).items.map(x => x.str).join(' '),
        picture: (await page.getOperatorList()).fnArray.includes(OPS.paintImageXObject),
        pixels: surface.canvas.toBuffer('image/png')
      });
      doc.canvasFactory.destroy(surface);
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
await assert.rejects(read(copy), {name:'PasswordException', code:PasswordResponses.NEED_PASSWORD});
await assert.rejects(read(copy, key + 'x'), {name:'PasswordException', code:PasswordResponses.INCORRECT_PASSWORD});
const pages = await read(copy, key);
assert.equal(pages.length, 2);
assert.match(pages[0].text, /APPROVED - AUDIT COPY - NOT FOR STATION USE/);
assert(pages[0].picture);
assert.match(pages[1].text, /Stop and report a damaged clamp/);
assert.match(pages[1].text, /Page 2 of 2 - INS-10/);
function identical(output, reference) {
  assert.equal(output.length, reference.length);
  for (const [i, page] of output.entries()) {
    assert.equal(page.text, reference[i].text);
    assert(page.pixels.equals(reference[i].pixels));
  }
}
identical(pages, await read(original));
const audit = await read(offline, key);
identical(audit, await read(record));
const text = audit.map(page => page.text).join(' ');
assert.match(text, /AUDIT ONLY/);
assert.match(text, /DO NOT USE AT STATION/);
assert.match(text, /Critical check/);
assert.match(text, /Flush with the edge/);
assert.match(text, /Overhang/);
assert(audit.some(page => page.picture));
console.log('2 pages and approval verified');
"""


def test_secret_is_write_only_and_malformed_selections_and_passwords_are_rejected():
    key = token_urlsafe(21)
    state = dict(current="2", held=False, archived=False)
    fields = dict(
        expected_context=dict(instance_id="48bcde33-59d9-4829-8d7a-34d95d3801c6", actor_sid="S-1-5-21-1-2-3-8"),
        procedure_id="INS-10",
        revision="1",
        file=dict(language="es", volume=1),
        expected_state=state,
        password=key,
        original_sha256="a" * 64,
    )
    request = SopProtectedQuery.model_validate(fields)
    assert key not in str(request) + repr(request) + request.model_dump_json()
    assert "password" not in request.model_dump()
    envelope = ServiceRequest(
        "POST", "/lean/sop-protected-pdf", json.dumps(fields).encode(), "application/json", CONTRACT, ""
    )
    envelope.validate()
    assert key not in repr(envelope) + str(envelope) + str(envelope.bindings())
    for size in (12, 64):
        assert SopProtectedQuery.model_validate(fields | {"password": "a" * size})
    for value in (None, False, "", "a" * 11, "a" * 65, key + "\n", "\t" + key, key + " ", " " + key, "é" + key):
        with pytest.raises(ValidationError) as error:
            SopProtectedQuery.model_validate(fields | {"password": value})
        assert key not in str(error.value)
    for change in (
        {"file": None},
        {"copy_id": "P" + "C" * 24},
        {"file": None, "copy_id": "P" + "C" * 24},
        {"data": "JVBERi0="},
        {"path": "out.pdf"},
        {"expected_state": state | {"status": "issued"}},
    ):
        with pytest.raises(ValidationError) as error:
            SopProtectedQuery.model_validate(fields | change)
        assert key not in str(error.value)


def test_writer_reserves_room_above_original_illustration_limit():
    raw = illustrated(1492)
    assert 8 * 1024**2 - 64 * 1024 < len(raw) <= 8 * 1024**2
    secret = SecretStr(token_urlsafe(22))
    protected, pages = protect(raw, secret)
    assert pages == 2 and len(protected) <= MAX_PROTECTED
    assert len(PdfReader(BytesIO(protected), password=secret.get_secret_value()).pages) == pages


def test_reject_invalid_already_protected_and_oversize_files_without_returning_a_clear_copy():
    secret = SecretStr(token_urlsafe(22))
    locked, _ = protect(illustrated(), secret)
    for bad in (b"not a PDF", b"%PDF-1.7\n%%EOF", locked, b"%PDF-" + bytes(8 * 1024**2)):
        with pytest.raises(LeanConflict, match="^sop_copy_pdf$"):
            protect(bad, secret)


def test_unusable_password_or_failed_writer_never_falls_back_to_clear_bytes(monkeypatch, caplog):
    from book_builder.service import sop_protected_pdf as output

    raw = illustrated()
    secret = SecretStr(token_urlsafe(22))
    with pytest.raises(LeanConflict, match="^sop_copy_pdf$"):
        protect(raw, SecretStr(""))
    with monkeypatch.context() as patch:
        patch.setattr(output, "MAX_PROTECTED", len(raw))
        with pytest.raises(LeanConflict, match="^sop_copy_pdf$"):
            protect(raw, secret)

    def failure(*args, **kwargs):
        raise RuntimeError(secret.get_secret_value())

    monkeypatch.setattr(output.PdfWriter, "encrypt", failure)
    with pytest.raises(LeanConflict, match="^sop_copy_pdf$") as error:
        protect(raw, secret)
    assert secret.get_secret_value() not in str(error.value) + caplog.text
