# Issue triage

Use these meanings when the corresponding label is available on the [project tracker](issue-tracker.md).

| Label | Meaning | Useful next step |
| --- | --- | --- |
| `needs-triage` | The scope or priority is unresolved. | Confirm the affected workflow and impact. |
| `needs-info` | A necessary detail is missing. | Ask for the smallest fictional input or environment detail that would reproduce it. |
| `ready-for-agent` | The requested behavior and acceptance check are clear. | Implement the bounded change and report verification. |
| `ready-for-human` | The next step requires a person’s judgment, permission or equipment. | Explain the exact action and why a software check cannot establish it. |
| `wontfix` | The project has decided against pursuing the change. | Record the reason and any relevant decision. |

## Describe the work

Use a type such as `bug`, `enhancement`, `documentation` or `verification` alongside the current triage state. A verification request asks for evidence of behavior. Reproduce it before concluding that a defect exists. Add an area such as `planning`, `engineering` or `windows` when it helps someone find the right code or environment.

Review the labels on the pull request itself. The [release categories](../../.github/release.yml) use pull request labels. See [Reviewing contributions](../open-source/maintenance.md) for the checks behind a decision.

Keep unrelated workplace data, deployment information and private screenshots out of public discussion.
