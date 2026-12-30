"""Fill approved checklist originals and convert them inside the document Job."""

import ctypes
import io
import os
import re
import subprocess
import sys
from datetime import UTC, datetime
from hashlib import file_digest, sha256
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

from pypdf import PdfReader

from book_builder.checklist_manager import TEMPLATE_DEFAULTS, ChecklistManager
from book_builder.contract_json import read_object
from book_builder.document_artifact import describe_pdf_bytes
from book_builder.pilot.enrollment_files import ordinary, read_bytes, write_new

from .book_templates import MAX_TEMPLATE_BYTES, approved_manifest

BINARIES = {
    "soffice.com": "ff9414529bfdf970ae51d54c6e79cd6aa05b19409adcdb8391d423bd0857a5f2",
    "soffice.bin": "c3a06d38b8f43bd46aeb1e4ea6a98f4d041cec5b6cfb1495c0e594673cc09a0b",
    "soffice.exe": "3adade273e58d049a1dc0458482bd3bd0a83c7203f71856fc15ca8bbdf7b1d08",
}
BUILD = "8221e31b3ac356a1623c672912a3d2b492f7e3d1"
RENDERER_SCOPES = ("program", "presets", "share/extensions", "share/registry")
REQUIRED_FACES = {"TimesNewRomanPSMT", "TimesNewRomanPS-BoldMT"}
PROFILE = b"""<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Setup/Office">
    <prop oor:name="MigrationCompleted" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Common/Misc">
    <prop oor:name="UseOpenCL" oor:op="fuse"><value>false</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Update/Update">
    <prop oor:name="Enabled" oor:op="fuse"><value>false</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="SecureURL" oor:op="fuse"><value></value></prop>
  </item>
</oor:items>
"""


def verify_checklist_fonts(pdf: bytes) -> None:
    """Reject missing, substituted or unembedded fonts in approved template output."""
    subsets = {}
    faces = set()
    try:
        for page in PdfReader(io.BytesIO(pdf), strict=True).pages:
            resources = page["/Resources"]
            if set(resources) - {"/Font", "/ProcSet"} or page.get("/Annots"):
                raise ValueError("Checklist PDF contains unreviewed resources")
            fonts = resources["/Font"]
            if not 0 < len(fonts) <= 32:
                raise ValueError("Checklist PDF font count differs")
            for reference in fonts.values():
                font = reference.get_object()
                name = str(font["/BaseFont"])
                match = re.fullmatch(r"/(?:[A-Z]{6}\+)?(TimesNewRomanPSMT|TimesNewRomanPS-BoldMT)", name)
                descriptor = font["/FontDescriptor"]
                if not match or font.get("/Subtype") != "/TrueType" or str(descriptor["/FontName"]) != name:
                    raise ValueError("Checklist PDF contains a substituted font")
                data = descriptor["/FontFile2"].get_data()
                unicode_map = font["/ToUnicode"].get_data()
                if len(data) < 12 or data[:4] not in (b"\x00\x01\x00\x00", b"true") or not unicode_map:
                    raise ValueError("Checklist PDF lacks embedded TrueType fonts or Unicode maps")
                identity = (sha256(data).digest(), sha256(unicode_map).digest())
                if subsets.setdefault(name, identity) != identity:
                    raise ValueError("Checklist PDF font identity changes between pages")
                faces.add(match[1])
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError("Checklist PDF is missing required font metadata") from error
    if faces != REQUIRED_FACES:
        raise ValueError("Checklist PDF must contain Times New Roman regular and bold")


