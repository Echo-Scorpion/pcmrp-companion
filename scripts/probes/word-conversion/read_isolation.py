"""Read the matching administrator setup receipt; never stop a process by PID."""

import json
import sys
from pathlib import Path

from owned_process import Process


def read_record(path):
    with path.open("rb") as stream:
        content = stream.read(8193)
    if len(content) > 8192:
        raise ValueError("Isolation record is too large")
    return json.loads(content.decode("utf-8-sig"))


def verify_ready(folder):
    manifest = read_record(folder / "isolation-manifest.json")
    ready = read_record(folder / "isolation-ready.json")
    if (folder / "isolation-ended.json").exists():
        raise RuntimeError("The administrator isolation helper has ended")
    if (
        ready["version"] != 1
        or ready["nonce"] != manifest["nonce"]
        or ready["station"] != "PCMRP-Word-Proof-" + manifest["nonce"]
        or ready["desktop"] != "Converter"
        or ready["userSid"] != manifest["userSid"]
    ):
        raise ValueError("Isolation receipt does not match the prepared request")
    observer = Process.observe(ready["serverPid"])
    try:
        if observer.creation != ready["serverCreationFileTimeUtc"] or not observer.alive:
            raise RuntimeError("The original administrator helper process is no longer live")
    finally:
        observer.close()
    return {"status": "matching-helper-live", "desktopPath": ready["station"] + "\\" + ready["desktop"]}


if __name__ == "__main__":
    print(json.dumps(verify_ready(Path(sys.argv[1]).resolve())))
