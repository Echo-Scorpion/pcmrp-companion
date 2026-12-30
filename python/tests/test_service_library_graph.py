"""Cloud failures cannot finish a candidate or leak Graph auth to downloads."""

import json
from collections import deque
from io import BytesIO

import pytest
from pypdf import PdfWriter

from book_builder.service.library_generation import LibraryFile, LibraryResource, prepare_library_generation
from book_builder.service.library_graph import GraphLibraryReader
from book_builder.service.library_http import _NoRedirect
from book_builder.service.library_inventory import LibraryError

RESOURCE = LibraryResource("5fb645bb-7516-40f8-901a-cb2f0640b343", "test-drive", "pdfs")
BASE = "https://graph.microsoft.com/v1.0/drives/test-drive"
DOWNLOAD = "https://test.sharepoint.com/download?synthetic=secret"


class Response(BytesIO):
    def __init__(self, body=b"", *, status=200, headers=None):
        super().__init__(json.dumps(body).encode() if isinstance(body, dict) else body)
        self.status, self.headers = status, headers or {}


class Opener:
    def __init__(self, responses):
        self.responses = deque(responses)
        self.requests = []

    def open(self, request, timeout):
        self.requests.append(request)
        assert request.method == "GET" and 0 < timeout <= 30
        response = self.responses.popleft()
        if isinstance(response, Exception):
            raise response
        return response


@pytest.fixture
def cloud():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(72, 144)
    writer.write(output)
    data = output.getvalue()
    root = {"id": "root", "name": "root", "root": {}, "folder": {}, "parentReference": {"driveId": "test-drive"}}
    folder = {"id": "pdfs", "name": "PDFs", "folder": {}, "parentReference": {"driveId": "test-drive", "id": "root"}}
    item = {
        "id": "drawing",
        "name": "Part-Layout2.pdf",
        "file": {},
        "size": len(data),
        "eTag": "v1",
        "parentReference": {"driveId": "test-drive", "id": "pdfs"},
    }
    page = {"value": [root, folder, item], "@odata.deltaLink": BASE + "/root/delta?token=complete"}
    reader = GraphLibraryReader(RESOURCE, "test.sharepoint.com", lambda: "synthetic-token")
    reader._graph = Opener(
        [Response(page), Response(item), Response(status=302, headers={"Location": DOWNLOAD}), Response(item)]
    )
    reader._downloads = Opener([Response(data, headers={"Content-Length": str(len(data))})])
    return reader, data, item, page


def prepare(tmp_path, reader):
    raw = reader.capture()
    return prepare_library_generation(tmp_path / "candidate", raw, RESOURCE, reader.download)


def test_complete_read_only_acquisition_separates_credentials_and_preserves_bytes(tmp_path, cloud):
    reader, data, item, _ = cloud
    candidate = prepare(tmp_path, reader)
    assert candidate.read_pdf("drawing") == data
    assert len(reader._graph.requests) == 4 and len(reader._downloads.requests) == 1
    assert all(request.get_header("Authorization") == "Bearer synthetic-token" for request in reader._graph.requests)
    assert reader._downloads.requests[0].get_header("Authorization") is None
    assert reader._downloads.requests[0].full_url == DOWNLOAD
    assert "secret" not in json.dumps(candidate.metadata())
    with pytest.raises(LibraryError, match="already"):
        reader.capture()


@pytest.mark.parametrize(
    "url",
    [
        "http://test.sharepoint.com/file",
        "https://evil.invalid/file",
        "https://test.sharepoint.com@evil.invalid/file",
        "https://test.sharepoint.com:443/file",
        "file:///C:/secret",
        "https://test.sharepoint.com/file#fragment",
    ],
)
def test_unenrolled_download_origin_never_opens(tmp_path, cloud, url):
    reader, _, _, _ = cloud
    reader._graph.responses[2] = Response(status=302, headers={"Location": url})
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert not reader._downloads.requests
    assert not (tmp_path / "candidate/generation.json").exists()


@pytest.mark.parametrize("stage", ["before", "after"])
def test_item_change_on_either_side_never_finishes_candidate(tmp_path, cloud, stage):
    reader, _, item, _ = cloud
    reader._graph.responses[1 if stage == "before" else 3] = Response({**item, "eTag": "v2"})
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert not (tmp_path / "candidate/generation.json").exists()
    assert len(reader._downloads.requests) == (stage == "after")


def test_file_moved_outside_folder_cannot_download(tmp_path, cloud):
    reader, _, item, _ = cloud
    reader._graph.responses[1] = Response({**item, "parentReference": {"id": "elsewhere", "driveId": "test-drive"}})
    reader._graph.responses[2] = Response(
        {
            "id": "elsewhere",
            "name": "elsewhere",
            "folder": {},
            "parentReference": {"driveId": "test-drive", "id": "root"},
        }
    )
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert not reader._downloads.requests


