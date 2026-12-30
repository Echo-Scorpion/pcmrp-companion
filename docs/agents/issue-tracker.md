# GitHub issues

Use [Echo-Scorpion/pcmrp-companion issues](https://github.com/Echo-Scorpion/pcmrp-companion/issues) for reproducible defects and proposals. Check [Contributing](../../CONTRIBUTING.md) first. Follow the [security policy](../../SECURITY.md) for sensitive reports.

## Find existing work

The GitHub CLI can query the project from any checkout.

```sh
gh issue list --repo Echo-Scorpion/pcmrp-companion --state open
```

Use `gh issue view <number> --repo Echo-Scorpion/pcmrp-companion --comments` with the actual number to read the discussion. Issues and pull requests share a numbering sequence. Check the linked item before assuming it represents an outstanding request.

## Describe a change

- Name the screen or interface, the source revision and platform.
- Use a minimal fictional order, expected result and actual result. Include quantities, units and dates where relevant.
- Identify whether you saw the behavior in a component test, service or installed desktop.
- For a proposal, state the user decision it improves and how to check the result.

Link related issues and identify any blocking dependency explicitly. A pull request can show the implementation and the check that resolves an issue. See the [triage vocabulary](triage-labels.md).
