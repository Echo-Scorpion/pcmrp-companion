## Decision or behavior changed

Link the issue and describe who will notice the change. Give a small example of the previous and new result.

## Evidence

List the commands you ran, the results and any skipped checks. Identify Windows, device or operator checks that remain.

## Compatibility and recovery

Describe effects on saved work, API contracts, permissions and migrations. Explain how to recover if needed.

## Release handoff

For a [trial](https://github.com/Echo-Scorpion/pcmrp-companion/blob/main/docs/open-source/releases.md#trials-and-promotion), assume a complete desktop and service candidate. Use a laptop-only preview only on explicit request. For a change without a trial, write “No trial requested”.

Record the tested revision, compatible versions, service upgrade and rollback route, deferred changes and outstanding Windows checks. Verify the merged revision at handoff. Keep package records, destinations and approvals private.

- [ ] I checked that the diff and supporting evidence contain no private records, local configuration or credentials.
- [ ] I added or updated a focused test, or explained why one does not apply.
- [ ] I updated user-facing notes and documentation where applicable.
