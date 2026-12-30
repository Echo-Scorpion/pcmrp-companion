"""Pinned vendor-Python controller for one already-admitted synthetic DOCX.

The parent owns both process trees and verifies the exact pipe before this
helper starts. All potentially blocking UNO calls remain inside its Job.
"""

import ctypes
import hashlib
import json
import msvcrt
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path

from libreoffice_content_contract import (
    EXPORT_SERVICE,
    IMPORT_SERVICE,
    LOAD_VALUES,
    SECURITY_PATH,
    SECURITY_VALUES,
    WINDOWS_PATH,
    WRITER_SERVICE,
    AbortRecorder,
    reference_font_inventory,
    verify_sidebar_settings,
)
from libreoffice_witness_model import claim, publish


def locked_input(path, expected):
    """Hold read sharing only, denying write/delete while the renderer loads."""
    native = ctypes.WinDLL("kernel32", use_last_error=True)
    native.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    native.CreateFileW.restype = wintypes.HANDLE
    native.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = native.CreateFileW(str(path), 0x80000000, 1, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        descriptor = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        native.CloseHandle(handle)
        raise
    stream = os.fdopen(descriptor, "rb")
    try:
        data = stream.read(16 * 1024 * 1024 + 1)
        if len(data) > 16 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError("Admitted input identity changed before loading")
        stream.seek(0)
        return stream
    except BaseException:
        stream.close()
        raise


def main(folder):
    claim(folder)  # Before importing UNO or obtaining a component context.
    request = json.loads((folder / "controller-request.json").read_text(encoding="utf-8"))
    if os.environ.get("UserInstallation") != request["helperProfile"]:
        raise RuntimeError("Controller's private bootstrap profile changed")
    import uno
    import unohelper
    from com.sun.star.task import XInteractionHandler

    def prop(name, value):
        result = uno.createUnoStruct("com.sun.star.beans.PropertyValue")
        result.Name, result.Value = name, value
        return result

    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    remote = resolver.resolve("uno:pipe,name=" + request["pipeName"] + ";urp;StarOffice.ComponentContext")
    services = remote.ServiceManager
    paths = services.createInstanceWithContext("com.sun.star.util.PathSubstitution", remote)
    if paths.substituteVariables("$(user)", True).rstrip("/") != request["rendererProfile"].rstrip("/") + "/user":
        raise RuntimeError("Remote office profile is not the owned renderer")
    provider = services.createInstanceWithContext("com.sun.star.configuration.ConfigurationProvider", remote)
    configuration = provider.createInstanceWithArguments(
        "com.sun.star.configuration.ConfigurationAccess", (prop("nodepath", SECURITY_PATH),)
    )
    effective = {name: configuration.getPropertyValue(name) for name in SECURITY_VALUES}
    if effective != SECURITY_VALUES:
        raise RuntimeError("Effective renderer security configuration differs")
    windows = provider.createInstanceWithArguments(
        "com.sun.star.configuration.ConfigurationAccess", (prop("nodepath", WINDOWS_PATH),)
    )
    suppressed_sidebar_nodes = verify_sidebar_settings(windows)
    filters = services.createInstanceWithContext("com.sun.star.document.FilterFactory", remote)
    filter_identity = {}
    for name, expected in (("MS Word 2007 XML", IMPORT_SERVICE), ("writer_pdf_Export", EXPORT_SERVICE)):
        values = {item.Name: item.Value for item in filters.getByName(name)}
        if values["FilterService"] != expected or values["DocumentService"] != WRITER_SERVICE:
            raise RuntimeError("Installed document filter identity differs")
        filter_identity[name] = {key: values[key] for key in ("FilterService", "DocumentService", "Type")}
    recorder = AbortRecorder(lambda item: item.queryInterface(uno.getTypeByName("com.sun.star.task.XInteractionAbort")))

    class Handler(unohelper.Base, XInteractionHandler):
        def handle(self, interaction):
            recorder.handle(interaction)

    handler = Handler()
    descriptor = tuple(
        prop(name, uno.Any(value["unoType"], value["value"]) if isinstance(value, dict) else value)
        for name, value in LOAD_VALUES.items()
    ) + (prop("InteractionHandler", handler),)
    result = {
        "outcome": "failed",
        "stage": "preload",
        "effectiveSecurity": effective,
        "suppressedSidebarNodes": suppressed_sidebar_nodes,
        "loadProperties": LOAD_VALUES,
        "filterIdentity": filter_identity,
        "inputSha256": request["inputSha256"],
        "policySha256": request["policySha256"],
    }
    publish(folder / "load-ready.json", result)
    desktop = services.createInstanceWithContext("com.sun.star.frame.Desktop", remote)
    document = None
    source = folder.parent / "filled.docx"
    candidate = folder.parent / "out/input.pdf"
    try:
        if request.get("referenceFonts"):
            result["stage"] = "font-preflight"
            toolkit = services.createInstanceWithContext("com.sun.star.awt.Toolkit", remote)
            device = toolkit.createScreenCompatibleDevice(1, 1)
            inventory = reference_font_inventory(
                device.getFontDescriptors(), missing_test=request["case"] == "missing-font"
            )
            publish(folder / "font-check.json", inventory)
            if inventory["missingFaces"]:
                raise RuntimeError("Required checklist font unavailable")
            result["stage"] = "preload"
        with locked_input(source, request["inputSha256"]):
            result["stage"] = "load"
            load_url = (
                (folder / "intentionally-absent.docx").as_uri()
                if request["case"] == "load-failure"
                else source.as_uri()
            )
            document = desktop.loadComponentFromURL(load_url, "_blank", 0, descriptor)
            if recorder.failed or document is None or not document.supportsService(WRITER_SERVICE):
                raise RuntimeError("Load failed, requested interaction, or returned the wrong service")
            if not document.isReadonly() or document.getURL() != source.as_uri():
                raise RuntimeError("Loaded model does not match the retained read-only input")
            publish(folder / "loaded.json", {"loaded": True, "readonly": True, "interactions": recorder.events})
            if request["case"] == "helper-death":
                os._exit(88)  # Actual abrupt death of only this already-owned test helper.
            if request["case"] in {"timeout", "parent-death", "cancel"}:
                time.sleep(180)  # Only the owned synthetic fault case, bounded by its supervisor.
            result["stage"] = "export"
            if request["case"] == "partial-output":
                with candidate.open("xb") as stream:
                    stream.write(b"%PDF-1.7\nINERT partial candidate")
                raise RuntimeError("Injected partial-candidate failure")
            if request["case"] == "export-failure":
                candidate.mkdir()  # Owned synthetic path guarantees storeToURL cannot write a file.
            if candidate.exists() and request["case"] != "export-failure":
                raise RuntimeError("Candidate output already exists")
            document.storeToURL(
                candidate.as_uri(),
                (
                    prop("FilterName", "writer_pdf_Export"),
                    prop("Overwrite", False),
                    prop("InteractionHandler", handler),
                ),
            )
            if recorder.failed:
                raise RuntimeError("Export requested interaction")
            result["stage"] = "complete"
            result["outcome"] = "passed"
    except BaseException as error:
        result.update(errorType=type(error).__name__, error=str(error))
    finally:
        result["interactions"] = recorder.events
        result["interactionOverflow"] = recorder.overflow
        result["cleanupErrors"] = []
        if document is not None:
            try:
                document.close(False)
            except BaseException as error:
                result["cleanupErrors"].append("close: " + type(error).__name__)
        try:
            result["normalRendererShutdown"] = desktop.terminate()
        except BaseException as error:
            result["normalRendererShutdown"] = False
            result["cleanupErrors"].append("terminate: " + type(error).__name__)
        if not result["normalRendererShutdown"] or result["cleanupErrors"]:
            result["outcome"] = "failed"
        publish(folder / "controller-result.json", result)
    return 0 if result["outcome"] == "passed" else 1


if __name__ == "__main__":
    run_folder = Path(sys.argv[1])
    try:
        raise SystemExit(main(run_folder))
    except Exception as error:
        publish(run_folder / "controller-error.json", {"errorType": type(error).__name__, "error": str(error)})
        raise
