# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for the Aerial Book Builder sidecar.

Build command (from the python/ directory):
    ..\\.venv\\Scripts\\pyinstaller sidecar.spec

Output: dist/sidecar.exe
Copy to: apps/aerial-book-builder/src-tauri/resources/sidecar.exe
"""

import sys
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

# Collect all pythonnet data files and hidden imports.
# pythonnet requires clr and its .NET runtime loader.
pythonnet_datas, pythonnet_binaries, pythonnet_hiddenimports = collect_all('pythonnet')

# reportlab has font files and other data bundled inside
reportlab_datas, reportlab_binaries, reportlab_hiddenimports = collect_all('reportlab')

a = Analysis(
    ['book_builder/main.py'],
    pathex=['.'],
    binaries=pythonnet_binaries + reportlab_binaries,
    datas=pythonnet_datas + reportlab_datas + collect_data_files('pcmrp', includes=['migrations/*.sql']),
    hiddenimports=[
        # pythonnet / CLR
        'clr',
        'clr_loader',
        'pythonnet',
        # .NET assemblies loaded at runtime by printer.py
        'System',
        'System.Printing',
        # reportlab internals
        'reportlab.graphics.barcode',
        'reportlab.lib.colors',
        'reportlab.lib.pagesizes',
        'reportlab.lib.units',
        'reportlab.pdfgen.canvas',
        # pypdf
        'pypdf',
        # python-docx
        'docx',
        # dbfread
        'dbfread',
        # our packages
        *collect_submodules('pcmrp'),
        *collect_submodules('book_builder'),
    ] + pythonnet_hiddenimports + reportlab_hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # Not needed in sidecar
        'tkinter',
        'matplotlib',
        'numpy',
        'pandas',
        'mcp',
    ],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='sidecar',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,  # Sidecar uses stdin/stdout for IPC
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
