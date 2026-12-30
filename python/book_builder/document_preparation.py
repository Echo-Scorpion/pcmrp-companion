"""Retain and verify the rendering inputs for one reviewed document request."""

import hashlib
import json
from dataclasses import asdict, fields
from decimal import Decimal
from pathlib import Path

from book_builder.document_artifact import ArtifactError
from book_builder.retained_bytes import describe_bytes, matches_bytes, retain_bytes, valid_byte_description
from pcmrp.models import DEFAULT_WORK_ORDER_TYPES, BomNode, canonical_sub_assembly_name
from pcmrp.snapshot import SnapshotManager

_NODE_FIELDS = tuple(
    field.name for field in fields(BomNode) if field.name not in {"children", "work_order_total", "make_in_house"}
)
_LABELS = {
    "individual_work_order": "Work Order",
    "production_book": "Production Book",
    "production_orders_report": "Production Orders Report",
}

REPORT_SELECTION_ERRORS = {
    "no_units": "No units resolved for the Production Orders Report",
    "stale_table": "The Production Orders table changed. Refresh it before preparing the Report.",
    "invalid_rows": "The Report row selection is invalid. Refresh the Production Orders table.",
}


class ReportSelectionError(ValueError):
    def __init__(self, code: str):
        if code not in REPORT_SELECTION_ERRORS:
            raise ValueError("Invalid Report selection error")
        self.code = code
        super().__init__(REPORT_SELECTION_ERRORS[code])


def preparation_view(preparation_id, resolutions, source):
    problems = tuple(dict.fromkeys(problem for result in resolutions for problem in result.problems))
    warnings = [f"{preparation_id}:drawings"] if problems else []
    if source["is_stale"] or source["offline"]:
        warnings.append(f"{preparation_id}:source")
    return {
        "preparation_id": preparation_id,
        "source": source,
        "warning_ids": warnings,
        "missing_drawings": sorted({problem.part_number for problem in problems}),
        "drawing_problems": [asdict(problem) for problem in problems],
    }


def planning_document_metadata(plan, freshness):
    return {
        **{
            key: plan[key]
            for key in (
                "mode",
                "authoritative_path",
                "writes_permitted",
                "snapshot_id",
                "as_of_date",
                "policy_version",
            )
        },
        "freshness": freshness,
    }


def select_report_items(inputs: dict, request: dict) -> list[dict]:
    """Select reviewed membership from canonical backend rows, never quantities."""
    if not inputs["aerial_parts"]:
        raise ReportSelectionError("no_units")
    items = inputs["items"]
    visible = request["visible_parts"]
    if visible is not None:
        if not request["table_id"] or request["table_id"] != inputs["table_id"]:
            raise ReportSelectionError("stale_table")
        if not isinstance(visible, list) or any(not isinstance(part, str) for part in visible):
            raise ReportSelectionError("invalid_rows")
        by_part = {item["part_number"]: item for item in items}
        if len(set(visible)) != len(visible) or any(part not in by_part for part in visible):
            raise ReportSelectionError("invalid_rows")
        items = [by_part[part] for part in visible]
    if request["filter_needs_only"]:
        items = [item for item in items if item["net_needed"] > 0]
    if request["filter_types"]:
        types = {canonical_sub_assembly_name(name).upper() for name in request["filter_types"]}
        items = [item for item in items if canonical_sub_assembly_name(item["ticket_type"]).upper() in types]
    return items


def report_scope_request(params: dict) -> dict:
    return {key: list(params.get(key) or []) for key in ("aerials", "sales_order", "unit_types")}


def report_content_request(params: dict) -> dict:
    return {
        **report_scope_request(params),
        "filter_needs_only": bool(params.get("filter_needs_only", False)),
        "filter_types": list(params.get("filter_types") or []),
        "visible_parts": params.get("visible_parts"),
        "table_id": params.get("table_id"),
        "output_path": str(params.get("output_path", "")),
    }


def report_table_id(params: dict, plan: dict, items: list[dict]) -> str:
    """Bind row selection to backend quantities, classification, date and scope."""
    identity = {
        "scope": report_scope_request(params),
        "planning": {key: plan[key] for key in ("snapshot_id", "policy_version", "as_of_date")},
        "items": items,
    }
    return hashlib.sha256(json.dumps(identity, sort_keys=True, allow_nan=False).encode("utf-8")).hexdigest()


def individual_content_request(params: dict) -> dict:
    """Content choices, independent of a later PDF or printer destination."""
    return {
        "items": [
            {"part_number": str(item.get("part_number", "")).strip().upper(), "qty": int(item.get("qty", 1))}
            for item in params.get("items", [])
        ],
        "output_path": str(params.get("output_path", "")),
        "drawings_path": str(params.get("drawings_path", "")),
    }


