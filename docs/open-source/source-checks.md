# What a green source check means

[Project overview](../../README.md) · [Testing](testing.md) · [Release guide](releases.md)

[Source checks](../../.github/workflows/checks.yml) runs for changes to the main branch and pull requests. Each job uses a clean GitHub-hosted runner with a read-only repository token. The jobs do not publish packages, sign builds or connect to a factory.

| Job | What it checks |
| --- | --- |
| Assembly example and source boundaries | Compares component lists, checks selected distribution files, verifies the workflow register and tests how the recorder handles incomplete evidence. |
| Planning interface and frontend build | Installs the npm lockfile on Node 24, checks release notes, runs focused planning and guide tests, lints and builds the web interface. |
| Planning engine | Uses Python 3.13 and the uv lockfile for material allocation and work-center scheduling cases. |

[Extended regression checks](../../.github/workflows/extended.yml) can be started separately. It runs the full frontend unit suite on Linux and offline script checks on Windows. These checks do not qualify an installer.

## Reproduce the quick source checks

From a Git checkout, with Python 3.13 or newer, run the following.

```sh
python -B scripts/quality/public_source.py
python -B scripts/quality/check_gemba_coverage.py
cd scripts/quality
python -B -m unittest -v test_gemba_coverage test_workflow_mobile
```

In a downloaded source archive, the Git index check is skipped. The [assembly comparison](assemblies.md) still works without Git. See [Getting started](getting-started.md) for the interface and planning examples.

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
