"""Bind an independently verified coordinated cut to a Companion source enrollment."""

import argparse
import json
import re
import shutil
from datetime import datetime
from hashlib import file_digest, sha256
from pathlib import Path
from uuid import UUID


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def read_document(path, expected):
    with path.open("rb") as stream:
        encoded = stream.read(65537)
    if len(encoded) > 65536 or sha256(encoded).hexdigest() != expected:
        raise ValueError(f"Reviewed artifact changed: {path.name}")
    return json.loads(encoded)


def prepare(root: Path, destination: Path, review_sha: str, source: UUID, predecessor: str):
    if not source.int or not re.fullmatch(r"[a-f0-9]{64}", predecessor):
        raise ValueError("Invalid target source or predecessor")
    review = read_document(root / "release-verification.json", review_sha)
    pins = review["receiptsSha256"]
    cut = read_document(root / "coordinated-cut.json", pins["coordinated-cut.json"])
    reconciliation = read_document(root / "source-reconciliation.json", pins["source-reconciliation.json"])
    for name, pin in pins.items():
        relative = Path(name)
        if relative.anchor or ".." in relative.parts or (root / relative).resolve() != root.resolve() / relative:
            raise ValueError("Review refers outside its evidence directory")
        if digest(root / relative) != pin:
            raise ValueError(f"Release evidence changed: {name}")
    if (
        review["verified"] is not True
        or review["workflowsVerified"] != 5
        or cut["completed"] is not True
        or cut["operatorCoordinatedReadWindow"] is not True
        or cut["foxproFinalReadMatched"] is not True
        or cut["laptopBoundaryHashesMatch"] is not True
        or cut["backendPublished"] is not False
        or datetime.fromisoformat(cut["verifiedUtc"]) > datetime.fromisoformat(cut["windowEndsUtc"])
    ):
        raise ValueError("Release review did not verify the coordinated cut")
    original = root / "reconciled"
    generation_id = review["stagedSourceGeneration"]
    metadata = read_document(original / "generation.json", generation_id)
    receipt = metadata["receipt"]
    capture_date = metadata["capturedAtUtc"]
    if (
        metadata["schema"] != "pcmrp-prepared-source-1"
        or metadata["backendPublished"] is not False
        or receipt["schema"] != "pcmrp-isolated-source-review-1"
        or receipt["storedByteIdentityVerified"] is not True
        or generation_id != reconciliation["generation"]
        or capture_date != review["sourceDate"]
        or capture_date != reconciliation["captureUtc"]
        or receipt["captureId"] != reconciliation["storageKey"]
        or receipt["instanceId"] != reconciliation["loopbackSourceId"]
        or receipt["receiptSha256"] != cut["foxproCaptureSha256"].lower()
        or metadata["snapshotSha256"] != reconciliation["snapshotSha256"]
        or metadata["rows"] != reconciliation["counts"]
        or metadata["purchases"] != reconciliation["purchases"]
        or metadata["purchases"]["open"] != review["openPurchaseLines"]
    ):
        raise ValueError("Reviewed generation differs from the coordinated reconciliation")
    snapshot = original / "snapshot.db"
    if any((original / f"snapshot.db{suffix}").exists() for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError("Reviewed snapshot has an unsealed side file")

    destination.mkdir()
    copied = destination / snapshot.name
    with snapshot.open("rb") as incoming, copied.open("xb") as outgoing:
        shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
    if copied.stat().st_size != metadata["snapshotBytes"] or digest(copied) != metadata["snapshotSha256"]:
        raise ValueError("Copied snapshot differs from the verified generation")

    if metadata.get("partMasterProjection") == "partmast-native-revision-v3":
        native_directory = original / "source"
        if native_directory.is_symlink() or native_directory.is_junction():
            raise ValueError("Unexpected linked Engineering source")
        target = destination / "source"
        target.mkdir()
        for name in ("BOM.DBF", "BOM.FPT"):
            members = [item for item in receipt["files"] if item["name"].upper() == name]
            if len(members) != 1 or members[0]["name"] != name:
                raise ValueError("Reviewed source lacks a unique BOM table and memo")
            member = members[0]
            native_file = native_directory / name
            if (
                not 0 < member["bytes"] <= 256 * 1024 * 1024
                or native_file.is_symlink()
                or native_file.stat().st_size != member["bytes"]
            ):
                raise ValueError("Reviewed BOM input differs from its captured descriptor")
            result = target / name
            with native_file.open("rb") as incoming, result.open("xb") as outgoing:
                shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
            if result.stat().st_size != member["bytes"] or digest(result).upper() != member["sha256"]:
                raise ValueError("Copied BOM source differs from the verified capture")

    metadata["receipt"] = receipt | {
        "schema": "pcmrp-reviewed-source-handoff-1",
        "instanceId": str(source),
        "isolatedInstanceId": receipt["instanceId"],
        "isolatedGenerationId": generation_id,
        "releaseVerificationSha256": review_sha,
        "coordinatedCutSha256": pins["coordinated-cut.json"],
        "expectedPredecessor": predecessor,
        "backendManifest": review["backendManifest"],
    }
    manifest = destination / "generation.json"
    with manifest.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(metadata, stream, separators=(",", ":"), sort_keys=True)
    return digest(manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("verification_sha256")
    parser.add_argument("source_instance", type=UUID)
    parser.add_argument("expected_predecessor")
    args = parser.parse_args()
    print(prepare(args.evidence, args.destination, args.verification_sha256, args.source_instance,
                  args.expected_predecessor))
