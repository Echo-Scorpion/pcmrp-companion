"""Build a searchable handbook from the Markdown that GitHub displays."""

import posixpath
import shutil
import subprocess
from functools import cache
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import quote, unquote, urlsplit, urlunsplit

import yaml
import zensical
from api_reference import build_reference
from markdown.extensions import Extension
from markdown.treeprocessors import Treeprocessor
from zensical.extensions.context import ContextPreprocessor

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "https://github.com/Echo-Scorpion/pcmrp-companion"


def git(*args):
    try:
        return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8")
    except (FileNotFoundError, subprocess.CalledProcessError) as exc:
        raise SystemExit("Build the handbook in a Git checkout with Git installed and a commit at HEAD.") from exc


def include(path):
    name = PurePosixPath(path)
    if name.is_absolute() or any(part.startswith(".") for part in name.parts):
        return False
    return path.endswith(".md") or (path.startswith("docs/assets/") and path.endswith((".png", ".svg", ".css")))


@cache
def checkout():
    paths = {p for p in git("ls-files", "-z").split("\0") if p and (ROOT / p).is_file()}
    return paths, git("rev-parse", "HEAD").strip()


def source_url(href, directory, paths, revision):
    url = urlsplit(href)
    if url.scheme or url.netloc or not url.path or url.path.startswith("/"):
        return href
    path = posixpath.normpath(posixpath.join(directory, unquote(url.path)))
    if include(path) or path not in paths:
        return href
    target = f"{REPOSITORY}/blob/{revision}/{quote(path)}"
    return urlunsplit(("", "", target, url.query, url.fragment))


class SourceLinks(Treeprocessor):
    """Link code at this revision. Leave pages and images to the site link checker."""

    def run(self, root):
        paths, revision = checkout()
        directory = posixpath.dirname(ContextPreprocessor.from_markdown(self.md).page.path)
        for link in root.iter("a"):
            if href := link.get("href"):
                link.set("href", source_url(href, directory, paths, revision))


class Repository(Extension):
    def extendMarkdown(self, md):
        md.treeprocessors.register(SourceLinks(md), "repository", 2)


def main():
    # Recreate the repository layout without exposing a checkout to a web server.
    # Use the index as an allowlist and read the working copies for local previews.
    paths, revision = checkout()
    output = ROOT / "tmp"
    output.mkdir(exist_ok=True)
    config = yaml.safe_load(Path(__file__).with_suffix(".yml").read_text(encoding="utf-8"))
    with TemporaryDirectory(dir=output) as staging:
        for path in sorted(filter(include, paths)):
            source = ROOT / path
            if source.resolve() != source:
                raise ValueError(f"Refusing to copy a linked file: {path}")
            dest = Path(staging) / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, dest)
        interfaces = next(item["Interfaces"] for item in config["nav"] if "Interfaces" in item)
        for surface, label in (("service", "Service"), ("pilot", "Pilot")):
            interfaces.extend(build_reference(ROOT, Path(staging), surface, label))
        config["docs_dir"] = Path(staging).name
        with NamedTemporaryFile("w", suffix=".yml", dir=output, delete_on_close=False, encoding="utf-8") as file:
            yaml.safe_dump(config, file)
            file.close()
            zensical.build(file.name, {"strict": True, "clean": True})
    print(f"Handbook for {revision[:12]} built in tmp/handbook")


if __name__ == "__main__":
    main()
