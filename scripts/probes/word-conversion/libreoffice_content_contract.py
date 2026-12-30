"""Serializable native load contract and abort-only interaction behavior.

Compatible with the pinned vendor Python 3.12 as well as the application 3.13.
No UNO context is imported or discovered by this module.
"""

import re

SECURITY_PATH = "/org.openoffice.Office.Common/Security/Scripting"
SECURITY_VALUES = {
    "DisableMacrosExecution": True,
    "DisableActiveContent": True,
    "BlockUntrustedRefererLinks": True,
    "SecureURL": (),
}
WINDOWS_PATH = "/org.openoffice.Office.Views/Windows"
SIDEBAR_NAMES = ("10336", "swriter/10336")
LOAD_VALUES = {
    "FilterName": "MS Word 2007 XML",
    "MacroExecutionMode": {"unoType": "short", "value": 0},
    "UpdateDocMode": {"unoType": "short", "value": 0},
    "Hidden": True,
    "ReadOnly": True,
    "OpenNewView": True,
    "RepairPackage": False,
    "AsTemplate": False,
    "PickListEntry": False,
}
IMPORT_SERVICE = "com.sun.star.comp.Writer.WriterFilter"
EXPORT_SERVICE = "com.sun.star.comp.PDF.PDFFilter"
WRITER_SERVICE = "com.sun.star.text.TextDocument"
MISSING_FONT_NAME = "PCMRP Absent Font Proof 7F65493D"


def required_reference_faces(*, missing_test=False):
    faces = [{"name": "Times New Roman", "weight": weight, "slant": "NONE"} for weight in (100.0, 150.0)]
    if missing_test:
        faces.append({"name": MISSING_FONT_NAME, "weight": 100.0, "slant": "NONE"})
    return faces


def reference_font_inventory(descriptors, *, missing_test=False):
    """Record only the fixed reference requirements from the renderer's device."""
    if len(descriptors) > 8192:
        raise RuntimeError("Renderer font inventory exceeds the reviewed bound")
    required = required_reference_faces(missing_test=missing_test)
    names = {face["name"].casefold() for face in required}
    available = {
        (font.Name.casefold(), float(font.Weight), font.Slant.value)
        for font in descriptors
        if font.Name.casefold() in names
    }
    present = [face for face in required if (face["name"].casefold(), face["weight"], face["slant"]) in available]
    return {
        "requiredFaces": required,
        "availableFaces": present,
        "missingFaces": [face for face in required if face not in present],
        "enumeratedCount": len(descriptors),
    }


def verify_reference_font_inventory(record, *, missing_test=False):
    """The surviving witness requires exactly the intended dependency outcome."""
    required = required_reference_faces(missing_test=missing_test)
    expected_missing = required[-1:] if missing_test else []
    if (
        not isinstance(record, dict)
        or record.get("requiredFaces") != required
        or record.get("availableFaces") != required_reference_faces()
        or record.get("missingFaces") != expected_missing
        or type(record.get("enumeratedCount")) is not int
        or not 2 <= record["enumeratedCount"] <= 8192
    ):
        raise RuntimeError("Required checklist font inventory differs")


class AbortRecorder:
    """Mark every interaction failed; select only a queried abort continuation."""

    def __init__(self, query_abort):
        self.query_abort = query_abort
        self.failed = False
        self.events = []
        self.overflow = False

    def handle(self, request):
        self.failed = True
        if len(self.events) >= 16:
            self.overflow = True
            return
        event = {"abortSelected": False}
        self.events.append(event)
        try:
            value = request.getRequest()
            name = getattr(value, "typeName", type(value).__name__)
            event["requestType"] = (
                name if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_.]{1,160}", name) else "unreported"
            )
        except Exception as error:
            event["requestMetadataErrorType"] = type(error).__name__
        try:
            continuations = request.getContinuations()
            event["continuations"] = len(continuations)
            if len(continuations) > 16:
                event["continuationLimit"] = True
                return
            for continuation in continuations:
                abort = self.query_abort(continuation)
                if abort is not None:
                    abort.select()
                    event["abortSelected"] = True
                    return
        except Exception as error:
            # Do not retain request data, exception messages, URLs or passwords.
            event["handlerErrorType"] = type(error).__name__


def verify_sidebar_settings(windows):
    """Check generic and Writer overrides before the hidden Writer model loads.

    The pinned SfxChildWindow code prefers a module-specific entry, and UserData
    can override Visible. Checking only the generic entry is insufficient.
    """
    names = windows.getElementNames()
    if not all(name in names for name in SIDEBAR_NAMES):
        raise RuntimeError("Owned renderer sidebar configuration is missing")
    for name in SIDEBAR_NAMES:
        sidebar = windows.getByName(name)
        if sidebar.getPropertyValue("Visible") is not False or sidebar.getByName("UserData").getElementNames():
            raise RuntimeError("Owned renderer sidebar suppression differs for " + name)
    return list(SIDEBAR_NAMES)


def security_seed(base):
    properties = b"".join(
        (
            '<prop oor:name="'
            + name
            + '" oor:op="fuse"><value>'
            + ("true" if value is True else "")
            + "</value></prop>"
        ).encode()
        for name, value in SECURITY_VALUES.items()
    )
    sidebar_nodes = b"".join(
        ('<node oor:name="' + name + '" oor:op="fuse">').encode()
        + b'<prop oor:name="Visible" oor:op="fuse"><value>false</value></prop></node>'
        for name in SIDEBAR_NAMES
    )
    return base.replace(
        b"</oor:items>",
        ('<item oor:path="' + SECURITY_PATH + '">').encode()
        + properties
        + b"</item>"
        + ('<item oor:path="' + WINDOWS_PATH + '">').encode()
        + sidebar_nodes
        + b"</item></oor:items>",
    )
