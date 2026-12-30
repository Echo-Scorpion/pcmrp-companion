// Development tool. Read only authored source constants, never a service, a
// translation applied to a document, a captured screen or a runtime record.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadSource } from './interface-language-audit.mjs';

const work = fileURLToPath(new URL('../../../tmp/languages61/', import.meta.url));
const root = fileURLToPath(new URL('../src/', import.meta.url));
const priority = [
  'common',
  'navigation',
  'signInLabels',
  'accountLabels',
  'tasks',
  'procedures',
  'skills',
  'kanban',
  'authoring',
  'batch',
  'public',
];
const headings = [
  'Workflows',
  'My account',
  'Settings',
  'Search',
  'Inventory',
  'Production',
  'Engineering',
  'Purchasing',
  'Procedures',
  'Skills',
  'Kanban',
  'Track tasks',
  'Save',
  'Cancel',
  'Close',
  'Back',
  'Next',
  'Print',
  'Help',
  'Interface language',
  'Change interface language',
  'Language',
];

export function collectLabels() {
  const labels = new Map();
  function read(file, scope, pairs = false, variable = null) {
    const path = resolve(root, file);
    if (!path.startsWith(root) || !file.endsWith('.ts')) throw Error('Unknown catalog file.');
    const source = ts.createSourceFile(
      file,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    if (source.parseDiagnostics.length) throw Error('Catalog parse error in ' + file);
    let found = 0;
    for (const section of source.statements) {
      if (!ts.isVariableStatement(section)) continue;
      for (const declaration of section.declarationList.declarations) {
        if (variable && declaration.name.text !== variable) continue;
        let object = declaration.initializer;
        while (object && (ts.isAsExpression(object) || ts.isSatisfiesExpression(object)))
          object = object.expression;
        if (!object || !ts.isObjectLiteralExpression(object)) continue;
        for (const property of object.properties) {
          if (
            !ts.isPropertyAssignment(property) ||
            !(ts.isStringLiteral(property.name) || ts.isIdentifier(property.name))
          )
            throw Error('Unexpected label in ' + file);
          const initializer = property.initializer;
          if (
            pairs
              ? !ts.isArrayLiteralExpression(initializer) ||
                initializer.elements.length !== 2 ||
                !initializer.elements.every(ts.isStringLiteral)
              : !ts.isStringLiteral(initializer)
          )
            throw Error('Expected a static string pair in ' + file);
          const key = pairs ? initializer.elements[0].text : property.name.text;
          if (!key.trim() || key.includes('[[') || key.includes(']]'))
            throw Error('Invalid label in ' + file);
          if (!labels.has(key)) labels.set(key, new Set());
          labels.get(key).add(scope);
          found++;
        }
      }
    }
    if (!found) throw Error('Empty catalog ' + file);
  }
  const modules = [];
  for (const statement of loadSource('interfaceLanguage/index.ts').statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const path = statement.moduleSpecifier.text;
    if (path.startsWith('../../localization/')) continue;
    if (path.startsWith('.') && !statement.importClause?.isTypeOnly) {
      const group = statement.importClause?.namedBindings?.elements?.[0]?.name.text;
      if (!group || !/^[A-Za-z][A-Za-z0-9]*$/.test(group)) throw Error('Invalid catalog reference');
      modules.push(['service/interfaceLanguage/' + path + '.ts', group]);
    }
  }
  const rank = (key) => (priority.includes(key) ? priority.indexOf(key) : priority.length);
  for (const [source, scope] of modules.sort((a, b) => rank(a[1]) - rank(b[1])))
    read(source, scope);
  read('handheld/labels.ts', 'handheld');
  read('capture/labels.ts', 'capture', true);
  read('procedureMobile/labels.ts', 'procedureMobile', true);
  read('kanbanPhone/labels.ts', 'kanbanPhone', false, 'controls');
  read('kanbanPhone/labels.ts', 'kanbanPhone', true, 'issues');
  const group = (key) =>
    headings.includes(key)
      ? 0
      : key.length < 24
        ? 1
        : key.length < 55
          ? 2
          : key.length < 100
            ? 3
            : 4;
  return [...labels]
    .map(([key, scopes]) => ({ key, scopes: [...scopes], priority: group(key) }))
    .sort((a, b) => a.priority - b.priority);
}

export function mask(key) {
  let next = 0;
  const masked = key.replace(/\{\w+\}|\n/g, () => '[[' + ++next + ']]');
  if (/[{}]/.test(masked)) throw Error('Check the placeholder syntax before export.');
  return masked;
}

export function digest(data) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

export function exportSource() {
  const labels = collectLabels();
  const data = labels.map(({ key }) => mask(key));
  mkdirSync(work, { recursive: true });
  // A frozen list of exact keys and positions makes an interrupted draft run
  // reusable as new labels are added. Never silently realign existing rows.
  for (const [name, rows] of [
    ['source.json', data],
    ['source-index.json', { sha256: digest(data), labels }],
  ])
    writeFileSync(resolve(work, name), JSON.stringify(rows), { encoding: 'utf8', flag: 'wx' });
  return {
    count: data.length,
    characters: data.join('').length,
    sha256: digest(data),
    priorities: [0, 1, 2, 3, 4].map((p) => labels.filter((row) => row.priority === p).length),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3 || process.argv[2] !== 'export')
    throw Error('Run the export command to prepare static labels.');
  console.log(JSON.stringify(exportSource()));
}
