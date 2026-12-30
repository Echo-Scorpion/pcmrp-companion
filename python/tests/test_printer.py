"""Tests for the printer module (book_builder.printer).

These tests validate the printer module's interface and error handling.
Actual printing tests are Windows-only and require pythonnet + .NET.
"""

import sys
from unittest.mock import MagicMock, patch

import pytest

from book_builder.printer import (
    STAPLE_POSITIONS,
    WPF_DIR,
    _ensure_wpf_path,
)


class TestStaplePositions:
    """Validate the staple positions constant."""

    def test_contains_none(self):
        assert "None" in STAPLE_POSITIONS

    def test_contains_top_left(self):
        assert "StapleTopLeft" in STAPLE_POSITIONS

    def test_contains_top_right(self):
        assert "StapleTopRight" in STAPLE_POSITIONS

    def test_contains_dual_left(self):
        assert "StapleDualLeft" in STAPLE_POSITIONS

    def test_contains_dual_top(self):
        assert "StapleDualTop" in STAPLE_POSITIONS

    def test_five_positions(self):
        assert len(STAPLE_POSITIONS) == 5


class TestEnsureWpfPath:
    """Test the WPF path helper."""

    def test_adds_wpf_dir_to_sys_path(self):
        # Remove if present, then verify it gets added
        original = sys.path[:]
        if WPF_DIR in sys.path:
            sys.path.remove(WPF_DIR)
        _ensure_wpf_path()
        assert WPF_DIR in sys.path
        # Restore
        sys.path[:] = original

    def test_idempotent(self):
        original = sys.path[:]
        _ensure_wpf_path()
        _ensure_wpf_path()
        count = sys.path.count(WPF_DIR)
        assert count == 1
        sys.path[:] = original


