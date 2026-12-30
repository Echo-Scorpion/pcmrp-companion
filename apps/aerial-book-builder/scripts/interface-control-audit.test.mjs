import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {
  controlInventory,
  controlRows,
  controlSummary,
  dictionaryKeys,
} from './interface-control-audit.mjs';

function inspect(code) {
  const source = ts.createSourceFile(
    'Fixture.tsx',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return controlRows(source, {
    scope: 'fixture',
    file: 'Fixture',
    keys: new Set([
      'Print',
      'Save',
      'Approve',
      'Send back',
      'Name',
      'Order',
      'Retry',
      'Invoice',
      'More',
      'Status',
      'File',
    ]),
    pairs: { capture: new Map([['open', 'Open camera']]) },
  });
}

test('maps visible form controls, shared props, choices, nested icons and accessibility labels, without looking at handlers or translating a record', () => {
  const rows = inspect(`function Item(){return <>
    <p>{t('Order')}</p>
    <button onClick={()=>save('internal')}>{ready ? <b>{t('Save')}</b>:t('Retry')}</button>
    <button aria-label={t('Print')}><Printer/></button>
    <label>{t('Name')}<input value={record.name} placeholder={t('Invoice')}/></label>
    <select><option value="not text">{t('Approve')}</option></select>
    <Action label={t('Send back')} />
    <MenuTrigger>{t('More')}</MenuTrigger>
    <summary>{t('Status')}</summary>
    <a href="/file">{t('File')}</a>
    <button>{row.part_number}</button>
  </>}`);
  assert.deepEqual(
    rows.filter((r) => r.key).map((r) => r.key),
    ['Save', 'Retry', 'Print', 'Name', 'Invoice', 'Approve', 'Send back', 'More', 'Status', 'File'],
  );
  assert.ok(rows.some((r) => r.type === 'dynamic' && r.kind === 'button'));
  assert.equal(JSON.stringify(rows).includes('part_number'), false);
});
test('checks the names on color controls and the visible photo labels without treating saved values as text', () => {
  const rows = inspect(`function Settings(){return <>
    <Swatch name={ok ? t('Order') : t('Name')} value="never-display" />
    <Swatch name="Untranslated border" />
    <LeanPhotoInput labels={{checkPhoto: t('File'), caption: t('More'), remove: t('Remove logo')}} />
    <input name="csrf" value="ignored" />
    <Other labels={{caption:"other data"}} />
  </>}`);
  assert.deepEqual(
    rows.filter((r) => r.type === 'key').map((r) => r.key),
    ['Order', 'Name', 'File', 'More'],
  );
  assert.deepEqual(
    rows.filter((r) => r.type === 'literal').map((r) => r.key),
    ['Untranslated border'],
  );
  assert.deepEqual(
    rows.filter((r) => r.type === 'unknown').map((r) => r.key),
    ['Remove logo'],
  );
});

test('tracks short phone keys, computed choices and literal controls separately', () => {
  const rows = inspect(`function Phone(){
    const capture=useLabel();
    return <><button>{capture('open')}</button><button>{t(names[status])}</button>
      <button>Unkeyed action</button><option>{employee}</option>
      <label>{formatUi(t('Name'),{name:record.name})}</label></>;
    }`);
  assert.equal(rows.find((r) => r.key === 'Open camera')?.kind, 'button');
  assert.ok(rows.some((r) => r.type === 'computed'));
  assert.ok(rows.some((r) => r.type === 'literal' && r.key === 'Unkeyed action'));
  assert.equal(rows.filter((r) => r.key === 'Name').length, 1);
});
test('ships every identified interface control in every additional language', () => {
  const dictionaries = dictionaryKeys();
  const summary = controlSummary(controlInventory(), dictionaries);
  assert.equal(Object.keys(dictionaries).length, 19);
  assert.ok(summary.catalog >= 2400, 'A missing control inventory cannot establish coverage');
  assert.deepEqual(summary.missing, []);
  assert.equal(summary.complete, summary.catalog);
});

test('audits Help shortcuts and learning paths without indexing lesson content or search examples', () => {
  const rows = controlInventory().filter((row) => row.file.startsWith('guides/'));
  const labels = new Set(rows.filter((row) => row.type === 'key').map((row) => row.key));
  for (const key of [
    'Documentation & Tutorials',
    'Search guides',
    'Watch tutorial',
    'Find a video step',
    'Help with a paused print',
    'Purchasing and quotes',
    'Connecting an assistant',
    'Filter handbook by job',
    'Learn the basics',
    'Inventory and Stores',
    'Mark reviewed',
    'Jump to a written step',
    'Learning path',
    'Close help',
  ])
    assert.ok(labels.has(key), key);
  for (const data of [
    'book-print',
    'Check before resuming',
    'Book printing stopped between groups',
    'find-part',
    'recovery',
  ])
    assert.equal(labels.has(data), false, data);
});

test('checks the actual purchase, inventory, quote and Book actions in the shipped control inventory', () => {
  const rows = controlInventory();
  const labels = [
    ['ServiceApp', 'No parts match your filters'],
    ['ServiceApp', 'Edit search and filters'],
    ['PurchaseOrders', 'Discard unsaved order edits?'],
    ['PurchaseOrders', 'Keep these edits'],
    ['PurchaseOrders', 'Discard unsaved edits'],
    ['QuoteSplitAward', 'Uncheck the supplier for this part to split it.'],
    ['BookSelectionPanel', 'Find an order'],
    ['BookSelectionPanel', 'Find an aerial'],
    ['BookSelectionPanel', 'Remove {number} from this Book'],
  ];
  for (const [file, key] of labels) {
    assert.ok(
      rows.some((row) => row.type === 'key' && row.file === file && row.key === key),
      key,
    );
  }
});

test('counts distinct keys consistently and preserves each missing location under its scope', () => {
  const rows = inspect(
    `function Form(){return <><button>{t('Save')}</button><button>{t('Save')}</button><button>{t('Print')}</button></>}`,
  );
  const summary = controlSummary(rows, { pt: new Set(['Print']), fr: new Set(['Save', 'Print']) });
  assert.equal(summary.catalog, 2);
  assert.equal(summary.occurrences, 3);
  assert.equal(summary.complete, 1);
  assert.deepEqual(summary.missing[0].languages, ['pt']);
  assert.equal(summary.missing[0].locations.length, 2);
});

test('counts task choices, imported menu labels and shared phone fields, not internal enum values', () => {
  const audit = (file, scope, example) => {
    const source = ts.createSourceFile(
      'Fixture.tsx',
      example,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    return controlRows(source, {
      scope,
      file,
      keys: new Set(['Daily', 'Print', 'Order', 'Edit', 'Inventory', 'Save', 'Name']),
    })
      .filter((row) => row.type === 'key')
      .map((row) => row.key);
  };
  assert.deepEqual(
    audit(
      'tasks/taskDisplay.ts',
      'tasks',
      `const repeatNames = {daily:'Daily'}; const value='Name'`,
    ),
    ['Daily'],
  );
  assert.deepEqual(
    audit(
      'workspaceTasks.ts',
      'navigation',
      `const taskExamples = ['Print']; const pageTasks = {x:page('internal','Order','Search')}`,
    ),
    ['Print', 'Order'],
  );
  assert.deepEqual(
    audit(
      '../kanbanPhone/Fields',
      'kanbanPhone',
      `function Panel(){return <><Text name="Name" value={record.label}/><input name="Order"/>{[['x','Edit']].map(([id,label])=><button key={id}>{t(label)}</button>)}</>}`,
    ),
    ['Name', 'Edit'],
  );
});
