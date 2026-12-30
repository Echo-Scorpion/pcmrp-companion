"""Resource limits and byte-for-byte results for desktop preview inventories."""

import hashlib
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import desktop_receipt as receipt


TIMEOUT = 5
FILES = 128


class BoundedReadTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_large_inventory_overlaps_two_reads_with_at_most_16_outstanding(self):
        lock = threading.Lock()
        overlap = threading.Event()
        pending = set()
        active = peak = lookahead = 0

        def selected(directory, skip=()):
            nonlocal lookahead
            for i in range(FILES):
                path = directory / f"{i}.js"
                with lock:
                    pending.add(path)
                    lookahead = max(lookahead, len(pending))
                yield path

        def read(path):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
                if active == 2:
                    overlap.set()
            try:
                if not overlap.wait(TIMEOUT):
                    self.fail("A second reader never entered _content")
                return path.stem
            finally:
                with lock:
                    active -= 1
                    pending.remove(path)

        with (
            patch.object(receipt, "_files", selected),
            patch.object(receipt, "_content", read),
        ):
            result = receipt._inventory(self.root)

        self.assertEqual(peak, 2)
        self.assertLessEqual(lookahead, 16)
        self.assertFalse(pending)
        self.assertEqual(result, {f"{i}.js": str(i) for i in range(FILES)})

    def test_read_failure_reaches_caller_after_workers_exit(self):
        caller = threading.current_thread()
        workers = set()
        lock = threading.Lock()
        pair = threading.Barrier(2, timeout=TIMEOUT)
        entered = 0

        def read(path):
            nonlocal entered
            with lock:
                workers.add(threading.current_thread())
                entered += 1
                position = entered
            if position <= 2:
                try:
                    pair.wait()
                except threading.BrokenBarrierError:
                    self.fail("The failing read did not overlap a sibling")
            if position == 1:
                raise OSError("synthetic read failure")
            return path.stem

        paths = (self.root / f"{i}.js" for i in range(FILES))
        with (
            patch.object(receipt, "_files", return_value=paths),
            patch.object(receipt, "_content", read),
            self.assertRaisesRegex(OSError, "synthetic read failure"),
        ):
            receipt._inventory(self.root)

        with lock:
            readers = workers - {caller}
        self.assertTrue(readers)
        self.assertFalse(any(worker.is_alive() for worker in readers))

    def test_exact_hashes_for_empty_binary_and_uneven_final_batch(self):
        payloads = {f"assets/{i}.js": bytes([i, 0, 255]) for i in range(33)}
        payloads["empty.txt"] = b""
        payloads["companion-guides/index.json"] = b"x" * 131072 + b"\r\n\xff"
        for name, data in payloads.items():
            path = self.root / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)
        for ext in ("jpg", "webm"):
            (self.root / f"companion-guides/demo.{ext}").write_bytes(b"recording")
        (self.root / "ignored").write_bytes(b"skipped")

        self.assertEqual(
            receipt._inventory(self.root, skip={"ignored"}, output=True),
            {name: hashlib.sha256(data).hexdigest() for name, data in payloads.items()},
        )


if __name__ == "__main__":
    unittest.main()
