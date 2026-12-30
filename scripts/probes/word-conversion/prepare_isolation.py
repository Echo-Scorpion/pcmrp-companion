"""Create a local, nonsensitive manifest for the reviewed administrator helper."""

import json
import os
import sys
import uuid
from pathlib import Path

import win32api
import win32security


def main():
    folder = Path(sys.argv[1]).resolve()
    folder.mkdir(parents=True, exist_ok=False)
    token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), win32security.TOKEN_QUERY)
    try:
        user, _ = win32security.GetTokenInformation(token, win32security.TokenUser)
        groups = win32security.GetTokenInformation(token, win32security.TokenGroups)
        logon = next(sid for sid, flags in groups if flags & 0xC0000000 == 0xC0000000)
        result = {
            "version": 1,
            "nonce": uuid.uuid4().hex,
            "userSid": win32security.ConvertSidToStringSid(user),
            "logonSid": win32security.ConvertSidToStringSid(logon),
            "computerName": os.environ["COMPUTERNAME"],
        }
        (folder / "isolation-manifest.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(json.dumps({"manifestCreated": True, "containsCredentials": False}))
    finally:
        token.Close()


if __name__ == "__main__":
    main()
