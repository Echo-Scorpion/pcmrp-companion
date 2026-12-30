# What a green source check means

[Project overview](../../README.md) · [Testing](testing.md) · [Release guide](releases.md)

The [source workflow](../../.github/workflows/checks.yml) runs on pushes to `main`, pull requests targeting `main` and manual dispatch. A push to a topic branch alone does not trigger it. Each job uses a clean GitHub-hosted runner with a read-only repository token. The jobs do not publish packages, sign builds or connect to a factory. Check the commit shown on the [workflow run](https://github.com/Echo-Scorpion/pcmrp-companion/actions/workflows/checks.yml) before citing a result.

| Job | What it checks |
| --- | --- |
| Assembly example and source boundaries | Checks [assembly differences](assemblies.md), [accounting totals](reconciliation.md), notices, tracked paths, the workflow register, offline Windows build selection and [synthetic receipt dates](../../scripts/service/README.md#test-receipt-dates-and-recovery-selection) outside UTC. |
| Markdown, links and API reference | Lints Markdown, tests the page list, checks local links and builds the [handbook](documentation.md) with operation and model references. |
| Generated clients and native request rules | Compares both generated TypeScript clients with OpenAPI and runs the [Rust library tests](../../contracts/README.md#native-request-rules). |
| Planning interface and frontend build | Installs the app lockfile on Node 24, bundles retained compatibility clients, checks desktop history, runs focused planning and guide tests, lints, builds and [replays the walkthrough](getting-started.md#replay-the-walkthrough) in Chromium. |
| Planning engine on Python 3.13 | Runs the order example, [checks both schema exports](../../contracts/README.md#runtime-models-and-admission) and tests materials, schedules, links, reviews, admission and isolated recovery selection. |

[Extended regression checks](../../.github/workflows/extended.yml) can be started separately. It runs the full frontend unit suite on Linux and offline script checks on Windows. These checks do not qualify an installer.

## Reproduce the quick source checks

From a Git checkout, with Python 3.13 or newer, run the following.

```sh
python -B scripts/quality/public_source.py
python -B scripts/bom_analysis.py --compare A01 A02
python -B scripts/reconcile_example.py
python -B scripts/quality/check_gemba_coverage.py
cd scripts/quality
python -B -m unittest -v test_gemba_coverage test_workflow_mobile
```

In a downloaded source archive, the Git index check is skipped. The standalone examples still work. A checkout is required for the handbook. See [Getting started](getting-started.md) for the interface and planning examples.

The distribution test catches selected file names such as local databases, logs, credentials and build directories. It cannot recognize confidential values in an otherwise allowed file. Review the actual diff, screenshots and metadata before pushing.

## Diagnose a failed job

| First failure | Follow-up |
| --- | --- |
| A blocked path | Keep the input outside the index. Replace it with a fictional case or reviewed example. If sensitive content was shared, follow [Security](../../SECURITY.md). |
| An unresolved page or heading | Check path case, the relative link, the target heading and whether Git tracks the new file. Rebuild the [handbook](documentation.md). |
| Schema or generated code differs | [Check the model and each generator](../../contracts/README.md) in order. Review the intentional change before replacing any output. |
| Browser expectations differ | Compare the fictional quantities, dates and rendered labels with the [worked order](planning.md). Inspect the local test screenshot before updating an expectation. |
| A release note is missing | Check the [desktop history instructions](../agents/changelog.md). Explain the actual change to the person who will use the feature. |

## Read the workflow register

The [register](../analysis/2026-12-25-gembadocs-parity.md) contains 176 software workflows plus one separate question about independent assurance. The [case list](../quality/public-workflows.json) ties each software workflow to one or more tests. The same test can support several workflows.

Checking the register confirms that the rows and file references are present. It does not establish that someone performed every workflow. A release assessment requires corresponding results on the candidate, plus separate checks for installed software, equipment, operating procedures and recovery. A source build cannot supply those observations.

## Optional PDF inspection

The standalone PDF utilities use PyMuPDF. Install it in a separate local Python environment if needed. It is unnecessary for the planning examples. Use a fictional PDF and keep the output outside your checkout.

```sh
python scripts/examine_workbooks.py sample.pdf --pages 1-2
python scripts/extract_pdf_pages.py sample.pdf --max-pages 2 --output ../sample-text.txt
python scripts/extract_workbook_images.py sample.pdf --pages 1-2 --output ../sample-pages
```

Use fresh output names. The extractors refuse to overwrite an existing text or image file.

## Scope of this distribution

This repository has its own history. Experiments that compare against older Git objects or named reference documents need those original inputs. The standard checks use portable examples. Keep site records, printer output, signed packages, private comparison baselines and operational logs in their authorized local environment.

For an installation, configure the site through the approved local release procedure. The legacy updater and client setup require explicit destinations. Scheduled management backup entry points also require an administrator-configured machine-wide `PCMRP_APPROVED_BACKUP_HOST` matching the intended computer. They stop if it is absent. Review these prerequisites on an isolated test machine before upgrading an existing site.
