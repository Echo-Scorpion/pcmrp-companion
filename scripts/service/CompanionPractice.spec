"""Freeze the single-file worker for a laptop UTEM-Practice walkthrough."""

from pathlib import Path

repository = Path(SPECPATH).resolve().parents[1]
python_root = repository / "python"
migrations = [
    (str(python_root / "book_builder" / area / "migrations"), f"book_builder/{area}/migrations")
    for area in ("service", "pilot")
]
analysis = Analysis(
    [str(repository / "scripts/service/practice_entry.py")],
    pathex=[str(python_root)],
    datas=migrations,
    binaries=[],
    hiddenimports=[],
    hookspath=[str(Path(SPECPATH) / "pyinstaller-hooks")],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
archive = PYZ(analysis.pure)
executable = EXE(
    archive,
    analysis.scripts,
    analysis.binaries,
    analysis.datas,
    [],
    name="CompanionPractice",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
)
