"""Resolve the detached preview command without a server, build or browser."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


APP = Path(__file__).resolve().parents[2] / "apps/aerial-book-builder"

# Use Vite's runner for the real TypeScript settings. Parse their argument values
# without executing a shell command or binding a port.
PROBE = r"""
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfigFromFile, resolveConfig } from 'vite';

const app = process.cwd();
const fixture = process.argv[1];
const url = 'http://127.0.0.1:' + process.env.COMPANION_GUIDE_PORT;
const string = { type: 'string' };

async function settings(file) {
  const { config } = await loadConfigFromFile(
    { command: 'serve', mode: 'production', isPreview: true },
    resolve(app, file), app, 'silent', undefined, 'runner',
  );
  const server = config.webServer;
  assert.equal(resolve(app, server.cwd ?? '.'), app);
  assert.equal(server.reuseExistingServer, false);
  assert.equal(server.url, url);
  assert.equal(config.use.baseURL, url);
  const [node, cli, action, ...args] = server.command.trim().split(/\s+/);
  assert.equal(node, 'node');
  assert.equal(resolve(app, cli), resolve(app, 'node_modules/vite/bin/vite.js'));
  assert.equal(action, 'preview');
  const { values } = parseArgs({
    args,
    options: {
      host: string, port: string, strictPort: { type: 'boolean' },
      config: string, configLoader: string, outDir: string,
    },
  });
  assert.equal(values.host, '127.0.0.1');
  assert.equal(values.port, process.env.COMPANION_GUIDE_PORT);
  assert.equal(values.strictPort, true);
  assert.equal(values.configLoader, 'runner');
  return values;
}

const guide = await settings('playwright.guides.config.ts');
assert.equal(guide.config, undefined);
assert.equal(guide.outDir, undefined);
const selected = await settings('playwright.detached.config.ts');
const configFile = selected.config && resolve(app, selected.config);
const expected = resolve(app, '../../scripts/quality/preview.config.mjs');
if (configFile) assert.equal(configFile, expected);

process.chdir(fixture);
const common = {
  root: fixture,
  configLoader: selected.configLoader,
  envFile: false,
  logLevel: 'silent',
};
const build = await resolveConfig(common, 'build', 'production', 'production');
assert(build.plugins.some(p => p.name === 'fixture-build-only'));

const preview = file => resolveConfig(
  {
    ...common,
    configFile: file,
    build: { outDir: selected.outDir },
    preview: {
      host: selected.host, port: Number(selected.port), strictPort: selected.strictPort,
    },
  },
  'serve', 'production', 'production', true,
);
const actual = await preview(configFile);
assert.equal(resolve(actual.configFile), expected);
assert.equal(resolve(actual.root), fixture);
const index = resolve(actual.root, actual.build.outDir, 'index.html');
assert.equal(index, resolve(fixture, '../../tmp/skills-web/index.html'));
assert.equal(readFileSync(index, 'utf8'), '<main>prebuilt</main>');
const baseline = await preview(false);
assert.deepEqual(actual.plugins.map(p => p.name), baseline.plugins.map(p => p.name));
"""


class PreviewStartupTests(unittest.TestCase):
    def test_detached_preview_avoids_desktop_build_plugins(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("Node is required to resolve Vite preview settings")
        for package in ("vite", "@playwright/test"):
            if not (APP / "node_modules" / package / "package.json").is_file():
                self.skipTest(f"Missing local frontend dependency {package}")

        with tempfile.TemporaryDirectory() as temp:
            app = Path(temp).resolve() / "apps/aerial-book-builder"
            app.mkdir(parents=True)
            bundle = app.parents[1] / "tmp/skills-web"
            bundle.mkdir(parents=True)
            index = bundle / "index.html"
            index.write_text("<main>prebuilt</main>", encoding="utf-8")
            # Checking only the plugin list would miss loading a filtered build plugin.
            (app / "vite.config.mjs").write_text(
                """export default ({ command }) => {
                  if (command !== 'build') {
                    throw Error('Detached preview evaluated the build configuration');
                  }
                  return { plugins: [{ name: 'fixture-build-only', apply: 'build' }] };
                };""",
                encoding="utf-8",
            )
            probe = subprocess.run(
                [node, "--input-type=module", "--eval", PROBE, str(app)],
                cwd=APP,
                env={**os.environ, "COMPANION_GUIDE_PORT": "15739"},
                stdin=subprocess.DEVNULL,
                capture_output=True,
                encoding="utf-8",
                timeout=45,
                check=False,
            )
            self.assertEqual(probe.returncode, 0, probe.stderr[-1500:])


if __name__ == "__main__":
    unittest.main()
