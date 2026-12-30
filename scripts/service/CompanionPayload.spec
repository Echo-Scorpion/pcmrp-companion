# Build only with the pinned isolated interpreter and requirements-build.lock.
from pathlib import Path

repository = Path(SPECPATH).resolve().parents[1]
# Resolve repository resources before Analysis mutates its import search path.
# Package discovery here otherwise depends on ambient PYTHONPATH/build order.
service_data = [
    (str(repository / "python/book_builder/service/migrations"), "book_builder/service/migrations"),
]
entries = {
    "InventoryServiceWorker": "scripts/service/worker_entry.py",
    "InventoryViewWorker": "scripts/service/inventory-worker/worker_entry.py",
    "CompanionEnrollment": "scripts/service/enroll_entry.py",
}
for name, entry in entries.items():
    analysis = Analysis(
        [str(repository / entry)],
        pathex=[str(repository / "python")],
        datas=service_data,
        binaries=[], hiddenimports=[], hookspath=[str(Path(SPECPATH) / "pyinstaller-hooks")],
        hooksconfig={}, runtime_hooks=[],
        excludes=[], noarchive=False, optimize=0,
    )
    archive = PYZ(analysis.pure)
    executable = EXE(
        archive, analysis.scripts, [], exclude_binaries=True, name=name,
        debug=False, bootloader_ignore_signals=False, strip=False, upx=False,
        console=True, disable_windowed_traceback=False,
    )
    COLLECT(executable, analysis.binaries, analysis.datas, strip=False, upx=False, name=name)
