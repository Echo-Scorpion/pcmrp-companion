"""Collect an isolated phone or recording workflow from exactly one Node file."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET


def dependency(name):
    """Declare how the browser gets its code, including imports through fixtures."""
    groups = {
        "training": (
            "src/station/manual.browser.mjs",
            "src/station/station.browser.mjs",
        ),
        "posted": ("src/posted/posted.browser.mjs",),
        "capture": (
            "src/capture/capture.browser.mjs",
            "src/capture/entry.browser.mjs",
            "src/kanbanPhone/phone.browser.mjs",
            "src/procedureMobile/import.browser.mjs",
            "src/procedureMobile/mobile.browser.mjs",
            "src/procedureMobile/paired.browser.mjs",
        ),
        "native": (
            "tests/on-device/practice.browser.mjs",
            "tests/on-device/longCapture.browser.mjs",
            "tests/on-device/pairedReview.browser.mjs",
        ),
        "bundle": (
            "src/service/procedureMediaStudio/browser.mjs",
            "src/service/procedureMediaStudio/extension.browser.mjs",
            "src/service/procedureMediaStudio/sequence.browser.mjs",
            "tests/on-device/phoneEnglish.browser.mjs",
        ),
    }
    for group, paths in groups.items():
        if name in paths:
            return group
    raise ValueError(
        "Declare the code used by this mobile workflow before collecting results."
    )


def built_assistant(stdout, crate, target):
    """Only the test executable returned by this Cargo invocation is eligible."""
    found = []
    for line in stdout.splitlines():
        event = json.loads(line)
        if (
            event.get("reason") == "compiler-artifact"
            and event.get("profile", {}).get("test")
            and event.get("target", {}).get("name") == "app_lib"
            and event.get("manifest_path") == str(crate / "Cargo.toml")
            and event.get("executable")
        ):
            found.append(Path(event["executable"]))
    if len(found) != 1:
        raise ValueError("Cargo did not select one Companion test binary.")
    exe = found[0]
    if (
        not re.fullmatch(r"app_lib-[a-f0-9]+\.exe", exe.name)
        or exe.parent != target / "debug/deps"
        or exe.resolve() != exe
        or not exe.is_file()
    ):
        raise ValueError("Unexpected test binary for the offline recording.")
    return exe


def publish(app, name, raw, report):
    """Node's JUnit reporter can omit the filename. One run selects only one file."""
    source = (app / name).read_text(encoding="utf-8")
    titles = re.findall(r"(?m)^test\(\s*'([^']+)'\s*,", source)
    suite = ET.parse(raw)
    cases = list(suite.iter("testcase"))
    if (
        not titles
        or len(set(titles)) != len(titles)
        or sorted(case.get("name", "") for case in cases) != sorted(titles)
        or any(node.tag in {"error", "failure", "skipped"} for node in suite.iter())
    ):
        raise ValueError("Missing, duplicate, failed or skipped mobile workflow case.")
    for case in cases:
        if case.get("file") and (app / case.get("file")).resolve() != app / name:
            raise ValueError("Unexpected source file in the mobile report.")
        case.set("file", name)
        case.set("classname", name)
    with report.open("xb") as stream:
        suite.write(stream, encoding="utf-8", xml_declaration=True)


def collect(name, report, root, env, job, flags):
    app = root / "apps/aerial-book-builder"
    file = app / name
    kind = dependency(name)
    if file.resolve() != file or not file.is_file():
        raise ValueError("Missing or redirected mobile test.")
    for key in (
        "COMPANION_TEST_ASSIST_BINARY",
        "COMPANION_RECORDER_SAMPLE",
        "SOP_VIDEO_VALIDATOR",
    ):
        env.pop(key, None)
    options = dict(env=env, check=False, creationflags=flags)
    if kind == "native":
        crate, build, _ = job("native", [])
        target = Path(env.get("CARGO_TARGET_DIR", crate / "target")).resolve()
        env["TAURI_CONFIG"] = (crate / "tauri.companion.conf.json").read_text(
            encoding="utf-8"
        )
        env.pop("COMPANION_VAULT_READER_SHA256", None)
        env.pop("COMPANION_TRANSLATION_MANIFEST_SHA256", None)
        result = subprocess.run(
            [
                *build[: build.index("--")],
                "--no-run",
                "--message-format=json-render-diagnostics",
            ],
            cwd=crate,
            stdout=subprocess.PIPE,
            **options,
        )
        if result.returncode:
            return result.returncode
        env["COMPANION_TEST_ASSIST_BINARY"] = str(
            built_assistant(result.stdout.decode("utf-8"), crate, target)
        )
    elif kind != "bundle":
        # Build the exact Vite root that this fixture serves, within the same lock.
        out = root / "tmp" / f"{kind}-web"
        if out.resolve() != out or (
            out.exists()
            and (
                not out.is_dir()
                or any(
                    p.name not in {"index.html", "assets", "web.config"}
                    for p in out.iterdir()
                )
                or any(p.resolve() != p for p in out.rglob("*"))
            )
        ):
            raise ValueError(
                "Review unexpected files in the detached preview before rebuilding."
            )
        cwd, build, _ = job(kind, [])
        result = subprocess.run(build, cwd=cwd, **options)
        if result.returncode:
            return result.returncode
        if not (out / "index.html").is_file() or not (out / "web.config").is_file():
            raise ValueError("Mobile preview build is incomplete.")
    raw = report.with_name("node.xml")
    command = [
        shutil.which("node") or "node",
        "--test",
        "--test-concurrency=1",
        "--test-reporter=junit",
        "--test-reporter-destination=" + str(raw),
        name,
    ]
    result = subprocess.run(command, cwd=app, **options)
    if result.returncode:
        return result.returncode
    publish(app, name, raw, report)
    return 0


def run(check, args, report):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("file")
    parser.add_argument("--results", required=True)
    parser.add_argument("--compact", action="store_true")
    options = parser.parse_args(args)
    kind = dependency(options.file)
    env = check["child_environment"]()
    size = "large"
    if options.compact:
        check["compact_job"]("mobile", env)
        if kind != "native":
            size = "compact"
    with check["reserve"](
        Path(tempfile.gettempdir()) / "pcmrp-companion-validation-v1.lock"
    ):
        memory = check["windows_memory"]()
        if memory and not check["budget"](size, *memory):
            raise check["Busy"]("Low memory for the mobile rehearsal.")
        report.parent.mkdir(parents=True, exist_ok=False)
        flags = subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 0
        print("Testing", options.file, "with", kind, flush=True)
        return collect(options.file, report, check["ROOT"], env, check["job"], flags)
