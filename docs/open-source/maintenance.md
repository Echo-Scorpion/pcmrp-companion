# Reviewing contributions

[Contributing](../../CONTRIBUTING.md) · [Triage vocabulary](../agents/triage-labels.md) · [Source checks](source-checks.md) · [Release guide](releases.md)

Begin with the decision someone needs to make. If a buyer sees six seals on order, the review question is whether they cover the demand on the required date. An unchanged total can hide a change in timing.

## From report to review

1. **Keep reports safe.** Route sensitive concerns through [Security](../../SECURITY.md). Ask for a fictional replacement if the example depends on confidential input. Avoid copying private details into a second location.
2. **Locate the boundary.** Identify the revision and [runtime](architecture.md#how-the-app-starts). Check related issues and the [roadmap](../../ROADMAP.md). For a duplicate, link to the original and preserve any new reproducer or platform difference.
3. **Agree on evidence.** Describe the smallest positive case and one failure, retry or conflicting input. Name the output that would convince a reviewer. Record policy and equipment questions separately.
4. **Review the diff independently.** Reproduce the starting behavior. Read the code that owns the calculation and its consumers. Follow new fields through generated types, permission checks, migrations, reports and recovery where relevant.
5. **Check the candidate.** Compare the head commit with [CI results](https://github.com/Echo-Scorpion/pcmrp-companion/actions). Look for skipped or empty test selections. Record any remaining risk where the next reviewer will see it.

The [ownership file](../../.github/CODEOWNERS) routes reviews of sensitive paths to the repository owner when it is present on the base branch. Repository rules control whether approvals are required. A code review conveys no site access or operational approval.

## Review dependency proposals

The [Dependabot configuration](../../.github/dependabot.yml) schedules monthly version checks once present on the default branch. It groups minor and patch proposals within each ecosystem and caps open version-update requests. Security updates depend on the repository's separate GitHub settings. There is no automatic merge step in these workflows.

| Ecosystem | What deserves a second look |
| --- | --- |
| GitHub Actions | Confirm the full commit pin and version comment, read-only permissions, event triggers and credential handling. |
| npm | Check both lockfiles as applicable. A generator update can change many files. Run [client comparisons](../../contracts/README.md#generated-clients) and inspect generated diffs. An app dependency can affect browser behavior even when the build passes. |
| uv | Keep Python 3.13 support. Exercise the planner and model exports for application changes. Build the handbook for documentation dependency changes. |
| Cargo | Run the portable client tests. Changes to Windows features, Tauri or native dependencies need a separate platform check. |
| NuGet | Review project and package lock changes together. Windows service and bridge tests need their target framework and isolated fixtures. |

If one package in a group prevents review, isolate that update and keep the smallest reproducible failure. Do not refresh an older compatibility fixture merely to make a generator comparison pass.

## Before merging

- Confirm that the example, implementation, guide and tests describe the same behavior.
- Record any effects on existing work, migrations, recovery and client compatibility. Check the [desktop history](../agents/changelog.md) for employee-visible changes and [source history](../../CHANGELOG.md) for distribution changes.
- Check the license and attribution for new assets or dependencies. Inspect the final diff and attachments for site-specific material.
- Apply the relevant [pull request labels](../agents/triage-labels.md#describe-the-work). Close only the parts covered by evidence. Keep unresolved operator checks visible.

For a regression, identify the affected revisions and preserve a failing synthetic example. Review the recovery path before reverting a change to stored data. A code revert alone cannot restore a migrated record or reverse an external action.
