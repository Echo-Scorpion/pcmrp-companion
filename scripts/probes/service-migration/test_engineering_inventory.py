"""Complete resource identity must precede any service replica publication."""

import copy
import json

import pytest
from engineering_inventory import SELECT, review_library_capture
from inventory_errors import InventoryError

BASE = "https://graph.microsoft.com/v1.0/drives/test-drive/root/delta"


def item(key, name, parent="root", *, folder=False, root=False):
    value = {
        "id": key,
        "name": name,
        "parentReference": {"driveId": "test-drive"},
        "folder" if folder else "file": {},
        "size": 100,
        "eTag": "version-1",
    }
    if root:
        value["root"] = {}
    else:
        value["parentReference"]["id"] = parent
    return value


def capture():
    return {
        "schema": "engineering-delta-capture-1",
        "observedAtUtc": "2026-10-07T18:00:00Z",
        "completedAtUtc": "2026-10-07T18:00:01Z",
        "driveId": "test-drive",
        "folderId": "pdfs",
        "pages": [
            {
                "requestUrl": BASE + "?$top=200&$select=" + SELECT,
                "response": {
                    "value": [
                        item("root", "root", folder=True, root=True),
                        item("pdfs", "PDFs", folder=True),
                        item("a", "A.pdf", "pdfs"),
                        item("unselected", "Elsewhere.pdf"),
                        item("notes", "notes.txt", "pdfs"),
                    ],
                    "@odata.deltaLink": BASE + "?token=complete",
                },
            }
        ],
    }


def review(value):
    return review_library_capture(json.dumps(value).encode())


def test_only_selected_pdf_metadata_is_returned_without_content_or_transfer_claim():
    source = capture()
    before = copy.deepcopy(source)
    result = review(source)
    assert result["files"] == [{"itemId": "a", "relativePath": "A.pdf", "bytes": 100, "eTag": "version-1"}]
    assert result["selectedFileCount"] == 2
    assert result["pdfCount"] == 1 and result["pdfBytes"] == 100
    assert result["inventoryComplete"]
    assert result["contentVerified"] is False and result["publicationReady"] is False
    assert source == before


def test_last_occurrence_move_rename_and_deleted_ancestor_determine_membership():
    source = capture()
    first = source["pages"][0]["response"]
    first["@odata.nextLink"] = BASE + "?token=page2"
    del first["@odata.deltaLink"]
    first["value"] += [item("old", "Old", "pdfs", folder=True), item("old-child", "Old.pdf", "old")]
    source["pages"].append(
        {
            "requestUrl": BASE + "?token=page2",
            "response": {
                "value": [
                    item("a", "A-moved.pdf"),
                    item("unselected", "B.pdf", "pdfs"),
                    {"id": "old", "deleted": {}},
                    item("nested", "Assembly", "pdfs", folder=True),
                    item("c", "C.pdf", "nested"),
                ],
                "@odata.deltaLink": BASE + "?token=complete",
            },
        }
    )
    result = review(source)
    assert [file["relativePath"] for file in result["files"]] == ["Assembly/C.pdf", "B.pdf"]
    assert result["pageCount"] == 2
    # A later folder rename changes descendants without individual child events.
    source["pages"][-1]["response"]["value"].append(item("nested", "Renamed", "pdfs", folder=True))
    assert [file["relativePath"] for file in review(source)["files"]] == ["B.pdf", "Renamed/C.pdf"]


@pytest.mark.parametrize("fault", ["missing-final", "both-links", "missing-page", "repeated", "more-data", "latest"])
def test_partial_or_latest_only_inventory_is_never_treated_as_complete(fault):
    source = capture()
    page = source["pages"][0]
    response = page["response"]
    if fault == "missing-final":
        response.pop("@odata.deltaLink")
    elif fault == "both-links":
        response["@odata.nextLink"] = BASE + "?token=next"
    elif fault == "missing-page":
        response["@odata.nextLink"] = response.pop("@odata.deltaLink")
    elif fault == "repeated":
        source["pages"].append(copy.deepcopy(page))
        response["@odata.nextLink"] = page["requestUrl"]
        response.pop("@odata.deltaLink")
    elif fault == "more-data":
        response["@microsoft.graph.hasMoreData"] = True
    else:
        page["requestUrl"] = BASE + "?token=latest"
    with pytest.raises(InventoryError):
        review(source)


@pytest.mark.parametrize(
    "link",
    [
        "http://graph.microsoft.com/v1.0/drives/test-drive/root/delta?token=x",
        "https://graph.microsoft.com.evil.test/v1.0/drives/test-drive/root/delta?token=x",
        "https://graph.microsoft.com@evil.test/v1.0/drives/test-drive/root/delta?token=x",
        "https://graph.microsoft.com/v1.0/drives/other/root/delta?token=x",
        BASE + "?token=x#fragment",
    ],
)
def test_continuations_cannot_change_origin_or_resource(link):
    source = capture()
    source["pages"][0]["response"]["@odata.deltaLink"] = link
    with pytest.raises(InventoryError):
        review(source)


