// The Capture site can open a procedure editor and a Kanban form. Keep their
// private controls, plus labels used by any shared component reachable from that site.
// Read source declarations only. Nothing here evaluates a UI module or imports a record.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Desktop builds also import this module. Only handheld and Capture catalogs parse source.
let compiler;
function getTypeScript() {
  compiler ??= createRequire(import.meta.url)('typescript');
  return compiler;
}

const root = fileURLToPath(new URL('../src/', import.meta.url));
const entry = resolve(root, '../capture/main.tsx');
const core = resolve(root, 'localization/core.ts');
const ui = resolve(root, 'service/interfaceLanguage/index.ts');
const declared = new Map([
  [resolve(root, 'handheld/labels.ts'), [['spanish', false]]],
  [resolve(root, 'capture/labels.ts'), [['labels', true]]],
  [
    resolve(root, 'kanbanPhone/labels.ts'),
    [
      ['controls', false],
      ['issues', true],
    ],
  ],
  [resolve(root, 'procedureMobile/labels.ts'), [['words', true]]],
]);

function literals(file, name, pair) {
  const ts = getTypeScript();
  const declarations = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((s) => s.declarationList.declarations);
  let dictionary = declarations.find((d) => d.name.getText(file) === name)?.initializer;
  while (dictionary && (ts.isAsExpression(dictionary) || ts.isSatisfiesExpression(dictionary))) {
    dictionary = dictionary.expression;
  }
  if (!dictionary || !ts.isObjectLiteralExpression(dictionary) || !dictionary.properties.length)
    throw Error('Expected a literal list of handheld controls in ' + file.fileName);
  return dictionary.properties.map((entry) => {
    if (
      !ts.isPropertyAssignment(entry) ||
      !(ts.isStringLiteral(entry.name) || ts.isIdentifier(entry.name))
    )
      throw Error('Check the handheld interface labels before packing.');
    if (!pair) return entry.name.text;
    const tuple = entry.initializer;
    if (
      !ts.isArrayLiteralExpression(tuple) ||
      tuple.elements.length !== 2 ||
      !tuple.elements.every(ts.isStringLiteral)
    )
      throw Error('Expected an English and Spanish label in ' + file.fileName);
    return tuple.elements[0].text;
  });
}

export function handheldKeys(text) {
  const ts = getTypeScript();
  return literals(ts.createSourceFile('labels.ts', text, ts.ScriptTarget.Latest), 'spanish', false);
}

function dependency(file, specifier) {
  const ts = getTypeScript();
  if (!ts.isStringLiteralLike(specifier)) throw Error('Review dynamic import in ' + file);
  const name = specifier.text;
  if (!name.startsWith('.') || /\.(?:css|svg|png|json)$/.test(name)) return;
  const local = resolve(dirname(file), name);
  // Numeric recording limits shared with the desktop recorder extension.
  if (local === resolve(root, '../../companion-capture/limits.mjs')) return local;
  if (!local.startsWith(root)) throw Error('Check Capture import ' + name);
  const files = /\.tsx?$/.test(local)
    ? [local]
    : [local + '.ts', local + '.tsx', resolve(local, 'index.ts'), resolve(local, 'index.tsx')];
  const id = files.find((id) => existsSync(id));
  if (!id) throw Error('Unresolved Capture import ' + name + ' in ' + file);
  return id;
}

export function captureVocabulary(read) {
  const ts = getTypeScript();
  const required = new Set(),
    texts = new Set(),
    prefixes = new Set(),
    files = new Set([entry, ...declared.keys()]);
  for (const id of files) {
    const file = ts.createSourceFile(id, read(id), ts.ScriptTarget.Latest);
    if (file.parseDiagnostics.length) throw Error('Check Capture source in ' + id);
    for (const [name, pair] of declared.get(id) ?? [])
      for (const key of literals(file, name, pair)) required.add(key);
    function visit(node) {
      let specifier;
      if (
        (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) ||
        (ts.isExportDeclaration(node) && !node.isTypeOnly)
      )
        specifier = node.moduleSpecifier;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        specifier = node.arguments[0];
      if (specifier) {
        const dep = dependency(id, specifier);
        if (dep && dep !== ui && !dep.startsWith(resolve(root, 'localization') + sep))
          files.add(dep);
      }
      if (ts.isStringLiteralLike(node)) texts.add(node.text);
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) texts.add(node.name.text);
      // Includes variable step-message suffixes such as Step {step} · <problem>.
      if (ts.isTemplateExpression(node) && node.head.text) prefixes.add(node.head.text);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return {
    select(keys) {
      const patterns = [...prefixes];
      const rest = keys.filter(
        (key) => texts.has(key) || patterns.some((prefix) => key.startsWith(prefix)),
      );
      return [...new Set([...required, ...rest])];
    },
    checkImports(graph) {
      const ids = [...graph.getModuleIds()];
      for (const dependency of [core, ui]) {
        const module = ids.find((id) => resolve(id) === dependency);
        const importers = module && graph.getModuleInfo(module)?.importers;
        if (
          !importers?.length ||
          importers.some((id) =>
            dependency === core
              ? resolve(id) !== ui && !declared.has(resolve(id))
              : !files.has(resolve(id)),
          )
        )
          graph.error('Review the vocabulary used by this Capture site.');
      }
    },
  };
}
