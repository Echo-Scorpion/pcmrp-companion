"""A changed input cannot receive a successful frozen-bundle receipt."""

import pytest
from build_checklist_proof import verify_inputs


def test_policy_identity_covers_local_transitive_module_imports():
    import ast
    from pathlib import Path

    from checklist_probe import SOURCE_NAMES

    folder = Path(__file__).parent
    for name in SOURCE_NAMES:
        for node in ast.walk(ast.parse((folder / name).read_text())):
            if isinstance(node, ast.ImportFrom):
                modules = [node.module or ""]
            elif isinstance(node, ast.Import):
                modules = [value.name for value in node.names]
            else:
                continue
            for module in modules:
                target = module.split(".")[0] + ".py"
                if (folder / target).is_file():
                    assert target in SOURCE_NAMES, (name, target)


def test_source_change_during_packaging_is_rejected(monkeypatch):
    monkeypatch.setattr("build_checklist_proof.input_hashes", lambda *_: {"checklist_manager.py": "changed"})
    with pytest.raises(RuntimeError, match="Build inputs changed"):
        verify_inputs(None, None, {"checklist_manager.py": "original"})
