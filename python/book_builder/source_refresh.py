"""One in-flight source refresh, with an explicit completion result for IPC polling."""

import copy
import threading
import uuid
from collections import deque
from collections.abc import Callable


class SourceRefresh:
    def __init__(self, refresh: Callable[[], dict]):
        self._refresh = refresh
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._state: dict = {}
        self._completed: deque[dict] = deque(maxlen=16)
        self._closed = False

    def start(self) -> dict:
        with self._lock:
            if self._closed:
                raise RuntimeError("Source refresh is closed")
            if not self._state.get("running"):
                self._state = {"refresh_id": str(uuid.uuid4()), "running": True}
                self._thread = threading.Thread(target=self._run, daemon=True, name="source-refresh")
                self._thread.start()
            return {"refresh_id": self._state["refresh_id"]}

    def _run(self) -> None:
        try:
            outcome = {"result": self._refresh()}
        except Exception as exc:
            outcome = {"error": str(exc)}
        with self._lock:
            self._state.update(outcome, running=False)
            self._completed.append(dict(self._state))

    def status(self, refresh_id: str) -> dict:
        with self._lock:
            for state in (self._state, *reversed(self._completed)):
                if refresh_id == state.get("refresh_id"):
                    return copy.deepcopy(state)
            raise ValueError("Refresh result unavailable; it expired or the sidecar restarted")

    def close(self) -> None:
        with self._lock:
            self._closed = True
            thread = self._thread
        if thread and thread is not threading.current_thread():
            thread.join()
