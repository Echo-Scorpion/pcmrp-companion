# Maintaining What’s new

The desktop reads released entries from the [change history](../../apps/aerial-book-builder/src/service/changeHistory.json). Pending notes are the draft for the next version. A history entry describes a change to a version. A deployment has a separate record.

## While changing the application

Run the [changelog helper](../../apps/aerial-book-builder/scripts/companion-changelog.mjs) from `apps/aerial-book-builder` with the locked dependencies installed. Replace the example screen and change with the actual improvement. The first command edits the pending history.

```sh
npm run changelog:add -- "Book Builder" "Keep your place when you remove an order."
node scripts/companion-changelog.mjs validate
npm run changelog:test
```

Write one short sentence describing the task or fix. Include any action the user should take. Combine duplicate notes and keep private records and machine details out of the history.

## Preparing a version

The desktop release helper moves pending changes into a new version and updates the Companion Tauri configuration. Keep those two files together. `npm run changelog:check` requires a matching version and no pending changes, so it belongs at the packaging stage.

See [Maintaining a release](../open-source/releases.md) for the version command, checks and evidence to include with a candidate.
