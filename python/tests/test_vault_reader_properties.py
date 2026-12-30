"""Offline Vault reader preflight against a disposable, framework-dependent publish.

Run with PCMRP_TEST_VAULT_SDK=1 on the Windows build laptop. No Vault credentials,
client session, installed Companion binary or upstream package feed is needed.
"""

import json
import os
import subprocess
from pathlib import Path

import pytest

if os.name == "nt":
    import winreg

PROJECT = Path(__file__).resolve().parents[2] / "scripts/vault-browser/direct/Direct.csproj"


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("PCMRP_TEST_VAULT_SDK") != "1",
    reason="Requires the Windows Vault Client 2027 SDK and .NET 10 build packs",
)
def test_reader_requires_the_transport_runtime_even_if_settings_load(tmp_path):
    # The isolated check can have no ProgramFiles environment variables.
    with winreg.OpenKey(
        winreg.HKEY_LOCAL_MACHINE,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion",
        access=winreg.KEY_READ | winreg.KEY_WOW64_64KEY,
    ) as windows:
        programs = Path(winreg.QueryValueEx(windows, "ProgramFilesDir")[0])
        programs32 = Path(winreg.QueryValueEx(windows, "ProgramFilesDir (x86)")[0])
    dotnet = programs / "dotnet/dotnet.exe"
    vendor = programs / "Autodesk/Vault Client 2027/Explorer"
    assert dotnet.is_file() and (vendor / "System.ServiceModel.Primitives.dll").is_file()
    assert not (vendor / "Microsoft.Extensions.ObjectPool.dll").exists(), "Different SDK layout"
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("DOTNET_", "COMPLUS_"))}
    env["ProgramFiles(x86)"] = str(programs32)
    env.update(
        APPDATA=str(tmp_path / "settings"),
        LOCALAPPDATA=str(tmp_path / "local"),
        ProgramData=str(tmp_path / "shared"),
        ProgramW6432=str(programs),
        ProgramFiles=str(programs),
        DOTNET_DISABLE_GUI_ERRORS="1",
        DOTNET_CLI_HOME=str(tmp_path / "cli"),
        DOTNET_CLI_TELEMETRY_OPTOUT="1",
        DOTNET_GENERATE_ASPNET_CERTIFICATE="false",
        DOTNET_NOLOGO="1",
        DOTNET_PROCESSOR_COUNT="1",
        NUGET_PACKAGES=str(tmp_path / "packages"),
    )

    def run(*args, expected=0, timeout=45):
        result = subprocess.run(
            [dotnet, *args],
            cwd=tmp_path,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=timeout,
            creationflags=subprocess.CREATE_NO_WINDOW,
            check=False,
        )
        assert result.returncode == expected, (expected, result.returncode, result.stdout[-1800:], result.stderr[-900:])

    # Use the actual project. Keep the runtime configuration separate so the
    # negative example does not require uninstalling, renaming or moving a DLL.
    publish = tmp_path / "published"
    empty = tmp_path / "offline"
    empty.mkdir()
    feeds = tmp_path / "NuGet.Config"
    feeds.write_text(
        "<configuration><packageSources><clear /></packageSources></configuration>",
        encoding="utf-8",
    )
    run(
        "publish",
        PROJECT,
        "-c",
        "Release",
        "-r",
        "win-x64",
        "--no-self-contained",
        f"-p:RestoreConfigFile={feeds}",
        "--source",
        empty,
        "--artifacts-path",
        tmp_path / "obj",
        "--output",
        publish,
        "--disable-build-servers",
        "-m:1",
        "-p:UseSharedCompilation=false",
        "-p:PublishSingleFile=false",
        "-p:DebugType=None",
        "-v:q",
        timeout=300,
    )
    app = publish / "UTEM.Vault.Reader.dll"
    good = publish / "UTEM.Vault.Reader.runtimeconfig.json"
    assert app.is_file() and good.is_file()
    assert not (publish / "Microsoft.Extensions.ObjectPool.dll").exists()
    assert not list(publish.glob("Autodesk.*.dll"))
    config = json.loads(good.read_bytes())
    options = config["runtimeOptions"]
    full = options["frameworks"]
    assert {f["name"] for f in full} >= {
        "Microsoft.NETCore.App",
        "Microsoft.WindowsDesktop.App",
        "Microsoft.AspNetCore.App",
    }
    removed = tmp_path / "without-transport.runtimeconfig.json"
    options["frameworks"] = [f for f in full if f["name"] != "Microsoft.AspNetCore.App"]
    removed.write_text(json.dumps(config), encoding="utf-8")

    # Both configurations must reach managed Main. A missing runtime host,
    # malformed publish or timeout cannot count as detecting the old bug.
    for config_path, status in [(good, 0), (removed, 10), (good, 0)]:
        args = ("exec", "--runtimeconfig", config_path, app)
        run(*args, "invalid", expected=2)
        run(*args, "--check-sdk", expected=status)
