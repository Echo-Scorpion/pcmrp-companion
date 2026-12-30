# Getting help

This is a source preview. You can [run a planning example](docs/open-source/getting-started.md) without an installed desktop or access to a site. For an operating installation, follow the local support and recovery process before changing settings or retrying an operation with an uncertain result.

## Where to go

| Situation | Next step |
| --- | --- |
| The first run failed | Check [setup symptoms](docs/open-source/getting-started.md#when-setup-fails) and [runtime modes](docs/open-source/architecture.md#how-the-app-starts). |
| A quantity or date looks wrong | Compare the [worked order](docs/open-source/planning.md), [search existing issues](https://github.com/Echo-Scorpion/pcmrp-companion/issues) and use **Report a reproducible problem** in the [issue chooser](https://github.com/Echo-Scorpion/pcmrp-companion/issues/new/choose). |
| A guide is unclear or a command is outdated | Use **Improve documentation** in the issue chooser or [send a correction](CONTRIBUTING.md). Include the page, heading and first step you could not complete. |
| A workflow is missing | Check the [roadmap](ROADMAP.md) and use **Propose a workflow improvement**. Describe who makes the decision and one acceptance example. |
| A change needs proof | Add a fictional case to the existing issue or use **Request a verification case**. State what can be checked in software and what needs human observation. |
| A report could reveal private information or a security problem | Follow the [private reporting instructions](SECURITY.md). Keep the details off the public tracker. |

## A useful report

> In the source example on Python 3.13, I changed only the receipt to January 5, 2027. I expected a Wednesday finish with zero additional seals. I saw a Monday finish. The original example matched the guide.

Include the commit from `git rev-parse HEAD` or the source tag, operating system, tool versions, mode and shortest reproducing command. Share only the first relevant difference. A report based on a fictional order is easier for another contributor to run.

Do not upload database copies, real orders, names, network addresses, credentials, certificates, crash dumps or unreviewed logs. Recreate screen evidence from the example and check all visible text and metadata. Public issues have no guaranteed response time.