class TestPrintDocumentValidation:
    """Test print_document input validation (no .NET needed)."""

    def test_file_not_found(self):
        from book_builder.printer import print_document

        result = print_document(
            pdf_path=r"C:\nonexistent\fake.pdf",
            printer_name="FakePrinter",
        )
        assert result["success"] is False
        assert "File not found" in result["message"]
        assert result["submission_state"] == "not_submitted"
        assert result["retry_safe"] is True

    def test_invalid_staple_position(self, tmp_path):
        from book_builder.printer import print_document

        # Create a temporary file so file-exists check passes
        fake_pdf = tmp_path / "test.pdf"
        fake_pdf.write_text("fake pdf content")
        result = print_document(
            pdf_path=str(fake_pdf),
            printer_name="FakePrinter",
            staple_position="InvalidPosition",
        )
        assert result["success"] is False
        assert "Invalid staple position" in result["message"]
        assert result["submission_state"] == "not_submitted"
        assert result["retry_safe"] is True

    def test_success_returns_windows_spool_job_identity(self, tmp_path):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "test.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.OpenPrinter.return_value = object()
        win32print.StartDocPrinter.return_value = 417
        win32print.WritePrinter.side_effect = lambda _handle, payload: len(payload)

        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Test Printer")

        assert result["success"] is True
        assert result["submission_state"] == "submitted"
        assert result["spool_job_id"] == 417
        assert result["retry_safe"] is False

    def test_failure_after_starting_spool_job_blocks_automatic_retry(self, tmp_path):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "test.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.OpenPrinter.return_value = object()
        win32print.StartDocPrinter.return_value = 417
        win32print.WritePrinter.side_effect = OSError("connection dropped")

        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Test Printer")

        assert result["success"] is False
        assert result["submission_state"] == "unknown"
        assert result["spool_job_id"] == 417
        assert result["retry_safe"] is False

    @pytest.mark.parametrize("written", [0, 1])
    def test_short_write_is_uncertain_and_never_reports_success(self, tmp_path, written):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "packet.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.StartDocPrinter.return_value = 417
        win32print.WritePrinter.return_value = written
        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Synthetic printer")

        assert result["success"] is False
        assert result["submission_state"] == "unknown"
        assert result["spool_job_id"] == 417
        assert result["retry_safe"] is False
        assert result["bytes_written"] == written
        assert result["bytes_expected"] > written
        win32print.WritePrinter.assert_called_once()

    def test_failure_reading_pdf_is_safe_to_retry(self, tmp_path):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "test.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()

        with (
            patch.dict(sys.modules, {"win32print": win32print}),
            patch("builtins.open", side_effect=OSError("access denied")),
        ):
            result = print_document(str(fake_pdf), "Test Printer")

        assert result["success"] is False
        assert result["submission_state"] == "not_submitted"
        assert result["spool_job_id"] is None
        assert result["retry_safe"] is True

    @pytest.mark.parametrize(
        "failure", [None, "StartDocPrinter", "StartPagePrinter", "WritePrinter", "EndPagePrinter", "EndDocPrinter"]
    )
    def test_handle_cleanup_failure_preserves_the_submission_outcome(self, tmp_path, failure):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "packet.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.StartDocPrinter.return_value = 417
        win32print.WritePrinter.side_effect = lambda _handle, payload: len(payload)
        if failure:
            getattr(win32print, failure).side_effect = OSError("Primary submission error")
        win32print.ClosePrinter.side_effect = OSError("Handle cleanup error")
        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Synthetic printer")

        assert result["success"] is (failure is None)
        assert result["submission_state"] == (
            "submitted" if failure is None else "not_submitted" if failure == "StartDocPrinter" else "unknown"
        )
        assert result["spool_job_id"] == (None if failure == "StartDocPrinter" else 417)
        assert result["retry_safe"] is (failure == "StartDocPrinter")
        assert result["cleanup_warnings"] == ["ClosePrinter: Handle cleanup error"]
        if failure:
            assert "Primary submission error" in result["message"]
        win32print.ClosePrinter.assert_called_once()

    def test_open_failure_has_no_spool_identity_and_does_not_close_a_handle(self, tmp_path):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "packet.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.OpenPrinter.side_effect = OSError("Synthetic open failure")
        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Synthetic printer")
        assert result["success"] is False
        assert result["submission_state"] == "not_submitted"
        assert result["spool_job_id"] is None
        assert result["retry_safe"] is True
        win32print.StartDocPrinter.assert_not_called()
        win32print.ClosePrinter.assert_not_called()

    def test_multiple_cleanup_failures_do_not_replace_primary_write_error(self, tmp_path):
        from book_builder.printer import print_document

        fake_pdf = tmp_path / "packet.pdf"
        fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
        win32print = MagicMock()
        win32print.StartDocPrinter.return_value = 417
        win32print.WritePrinter.side_effect = OSError("Primary write error")
        win32print.EndDocPrinter.side_effect = OSError("End document error")
        win32print.ClosePrinter.side_effect = OSError("Close error")
        with patch.dict(sys.modules, {"win32print": win32print}):
            result = print_document(str(fake_pdf), "Synthetic printer")
        assert result["success"] is False
        assert result["message"].startswith("Print failed: Primary write error")
        assert result["submission_state"] == "unknown"
        assert result["spool_job_id"] == 417
        assert result["retry_safe"] is False
        assert result["bytes_written"] is None
        assert result["cleanup_warnings"] == ["EndDocPrinter: End document error", "ClosePrinter: Close error"]
        win32print.WritePrinter.assert_called_once()
        win32print.EndDocPrinter.assert_called_once()
        win32print.ClosePrinter.assert_called_once()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
class TestListPrintersSmoke:
    """Smoke test for list_printers on Windows with pythonnet."""

    def test_returns_list(self):
        try:
            from book_builder.printer import list_printers

            printers = list_printers()
            assert isinstance(printers, list)
            # Should have at least one printer (e.g., "Microsoft Print to PDF")
            if printers:
                p = printers[0]
                assert "name" in p
                assert "is_default" in p
                assert "supports_stapling" in p
        except ImportError:
            pytest.skip("pythonnet not installed")
        except Exception as e:
            if "clr" in str(e).lower() or "dotnet" in str(e).lower():
                pytest.skip(f"pythonnet/.NET not available: {e}")
            raise