def test_nested_folder_ancestry_is_verified_on_both_sides(tmp_path, cloud):
    reader, data, item, page = cloud
    nested = {"id": "nested", "name": "sub", "folder": {}, "parentReference": {"id": "pdfs", "driveId": "test-drive"}}
    item["parentReference"]["id"] = "nested"
    page["value"].append(nested)
    reader._graph = Opener(
        [
            Response(page),
            Response(item),
            Response(nested),
            Response(status=302, headers={"Location": DOWNLOAD}),
            Response(item),
            Response(nested),
        ]
    )
    assert prepare(tmp_path, reader).read_pdf("drawing") == data
    assert len(reader._graph.requests) == 6


def test_full_continuation_chain_is_followed_before_download(tmp_path, cloud):
    reader, data, item, page = cloud
    next_url = BASE + "/root/delta?next=opaque"
    first = {"value": page["value"][:2], "@odata.nextLink": next_url}
    second = {"value": [item], "@odata.deltaLink": page["@odata.deltaLink"]}
    reader._graph.responses.popleft()
    reader._graph.responses.appendleft(Response(second))
    reader._graph.responses.appendleft(Response(first))
    assert prepare(tmp_path, reader).read_pdf("drawing") == data
    assert reader._graph.requests[1].full_url == next_url


@pytest.mark.parametrize("status", [403, 404, 410, 429, 500])
def test_failed_inventory_never_becomes_empty_library_or_retries(tmp_path, cloud, status):
    reader, _, _, _ = cloud
    reader._graph.responses[0] = Response(status=status)
    with pytest.raises(LibraryError, match=str(status)):
        prepare(tmp_path, reader)
    assert not (tmp_path / "candidate").exists()
    assert len(reader._graph.requests) == 1


def test_foreign_continuation_is_refused_before_request(tmp_path, cloud):
    reader, _, _, page = cloud
    reader._graph.responses[0] = Response({"value": page["value"], "@odata.nextLink": "https://evil.invalid/page"})
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert len(reader._graph.requests) == 1


@pytest.mark.parametrize(
    "body,headers", [(b"short", {}), (b"", {"Content-Encoding": "gzip"}), (b"", {"Content-Length": "999"})]
)
def test_bad_download_never_finishes(tmp_path, cloud, body, headers):
    reader, _, _, _ = cloud
    reader._downloads.responses[0] = Response(body, headers=headers)
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert not (tmp_path / "candidate/generation.json").exists()


def test_unselected_item_is_refused_without_network(cloud):
    reader, data, _, _ = cloud
    with pytest.raises(LibraryError):
        with reader.download(LibraryFile("other", "Other.pdf", len(data), "v1")):
            pytest.fail("unselected content")
    assert not reader._graph.requests


def test_deadline_refuses_work_before_network(cloud):
    reader, _, _, _ = cloud
    reader._deadline = 0
    with pytest.raises(LibraryError, match="deadline"):
        reader.capture()
    assert not reader._graph.requests


def test_network_diagnostic_does_not_expose_bearer_location(cloud):
    reader, _, _, _ = cloud
    reader._graph.responses[0] = OSError("synthetic-token " + DOWNLOAD)
    with pytest.raises(LibraryError) as failure:
        reader.capture()
    assert "secret" not in str(failure.value) and "synthetic-token" not in str(failure.value)
    assert failure.value.__suppress_context__


def test_transport_does_not_follow_redirect_automatically():
    assert _NoRedirect().redirect_request(None, None, 302, None, None, DOWNLOAD) is None


@pytest.mark.parametrize(
    "body", [b'{"value":[],"value":[]}', b"x" * (2 * 1024 * 1024 + 1)], ids=["duplicate", "oversized"]
)
def test_duplicate_json_and_oversized_metadata_fail_before_candidate(tmp_path, cloud, body):
    reader, _, _, _ = cloud
    reader._graph.responses[0] = Response(body)
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert not (tmp_path / "candidate").exists()


def test_shortcut_metadata_is_requested_and_refused_before_download(tmp_path, cloud):
    reader, _, item, page = cloud
    item["remoteItem"] = {"id": "outside"}
    reader._graph.responses[0] = Response(page)
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert "remoteItem" in reader._graph.requests[0].full_url
    assert not reader._downloads.requests


def test_repeated_continuation_stops_without_reissuing_page(tmp_path, cloud):
    from book_builder.service.library_inventory import SELECT

    reader, _, _, page = cloud
    initial = BASE + "/root/delta?$top=200&$select=" + SELECT
    reader._graph.responses[0] = Response({"value": page["value"], "@odata.nextLink": initial})
    with pytest.raises(LibraryError):
        prepare(tmp_path, reader)
    assert len(reader._graph.requests) == 1
