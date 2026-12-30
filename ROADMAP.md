# Project roadmap

The most useful next step for many workflows is a reproducible example. The [issue tracker](https://github.com/Echo-Scorpion/pcmrp-companion/issues) has the current status and acceptance criteria. This map groups the questions by outcome. It makes no release or scheduling commitments.

## From order to delivery

| Decision | What would demonstrate it? |
| --- | --- |
| Can I find the right part? | [#6](https://github.com/Echo-Scorpion/pcmrp-companion/issues/6) Compare overlapping prefixes, letter case and leading zeroes. |
| Can I explain the stock balance? | [#10](https://github.com/Echo-Scorpion/pcmrp-companion/issues/10) Reconcile a partial receipt, a transfer and a physical count, including a retry. |
| Can I trace a plan through completion? | [#11](https://github.com/Echo-Scorpion/pcmrp-companion/issues/11) Follow one sales line through material allocation, capacity and reported work. The [planning walkthrough](docs/open-source/planning.md) covers the early steps. |
| Can I account for a return? | [#13](https://github.com/Echo-Scorpion/pcmrp-companion/issues/13) Compare dispatched units with an invoice draft and corrections. [#14](https://github.com/Echo-Scorpion/pcmrp-companion/issues/14) Trace the [proposed amounts](docs/open-source/reconciliation.md) to individual documents before posting. |

## Engineering revisions and documents

- **Keep changes local to their intent.** [#3](https://github.com/Echo-Scorpion/pcmrp-companion/issues/3) distinguishes edits to a routing, header and bill of materials. [#12](https://github.com/Echo-Scorpion/pcmrp-companion/issues/12) checks that a revision for one order leaves a shared design intact.
- **Reproduce an issued set.** [#7](https://github.com/Echo-Scorpion/pcmrp-companion/issues/7) compares a saved checklist with its preview. [#8](https://github.com/Echo-Scorpion/pcmrp-companion/issues/8) tracks the template behind a printed set. [#16](https://github.com/Echo-Scorpion/pcmrp-companion/issues/16) asks what happens when a linked file changes or disappears.
- **Resume safely.** [#9](https://github.com/Echo-Scorpion/pcmrp-companion/issues/9) tests a worker interruption on either side of output creation.

## Sessions, recovery and contributor tools

- **Know which session is active.** [#4](https://github.com/Echo-Scorpion/pcmrp-companion/issues/4) covers sign-in on a shared Windows workstation. [#5](https://github.com/Echo-Scorpion/pcmrp-companion/issues/5) checks the selected data source when a connection fails.
- **Demonstrate recovery.** [#15](https://github.com/Echo-Scorpion/pcmrp-companion/issues/15) calls for a refresh and restore with generated data and known balances.
- **Trust the examples.** [#2](https://github.com/Echo-Scorpion/pcmrp-companion/issues/2) compares training quantities across screens and output. [#1](https://github.com/Echo-Scorpion/pcmrp-companion/issues/1) separates test execution time from runner shutdown.

## Taking on a case

Start with the linked issue and [triage guidance](docs/agents/triage-labels.md). Use a small, isolated input and show both the expected result and the first difference. Separate a failing check from a policy question. A passing component test still leaves any required installation, physical-device or operator observations open. See [Contributing](CONTRIBUTING.md).
