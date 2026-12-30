"""Printing module.

Printer enumeration uses pythonnet + System.Printing (for staple capability
detection). Actual print jobs use pywin32 win32print with PJL-wrapped RAW
PDF data sent via the Win32 spooler API — this avoids the .NET
AddJob/JobStream hang that occurs when writing non-XPS data.

WPF assemblies (System.Printing, ReachFramework) live under
C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF and are not on
pythonnet's default search path. We add that directory to sys.path
before calling clr.AddReference so the CLR can resolve them.
"""

import json
import logging
import os
import sys

logger = logging.getLogger("sidecar")

WPF_DIR = os.path.join(
    os.environ.get("SystemRoot", r"C:\Windows"),
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "WPF",
)

# Valid staple position names -> PJL staple values (Ricoh-compatible)
STAPLE_POSITIONS = {
    "None": None,
    "StapleTopLeft": "LEFTTOP",
    "StapleTopRight": "RIGHTTOP",
    "StapleDualLeft": "LEFTDOUBLE",
    "StapleDualTop": "TOPDOUBLE",
}

# PJL Universal Exit Language escape sequence
_UEL = b"\x1b%-12345X"


def _ensure_wpf_path():
    """Add the WPF assembly directory to sys.path if not already present."""
    if WPF_DIR not in sys.path:
        sys.path.append(WPF_DIR)


def _load_dotnet():
    """Load the required .NET assemblies. Returns True if successful."""
    _ensure_wpf_path()
    import clr

    clr.AddReference("System.Printing")
    clr.AddReference("ReachFramework")
    return True


def list_printers() -> list[dict]:
    """Enumerate available printers using .NET LocalPrintServer.

    Returns a list of dicts with:
        name: printer queue name
        is_default: whether this is the default printer
        supports_stapling: whether the printer reports staple capability
    """
    _load_dotnet()
    from System.Printing import EnumeratedPrintQueueTypes, LocalPrintServer

    server = LocalPrintServer()
    default_name = ""
    try:
        default_queue = server.DefaultPrintQueue
        if default_queue:
            default_name = default_queue.Name
    except Exception:
        pass

    queues = server.GetPrintQueues([EnumeratedPrintQueueTypes.Local, EnumeratedPrintQueueTypes.Connections])

    printers = []
    for q in queues:
        supports_stapling = False
        try:
            caps = q.GetPrintCapabilities()
            if caps and caps.StaplingCapability:
                staple_values = list(caps.StaplingCapability)
                supports_stapling = len(staple_values) > 1
        except Exception:
            pass

        printers.append(
            {
                "name": q.Name,
                "is_default": q.Name == default_name,
                "supports_stapling": supports_stapling,
            }
        )

    return printers


def get_default_printer() -> dict:
    """Detect the Windows default printer and user Desktop path.

    Returns a dict with:
        printer_name: str - default printer name, or "" if detection fails
        output_path: str - path to user's Desktop, or home dir as fallback
    """
    printer_name = ""
    try:
        _load_dotnet()
        from System.Printing import LocalPrintServer

        server = LocalPrintServer()
        default_queue = server.DefaultPrintQueue
        if default_queue:
            printer_name = default_queue.Name or ""
    except Exception as e:
        logger.warning("Default printer detection failed: %s", e)

    # Detect Desktop path, fall back to home directory
    desktop = os.path.join(os.path.expanduser("~"), "Desktop")
    if not os.path.isdir(desktop):
        desktop = os.path.expanduser("~")

    return {
        "printer_name": printer_name,
        "output_path": desktop,
    }


def _build_pjl_payload(pdf_bytes: bytes, copies: int, staple_position: str) -> bytes:
    """Wrap raw PDF bytes in a PJL envelope with copies/staple settings.

    PJL (Printer Job Language) commands are understood by modern network
    printers (Ricoh, HP, Lexmark, etc.) and are sent before the document
    data.  Unknown commands are silently ignored, so this is safe even if
    the printer lacks a finisher.
    """
    parts = [_UEL]

    if copies > 1:
        parts.append(f"@PJL SET QTY={copies}\r\n".encode())

    pjl_staple = STAPLE_POSITIONS.get(staple_position)
    if pjl_staple:
        parts.append(f"@PJL SET STAPLE={pjl_staple}\r\n".encode())

    parts.append(b"@PJL ENTER LANGUAGE=PDF\r\n")
    parts.append(pdf_bytes)
    parts.append(_UEL)

    return b"".join(parts)


