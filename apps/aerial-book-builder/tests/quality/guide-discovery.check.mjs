// This check loads real Playwright titles only. No browser, build, server or movie is started.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const cwd = fileURLToPath(new URL('../..', import.meta.url));

function packagedList(inherited) {
  const env = {
    ...process.env,
    COMPANION_GUIDE_CAPTURE: '1',
    COMPANION_GUIDE_REHEARSE: '0',
    COMPANION_GUIDE_TABLET: '1',
  };
  delete env.COMPANION_DETACHED_LESSON;
  delete env.COMPANION_DETACHED_RESULTS;
  if (inherited) {
    env.COMPANION_DETACHED_LESSON = inherited;
    env.COMPANION_DETACHED_RESULTS = 'unrelated';
  }
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('@playwright/test/cli'),
      'test',
      '--config',
      'playwright.guides.config.ts',
      '--list',
      '--reporter=list',
      '--workers=1',
    ],
    { cwd, env, windowsHide: true, encoding: 'utf8', timeout: 90_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.slice(-1500));
  const lines = result.stdout.split(/\r?\n/);
  assert.ok(lines.some((line) => line.includes('Play every packaged walkthrough')));
  assert.ok(lines.some((line) => line.includes('Play core guides')));
  assert.ok(lines.some((line) => line.includes('Record learn-help')));
  assert.ok(!result.stdout.includes('@lesson-media'));
  return lines.filter((line) => line.includes(' @record-guide'));
}

test('packaged recording discovery ignores inherited detached lesson selectors', () => {
  const baseline = packagedList();
  assert.ok(baseline.length >= 208);
  for (const id of ['missing-lesson', 'learn-help']) {
    assert.deepEqual(packagedList(id), baseline);
  }
});
