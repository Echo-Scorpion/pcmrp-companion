"""Exercise the dynamic barcode registrations that both frozen hosts depend on."""

import ast
import importlib.util
from pathlib import Path

from reportlab.graphics import barcode

ROOT = Path(__file__).resolve().parent


def test_every_barcode_factory_import_is_available_in_both_frozen_hosts():
    # _BCW formats an import at runtime. A static Python import graph misses it.
    widgets = Path(barcode.__file__).with_name("widgets.py")
    source = ast.parse(widgets.read_bytes())
    calls = [
        node
        for node in ast.walk(source)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "_BCW"
    ]
    assert calls
    required = {ast.literal_eval(node.args[3]) for node in calls}
    assert all(name.startswith("reportlab.graphics.barcode.") for name in required)
    hooks = ROOT / "pyinstaller-hooks"
    hook = ast.parse((hooks / "hook-reportlab.graphics.barcode.py").read_bytes())
    (entries,) = [
        node.value
        for node in hook.body
        if isinstance(node, ast.Assign)
        and any(
            isinstance(target, ast.Name) and target.id == "hiddenimports"
            for target in node.targets
        )
    ]
    imports = ast.literal_eval(entries)
    assert len(imports) == len(set(imports))
    assert required <= set(imports)
    assert all(importlib.util.find_spec(module) is not None for module in imports)
    # Verify wiring without evaluating either PyInstaller spec or creating files.
    for name in ("CompanionPayload", "CompanionPractice"):
        spec = ast.parse((ROOT / (name + ".spec")).read_bytes())
        analyses = [
            call
            for call in ast.walk(spec)
            if isinstance(call, ast.Call)
            and isinstance(call.func, ast.Name)
            and call.func.id == "Analysis"
        ]
        assert analyses
        expected = ast.parse(
            "str(Path(SPECPATH) / 'pyinstaller-hooks')", mode="eval"
        ).body
        for call in analyses:
            (paths,) = [kw.value for kw in call.keywords if kw.arg == "hookspath"]
            assert isinstance(paths, ast.List)
            assert any(ast.dump(expr) == ast.dump(expected) for expr in paths.elts)
    image = barcode.createBarcodeDrawing("QR", value="COMPANION-DEMO")
    assert image.width > 0 and image.height > 0
