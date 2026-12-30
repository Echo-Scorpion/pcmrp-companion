# Build only with the isolated pinned interpreter and requirements-build.lock.
from pathlib import Path

repository = Path(SPECPATH).resolve().parents[2]
analysis = Analysis(
    [str(repository / "scripts/service/library-worker/worker_entry.py")],
    pathex=[str(repository / "python")],
    datas=[], binaries=[], hiddenimports=[], hookspath=[], hooksconfig={},
    runtime_hooks=[], excludes=[], noarchive=False, optimize=0,
)
archive = PYZ(analysis.pure)
executable = EXE(
    archive, analysis.scripts, [], exclude_binaries=True, name="LibraryWorker",
    debug=False, bootloader_ignore_signals=False, strip=False, upx=False,
    console=True, disable_windowed_traceback=False,
)
COLLECT(executable, analysis.binaries, analysis.datas, strip=False, upx=False, name="LibraryWorker")
