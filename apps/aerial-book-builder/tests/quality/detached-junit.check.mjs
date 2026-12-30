import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { buildReport } from './detached-junit.mjs';

const root = path.resolve('tests');
const example = {
  location: { file: path.join(root, 'e2e', 'vaultCases.ts') },
  title: 'Help < Setup & "Find"',
  expectedStatus: 'passed',
  results: [{ status: 'passed' }],
};

test('an imported case is associated with its own source, not the spec registering it', () => {
  const xml = buildReport(root, [example]);
  assert.ok(xml.includes('file="tests/e2e/vaultCases.ts"'));
  assert.ok(xml.includes('name="Help &lt; Setup &amp; &quot;Find&quot;"'));
  assert.ok(xml.includes('status="passed"'));
});

test('incomplete, expected-failure and unstable runs cannot supply passing evidence', () => {
  for (const results of [
    [],
    ['failed'],
    ['timedOut'],
    ['skipped'],
    ['interrupted'],
    ['failed', 'passed'],
  ]) {
    const xml = buildReport(root, [{ ...example, results: results.map((status) => ({ status })) }]);
    assert.doesNotMatch(xml, /status="passed"/);
  }
  assert.doesNotMatch(
    buildReport(root, [{ ...example, expectedStatus: 'failed' }]),
    /status="passed"/,
  );
  assert.throws(() =>
    buildReport(root, [{ ...example, location: { file: path.resolve('outside.ts') } }]),
  );
});
