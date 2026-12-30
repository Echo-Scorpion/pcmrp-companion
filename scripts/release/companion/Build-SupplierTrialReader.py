"""Package only the read-only trial supplier exporter and its DBF reader."""

import argparse
import importlib.metadata
import zipfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    out = parser.parse_args().output
    distribution = importlib.metadata.distribution("dbfread")
    if distribution.version != "2.0.7":
        raise ValueError("The trial reader requires the reviewed dbfread 2.0.7.")
    package = Path(__file__).resolve().parents[3] / "python" / "pcmrp"
    with zipfile.ZipFile(out, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("__main__.py", "from pcmrp.supplier_terms import main\nraise SystemExit(main())\n")
        for name in ("__init__.py", "reader.py", "purchase_units.py", "supplier_terms.py"):
            archive.write(package / name, f"pcmrp/{name}")
        archive.write(Path(__file__).with_name("dbfread-LICENSE.txt"), "dbfread/LICENSE")
        for item in distribution.files or ():
            if item.parts[0] == "dbfread" and item.suffix == ".py" and len(item.parts) == 2:
                archive.write(distribution.locate_file(item), str(item))


if __name__ == "__main__":
    main()
