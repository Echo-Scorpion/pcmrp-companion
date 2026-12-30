import os
import tempfile
from pathlib import Path

import pytest

pytest.importorskip("reportlab", reason="reportlab required for PDF list tests")

from book_builder.pdf_generator import generate_bom_comments, generate_master_bom, generate_shipout_list
from pcmrp.models import AerialInfo, BomNode, TicketType


@pytest.fixture
def output_dir(tmp_path):
    with tempfile.TemporaryDirectory(dir=tmp_path) as directory:
        yield directory


def test_pdf_cleanup_only_retires_the_owned_directory(tmp_path, request):
    sibling = tmp_path / "retained.pdf"
    sibling.write_bytes(b"keep")

    def after_output_teardown():
        assert list(tmp_path.iterdir()) == [sibling]
        assert sibling.read_bytes() == b"keep"

    # Pytest runs finalizers in reverse order. Register this check before acquiring the fixture.
    request.addfinalizer(after_output_teardown)
    directory = Path(request.getfixturevalue("output_dir"))
    assert directory.parent == tmp_path
    (directory / "sections").mkdir()
    (directory / "sections" / "front.pdf").write_bytes(b"new")


@pytest.fixture
def bom_tree():
    """A BOM tree with variety: shorts, shipouts, comments."""
    return [
        BomNode(
            "701502",
            "STR, MAIN FRAME",
            "",
            "A",
            0,
            1,
            1,
            0,
            0,
            "A",
            "WLD",
            "EA",
            "0001",
            "",
            1,
            TicketType.WELD,
            children=[
                BomNode(
                    "023878",
                    "CHANNEL 5.0X05.74",
                    "",
                    "",
                    1,
                    4,
                    4,
                    12,
                    12,
                    "P",
                    "STLK",
                    "FT",
                    "0001",
                    "Cut to 48 inches",
                    0,
                    TicketType.PURCHASED,
                    [],
                ),
                BomNode(
                    "024112",
                    "ANGLE 2X2X1/4",
                    "",
                    "",
                    1,
                    2,
                    2,
                    0,
                    0,
                    "P",
                    "STLK",
                    "FT",
                    "0002",
                    "",
                    2,
                    TicketType.PURCHASED,
                    [],
                ),
            ],
        ),
        BomNode(
            "701504",
            "BRACKET, SKID",
            "",
            "",
            0,
            2,
            2,
            0,
            0,
            "A",
            "PLT",
            "EA",
            "0002",
            "Use jig #7",
            2,
            TicketType.FAB,
            [],
        ),
        BomNode(
            "500600",
            "SHIPOUT, HARDWARE KIT",
            "",
            "",
            0,
            1,
            1,
            5,
            5,
            "P",
            "SHIP",
            "EA",
            "0003",
            "",
            0,
            TicketType.PURCHASED,
            [],
        ),
        BomNode(
            "500601",
            "MANUAL, OPERATORS",
            "",
            "",
            0,
            1,
            1,
            10,
            10,
            "P",
            "SHIP",
            "EA",
            "0004",
            "",
            0,
            TicketType.PURCHASED,
            [],
        ),
    ]


@pytest.fixture
def aerial():
    return AerialInfo("UTLN34088", "UTLN46", "014381", "UTE001", "027529", "Equipment Innovators", "UTLN46")


def test_generate_master_bom(bom_tree, aerial, output_dir):
    path = generate_master_bom(bom_tree, aerial, output_dir)
    assert os.path.exists(path) and os.path.getsize(path) > 0


def test_generate_master_bom_includes_bom_comments(bom_tree, aerial, output_dir):
    from pypdf import PdfReader

    path = generate_master_bom(bom_tree, aerial, output_dir)
    reader = PdfReader(path)
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    assert "Use jig #7" in text


def test_generate_shipout_list(bom_tree, aerial, output_dir):
    path = generate_shipout_list(bom_tree, aerial, output_dir)
    assert os.path.exists(path) and os.path.getsize(path) > 0


def test_generate_shipout_list_honors_title_override(bom_tree, aerial, output_dir):
    from pypdf import PdfReader

    path = generate_shipout_list(
        bom_tree,
        aerial,
        output_dir,
        title_override="SHIPOUT LIST - SO 015596 - 2 Kits",
        subtitle_override="Parent Aerial: UTLN34089",
    )
    text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
    assert "SHIPOUT LIST - SO 015596 - 2 Kits" in text
    assert "Parent Aerial: UTLN34089" in text


def test_generate_bom_comments(bom_tree, aerial, output_dir):
    path = generate_bom_comments(bom_tree, aerial, output_dir)
    assert os.path.exists(path) and os.path.getsize(path) > 0
