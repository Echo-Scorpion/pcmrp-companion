"""Tests for PcmrpReader - PCMRP .dbf file reader."""

import os
from pathlib import Path

import pytest

from pcmrp.models import AERIAL_PREFIXES
from pcmrp.reader import PcmrpReader
from pcmrp.snapshot_reader import SnapshotReader

# Dataset tests are opt-in; never silently discover operational folders.
_configured_dataset = os.environ.get("PCMRP_DATA_PATH")
PCMRP_DATA_PATH = Path(_configured_dataset) if _configured_dataset else None


@pytest.fixture
def reader():
    """Create reader with test data, skip if data not available."""
    if PCMRP_DATA_PATH is None or not PCMRP_DATA_PATH.exists():
        pytest.skip(f"PCMRP data not available at {PCMRP_DATA_PATH}")

    return PcmrpReader(str(PCMRP_DATA_PATH))


def test_reader_initialization():
    """Test that reader initializes with valid path."""
    if PCMRP_DATA_PATH is None or not PCMRP_DATA_PATH.exists():
        pytest.skip(f"PCMRP data not available at {PCMRP_DATA_PATH}")

    reader = PcmrpReader(str(PCMRP_DATA_PATH))
    assert reader.pcmrp_path == PCMRP_DATA_PATH


def test_reader_initialization_bad_path(tmp_path):
    """Test that reader raises error for invalid path."""
    with pytest.raises(FileNotFoundError):
        PcmrpReader(str(tmp_path / "missing-company"))


def test_find_dbf_case_insensitive(reader):
    """Test that _find_dbf finds files case-insensitively."""
    # Should find PARTMAST.dbf even if queried with lowercase
    dbf_file = reader._find_dbf("partmast")
    assert dbf_file is not None
    assert dbf_file.exists()
    assert dbf_file.stem.upper() == "PARTMAST"


def test_find_dbf_not_found(reader):
    """Test that _find_dbf returns None for nonexistent table."""
    dbf_file = reader._find_dbf("NONEXISTENT")
    assert dbf_file is None


def test_load_table_partmast(reader):
    """Test loading PARTMAST table."""
    partmast = reader._load_table("PARTMAST")
    assert isinstance(partmast, list)
    assert len(partmast) > 0
    # Each record should be a dict
    assert all(isinstance(r, dict) for r in partmast)


def test_load_table_caching(reader):
    """Test that _load_table caches results."""
    partmast1 = reader._load_table("PARTMAST")
    partmast2 = reader._load_table("PARTMAST")
    # Should be the same object (cached)
    assert partmast1 is partmast2


def test_load_table_not_found(reader):
    """Test that _load_table raises error for missing table."""
    with pytest.raises(FileNotFoundError):
        reader._load_table("NONEXISTENT")


def test_clear_cache(reader):
    """Test that clear_cache empties the cache."""
    # Load a table
    reader._load_table("PARTMAST")
    assert "PARTMAST" in reader._table_cache

    # Clear cache
    reader.clear_cache()
    assert len(reader._table_cache) == 0


def test_aerial_prefixes_defined():
    """Snapshot classification and production selections share one prefix list."""
    expected_prefixes = {"UTLN", "UTLI", "UVN", "UVI", "UJI", "UJN", "UTN", "UTI", "ARP", "ASC", "ASP"}
    assert len(AERIAL_PREFIXES) == len(expected_prefixes)
    assert set(AERIAL_PREFIXES) == expected_prefixes
    assert SnapshotReader.AERIAL_PREFIXES is AERIAL_PREFIXES
