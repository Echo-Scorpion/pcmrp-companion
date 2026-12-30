"""Opt-in Windows test tools. Only pinned local ZIPs. No installer, network fetch or persistent broker."""

import os
import re
import stat
import subprocess
from contextlib import contextmanager
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread, Timer
from time import monotonic, sleep
from zipfile import ZipFile

from pilot_tests.identity_https import HOST, ROOT

TOOLS = ROOT / "tmp/federation-636"
# GitHub release asset SHA-256 digests for keycloak/keycloak and adoptium/temurin21-binaries.
KEYCLOAK = ("keycloak-26.8.4", "4e9aad1a4beed29335f2b4e0880cbf63409c9e87ec99ae2de89a44870e88b1d0")
JDK = ("jdk-21.0.13.1+2", "bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2")


def _unpack(work, name, pin):
    path = TOOLS / (name + ".zip")
    if path.resolve().parent != TOOLS:
        raise AssertionError("Unexpected tool location")
    with path.open("rb") as raw:
        if file_digest(raw, "sha256").hexdigest() != pin:
            raise AssertionError("The broker rehearsal needs the verified official tool archives")
        raw.seek(0)
        with ZipFile(raw) as z:
            root = work / name
            for file in z.infolist():
                bits = file.filename.rstrip("/").split("/")
                if (
                    bits[0] != name
                    or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in bits)
                    or stat.S_ISLNK(file.external_attr >> 16)
                    or not work.joinpath(*bits).resolve().is_relative_to(root)
                ):
                    raise AssertionError("Unexpected broker tool path")
            z.extractall(work)
    return root


@contextmanager
def tools():
    if os.getenv("PCMRP_TEST_SAML_BROKER") != "1" or os.name != "nt" or TOOLS.resolve() != TOOLS:
        raise AssertionError("Use the private Windows test directory")
    with TemporaryDirectory(dir=TOOLS, prefix="private-") as folder:
        work = Path(folder)
        yield work, _unpack(work, *KEYCLOAK), _unpack(work, *JDK)


def _command(work, kc, jdk, port):
    # Same Quarkus entry point as bin/kc.bat. Own the JVM directly so timeout,
    # test failure and cancellation can stop it without leaving a child shell.
    (work / "hosts").write_text("127.0.0.1 localhost " + HOST + "\n", encoding="ascii")
    return [
        jdk / "bin/java.exe",
        "-Xms32m",
        "-Xmx224m",
        "-XX:MaxMetaspaceSize=176m",
        "-XX:ReservedCodeCacheSize=48m",
        "-XX:MaxDirectMemorySize=56m",
        "-XX:TieredStopAtLevel=1",
        "-XX:ActiveProcessorCount=2",
        "-XX:+UseSerialGC",
        "-XX:+ExitOnOutOfMemoryError",
        "-Dfile.encoding=UTF-8",
        "-Duser.language=en",
        "-Duser.country=US",
        "-Djava.net.preferIPv4Stack=true",
        f"-Djdk.net.hosts.file={work / 'hosts'}",
        f"-Duser.home={work}",
        f"-Djava.io.tmpdir={work}",
        "-Dprogram.name=kc.bat",
        "-Djava.util.concurrent.ForkJoinPool.common.threadFactory=io.quarkus.bootstrap.forkjoin.QuarkusForkJoinWorkerThreadFactory",
        *[
            "--add-opens=java.base/" + name + "=ALL-UNNAMED"
            for name in ("java.util", "java.util.concurrent", "java.security", "java.lang")
        ],
        "--enable-native-access=ALL-UNNAMED",
        f"-Dkc.home.dir={kc.as_posix()}",
        f"-Djboss.server.config.dir={kc / 'conf'}",
        f"-Dkeycloak.theme.dir={kc / 'themes'}",
        "-cp",
        kc / "lib/quarkus-run.jar",
        "io.quarkus.bootstrap.runner.QuarkusEntryPoint",
        "start-dev",
        "--import-realm",
        "--db=dev-mem",
        "--cache=local",
        "--health-enabled=false",
        "--metrics-enabled=false",
        "--hostname=https://" + HOST,
        "--hostname-strict=true",
        "--http-enabled=false",
        "--http-host=127.0.0.1",
        f"--https-port={port}",
        f"--https-certificate-file={work / 'tls.pem'}",
        f"--https-certificate-key-file={work / 'tls-key.pem'}",
    ]


@contextmanager
def running(work, kc, jdk, port, ready):
    env = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "PROCESSOR_ARCHITECTURE"}}
    env.update(TMP=str(work), TEMP=str(work), USERPROFILE=str(work), HOME=str(work), JAVA_HOME=str(jdk))
    args = _command(work, kc, jdk, port)
    deadline = monotonic() + 140
    diagnostics = set()

    def status(output):
        # Report only error categories, never IAM event, form, token or request values.
        for raw in output:
            line = raw.decode("utf-8", "replace")
            if "ERROR" in line or "Exception" in line or "WARN" in line:
                diagnostics.update(re.findall(r"\b(?:[A-Za-z]+Exception|[A-Z_]{3,}_ERROR|KC-[A-Z]+-\d+)\b", line))
                for reason in (
                    "Unknown option",
                    "Invalid value",
                    "Failed to import",
                    "out of memory",
                    "Unrecognized field",
                    "Invalid redirect",
                    "Address already in use",
                    "Failed to start",
                    "invalid_redirect_uri",
                    "invalid_signature",
                    "invalid_saml_response",
                    "invalid_user_credentials",
                    "invalid_code",
                    "invalid_request",
                    "identity_provider_login_failure",
                    "identity_provider_unexpected_error",
                    "invalid_authentication_session",
                    "access_denied",
                    "user_not_found",
                ):
                    if reason in line:
                        diagnostics.add(reason)

    for built in (False, True):
        with subprocess.Popen(
            args,
            cwd=work,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ) as process:
            output = Thread(target=status, args=(process.stdout,), daemon=True)
            output.start()
            # Initial JVM augmentation can relaunch once. Keep the entire
            # lifetime inside the test deadline even after that relaunch.
            limit = Timer(min(165, max(1, deadline + 50 - monotonic())), process.kill)
            limit.daemon = True
            limit.start()
            try:
                while monotonic() < deadline and process.poll() is None:
                    if ready():
                        yield
                        return
                    sleep(0.4)
                if process.poll() == 10 and not built:
                    # Initial reaugmentation requests one relaunch, like kc.bat.
                    args.insert(1, "-Dkc.config.built=true")
                    continue
                raise AssertionError("The private issuer did not become ready")
            except Exception:
                if diagnostics:
                    print("Private broker diagnostics:", ", ".join(sorted(diagnostics)))
                raise
            finally:
                limit.cancel()
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=6)
                output.join(timeout=2)
