# Build and edit the handbook

[Documentation map](../README.md) · [Source checks](source-checks.md) · [Contributing](../../CONTRIBUTING.md)

The handbook uses the same Markdown as GitHub. It adds full-text search, light and dark themes and an [API reference](../../contracts/README.md) derived from the checked-in OpenAPI files. Everything builds locally. There is no publication step.

## Build a local copy

Use a Git checkout, CPython 3.13 and [uv](https://docs.astral.sh/uv/getting-started/installation/). Run these commands from the repository root. The first run installs the locked documentation dependencies under `scripts/docs/.venv`.

```sh
uv run --locked --project scripts/docs python scripts/docs/handbook.py
python -m http.server 4177 --bind 127.0.0.1 --directory tmp/handbook
```

Open [the local handbook](http://127.0.0.1:4177/). Search for `previewProductionSchedule`, follow the request model to `SchedulePreview` and expand its schema. You can also browse **Interfaces → Service models → Schedule**. Large groups of related models have their own page. Other models appear under their initial. For the manufacturing example, search for `seals`. Serve only the generated folder. Stop the server with Ctrl+C.

The [builder](../../scripts/docs/handbook.py) copies tracked Markdown and selected assets to a temporary directory. It reads current working files, so edits to an existing page show up on the next build. **Stage a new page or image with Git** before rebuilding. Links to code use the checkout's current commit on GitHub. Newly added source links become available there after the commit is pushed.

## Add or revise a page

1. Choose a task and state what success looks like. Give an input, the expected result and any important limit. Use the [project vocabulary](../../CONTEXT.md).
2. Link to actual files with relative paths and include the `.md` suffix. Use one top-level heading, descriptive link text, fenced code with a language and a text explanation of each illustration. Prefer plain heading names for shared anchors.
3. For a new guide, link it from [the map](../README.md) and place it in [the handbook navigation](../../scripts/docs/handbook.yml). Keep generated files under `tmp/`. The [reference generator](../../scripts/docs/api_reference.py) creates the operation and model pages during the build.
4. Run the relevant example and the checks below. Rebuild, refresh the browser and check narrow screens and both color themes. Inspect external links separately. The strict build checks local references without visiting external sites.

```sh
uv run --locked --project scripts/docs python -m unittest discover -s scripts/docs
uv run --locked --project scripts/docs python scripts/docs/handbook.py
```

With Node.js 24 and npm, run Markdown lint on the files you changed. Use explicit file names to avoid traversing installed dependencies. The [rules](../../.markdownlint.json) also apply in CI.

```sh
npm exec --yes --package=markdownlint-cli2@0.25.0 -- markdownlint-cli2 README.md docs/README.md
```

## Refresh the planning illustrations

Follow [Replay the walkthrough](getting-started.md#replay-the-walkthrough) after building the app. Review the four images in the test subdirectory under `tmp/source-walkthrough/`. Compare the numbers with the [Python result](getting-started.md#run-the-planner). Inspect the text, crop and metadata, then copy only the approved `frames.png`, `receipt.png`, `bench.png` and `capacity.png` to `docs/assets/`.

The [order diagram](../assets/order-100.svg) is editable SVG. Keep the accessible title and description in sync with the visible labels. Use the fictional fixture for every capture. Keep raw recordings, traces and desktop screenshots out of commits.
