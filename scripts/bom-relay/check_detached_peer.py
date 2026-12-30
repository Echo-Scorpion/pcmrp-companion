"""Read an existing parent through a detached, explicitly enrolled data-host relay."""

import argparse
import csv
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from uuid import uuid4

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.x509.oid import ExtendedKeyUsageOID
from relay_fixture import leaf

from book_builder.service.bom_direct_transport import local_path
from book_builder.service.bom_remote_transport import RemoteProductionWriter


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "inspect"))
    parser.add_argument("enrollment", type=Path)
    args = parser.parse_args()
    root = local_path(args.enrollment)
    if root.parent != Path(os.environ["ProgramData"]) or not re.fullmatch(
        r"CompanionBomPeerDetached-[0-9a-f]{32}", root.name
    ):
        raise ValueError("A separate detached peer enrollment is required")
    peer = local_path(root / "bom-peer")
    if args.action == "prepare":
        key, cert = leaf(ExtendedKeyUsageOID.CLIENT_AUTH)
        with (peer / "client-key.pem").open("xb") as file:
            file.write(
                key.private_bytes(
                    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
                )
            )
        with (peer / "client.pem").open("xb") as file:
            file.write(cert.public_bytes(serialization.Encoding.PEM))
        print(cert.fingerprint(hashes.SHA256()).hex().upper())
        return
    config = json.loads(local_path(peer / "window.json", file=True).read_bytes())
    if "detached" not in config["company_label"].casefold():
        raise ValueError("The company must be enrolled as detached")
    parent = config["allowed_parent"]
    writer = RemoteProductionWriter(root, config["instance_id"], config["source_instance_id"])
    session = writer.for_parent(parent)
    observed = session.run("inspect", uuid4(), parent)
    if observed.get("status") != "observed" or not observed.get("observed", {}).get("rows"):
        raise ValueError("Native BOM readback failed")
    who = subprocess.check_output(
        [str(Path(os.environ["SystemRoot"]) / "System32/whoami.exe"), "/user", "/fo", "csv", "/nh"], text=True
    )
    name, sid = next(csv.reader([who.strip()]))
    evidence = {
        "company": session.label,
        "parent": parent,
        "lines": len(observed["observed"]["rows"]),
        "status": observed["status"],
        "kind": observed["observed"]["kind"],
        "sha256": hashlib.sha256(json.dumps(observed["observed"], sort_keys=True).encode()).hexdigest(),
        "host": os.environ["COMPUTERNAME"],
        "windows_account": name,
        "sid": sid,
    }
    with (root / "receipts" / "peer.json").open("x", encoding="utf8") as output:
        json.dump(evidence, output)
    print(json.dumps(evidence))


if __name__ == "__main__":
    main()
