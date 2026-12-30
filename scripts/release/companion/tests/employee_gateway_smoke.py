"""Exercise the real hosted IIS employee endpoint using its enrolled TLS certificate."""
import hashlib
import http.client
import json
import os
import secrets
import ssl
import sys
from pathlib import Path


def run(directory):
    if os.getenv("GITHUB_ACTIONS") != "true" or directory != Path(os.environ["RUNNER_TEMP"]) / "signed-workstation-fixture":
        raise ValueError("Expected disposable Windows CI")
    seed = json.load(sys.stdin.buffer)
    fixture = json.loads((directory / "fixture.json").read_text(encoding="utf-8-sig"))
    certificate = (directory / "public.cer").read_bytes()
    assert hashlib.sha256(certificate).hexdigest().upper() == fixture["certificateSha256"]
    trust = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    trust.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(certificate))

    def send(route, body, token=None, *, expected=200):
        conn = http.client.HTTPSConnection(fixture["address"], 18449, context=trust, timeout=50)
        try:
            conn.connect()
            if conn.sock.getpeercert(binary_form=True) != certificate:
                raise RuntimeError("Unexpected gateway certificate")
            data = json.dumps(body, separators=(",", ":")).encode()
            headers = {"Content-Type": "application/json", "X-PCMRP-Contract": "companion-v1"}
            if token:
                headers["X-Companion-Session"] = token
            conn.request("POST", route, data, headers)
            response = conn.getresponse()
            if response.status != expected:
                raise RuntimeError(f"{route} returned {response.status}, expected {expected}")
            if expected == 200:
                return json.loads(response.read(524288))
        finally:
            conn.close()

    who = {"username": seed["username"]}
    login = send("/employee/auth/sign-in", {**who, "password": seed["temporaryPassword"]})
    assert login["status"] == "password_change_required" and not login["session_token"]
    secret = secrets.token_urlsafe(36)
    session = send("/employee/auth/activate", {**who, "temporary_password": seed["temporaryPassword"], "new_password": secret})
    identity, token = session["context"], session["session_token"]
    assert identity["instance_id"] == fixture["instance"] and identity["actor_sid"].startswith("S-1-5-21-0-0-1-")
    access = send("/employee/users/access", {}, token)
    assert access["context"] == identity and access["role"] == "Operator"
    query = {"search": seed["part"]}
    inventory = send("/employee/inventory/query", query, token)
    assert inventory["context"] == identity
    assert any(row["partno"] == seed["part"] for row in inventory["result"]["items"])
    send("/inventory/query", query, expected=401)
    send("/employee/auth/sign-out", {}, token)
    send("/employee/inventory/query", query, token, expected=401)
    print("Hosted IIS passed temporary sign-in, activation, Operator identity, protected Inventory, sign-out and Windows endpoint isolation.")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve())
