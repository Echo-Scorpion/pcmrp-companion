"""Bundled-Python controller for one retained synthetic Writer model only.

No office is started or discovered here. The coordinator provides an already
verified random pipe and an exact owned profile. UNO calls stay in this killable
helper so they cannot block the coordinator's deadline.
"""

import ctypes
import hashlib
import json
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path


def receipt(path):
    """Read final evidence strictly; only a missing file establishes absence."""
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    if not isinstance(value, dict):
        raise ValueError("Receipt must contain a JSON object")
    return value


def poll_receipt(path):
    """Treat an in-flight publication as pending, only inside bounded polling."""
    try:
        return receipt(path)
    except (PermissionError, json.JSONDecodeError):
        return None


def publish(path, value):
    temporary = path.with_suffix(".partial")
    with temporary.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, indent=2)
    temporary.rename(path)


def claim(folder):
    """Verify both vendor wrapper and current interpreter in the named Job."""
    receipt = json.loads((folder / "controller-started.json").read_text(encoding="utf-8"))
    native = ctypes.WinDLL("kernel32", use_last_error=True)
    native.OpenJobObjectW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
    native.OpenJobObjectW.restype = wintypes.HANDLE
    native.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    native.OpenProcess.restype = wintypes.HANDLE
    native.CloseHandle.argtypes = [wintypes.HANDLE]
    native.IsProcessInJob.argtypes = [wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)]
    native.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    native.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    job = native.OpenJobObjectW(4, False, receipt["jobName"])
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        for pid in (receipt["pid"], os.getpid()):
            process = native.OpenProcess(0x1000 | 0x100000, False, pid)
            if not process:
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                member = wintypes.BOOL()
                if not native.IsProcessInJob(process, job, ctypes.byref(member)) or not member.value:
                    raise RuntimeError("Controller is outside its launch Job")
                if native.WaitForSingleObject(process, 0) != 258:
                    raise RuntimeError("Controller launcher is not alive")
                if pid == receipt["pid"]:
                    times = [wintypes.FILETIME() for _ in range(4)]
                    if not native.GetProcessTimes(process, *(ctypes.byref(value) for value in times)):
                        raise ctypes.WinError(ctypes.get_last_error())
                    created = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
                    if created != receipt["creation"]:
                        raise RuntimeError("Controller launcher identity changed")
            finally:
                native.CloseHandle(process)
    finally:
        native.CloseHandle(job)
    publish(folder / "controller-claimed.json", {"membershipVerified": True})


def main(folder):
    claim(folder)  # Must precede importing UNO or reading a component context.
    request = json.loads((folder / "controller-request.json").read_text(encoding="utf-8"))
    if os.environ.get("UserInstallation") != request["helperProfile"]:
        raise RuntimeError("Controller's private bootstrap profile changed")
    import uno

    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    remote = resolver.resolve("uno:pipe,name=" + request["pipeName"] + ";urp;StarOffice.ComponentContext")
    services = remote.ServiceManager
    paths = services.createInstanceWithContext("com.sun.star.util.PathSubstitution", remote)

    def profile():
        value = paths.substituteVariables("$(user)", True)
        if value.rstrip("/") != request["sentinelProfile"].rstrip("/") + "/user":
            raise RuntimeError("Remote office profile does not match the owned sentinel")
        return value

    profile()
    desktop = services.createInstanceWithContext("com.sun.star.frame.Desktop", remote)
    hidden = uno.createUnoStruct("com.sun.star.beans.PropertyValue")
    hidden.Name, hidden.Value = "Hidden", False
    document = desktop.loadComponentFromURL("private:factory/swriter", "_blank", 0, (hidden,))
    if document is None:
        raise RuntimeError("Synthetic Writer document was not created")
    expected = "PCMRP UNSAVED SYNTHETIC WITNESS " + request["token"]
    document.Text.String = expected

    def observe():
        text = document.Text.String
        controller = document.getCurrentController()
        window = controller.getFrame().getContainerWindow()
        values = {
            "text": text,
            "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "url": document.getURL(),
            "hasLocation": document.hasLocation(),
            "modified": document.isModified(),
            "visible": window.isVisible(),
            "profile": profile(),
        }
        if (
            text != expected
            or values["url"]
            or values["hasLocation"]
            or not values["modified"]
            or not values["visible"]
        ):
            raise RuntimeError("Unsaved synthetic document no longer matches its baseline")
        return values

    publish(folder / "controller-ready.json", {"token": request["token"], "observation": observe()})
    sequence = 1
    while time.monotonic() < request["deadline"]:
        command_path = folder / f"command-{sequence}.json"
        command = poll_receipt(command_path)
        if command is None:
            time.sleep(0.02)
            continue
        if command.get("token") != request["token"] or command.get("sequence") != sequence:
            raise RuntimeError("Controller command identity changed")
        observation = observe()
        action = command["action"]
        if action == "finish":
            # Only after the final successful observation, discard this exact
            # newly-created synthetic model. Never enumerate other documents.
            document.setModified(False)
            document.close(False)
            if not desktop.terminate():
                raise RuntimeError("Owned sentinel declined shutdown")
        elif action != "observe":
            raise ValueError("Unknown witness command")
        publish(folder / f"receipt-{sequence}.json", {**command, "observation": observation})
        if action == "finish":
            return
        sequence += 1
    raise TimeoutError("Witness controller deadline expired")


if __name__ == "__main__":
    run_folder = Path(sys.argv[1])
    try:
        main(run_folder)
    except BaseException as error:
        publish(run_folder / "controller-error.json", {"error": str(error), "errorType": type(error).__name__})
        raise
