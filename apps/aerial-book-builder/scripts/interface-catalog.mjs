// Keep every browser entry point independent of Vite-specific plugins.
// Append a scope only after node scripts/interface-dictionary-check.mjs <scope>.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const target = fileURLToPath(new URL('../src/localization/catalog.ts', import.meta.url));
export const languages = 'pt de uk nl it pl vi zh sk ht no fr km ja ar si fil th my'.split(' ');
const scopes = [
  'primary',
  'secondary',
  'navigation',
  'phone',
  'tasks',
  'skills',
  'kanban',
  'procedures',
  'controls',
  'hints',
  'mobile',
  'translationReview',
  'cardOptions',
  'access',
  'reviewMessages',
  'procedureMessages',
  'shopMessages',
  'instructionMessages',
  'trainingMessages',
  'assessmentMessages',
];
export function registeredScopes() {
  return scopes.slice();
}
export function catalogSource() {
  const imports = [],
    data = [];
  for (const code of languages) {
    const names = scopes.map((scope) => scope + '_' + code);
    scopes.forEach((scope, i) =>
      imports.push(`import ${names[i]} from './${scope}/${code}.json';`),
    );
    data.push(
      '  ' + code + ': [\n' + names.map((name) => '    ' + name + ',').join('\n') + '\n  ],',
    );
  }
  return [
    '// Generated with node scripts/interface-catalog.mjs --write. Keep imports static for esbuild.',
    "import type { ExtraLocale } from './locales';",
    ...imports,
    '',
    'type Vocabulary = Readonly<Record<string, string>>;',
    '// prettier-ignore',
    'export const catalogs: Record<ExtraLocale, readonly Vocabulary[]> = {',
    ...data,
    '};',
    '',
  ].join('\n');
}
export function currentCatalog() {
  return readFileSync(target, 'utf8').replaceAll('\r\n', '\n') === catalogSource();
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--write') writeFileSync(target, catalogSource());
  else if (process.argv[2] !== '--check') throw Error('Choose --check or --write.');
  if (!currentCatalog())
    throw Error('Update the static imports with node scripts/interface-catalog.mjs --write');
}
