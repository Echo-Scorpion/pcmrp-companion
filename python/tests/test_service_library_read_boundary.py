"""Backend retained reads do not import acquisition or PDF parsing machinery."""

import os
import subprocess
import sys
from pathlib import Path


def test_retained_catalog_and_completion_import_without_pdf_or_cloud_clients():
    source = """
import sys
from book_builder.service.library_catalog import LibraryCatalog
from book_builder.service.library_completion import verify_library_completion
from book_builder.service.library import LibraryReadService
from book_builder.service.library_acquisition import LibraryAcquisition
from book_builder.service.host_library import HostLibraryAcquisition
from book_builder.service.library_administration import publish_library
forbidden = {
    'book_builder.document_artifact',
    'book_builder.service.library_generation',
    'book_builder.service.library_graph',
    'book_builder.service.library_certificate',
    'book_builder.service.library_token',
    'book_builder.service.library_worker',
}
assert not forbidden.intersection(sys.modules)
assert not any(name == 'pypdf' or name.startswith('pypdf.') for name in sys.modules)
"""
    environment = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    subprocess.run([sys.executable, "-c", source], env=environment, capture_output=True, check=True, timeout=15)


def test_document_startup_does_not_load_sql_authentication_or_pdf_rendering():
    source = """
import sys
from book_builder.service import document_worker, book_results, book_documents
assert not {"psycopg", "jwt", "pypdf", "docx", "reportlab"}.intersection(sys.modules)
"""
    environment = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    subprocess.run([sys.executable, "-c", source], env=environment, check=True, timeout=30)
