"""
Tests for the JSON-RPC IPC protocol handler.
"""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

pytestmark = pytest.mark.timeout(60)


@pytest.fixture(autouse=True)
def isolated_sidecar_paths(tmp_path, monkeypatch):
    """Subprocess checks must use the test interpreter and disposable app state."""
    monkeypatch.setenv("OVERRIDE_DB_PATH", str(tmp_path / "overrides.db"))
    monkeypatch.setenv("SNAPSHOT_DB_PATH", str(tmp_path / "snapshot.db"))
    monkeypatch.setenv("PCMRP_DATA_PATH", "")
    monkeypatch.setenv("DB_CONNECTION_STRING", "")


def run_ipc_process(requests: list, env: dict | None = None) -> tuple:
    """
    Run the IPC handler as a subprocess and send requests.

    Args:
        requests: A list of JSON request strings or dicts.
        env: Optional dict of extra environment variables to pass.

    Returns:
        A tuple of (stdout_lines, stderr_lines) containing the responses.
    """
    python_dir = Path(__file__).parent.parent
    python_exe = sys.executable

    # Prepare input
    input_str = "\n".join(json.dumps(req) if isinstance(req, dict) else req for req in requests) + "\n"

    # Build environment: inherit current env, add PYTHONPATH, merge extras
    proc_env = os.environ.copy()
    proc_env["PYTHONPATH"] = str(python_dir)
    if env:
        proc_env.update(env)

    # These are protocol checks, not startup benchmarks. run() also reaps a
    # timed-out child before its temporary databases are removed on Windows.
    process = subprocess.run(
        [str(python_exe), "-m", "book_builder.main"],
        input=input_str,
        capture_output=True,
        text=True,
        cwd=str(python_dir),
        env=proc_env,
        timeout=30,
        check=True,
    )

    stdout, stderr = process.stdout, process.stderr
    stdout_lines = [line for line in stdout.strip().split("\n") if line]
    stderr_lines = [line for line in stderr.strip().split("\n") if line]

    return stdout_lines, stderr_lines


def test_ping():
    """Test that ping method returns pong."""
    request = {"id": 1, "method": "ping", "params": {}}
    stdout_lines, stderr_lines = run_ipc_process([request])

    assert len(stdout_lines) == 1, f"Expected 1 response, got {len(stdout_lines)}"
    response = json.loads(stdout_lines[0])

    assert response["id"] == 1
    assert response["result"] == "pong"
    assert "error" not in response


def test_unknown_method():
    """Test that unknown method returns error response."""
    request = {"id": 2, "method": "unknown_method", "params": {}}
    stdout_lines, stderr_lines = run_ipc_process([request])

    assert len(stdout_lines) == 1, f"Expected 1 response, got {len(stdout_lines)}"
    response = json.loads(stdout_lines[0])

    assert response["id"] == 2
    assert "error" in response
    assert response["error"]["code"] == -32601
    assert "Unknown method" in response["error"]["message"] or "Method not found" in response["error"]["message"]
    assert "result" not in response


def test_multiple_requests():
    """Test that multiple requests are handled in sequence."""
    requests = [
        {"id": 1, "method": "ping", "params": {}},
        {"id": 2, "method": "ping", "params": {}},
        {"id": 3, "method": "unknown", "params": {}},
    ]
    stdout_lines, stderr_lines = run_ipc_process(requests)

    assert len(stdout_lines) == 3, f"Expected 3 responses, got {len(stdout_lines)}"

    # First response should be successful
    response1 = json.loads(stdout_lines[0])
    assert response1["id"] == 1
    assert response1["result"] == "pong"

    # Second response should be successful
    response2 = json.loads(stdout_lines[1])
    assert response2["id"] == 2
    assert response2["result"] == "pong"

    # Third response should be error
    response3 = json.loads(stdout_lines[2])
    assert response3["id"] == 3
    assert "error" in response3


def test_missing_method():
    """Test that missing method field returns error."""
    request = {"id": 4, "params": {}}
    stdout_lines, stderr_lines = run_ipc_process([request])

    assert len(stdout_lines) == 1
    response = json.loads(stdout_lines[0])

    assert response["id"] == 4
    assert "error" in response
    assert response["error"]["code"] == -32600
    assert "Missing method" in response["error"]["message"]


def test_invalid_json():
    """Test that invalid JSON returns parse error."""
    stdout_lines, stderr_lines = run_ipc_process(["not valid json"])

    assert len(stdout_lines) == 1
    response = json.loads(stdout_lines[0])

    assert "error" in response
    assert response["error"]["code"] == -32700
    assert "Parse error" in response["error"]["message"]


def test_get_config_and_set_config():
    """Test set_config then get_config roundtrip via IPC subprocess."""
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        db_path = tmp.name

    try:
        extra_env = {"OVERRIDE_DB_PATH": db_path}
        requests = [
            {"id": 1, "method": "set_config", "params": {"key": "theme", "value": "dark"}},
            {"id": 2, "method": "get_config", "params": {"key": "theme"}},
            {"id": 3, "method": "get_config", "params": {"key": "missing", "default": "fallback"}},
        ]
        stdout_lines, stderr_lines = run_ipc_process(requests, env=extra_env)

        assert len(stdout_lines) == 3, f"Expected 3 responses, got {len(stdout_lines)}; stderr={stderr_lines}"

        # set_config should return ok
        resp1 = json.loads(stdout_lines[0])
        assert resp1["id"] == 1
        assert resp1["result"] == {"ok": True}

        # get_config should return the value we set
        resp2 = json.loads(stdout_lines[1])
        assert resp2["id"] == 2
        assert resp2["result"] == "dark"

        # get_config with missing key should return the default
        resp3 = json.loads(stdout_lines[2])
        assert resp3["id"] == 3
        assert resp3["result"] == "fallback"
    finally:
        os.unlink(db_path)