@pytest.mark.parametrize(
    "fault", ["missing-parent", "cycle", "other-drive", "file-parent", "deleted-selection", "two-roots"]
)
def test_unknown_or_invalid_ancestry_cannot_hide_missing_drawings(fault):
    source = capture()
    values = source["pages"][0]["response"]["value"]
    if fault == "missing-parent":
        values[2]["parentReference"]["id"] = "missing"
    elif fault == "cycle":
        values[1]["parentReference"]["id"] = "pdfs"
    elif fault == "other-drive":
        values[2]["parentReference"]["driveId"] = "other"
    elif fault == "file-parent":
        values[2]["parentReference"]["id"] = "notes"
    elif fault == "deleted-selection":
        values.append({"id": "pdfs", "deleted": {}})
    else:
        values.append(item("second-root", "root", folder=True, root=True))
    with pytest.raises(InventoryError):
        review(source)


@pytest.mark.parametrize(
    "name", ["../bad.pdf", "bad\\name.pdf", "NUL.pdf", "a.pdf.", "bad:name.pdf", "CON", "a\x00.pdf"]
)
def test_unsafe_selected_names_are_rejected(name):
    source = capture()
    source["pages"][0]["response"]["value"][2]["name"] = name
    with pytest.raises(InventoryError):
        review(source)


def test_ambiguous_windows_path_and_missing_version_are_rejected():
    source = capture()
    values = source["pages"][0]["response"]["value"]
    values.append(item("other-id", "a.PDF", "pdfs"))
    with pytest.raises(InventoryError, match="ambiguous"):
        review(source)
    values.pop()
    values[2].pop("eTag")
    with pytest.raises(InventoryError):
        review(source)


def test_deleted_item_reappearing_later_is_current_and_empty_selected_folder_is_valid():
    source = capture()
    values = source["pages"][0]["response"]["value"]
    values.extend([{"id": "a", "deleted": {}}, item("a", "Restored.pdf", "pdfs")])
    assert review(source)["files"][0]["relativePath"] == "Restored.pdf"
    values.append({"id": "a", "deleted": {}})
    result = review(source)
    assert result["files"] == [] and result["inventoryComplete"]


def test_raw_byte_limit_duplicate_keys_and_page_item_bounds():
    with pytest.raises(InventoryError):
        review_library_capture(b" " * (64 * 1024 * 1024 + 1))
    with pytest.raises(InventoryError):
        review_library_capture(b'{"schema":"x","schema":"engineering-delta-capture-1"}')
    source = capture()
    source["pages"] *= 101
    with pytest.raises(InventoryError):
        review(source)
    source = capture()
    source["pages"][0]["response"]["value"] = [item("a", "A.pdf")] * 20001
    with pytest.raises(InventoryError):
        review(source)


def test_parent_first_order_cannot_bypass_depth_bound():
    source = capture()
    values = source["pages"][0]["response"]["value"]
    parent = "pdfs"
    for number in range(129):
        key = f"nested-{number}"
        values.append(item(key, str(number), parent, folder=True))
        parent = key
    with pytest.raises(InventoryError, match="too deep"):
        review(source)


def test_path_expansion_is_bounded_even_with_short_parent_chains():
    source = capture()
    values = source["pages"][0]["response"]["value"]
    parent = "pdfs"
    for number in range(18):
        key = f"nested-{number}"
        values.append(item(key, "a" * 250, parent, folder=True))
        parent = key
    with pytest.raises(InventoryError, match="path is too long"):
        review(source)


@pytest.mark.parametrize("role", ["root", "selection", "parent"])
def test_null_folder_facet_cannot_turn_a_file_into_a_directory(role):
    source = capture()
    values = source["pages"][0]["response"]["value"]
    target = values[0] if role == "root" else values[1]
    target["folder"] = None
    target["file"] = {}
    if role == "parent":
        source["folderId"] = "root"
    with pytest.raises(InventoryError):
        review(source)


def test_null_file_facet_cannot_select_a_folder_as_a_pdf():
    source = capture()
    directory = item("subdir", "Directory.pdf", "pdfs", folder=True)
    directory["file"] = None
    source["pages"][0]["response"]["value"].append(directory)
    result = review(source)
    assert result["selectedFileCount"] == 2 and result["pdfCount"] == 1


def test_foreign_drive_tombstone_cannot_silently_remove_a_selected_pdf():
    source = capture()
    values = source["pages"][0]["response"]["value"]
    values.append({"id": "a", "deleted": {}, "parentReference": {"driveId": "other-drive"}})
    with pytest.raises(InventoryError, match="contradicts"):
        review(source)
    values[-1]["parentReference"]["driveId"] = "test-drive"
    assert review(source)["files"] == []
