import { writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The built-in reporter records the enclosing spec. In this suite it registers
// many other files, sometimes with identical titles. Use the test declaration.
const testRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function attribute(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;');
}

export function buildReport(root, cases) {
  let failures = 0;
  let skipped = 0;
  const rows = cases.map((entry) => {
    const file = relative(root, entry.location.file).split(sep).join('/');
    if (!file.startsWith('e2e/') || file.includes('/../'))
      throw Error('Expected a detached browser case');
    const statuses = entry.results.map(({ status }) => status);
    const pass =
      entry.expectedStatus === 'passed' && statuses.length === 1 && statuses[0] === 'passed';
    let result = '';
    if (!pass) {
      if (statuses.length === 0 || statuses.every((s) => s === 'skipped')) {
        result = '<skipped/>';
        skipped++;
      } else {
        result = '<failure/>';
        failures++;
      }
    }
    const source = attribute('tests/' + file);
    return (
      '<testcase file="' +
      source +
      '" classname="' +
      source +
      '" name="' +
      attribute(entry.title) +
      '" status="' +
      (pass ? 'passed' : 'unverified') +
      '">' +
      result +
      '</testcase>'
    );
  });
  return (
    '<testsuite name="detached" tests="' +
    rows.length +
    '" failures="' +
    failures +
    '" skipped="' +
    skipped +
    '">\n' +
    rows.join('\n') +
    '\n</testsuite>\n'
  );
}

export default class DetachedJUnit {
  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd(result) {
    if (!['passed', 'failed'].includes(result.status)) return;
    const key = process.env.COMPANION_DETACHED_RESULTS ?? '';
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(key)) throw Error('Expected a reserved result directory');
    const report = join(testRoot, '../../../tmp/checks', key, 'results.xml');
    writeFileSync(report, buildReport(testRoot, this.suite.allTests()), { flag: 'wx' });
  }
}