def verify_renderer_inventory(root: Path, files: dict, deadline: datetime) -> None:
    """Verify the closed vendor inventory, including unexpected added files."""
    observed = set()
    pending = [root / scope for scope in RENDERER_SCOPES]
    visited = 0
    while pending:
        directory = pending.pop()
        ordinary(directory)
        for target in directory.iterdir():
            visited += 1
            if visited > 15000 or datetime.now(UTC) >= deadline:
                raise TimeoutError("Checklist renderer inventory exceeded its bound")
            if target.is_symlink() or target.is_junction():
                raise ValueError("Checklist renderer cannot traverse links")
            if target.is_dir():
                pending.append(target)
                continue
            name = target.relative_to(root).as_posix()
            expected = files.get(name)
            if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
                raise ValueError("Unlisted checklist renderer file")
            stat = target.stat()
            if not target.is_file() or stat.st_nlink != 1 or stat.st_size > 512 * 1024 * 1024:
                raise ValueError("Invalid checklist renderer file")
            with target.open("rb") as stream:
                if file_digest(stream, "sha256").hexdigest() != expected:
                    raise ValueError("Checklist renderer file changed")
            observed.add(name)
    if observed != files.keys():
        raise ValueError("Checklist renderer inventory is incomplete")


def fill_approved_docx(data: bytes, base: str, model: str, serial: str) -> bytes:
    """Change only the selected identification fields in the main story."""
    from docx import Document

    for text in (serial, model):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ./&+_-]{0,79}", text):
            raise ValueError("Invalid checklist serial or model")
    defaults = TEMPLATE_DEFAULTS[base]
    document = Document(io.BytesIO(data))
    if ChecklistManager._docx_replace(document, defaults["serial"], serial) != 1:
        raise ValueError("Expected one checklist serial field")
    if "model" in defaults:
        if ChecklistManager._docx_replace(document, defaults["model"], model, field_label="Model Number:") != 1:
            raise ValueError("Expected one checklist model field")
    result = io.BytesIO()
    with ZipFile(io.BytesIO(data)) as source, ZipFile(result, "w") as output:
        for member in source.infolist():
            content = document.part.blob if member.filename == "word/document.xml" else source.read(member)
            output.writestr(member, content)
    return result.getvalue()


