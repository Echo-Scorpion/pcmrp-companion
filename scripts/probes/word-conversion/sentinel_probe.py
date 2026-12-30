"""Observe one explicitly created synthetic Word document on the user's desktop.

This sentinel is deliberately outside the converter's Job. Never terminate its
Word process or quit its application; close only the unchanged synthetic file.
"""

import sys
import time
from pathlib import Path

import pythoncom
import win32com.client
from owned_process import Process, desktop_state
from word_attachment import window_pid
from word_probe import publish


def main(folder):
    from docx import Document

    folder.mkdir(parents=True, exist_ok=False)
    source = folder / "synthetic-user-document.docx"
    marker = "PCMRP temporary isolation test. Synthetic unsaved text. No production information."
    template = Document()
    template.add_paragraph("Synthetic starting text.")
    template.save(source)
    pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
    document = application = None
    observer = None
    try:
        # A file moniker is used only for this normal-desktop sentinel. The
        # converter never activates by moniker or ProgID.
        document = win32com.client.GetObject(str(source))
        if Path(document.FullName).resolve() != source:
            raise RuntimeError("The sentinel moniker returned a different document")
        # A file-moniker binding may be windowless. Open that same inert file
        # through its application so it becomes a normal visible document.
        application = document.Application
        document.Close(SaveChanges=0, RouteDocument=False)
        document = application.Documents.Open(str(source), AddToRecentFiles=False, Visible=True)
        if Path(document.FullName).resolve() != source:
            raise RuntimeError("Visible sentinel is not the requested synthetic file")
        document.Application.Visible = True
        document.Content.Text = marker
        observer = Process.observe(window_pid(document.Windows.Item(1).Hwnd))
        identity = observer.creation

        def verify():
            return {
                "matchingDocument": Path(document.FullName).resolve() == source,
                "unsavedTextPreserved": document.Content.Text.rstrip("\r") == marker,
                "stillUnsaved": not document.Saved,
                "applicationVisible": bool(document.Application.Visible),
                "originalProcessAlive": observer.alive and observer.creation == identity,
                "onOriginalDesktop": desktop_state()["station"].lower() == "winsta0",
            }

        publish(folder / "ready.json", verify())
        deadline = time.monotonic() + 600
        index = 0
        while time.monotonic() < deadline:
            if (folder / "stop.json").exists():
                break
            if (folder / f"check-{index:03}.json").exists():
                publish(folder / f"checked-{index:03}.json", verify())
                index += 1
            time.sleep(0.1)
        result = verify()
        publish(folder / "final-check.json", result)
        if result["matchingDocument"] and result["unsavedTextPreserved"] and result["stillUnsaved"]:
            document.Close(SaveChanges=0, RouteDocument=False)
            document = None
            publish(folder / "closed.json", {"syntheticDocumentClosed": True, "applicationQuitCalled": False})
        else:
            raise RuntimeError("Sentinel changed; leave it open for inspection")
    finally:
        if observer:
            observer.close()  # Query-only handle; never termination authority.
        document = application = None
        pythoncom.CoUninitialize()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
