# Contributing to PCMRP Companion

A small manufacturing example makes a good first contribution. A planner should be able to see what changed in a quantity, a date or a decision. A developer should be able to reproduce it from a clean checkout.

## Pick a change

Browse [open work](https://github.com/Echo-Scorpion/pcmrp-companion/issues) or [describe a problem](https://github.com/Echo-Scorpion/pcmrp-companion/issues/new/choose). For a larger change, agree on the expected behavior, examples and compatibility costs before sending code. A typo or a focused regression can go straight to a pull request.

A useful report might say “Five of ten frames must stay on the shelf. Eight are required. I expected three to be made, but the plan scheduled eight.” Include units, dates, the smallest fictional input and any constraints. Leave business documents and private site details off GitHub. Use the [security policy](SECURITY.md) for sensitive reports.

## Reproduce it

1. Start with [Getting started](docs/open-source/getting-started.md) and [the worked order](docs/open-source/planning.md). Make a topic branch from current `main` in your fork.
2. Add a small test that fails for the reason you expect. Record the observed output.
3. Make the narrowest change that fixes the example. Keep quantities exact, record IDs as strings and dates explicit. Explain any rounding or scheduling decision.
4. Run the relevant [checks](docs/open-source/testing.md). Report the commands, tool versions, results and any checks that need another platform.
5. Revisit the example with a neighboring case. For a late receipt, try one on the due date. For a reservation, check the next order against remaining stock.

## Protect records and contracts

- Use synthetic fixtures or explicitly cleared, de-identified examples. Never connect tests to an operating database, update feed, signing service, printer or shop workstation.
- Trace a changed field through the UI, Rust bridge, service or sidecar, contracts and saved data. See [Architecture](docs/open-source/architecture.md). Add compatibility cases for both sides of a contract.
- Keep direct changes to source DBF tables out of contributions. Use documented interfaces and retain eligibility, approval and audit checks. A comparison or preview must never execute the proposed operation.
- Explain schema changes and how a user can recover. Keep existing numbered migrations intact. Add a migration for the new behavior.
- Keep user settings, build output, test recordings and installed tools outside commits. Use the repository formatters and keep unrelated changes separate.

## Open a pull request

Use a short, specific title such as `fix: preserve reserved stock in a second order`. Link the issue, explain the decision that changed and include before and after evidence. Sanitized screenshots help with interface changes. Check visible text, tabs and image metadata first.

For a change someone will see at work, add a short note from `apps/aerial-book-builder`.

```sh
npm run changelog:add -- "Planning" "Reservations now carry over when you add a second order."
npm run changelog:test
```

Use words that describe the actual change. See [Maintaining What’s new](docs/agents/changelog.md) for the release process. Documentation and tests alone do not need a product version change.

Contribute only work you have permission to share under the [Apache License 2.0](LICENSE). Identify third-party material and include the required license and attribution. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
