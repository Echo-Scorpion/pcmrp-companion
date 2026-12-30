"""Read source/index metadata without importing the app or traversing operational data.

Run from the repository root: python scripts/inventory_cleanup_dependencies.py --output
tmp/cleanup-inventory/current.json. Requires Node and the app's installed TypeScript.
Output is derived local evidence, not a removability decision or a runtime trace.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import posixpath
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = "apps/aerial-book-builder/"
SCOPES = ["apps", "python", "scripts", ".github"]
SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".html", ".rs", ".sql", ".json", ".toml", ".spec", ".ps1", ".bat", ".sh", ".yml"}
EXCLUDED_PARTS = {"coverage", "node_modules", "target", "dist", "build", "test-results", "playwright-report", "__pycache__"}

TS_SCAN = r"""
const ts = require('typescript');
const fs = require('fs');
const files = JSON.parse(fs.readFileSync(0, 'utf8'));
const result = {imports: [], calls: [], routes: []};
for (const file of files) {
  const sf = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true);
  const line = n => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  function visit(n, base = '') {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier))
      result.imports.push({path:file.path, line:line(n), spec:n.moduleSpecifier.text});
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0]))
        result.imports.push({path:file.path, line:line(n), spec:n.arguments[0].text});
      if (/^(sidecarCall|useReactiveData|useSidecarQuery|useServerQuery|invoke)$/.test(callee)) {
        const arg = n.arguments[0];
        const literal = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg));
        result.calls.push({path:file.path, line:line(n), callee, method:literal ? arg.text : null});
      }
      if (callee === 'usePrintActions' && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
        const p = n.arguments[0].properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'generateMethod');
        if (p && ts.isStringLiteral(p.initializer))
          result.calls.push({path:file.path, line:line(p), callee:'usePrintActions.generateMethod', method:p.initializer.text});
      }
    }
    if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))) {
      const opening = ts.isJsxElement(n) ? n.openingElement : n;
      if (opening.tagName.getText(sf) === 'Route') {
        let part = '', element = null;
        for (const a of opening.attributes.properties) {
          if (!ts.isJsxAttribute(a)) continue;
          if (a.name.text === 'path' && a.initializer && ts.isStringLiteral(a.initializer)) part = a.initializer.text;
          if (a.name.text === 'element' && a.initializer) element = a.initializer.getText(sf);
        }
        base = (base + '/' + part).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
        if (element) {
          const names = [...element.matchAll(/<([A-Z]\w*)\b/g)].map(m => m[1]);
          const component = names.find(x => !['Suspense','PageFallback'].includes(x));
          if (component && !['AppLayout','DefaultModuleRouter'].includes(component))
            result.routes.push({path:base, component, line:line(n), redirect:component === 'Navigate'});
        }
      }
    }
    ts.forEachChild(n, child => visit(child, base));
  }
  visit(sf);
}
process.stdout.write(JSON.stringify(result));
"""


def git(*args: str) -> list[str]:
    """NUL-separated Git metadata; never enumerate ignored directory contents."""
    raw = subprocess.check_output(["git", "-C", str(ROOT), *args], stderr=subprocess.PIPE)
    return [p for p in raw.decode("utf-8").split("\0") if p]


def is_test(path: str) -> bool:
    return "/tests/" in path or ".test." in path or "/contracts/" in path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    tracked = set(git("ls-files", "-z"))
    untracked = set(git("ls-files", "--others", "--exclude-standard", "-z", "--", *SCOPES))
    changed = set(git("diff", "--name-only", "-z", "HEAD"))
    staged = set(git("diff", "--cached", "--name-only", "-z"))
    sources = {}
    omitted = []
    for path in sorted(tracked | untracked):
        parts = Path(path).parts
        if parts[0] not in SCOPES or EXCLUDED_PARTS.intersection(parts) or Path(path).suffix not in SUFFIXES:
            continue
        # Source scope deliberately excludes data/, docs/, scratch, profiles and binaries.
        disk = ROOT / path
        if disk.is_symlink() or not disk.resolve().is_relative_to(ROOT) or not disk.is_file():
            omitted.append(path)
            continue
        sources[path] = disk.read_text(encoding="utf-8-sig")

    ts_files = [{"path": p, "text": t} for p, t in sources.items() if Path(p).suffix in {".ts", ".tsx", ".js", ".mjs", ".cjs"}]
    scanned = json.loads(subprocess.check_output(
        ["node", "-e", TS_SCAN], cwd=ROOT / APP,
        input=json.dumps(ts_files).encode("utf-8"),
    ))
    imports = defaultdict(list)
    modules = {p[7:-3].replace("/", ".").removesuffix(".__init__"): p for p in sources if p.startswith("python/") and p.endswith(".py")}
    handlers = {}
    removed = []
    python_refs = defaultdict(list)
    for path, content in sources.items():
        if not path.endswith(".py"):
            continue
        tree = ast.parse(content, filename=path)
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or "", *((node.module or "") + "." + a.name for a in node.names)]
                if isinstance(node, ast.ImportFrom) and node.level:
                    package = path[7:].split("/")[:-1]
                    base = package[:len(package) - node.level + 1]
                    names = [".".join([*base, name]).rstrip(".") for name in names]
                for name in dict.fromkeys(names):
                    if name in modules and modules[name] != path:
                        imports[modules[name]].append({"path": path, "line": node.lineno, "kind": "python-import"})
            if path == "python/book_builder/main.py":
                if isinstance(node, ast.Assign) and any(isinstance(t, ast.Attribute) and t.attr == "handlers" for t in node.targets) and isinstance(node.value, ast.Dict):
                    handlers = {k.value: {"function": v.attr, "line": k.lineno} for k, v in zip(node.value.keys, node.value.values, strict=True)}
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "pop" and isinstance(node.func.value, ast.Attribute) and node.func.value.attr == "handlers":
                    removed.append({"method": node.args[0].value, "line": node.lineno})
                if isinstance(node, ast.Attribute) and node.attr.startswith("handle_"):
                    python_refs[node.attr].append(node.lineno)

    for edge in scanned["imports"]:
        spec = edge["spec"]
        if not spec.startswith("."):
            continue
        base = posixpath.normpath(posixpath.join(posixpath.dirname(edge["path"]), spec))
        candidates = [base, *(base + s for s in (".ts", ".tsx", ".js", ".css")), *(base + "/index" + s for s in (".ts", ".tsx", ".js"))]
        target = next((p for p in candidates if p in sources or p in tracked), None)
        if target:
            imports[target].append({"path": edge["path"], "line": edge["line"], "kind": "ts-import-or-export"})

    rpc_calls = [c for c in scanned["calls"] if c["callee"] != "invoke"]
    literal_frontend = {c["method"] for c in rpc_calls if c["method"] and c["path"].startswith(APP + "src/") and not is_test(c["path"])}
    registry = []
    for name, entry in sorted(handlers.items()):
        refs = python_refs[entry["function"]]
        registry.append({
            "method": name, **entry,
            "default_production_gated": name in {r["method"] for r in removed},
            "callers": [c for c in rpc_calls if c["method"] == name],
            "main_function_references": refs,
        })

    outgoing = defaultdict(set)
    for target, edges in imports.items():
        for edge in edges:
            outgoing[edge["path"]].add(target)
    reachable = set()
    pending = [APP + "src/main.tsx"]
    while pending:
        path = pending.pop()
        if path in reachable:
            continue
        reachable.add(path)
        pending.extend(outgoing[path] - reachable)

    records = []
    for path, content in sources.items():
        records.append({
            "path": path,
            "provenance": "untracked" if path in untracked else "tracked-modified" if path in changed else "tracked-clean",
            "staged": path in staged,
            "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
            "test": is_test(path),
            "frontend_import_reachable": path in reachable,
            "package_wildcard": path.startswith(("python/book_builder/", "python/pcmrp/")) and path.endswith(".py"),
            "incoming_imports": imports[path],
        })

    groups = Counter("/".join(p.split("/")[:2]) if p.startswith(("data/", "docs/", "apps/", "python/")) else p.split("/")[0] for p in tracked)
    result = {
        "base_commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "methodology": "Git index + scoped nonignored source; Python/TypeScript AST; LF-normalized UTF-8 source hashes; no app imports, data traversal, runtime calls or removability inference.",
        "tracked_path_counts": dict(sorted(groups.items())),
        "source_provenance_counts": dict(Counter(r["provenance"] for r in records)),
        "tracked_changed_paths": sorted(changed),
        "omitted_source_paths": omitted,
        "routes": scanned["routes"],
        "registry_count": len(handlers),
        "default_production_gates": removed,
        "literal_frontend_rpc_count": len(literal_frontend),
        "literal_frontend_without_registry": sorted(literal_frontend - handlers.keys()),
        "registry_without_literal_frontend": sorted(handlers.keys() - literal_frontend),
        "rpc_registry": registry,
        "dynamic_rpc_calls": [c for c in rpc_calls if c["method"] is None],
        "native_invokes": [c for c in scanned["calls"] if c["callee"] == "invoke"],
        "source_files": records,
    }
    # Require an ignored scratch destination; do not overwrite source or accepted evidence.
    output = args.output if args.output.is_absolute() else ROOT / args.output
    output = output.resolve()
    allowed = (ROOT / "tmp/cleanup-inventory").resolve()
    if not output.is_relative_to(allowed) or output.suffix != ".json":
        parser.error("--output must name a JSON file beneath tmp/cleanup-inventory/")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"source_files": len(records), "registry_count": len(handlers), "canonical_routes": sum(not r["redirect"] for r in scanned["routes"]), "provenance": result["source_provenance_counts"]}))


if __name__ == "__main__":
    main()
