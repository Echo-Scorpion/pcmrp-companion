"""The enrolled Windows task runs a self-contained reader in isolated Python."""

import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile


def test_trial_reader_starts_outside_the_checkout_without_any_operational_inputs(tmp_path):
    builder = Path(__file__).resolve().parents[2] / "scripts/release/companion/Build-SupplierTrialReader.py"
    archive = tmp_path / "reader.pyz"
    subprocess.run([sys.executable, str(builder), str(archive)], cwd=tmp_path, check=True)
    result = subprocess.run(
        [sys.executable, "-I", "-S", str(archive), "--help"], cwd=tmp_path, check=True, capture_output=True, text=True
    )
    for required_argument in ("--source", "--output", "--actor-sid", "--service-instance"):
        assert required_argument in result.stdout
    with ZipFile(archive) as reader:
        assert "dbfread/LICENSE" in reader.namelist()
        assert all(name.endswith(".py") or name == "dbfread/LICENSE" for name in reader.namelist())