class BookChecklistRenderer:
    """Use one separately owned profile for each conversion in the enclosing Windows Job."""

    def __init__(
        self,
        admission: Path,
        digest: str,
        template_manifest: Path,
        workspace: Path,
        directory: Path,
        deadline: datetime,
    ):
        if os.name != "nt":
            raise ValueError("Checklist rendering requires the Windows document worker")
        import winreg

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        in_job = ctypes.c_int()
        if not kernel.IsProcessInJob(ctypes.c_void_p(-1), None, ctypes.byref(in_job)) or not in_job.value:
            raise ValueError("Checklist renderer requires Windows Job ownership")
        raw = read_bytes(admission, 2 * 1024 * 1024)
        if sha256(raw).hexdigest() != digest:
            raise ValueError("Checklist renderer admission changed")
        config = read_object(raw)
        if config.get("build") != BUILD or config.get("installationOptionsVerified") is not True:
            raise ValueError("Checklist renderer installation is not admitted")
        for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
            for key in (r"CLSID\{F1924D0C-9B35-4A46-BCDE-CFEF2CE67A17}", "LOSPSupport.OpenDocuments"):
                try:
                    with winreg.OpenKey(
                        winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Classes" + "\\" + key, 0, winreg.KEY_READ | view
                    ):
                        raise ValueError("LibreOffice SharePoint registration must be disabled")
                except FileNotFoundError:
                    pass
        program = Path(config["root"]) / "program"
        if (program / "fundamental.override.ini").exists():
            raise ValueError("Unexpected checklist renderer override")
        files = config["files"]
        if not isinstance(files, dict) or not 1 <= len(files) <= 10000:
            raise ValueError("Invalid checklist renderer file inventory")
        required = {
            "program/version.ini",
            "program/bootstrap.ini",
            "program/fundamental.ini",
            "share/registry/main.xcd",
        }
        if not required.issubset(files):
            raise ValueError("Checklist renderer admission omits configuration files")
        if any(files.get(f"program/{name}") != digest for name, digest in BINARIES.items()):
            raise ValueError("Checklist renderer binaries differ from the approved build")
        verify_renderer_inventory(program.parent, files, deadline)
        if f"buildid={BUILD}" not in read_bytes(program / "version.ini", 32768).decode("utf-8"):
            raise ValueError("Checklist renderer build changed")
        self.executable = program / "soffice.com"
        ordinary(workspace)
        if not workspace.is_dir() or workspace.is_relative_to(directory) or directory.is_relative_to(workspace):
            raise ValueError("Checklist rendering requires a separate protected workspace")
        self.workspace, self.directory, self.deadline = workspace, directory, deadline
        approved = approved_manifest(template_manifest)
        self._templates = {
            row["relativePath"]: (row["bytes"], row["sha256"]) for row in approved["files"] if row["selectable"]
        }
        self._count = 0

    def __call__(self, data: bytes, base: str, model: str, serial: str) -> bytes:
        identity = self._templates.get(f"Production Checklists/{base}.docx")
        if identity != (len(data), sha256(data).hexdigest()) or ChecklistManager.base_filename(model) != base:
            raise ValueError("Retained checklist does not match its approved model and original")
        self._count += 1
        root = self.workspace / uuid4().hex
        if len(str(root / "profile").encode("utf-16-le")) // 2 > 120:
            raise ValueError("The checklist renderer profile path exceeds the accepted limit")
        root.mkdir()
        write_new(self.directory / f"checklist-{self._count:04}.json", str(root).encode("utf-8"))
        for folder in ("profile/user", "output", "temp", "roaming", "local"):
            (root / folder).mkdir(parents=True)
        write_new(root / "profile/user/registrymodifications.xcu", PROFILE)
        write_new(root / "input.docx", fill_approved_docx(data, base, model, serial))
        remaining = (self.deadline - datetime.now(UTC)).total_seconds()
        if remaining <= 0:
            raise TimeoutError("Checklist renderer deadline expired")
        env = {
            "SystemRoot": os.environ["SystemRoot"],
            "WINDIR": os.environ["SystemRoot"],
            "APPDATA": str(root / "roaming"),
            "LOCALAPPDATA": str(root / "local"),
            "USERPROFILE": str(root),
            "TMP": str(root / "temp"),
            "TEMP": str(root / "temp"),
            "SAL_DISABLE_USERMIGRATION": "1",
            "PATH": str(Path(os.environ["SystemRoot"]) / "System32"),
        }
        # PyInstaller installs a DLL search override in the frozen worker.
        # Clear it for this external vendor program, then restore it.
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        bundle = getattr(sys, "_MEIPASS", None)

        try:
            if bundle is not None and not kernel.SetDllDirectoryW(None):
                raise ctypes.WinError(ctypes.get_last_error())
            with (root / "renderer.stdout").open("xb") as stdout, (root / "renderer.stderr").open("xb") as stderr:
                result = subprocess.run(
                    [
                        str(self.executable),
                        f"-env:UserInstallation={(root / 'profile').as_uri()}",
                        "--headless",
                        "--nologo",
                        "--nodefault",
                        "--norestore",
                        "--quickstart=no",
                        "--convert-to",
                        "pdf:writer_pdf_Export",
                        "--outdir",
                        str(root / "output"),
                        str(root / "input.docx"),
                    ],
                    timeout=remaining,
                    cwd=root,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=stdout,
                    stderr=stderr,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            write_new(root / "renderer-exit.txt", str(result.returncode).encode("ascii"))
            result.check_returncode()
        finally:
            if bundle is not None and not kernel.SetDllDirectoryW(ctypes.c_wchar_p(bundle)):
                raise ctypes.WinError(ctypes.get_last_error())
        rendered = read_bytes(root / "output/input.pdf", MAX_TEMPLATE_BYTES)
        describe_pdf_bytes(rendered)
        verify_checklist_fonts(rendered)
        return rendered
