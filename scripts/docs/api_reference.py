"""Render local, read-only reference pages from the two checked-in OpenAPI documents."""

import json
from html import escape
from itertools import groupby


def references(value):
    """Collect linked models, including alternatives, arrays and nested fields."""
    if isinstance(value, list):
        for item in value:
            yield from references(item)
    if isinstance(value, dict):
        if "$ref" in value:
            yield value["$ref"].removeprefix("#/components/schemas/")
        for item in value.values():
            yield from references(item)


def model_link(name, prefix=""):
    return f"[{name}]({prefix}{name[0].lower()}.md#{name.lower()})"


def content(value):
    parts = []
    for media, definition in value.get("content", {}).items():
        linked = " or ".join(model_link(name, "models/") for name in references(definition["schema"]))
        if media != "application/json" or not linked:
            parts.append(f"`{media}` {linked}".strip())
        else:
            parts.append(linked)
    return ", ".join(parts) or "No body"


def operations(doc, label):
    routes = [(path, method, op) for path, methods in doc["paths"].items() for method, op in methods.items()]
    yield f"# {label} operations"
    yield (
        f"{len(routes)} operations from the [OpenAPI file](openapi.json). "
        "Use the [contract guide](../README.md) to check clients locally. "
        "Each operation requires the listed `X-PCMRP-Contract` value. "
        "Only operations marked **Command** require `X-PCMRP-Command-Id`."
    )
    for area, group in groupby(sorted(routes), lambda r: r[0].split("/")[1]):
        yield f"## {area.replace('-', ' ').title()}"
        for path, method, op in group:
            params = {item["name"]: item for item in op["parameters"]}
            contract = params.pop("X-PCMRP-Contract")["schema"]
            versions = contract["enum"] if "enum" in contract else [contract["const"]]
            kind = " · **Command**" if params.pop("X-PCMRP-Command-Id", None) else ""
            yield f"### {op['operationId']}"
            yield f"`{method.upper()} {path}`{kind} · " + " or ".join(f"`{v}`" for v in versions)
            rows = []
            for name, item in params.items():
                required = "Required" if item["required"] else "Optional"
                rows.append(f"- {required} {item['in']} `{name}`")
            if "requestBody" in op:
                rows.append(f"- Request body · {content(op['requestBody'])}")
            for status, response in op["responses"].items():
                rows.append(f"- `{status}` · {content(response)}")
            yield "\n".join(rows)


def models(label, initial, group):
    yield f"# {label} models · {initial}"
    yield "[Operations](../reference.md) · [OpenAPI source](../openapi.json)"
    for name, schema in group:
        yield f"## {name}"
        required = set(schema.get("required", []))
        optional = set(schema.get("properties", {})) - required
        for kind, fields in (("Required", required), ("Optional", optional)):
            if fields:
                yield f"**{kind}** · " + ", ".join(f"`{k}`" for k in sorted(fields))
        links = sorted(set(references(schema)) - {name})
        if links:
            yield "**Related** · " + ", ".join(map(model_link, links))
        # Keep complete constraints nearby without expanding thousands of fields by default.
        raw = escape(json.dumps(schema, indent=2, ensure_ascii=False))
        yield f"<details><summary>View {name} schema</summary><pre><code>{raw}</code></pre></details>"


def build_reference(source, staging, surface, label):
    base = f"contracts/{surface}"
    doc = json.loads((source / base / "openapi.json").read_bytes())
    schemas = doc["components"]["schemas"]
    missing = set(references(doc)) - schemas.keys()
    if missing:
        raise ValueError(f"Unresolved {surface} models: {sorted(missing)}")
    directory = staging / base
    (directory / "models").mkdir(parents=True)
    (directory / "reference.md").write_text("\n\n".join(operations(doc, label)), encoding="utf-8")
    pages = []
    for initial, group in groupby(sorted(schemas.items()), lambda item: item[0][0]):
        file = f"{base}/models/{initial.lower()}.md"
        (staging / file).write_text("\n\n".join(models(label, initial, group)), encoding="utf-8")
        pages.append({initial: file})
    return [{f"{label} operations": f"{base}/reference.md"}, {f"{label} models": pages}]
