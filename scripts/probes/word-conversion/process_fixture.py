"""Synthetic child/crash/desktop fixtures; this file never starts Word."""

import json
import sys
import time
from pathlib import Path

from owned_process import Job, create_suspended, desktop_state


def publish(path, value):
    stage = path.with_suffix(".writing")
    stage.write_text(json.dumps(value), encoding="utf-8")
    stage.replace(path)


def main():
    mode, output = sys.argv[1:]
    target = Path(output)
    if mode == "desktop":
        publish(target, desktop_state())
        return
    if mode == "tree":
        child = create_suspended([sys.executable, "-c", "import time;time.sleep(60)"])
        child.resume()
        publish(target, {"pid": child.pid, "creation": child.creation})
        time.sleep(60)
        return
    if mode == "supervisor":
        job = Job()
        child = create_suspended([sys.executable, __file__, "tree", str(target.with_suffix(".grandchild"))], job=job)
        child.resume()
        publish(target, {"pid": child.pid, "creation": child.creation})
        time.sleep(60)
        job.terminate([child])
        child.close()
        job.close()
        return
    raise ValueError("Unknown fixture mode")


if __name__ == "__main__":
    main()
