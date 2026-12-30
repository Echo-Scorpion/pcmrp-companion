# Contributing to PCMRP Companion

A small manufacturing example makes a good first contribution. A planner should be able to see what changed in a quantity, a date or a decision. A developer should be able to reproduce it from a clean checkout.

[Set up a checkout](docs/open-source/getting-started.md) · [Find the code](docs/README.md#find-the-code) · [Choose a test](docs/open-source/testing.md) · [Get help](SUPPORT.md)

## First contribution

| If you want to… | Start with | Show the reviewer |
| --- | --- | --- |
| Improve a guide | Run a command in [Getting started](docs/open-source/getting-started.md) on a fresh checkout. | The first confusing step, revised wording and [handbook check](docs/open-source/documentation.md). |
| Explain a discrepancy | Pick a question from the [roadmap](ROADMAP.md) and read its linked issue. | The smallest input, expected result and first difference. A failing example can be useful before a fix is known. |
| Change planning behavior | Vary one input in the [Python example](python/examples/plan_order.py). | A regression for the new case and a neighboring case that stays unchanged. |
| Work on a screen | Follow [order 100](docs/open-source/planning.md) and [run the app checks](apps/aerial-book-builder/README.md). | Keyboard behavior, visible evidence and the applicable UI test. |

For local work, fork the repository on GitHub, clone your fork and run the following from the checkout root. Replace the example branch name with a short description of the change. If you already have an `upstream` remote, confirm it points to this project and skip the first line.

```sh
git remote add upstream https://github.com/Echo-Scorpion/pcmrp-companion.git
git fetch upstream main
git switch --no-track -c docs/receipt-date upstream/main
```

## Pick a change

Browse [open work](https://github.com/Echo-Scorpion/pcmrp-companion/issues) or [describe a problem](https://github.com/Echo-Scorpion/pcmrp-companion/issues/new/choose). For a larger change, agree on the expected behavior, examples and compatibility costs before sending code. A typo or a focused regression can go straight to a pull request.

A useful report might say “Five of ten frames must stay on the shelf. Eight are required. I expected three to be made, but the plan scheduled eight.” Include units, dates, the smallest fictional input and any constraints. Leave business documents and private site details off GitHub. Use the [security policy](SECURITY.md) for sensitive reports.

## Reproduce it

1. Run the unchanged example first. Record the commit, tool versions and inputs so another person can check the same result.
2. Add a small test that fails for the reason you expect. Record the observed output.
3. Make the narrowest change that fixes the example. Keep quantities exact, record IDs as strings and dates explicit. Explain any rounding or scheduling decision.
4. Run the relevant [checks](docs/open-source/testing.md). Report the commands, tool versions, results and any checks that need another platform.
5. Revisit the example with a neighboring case. For a late receipt, try one on the due date. For a reservation, check the next order against remaining stock.

## Protect records and contracts

- Use synthetic fixtures or explicitly cleared, de-identified examples. Never connect tests to an operating database, update feed, signing service, printer or shop workstation.
- Trace a changed field through the UI, Rust bridge, service or sidecar, contracts and saved data. See [Architecture](docs/open-source/architecture.md). [Check both contract surfaces](contracts/README.md) and add compatibility cases for affected consumers.
- Keep direct changes to source DBF tables out of contributions. Use documented interfaces and retain eligibility, approval and audit checks. A comparison or preview must never execute the proposed operation.
- Explain schema changes and how a user can recover. Keep existing numbered migrations intact. Add a migration for the new behavior.
- Keep user settings, build output, test recordings and installed tools outside commits. Use the repository formatters and keep unrelated changes separate.

## Prepare a reviewable diff

Use Prettier for the TypeScript files you touched and Ruff for Python. Follow the surrounding code and [editor settings](.editorconfig). Leave generated clients, retained fixtures and published migrations to their documented workflows. Update a guide when behavior changes. If a change revises a [design decision](docs/agents/domain.md), explain the tradeoff and link the superseded decision.

Stage the intended files by name. From the root, check what another contributor will receive.

```sh
git diff --cached --check
git diff --cached
python -B scripts/quality/public_source.py
```

Use a short Conventional Commit subject. For example, `docs: explain the seal receipt date`. Push the topic branch to your fork with `git push -u origin HEAD` and target this repository's `main` in the pull request.

## Open a pull request

Use a short, specific title such as `fix: preserve reserved stock in a second order`. Link the issue, explain the decision that changed and include before and after evidence. Sanitized screenshots help with interface changes. Check visible text, tabs and image metadata first.

For a change someone will see at work, add a short note from `apps/aerial-book-builder`.

```sh
npm run changelog:add -- "Planning" "Reservations now carry over when you add a second order."
npm run changelog:test
```

Use words that describe the actual change. See [Maintaining What’s new](docs/agents/changelog.md) for the release process. Documentation and tests alone do not need a product version change.

## After opening

Check [source workflow results](docs/open-source/source-checks.md) for the latest commit. Respond to review with the changed example or evidence. Record any remaining decision, manual observation or platform limitation. The [review guide](docs/open-source/maintenance.md) explains how to evaluate compatibility, dependency updates and release impact.

Contribute only work you have permission to share under the [Apache License 2.0](LICENSE). Identify third-party material and include the required license and attribution. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