def book_content_request(params: dict) -> dict:
    """Every Book content selector; delivery destinations are independent."""
    return {
        **{key: list(params.get(key) or []) for key in ("aerials", "sales_order", "forced_work_order_part_numbers")},
        **{
            key: params.get(key)
            for key in ("sections", "work_order_types", "shipout_types", "unit_types", "unit_selector")
        },
        **{key: str(params.get(key, "")) for key in ("scope_mode", "output_path", "drawings_path")},
    }


def retain_preparation(payload: dict, directory: Path) -> dict:
    data = json.dumps(payload, default=prepared_json_value, sort_keys=True, allow_nan=False).encode("utf-8")
    artifact = describe_bytes(data)
    return {"path": retain_bytes(data, artifact, directory, "json"), "artifact": artifact}


def supported_preparation(payload: object, kind: str) -> bool:
    if not isinstance(payload, dict):
        return False
    version = payload.get("version")
    return (
        payload.get("kind") == kind
        and type(version) is int
        and (version == 1 or kind == "production_book" and version == 2)
    )


def captured_book_work_order_types(book: dict) -> list[str]:
    """Keep earlier reviews reproducible. New Books store the exact eligible section names."""
    types = book["work_order_types"]
    # The 0.1.14 reader requires the original outer envelope. Packet counts mark
    # new Books whose stored types already include the exact Settings selection.
    if book["version"] == 2 or any("work_order_count" in packet for _, packet in book["packets"]):
        return types
    if types is None:
        types = [row["name"] for row in book["part_types"] if row.get("is_work_order")] or DEFAULT_WORK_ORDER_TYPES
    # The original writer excluded these two names even when its registry enabled them.
    return [name for name in types if name.upper() not in ("PURCHASED", "SUB_ASSEMBLY")]


def read_preparation(resource: dict, kind: str = "individual_work_order") -> dict:
    try:
        artifact = resource["artifact"]
        if not valid_byte_description(artifact):
            raise ValueError("Unsupported description")
        data = Path(resource["path"]).read_bytes()
        if not matches_bytes(data, artifact):
            raise ValueError("Changed bytes")
        payload = json.loads(data)
        if not supported_preparation(payload, kind):
            raise ValueError("Unsupported preparation")
        return payload
    except (OSError, KeyError, TypeError, ValueError) as exc:
        label = _LABELS[kind]
        raise ArtifactError(f"The reviewed {label} inputs are missing, changed or unsupported. Prepare again.") from exc


class PreparationReviewError(ValueError):
    """Finite review rejections shared by desktop and owned render workers."""

    def __init__(self, code: str, message: str):
        if code not in {"selection_changed", "warnings_changed", "source_now_stale"}:
            raise ValueError("Invalid preparation review rejection")
        self.code = code
        super().__init__(message)


def confirmed_preparation(resource: dict, params: dict, kind: str, request: dict) -> dict:
    return confirm_preparation_payload(read_preparation(resource, kind), params, kind, request)


def confirm_preparation_payload(payload: dict, params: dict, kind: str, request: dict) -> dict:
    """Confirm an already verified preparation without rereading its file."""
    if not supported_preparation(payload, kind):
        raise ArtifactError("The retained document preparation is unsupported.")
    label = _LABELS[kind]
    if payload["request"] != request:
        raise PreparationReviewError(
            "selection_changed", f"The {label} selection changed. Prepare again before generating."
        )
    accepted = params.get("accepted_warning_ids", [])
    view = payload["view"]
    if (
        params.get("preparation_id") != view["preparation_id"]
        or not isinstance(accepted, list)
        or any(not isinstance(warning, str) for warning in accepted)
        or set(accepted) != set(view["warning_ids"])
    ):
        raise PreparationReviewError(
            "warnings_changed", f"Confirm the warnings for this preparation before generating {label}s."
        )
    if SnapshotManager.source_is_stale(view["source"]["last_load"]) and not view["source"]["is_stale"]:
        raise PreparationReviewError(
            "source_now_stale", "The reviewed source data is now stale. Prepare again to review its warning."
        )
    return payload


def prepared_node(node: BomNode) -> dict:
    # Rendering fields are immutable scalars; only the child tree needs traversal.
    # Avoid asdict's recursive deepcopy/type dispatch for every scalar in a BOM.
    result = {
        **{name: getattr(node, name) for name in _NODE_FIELDS},
        "children": [prepared_node(child) for child in node.children],
    }
    if node.work_order_total is not None:
        result["work_order_total"] = node.work_order_total
    if node.make_in_house is not None:
        result["make_in_house"] = node.make_in_house
    return result


def restored_node(value: dict) -> BomNode:
    fields = dict(value)
    fields["children"] = [restored_node(child) for child in fields["children"]]
    if fields.get("exact_net_needed") is not None:
        fields["exact_net_needed"] = Decimal(fields["exact_net_needed"])
    if fields.get("work_order_total") is not None:
        fields["work_order_total"] = Decimal(fields["work_order_total"])
    return BomNode(**fields)


def prepared_json_value(value):
    if isinstance(value, Decimal):
        return str(value)
    raise TypeError(f"Unsupported prepared input: {type(value).__name__}")
