import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const command = fileURLToPath(new URL('./companion-changelog.mjs', import.meta.url));
const first = {
  version: '0.1.9',
  date: '2026-10-18',
  title: 'Receiving history',
  changes: [{ area: 'Purchasing', text: 'See the packing slip for each receipt.' }],
};

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'companion-changes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'src-tauri'));
  mkdirSync(join(cwd, 'src/service'), { recursive: true });
  const config = join(cwd, 'src-tauri/tauri.companion.conf.json');
  const history = join(cwd, 'src/service/changeHistory.json');
  writeFileSync(config, JSON.stringify({ version: first.version, productName: 'Companion' }));
  writeFileSync(history, JSON.stringify({ pending: [], releases: [first] }));
  const run = (args, override = '') =>
    spawnSync(process.execPath, [command, ...args], {
      encoding: 'utf8',
      env: { ...process.env, COMPANION_GUIDE_VERSION: override },
      cwd,
    });
  return { run, config, history, cwd };
}

test('packaging requires notes for the version in the actual desktop build', (t) => {
  const { run } = fixture(t);
  const valid = run(['check']);
  assert.equal(valid.status, 0, valid.stderr);
  const stale = run(['check'], '0.1.10');
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /0\.1\.10/);
});

test('each recorded change moves into the new version exactly once and keeps older notes', (t) => {
  const { run, config, history } = fixture(t);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const text = 'Keep the part selected when reopening a quote.';
  const added = run(['add', 'Quotes', text]);
  assert.equal(added.status, 0, added.stderr);
  assert.deepEqual(read(history).releases, [first]);
  assert.equal(run(['validate']).status, 0);
  assert.match(run(['check']).stderr, /pending/i);
  assert.notEqual(run(['add', 'Quotes', text]).status, 0);
  assert.notEqual(run(['release', first.version, 'Same number']).status, 0);
  const released = run(['release', '0.1.10', 'Easier supplier quotes']);
  assert.equal(released.status, 0, released.stderr);
  assert.deepEqual(read(config), { version: '0.1.10', productName: 'Companion' });
  const { pending, releases } = read(history);
  assert.deepEqual(pending, []);
  assert.equal(releases.length, 2);
  assert.deepEqual(releases[1], first);
  assert.equal(releases[0].title, 'Easier supplier quotes');
  assert.deepEqual(releases[0].changes, [{ area: 'Quotes', text }]);
  assert.match(releases[0].date, /^\d{4}-\d\d-\d\d$/);
  assert.equal(run(['check']).status, 0);
  assert.notEqual(run(['release', '0.1.11', 'Empty release']).status, 0);
  assert.equal(read(config).version, '0.1.10');
});

test('a package cannot contain blank, duplicate, malformed or out-of-order notes', (t) => {
  const { history, run } = fixture(t);
  for (const invalid of [
    [{ ...first, changes: [] }],
    [{ ...first, title: ' ' }],
    [{ ...first, date: '2026-02-30' }],
    [{ ...first, changes: [{ area: 'Purchasing', text: '  ' }] }],
    [{ ...first, changes: [...first.changes, ...first.changes] }],
    [first, first],
    [first, { ...first, version: '0.1.10' }],
    [first, { ...first, version: '0.1.8', date: '2026-12-14' }],
  ]) {
    writeFileSync(history, JSON.stringify({ pending: [], releases: invalid }));
    const result = run(['check']);
    assert.notEqual(result.status, 0, JSON.stringify(invalid));
    assert.match(result.stderr, /changelog/i);
  }
});

test('a pull request changing an app screen needs a recorded change, unlike a test-only edit', (t) => {
  const { cwd, run } = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '--quiet',
    '-m',
    'fixture',
  );
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'src/service/Orders.test.ts'), 'export {};');
  git('add', '.');
  assert.equal(run(['validate', base]).status, 0);
  mkdirSync(join(cwd, 'crates/pilot-client/src/library'), { recursive: true });
  writeFileSync(join(cwd, 'crates/pilot-client/src/library/tests.rs'), '#[test] fn check() {}');
  writeFileSync(join(cwd, 'crates/pilot-client/src/drawing_tests.rs'), '#[test] fn check() {}');
  git('add', '.');
  assert.equal(run(['validate', base]).status, 0);
  writeFileSync(join(cwd, 'src/service/Orders.tsx'), 'export {};');
  git('add', '.');
  assert.match(run(['validate', base]).stderr, /changelog:add/);
  assert.equal(run(['add', 'Orders', 'Review an order before sending it.']).status, 0);
  assert.equal(run(['validate', base]).status, 0);
  assert.equal(run(['release', '0.2.0', 'Orders']).status, 0);
  assert.equal(run(['validate', base]).status, 0);
});
