// Build a separate unpacked extension. Never merge permissions into an installed
// standard package or overwrite any existing destination.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function guidedManifest() {
  const base = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const variant = JSON.parse(readFileSync(new URL('variant.json', import.meta.url), 'utf8'));
  return { ...base, ...variant };
}

export function buildGuided(destination) {
  const output = resolve(destination);
  mkdirSync(output);
  for (const file of [
    'record.html',
    'record.css',
    'record.mjs',
    'session.mjs',
    'limits.mjs',
    'format.mjs',
  ]) {
    copyFileSync(new URL('../' + file, import.meta.url), resolve(output, file));
  }
  mkdirSync(resolve(output, 'guided'));
  for (const file of ['mode.mjs', 'actions.mjs', 'observe.mjs']) {
    copyFileSync(new URL(file, import.meta.url), resolve(output, 'guided', file));
  }
  copyFileSync(new URL('launch.js', import.meta.url), resolve(output, 'launch.js'));
  writeFileSync(resolve(output, 'mode.mjs'), "export { createGuide } from './guided/mode.mjs';\n", {
    flag: 'wx',
  });
  writeFileSync(
    resolve(output, 'manifest.json'),
    JSON.stringify(guidedManifest(), null, 2) + '\n',
    { flag: 'wx' },
  );
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Provide one new output directory.');
  buildGuided(process.argv[2]);
}