def print_document(
    pdf_path: str,
    printer_name: str,
    copies: int = 1,
    staple_position: str = "None",
    staple: bool = True,
    *,
    artifact: dict | None = None,
    require_artifact: bool = False,
) -> dict:
    """Print a PDF document to the specified printer.

    Uses the Win32 print spooler (via pywin32 win32print) to send
    PJL-wrapped raw PDF data.  Modern network printers like Ricoh IM
    series accept direct PDF and handle rendering internally.

    Args:
        pdf_path: Absolute path to the PDF file to print.
        printer_name: Name of the printer queue.
        copies: Number of copies (default 1).
        staple_position: One of the STAPLE_POSITIONS keys.
        staple: Master staple toggle. When False, staple_position is
            forced to "None" regardless of the value passed.
        artifact: Retained original PDF description, when available.
        require_artifact: Queued work must carry a verified original description.

    Returns:
        dict with 'success' bool and 'message' string.
    """
    if not staple:
        staple_position = "None"

    if not require_artifact and artifact is None and not os.path.isfile(pdf_path):
        return {
            "success": False,
            "message": f"File not found: {pdf_path}",
            "submission_state": "not_submitted",
            "spool_job_id": None,
            "retry_safe": True,
        }

    if staple_position not in STAPLE_POSITIONS:
        return {
            "success": False,
            "message": f"Invalid staple position: {staple_position}. Valid: {list(STAPLE_POSITIONS.keys())}",
            "submission_state": "not_submitted",
            "spool_job_id": None,
            "retry_safe": True,
        }

    try:
        from book_builder.document_artifact import read_verified_pdf

        # Read PDF and wrap in PJL before opening a printer or spool document.
        # Verification returns these exact bytes; never reopen the path afterward.
        if require_artifact or artifact is not None:
            pdf_bytes = read_verified_pdf(pdf_path, artifact)
        else:
            with open(pdf_path, "rb") as f:
                pdf_bytes = f.read()
        payload = _build_pjl_payload(pdf_bytes, copies, staple_position)
        import win32print
    except Exception as e:
        from book_builder.document_artifact import ArtifactError

        return {
            "success": False,
            "message": f"Cannot prepare print job: {e}",
            "submission_state": "not_submitted",
            "spool_job_id": None,
            "retry_safe": True,
            **({"artifact_invalid": True} if isinstance(e, ArtifactError) else {}),
        }

    try:
        hPrinter = win32print.OpenPrinter(printer_name)
    except Exception as e:
        return {
            "success": False,
            "message": f"Cannot open printer '{printer_name}': {e}",
            "submission_state": "not_submitted",
            "spool_job_id": None,
            "retry_safe": True,
        }

    spool_job_id = None
    bytes_written = None
    submission_error = None
    cleanup_warnings = []
    try:
        job_name = f"PCMRP - {os.path.basename(pdf_path)}"
        spool_job_id = win32print.StartDocPrinter(hPrinter, 1, (job_name, None, "RAW"))
        try:
            win32print.StartPagePrinter(hPrinter)
            bytes_written = win32print.WritePrinter(hPrinter, payload)
            if bytes_written != len(payload):
                raise OSError(f"Windows accepted {bytes_written} of {len(payload)} print bytes.")
            win32print.EndPagePrinter(hPrinter)
        except Exception as e:
            submission_error = e
        finally:
            try:
                win32print.EndDocPrinter(hPrinter)
            except Exception as e:
                if submission_error is None:
                    submission_error = e
                else:
                    cleanup_warnings.append(f"EndDocPrinter: {e}")
    except Exception as e:
        submission_error = e
    finally:
        try:
            win32print.ClosePrinter(hPrinter)
        except Exception as e:
            # Closing invalidates the handle even on failure. Do not retry the
            # close or discard an already confirmed EndDocPrinter outcome.
            cleanup_warnings.append(f"ClosePrinter: {e}")

    if submission_error is not None:
        result = {
            "success": False,
            "message": f"Print failed: {submission_error}",
            "submission_state": "unknown" if spool_job_id is not None else "not_submitted",
            "retry_safe": spool_job_id is None,
        }
    else:
        result = {
            "success": True,
            "message": f"Sent to {printer_name} ({copies} cop{'ies' if copies != 1 else 'y'}"
            f"{', ' + staple_position if staple_position != 'None' else ''})",
            "submission_state": "submitted",
            "retry_safe": False,
        }
    result.update(spool_job_id=spool_job_id, bytes_written=bytes_written, bytes_expected=len(payload))
    if cleanup_warnings:
        result["cleanup_warnings"] = cleanup_warnings
        result["message"] += " Printer cleanup reported: " + "; ".join(cleanup_warnings)

    logger.info(
        json.dumps(
            {
                "event": "print_job",
                "printer": printer_name,
                "file": os.path.basename(pdf_path),
                "copies": copies,
                "staple": staple_position,
                "bytes_expected": len(payload),
                "bytes_written": bytes_written,
                "spool_job_id": spool_job_id,
                "status": "sent" if result["success"] else "failed",
                "error": str(submission_error) if submission_error else None,
                "cleanup_warnings": cleanup_warnings,
            }
        )
    )

    return result
