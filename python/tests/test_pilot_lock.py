"""Keep the local pilot test environment consistent with the pinned Windows service."""

import tomllib
from pathlib import Path

PYTHON = Path(__file__).resolve().parents[1]
SCRIPTS = PYTHON.parent / "scripts"


def _lock_pins(path: Path) -> set[str]:
    lines = path.read_text(encoding="utf-8").splitlines()
    return {line.split()[0].lower() for line in lines if line and line[0].isalnum()}


def test_pilot_extra_resolves_to_service_versions():
    project = tomllib.loads((PYTHON / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    packages = tomllib.loads((PYTHON / "uv.lock").read_text(encoding="utf-8"))["package"]
    root = next(package for package in packages if package["name"] == project["name"])
    extra = root["optional-dependencies"].get("pilot", [])
    versions = {package["name"]: package["version"] for package in packages}
    locked = {f"{dep['name']}=={versions[dep['name']]}" for dep in extra}
    declared = {pin.lower() for pin in project["optional-dependencies"]["pilot"]}
    assert locked == declared, "Run uv lock in python/ after changing the pilot dependencies"

    service_pins = _lock_pins(SCRIPTS / "service/requirements.lock")
    assert declared <= service_pins, f"Missing pilot pins in the service lock: {declared - service_pins}"


def test_pilot_api_and_bridge_keep_direct_runtime_dependencies():
    # pilot.api_contract and pilot.runtime use Pydantic and cryptography.
    # Their bridge_assertions and bridge_runtime imports require PyJWT and Uvicorn.
    # Keep this minimum independent of both pyproject and the generated uv lock.
    pilot = _lock_pins(SCRIPTS / "probes/policy-service/requirements.lock")
    service = _lock_pins(SCRIPTS / "service/requirements.lock")
    project = tomllib.loads((PYTHON / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    declared = {pin.lower() for pin in project["optional-dependencies"]["pilot"]}

    for name in ("pydantic", "cryptography", "pyjwt", "uvicorn"):
        prefix = f"{name}=="
        expected = {pin for pin in pilot if pin.startswith(prefix)}
        assert len(expected) == 1, f"Expected one pilot runtime pin for {name}, got {expected}"
        assert {pin for pin in declared if pin.startswith(prefix)} == expected
        assert {pin for pin in service if pin.startswith(prefix)} == expected
