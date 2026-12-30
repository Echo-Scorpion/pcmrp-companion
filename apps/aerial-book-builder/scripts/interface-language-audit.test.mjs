import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {
  inspect,
  inspectComputed,
  loadSource,
  screens,
  inventory,
} from './interface-language-audit.mjs';

function catalog() {
  const keys = new Map();
  const index = loadSource('interfaceLanguage/index.ts');
  for (const child of index.statements) {
    if (!ts.isImportDeclaration(child) || !child.moduleSpecifier.text.startsWith('.')) continue;
    if (child.moduleSpecifier.text.startsWith('../../localization/')) continue;
    const file = 'interfaceLanguage/' + child.moduleSpecifier.text + '.ts';
    const source = loadSource(file);
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        let object = declaration.initializer;
        while (object && (ts.isAsExpression(object) || ts.isSatisfiesExpression(object)))
          object = object.expression;
        if (!object || !ts.isObjectLiteralExpression(object)) continue;
        for (const prop of object.properties) {
          assert.ok(ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer), file);
          const label = prop.name.text;
          const text = prop.initializer.text;
          assert.ok(text.trim() && label.trim(), file);
          assert.equal(keys.has(label), false, `${label} in ${file} duplicates ${keys.get(label)}`);
          assert.deepEqual(
            text.match(/\{\w+\}/g)?.sort() ?? [],
            label.match(/\{\w+\}/g)?.sort() ?? [],
            label,
          );
          keys.set(label, file);
        }
      }
    }
  }
  return keys;
}

// The QR handoff panel deliberately uses the phone author's EN/ES pairs,
// where t('launch') is an indexed label, not an English phrase.
function phoneAuthorKeys() {
  const keys = new Set();
  const source = loadSource('../procedureMobile/labels.ts');
  for (const node of source.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations) {
      if (declaration.name.text !== 'words') continue;
      const object = declaration.initializer.expression;
      for (const prop of object.properties) {
        const pair = prop.initializer;
        assert.ok(
          ts.isArrayLiteralExpression(pair) &&
            pair.elements.length === 2 &&
            pair.elements.every((value) => ts.isStringLiteral(value) && value.text.trim()),
        );
        assert.ok(!keys.has(prop.name.text));
        keys.add(prop.name.text);
      }
    }
  }
  assert.ok(keys.has('launch'));
  return keys;
}

test('each owned literal has a unique translation and keeps its placeholders', () => {
  const dictionary = catalog();
  const phone = phoneAuthorKeys();
  assert.ok(dictionary.size > 1000);
  const missing = [];
  for (const file of Object.values(screens()).flat()) {
    const source = loadSource(file);
    assert.equal(source.parseDiagnostics.length, 0, file);
    inspect(source, ({ node, line, localized }) => {
      const labels = file === 'procedurePhone/StaffDraft' ? phone : dictionary;
      if (localized && !labels.has(node.text)) missing.push(file + ':' + line + ' ' + node.text);
    });
  }
  assert.deepEqual(missing, []);
});

test('the developer inventory distinguishes normal text, errors and dynamic candidate phrases', () => {
  const source = ts.createSourceFile(
    'fixture.tsx',
    `
    function View(){
      warn('Check the date.');
      if(busy) throw new UiFailure('Save declined');
      return <section><b>View item</b><p aria-label={t('Station')}>{item.title}</p>
        <LeanProblem message={ready?t('Ready for review'):'Missing approval'}/>
        <small>{'Recorded by ' + item.name}</small></section>;
    }
  `,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const rows = [];
  inspect(source, ({ group, label, localized }) => rows.push([group, label, localized]));
  assert.deepEqual(rows, [
    ['error', 'Check the date.', false],
    ['error', 'Save declined', true],
    ['normal', 'View item', false],
    ['normal', 'Station', true],
    ['error', 'Ready for review', true],
    ['error', 'Missing approval', false],
    ['review', 'Recorded by', false],
  ]);
});

test('printed instructions, cards, station passes and training slips are independent of the UI language', () => {
  for (const [file, component] of [
    ['SkillsAssign', 'Slips'],
    ['skillsStation/PassDesk', 'Sheet'],
    ['ProcedureSheet'],
    ['SopCoverSheet'],
    ['KanbanSheets'],
    ['skillsBoard/CoverageSheet'],
    ['tasks/TaskCards', 'Faces'],
    ['procedurePaper/QrFaces', 'QrFaces'],
  ]) {
    const source = loadSource(file);
    const node = component
      ? source.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === component)
      : source;
    assert.ok(node, file);
    assert.doesNotMatch(node.getText(source), /\b(?:useUiText|useUiLanguage|uiText)\s*\(/, file);
  }
});

test('all shared service conflicts have translated text', () => {
  const service = inventory().find((row) => row.area === 'service');
  assert.ok(service.errors >= 75);
  assert.deepEqual(service.remaining, []);
});
test('computed review covers conditional labels, code lookups, lower-case fragments and error assembly without translating records', () => {
  const source = ts.createSourceFile(
    'computed.tsx',
    [
      'function Details() {',
      "  warn('row ' + number);",
      '  return <section>',
      '    <b>{enabled ? statusNames[row.status] : row.state}</b>',
      "    <p aria-label={row.title + ' progress'}>{row.title}</p>",
      '    <p>{`${total} pages left`}</p>',
      '    <p>{bannerStatus(item)}</p>',
      '    <p>{t(statusNames[row.status])}</p>',
      '    <b>{issueText(error, t)}</b>',
      '    <span>{bannerStatus(item, t)}</span>',
      "    <span>{formatUi(t('Reading {done}'), {done: count})}</span>",
      '  </section>',
      '}',
    ].join('\n'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const results = [];
  inspectComputed(source, ({ kind, line }) => results.push([kind, line]));
  assert.deepEqual(results, [
    ['joined', 2],
    ['lookup', 4],
    ['value', 4],
    ['joined', 5],
    ['template', 6],
    ['helper', 7],
  ]);
  assert.ok(screens().skills.includes('SkillGrid'));
  assert.ok(screens().navigation.includes('ExcelSelectionPanel'));
  assert.ok(screens(true).additional.includes('skillCoverage.ts'));
});
