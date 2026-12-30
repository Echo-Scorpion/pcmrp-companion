"""Observe normal application Word conversion, without fault or startup experiments."""

import ctypes as c
import time
from contextlib import contextmanager
from ctypes import wintypes as w
from pathlib import Path
from unittest.mock import patch

import win32com.client
from owned_process import Process, checked, kernel


class ProcessEntry(c.Structure):
    _fields_ = [
        ("size", w.DWORD),
        ("usage", w.DWORD),
        ("pid", w.DWORD),
        ("heap", c.c_size_t),
        ("module", w.DWORD),
        ("threads", w.DWORD),
        ("parent", w.DWORD),
        ("priority", w.LONG),
        ("flags", w.DWORD),
        ("name", w.WCHAR * 260),
    ]


kernel.CreateToolhelp32Snapshot.argtypes = [w.DWORD, w.DWORD]
kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
for operation in (kernel.Process32FirstW, kernel.Process32NextW):
    operation.argtypes = [w.HANDLE, c.POINTER(ProcessEntry)]
    operation.restype = w.BOOL


def word_processes():
    # Name-only snapshot avoids opening unrelated protected processes. Any
    # observed Word still prevents entry, even when its full path is unreadable.
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS only
    if snapshot == c.c_void_p(-1).value or not snapshot:
        raise c.WinError(c.get_last_error())
    try:
        entry = ProcessEntry()
        entry.size = c.sizeof(entry)
        found = kernel.Process32FirstW(snapshot, c.byref(entry))
        pids = []
        while found:
            if entry.name.casefold() == "winword.exe":
                pids.append(entry.pid)
            found = kernel.Process32NextW(snapshot, c.byref(entry))
        if c.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise c.WinError(c.get_last_error())
        return pids
    finally:
        checked(kernel.CloseHandle(snapshot))


class NormalWordBaseline:
    """Refuse unexpected documents; observe exit without terminating Word."""

    def __init__(self, folder, publish):
        self.folder = Path(folder).resolve()
        self.publish = publish
        self.record = {"stagesMs": {}, "cleanupVerified": False}
        self.process = None
        self.original_dispatch = win32com.client.DispatchEx

    def timed(self, name, function, *args, **kwargs):
        self.record["phase"] = name
        self.publish(self.record)
        started = time.perf_counter()
        try:
            return function(*args, **kwargs)
        finally:
            self.record["stagesMs"][name] = (time.perf_counter() - started) * 1000
            self.publish(self.record)

    def dispatch(self, *args, **kwargs):
        app = self.timed("wordActivation", self.original_dispatch, *args, **kwargs)
        observed = word_processes()
        if len(observed) != 1 or app.Documents.Count != 0:
            raise RuntimeError("Unexpected Word startup state; Word left untouched")
        self.process = Process.observe(observed[0])
        if Path(self.process.image_path).name.casefold() != "winword.exe":
            raise RuntimeError("Word process identity changed; Word left untouched")
        self.record["wordProcess"] = {"pid": self.process.pid, "created": self.process.creation}
        return GuardedApplication(app, self)

    def verify_exit(self):
        if self.process is None:
            raise RuntimeError("Normal Word conversion did not return an observed instance")
        deadline = time.monotonic() + 10
        while self.process.alive and time.monotonic() < deadline:
            time.sleep(0.05)
        if self.process.alive:
            raise RuntimeError("Returned Word instance did not exit; Word left untouched")
        self.record["cleanupVerified"] = True
        self.record["phase"] = "complete"
        self.publish(self.record)


class GuardedApplication:
    def __init__(self, app, baseline):
        object.__setattr__(self, "app", app)
        object.__setattr__(self, "baseline", baseline)

    def __setattr__(self, name, value):
        setattr(self.app, name, value)

    @property
    def Documents(self):  # noqa: N802 -- mirrors the application's COM call surface
        return self

    def Open(self, path, *args, **kwargs):  # noqa: N802
        expected = self.baseline.folder / "CHECKLIST_TEST-742.docx"
        if Path(path).resolve() != expected or self.app.Documents.Count != 0:
            raise RuntimeError("Unexpected document before baseline open; Word left untouched")
        document = self.baseline.timed("open", self.app.Documents.Open, path, *args, **kwargs)
        guarded = GuardedDocument(document, expected, self.baseline)
        guarded.verify_input()
        return guarded

    def Quit(self):  # noqa: N802
        if self.app.Documents.Count != 0:
            raise RuntimeError("Other Word documents present; refusing application quit")
        return self.baseline.timed("quit", self.app.Quit)


class GuardedDocument:
    def __init__(self, document, expected, baseline):
        self.document, self.expected, self.baseline = document, expected, baseline

    def verify_input(self):
        if Path(self.document.FullName).resolve() != self.expected:
            raise RuntimeError("Unexpected Word document identity; left untouched")

    def SaveAs(self, path, *args, **kwargs):  # noqa: N802
        if Path(path).resolve() != self.expected.with_suffix(".pdf"):
            raise RuntimeError("Unexpected Word export target")
        self.verify_input()
        return self.baseline.timed("export", self.document.SaveAs, path, *args, **kwargs)

    def Close(self, *args, **kwargs):  # noqa: N802
        # SaveAs(PDF) can change FullName, so both exact owned names are allowed.
        if Path(self.document.FullName).resolve() not in {self.expected, self.expected.with_suffix(".pdf")}:
            raise RuntimeError("Unexpected Word document identity; left untouched")
        return self.baseline.timed("close", self.document.Close, *args, **kwargs)


@contextmanager
def normal_word_baseline(folder, publish):
    if word_processes():
        raise RuntimeError("An existing Word process is present; baseline did not start")
    baseline = NormalWordBaseline(folder, publish)
    try:
        with patch.object(win32com.client, "DispatchEx", baseline.dispatch):
            yield baseline.record
        baseline.verify_exit()
    finally:
        if baseline.process is not None:
            baseline.process.close()
