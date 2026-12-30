import { expect, it } from 'vitest';
import { sections } from './guide';
import { findGuides, indexGuides } from './guideSearch';
import { guides, paths, startingPath } from './library';
import { recording } from './recordings';
import { workflowLabels } from '../workspacePages';

it('answers questions from every workspace page and the receipt exception queue', () => {
  for (const page of Object.keys(workflowLabels)) {
    expect(
      guides.some((guide) => guide.page === page),
      page,
    ).toBe(true);
  }
  const [guide] = findGuides(indexGuides(guides), 'received 10 rejected 2', 'purchase-orders');
  const lesson = guide.steps.flat().join(' ');
  for (const phrase of ['8 usable', '2 returned', '0 remaining', 'Credit expected', 'Correct']) {
    expect(lesson).toContain(phrase);
  }
  expect(lesson).toContain('8 stay on Hold');
  expect(lesson).toContain('carrier receipt');
  expect(lesson).toContain('neither pickup nor payment');
});

it('explains the difference between an unassigned Vault component and a link', () => {
  const [guide] = findGuides(indexGuides(guides), 'No Vault Item assigned', 'vault');
  expect(guide.id).toBe('vault-details');
  const lesson = guide.steps.flat().join(' ');
  for (const label of [
    'Filter loaded components',
    'Direct BOM link',
    'restoring your filter',
    'No Vault Item assigned',
    'As saved',
    'Current',
    'Earlier version',
    'Excluded',
    'older reader',
  ])
    expect(lesson).toContain(label);
});

it('pairs each screen with a searchable overview and includes every task in a path', () => {
  const index = indexGuides(guides);
  const assigned = new Set(paths.flatMap((path) => path.ids));
  for (const [page, label] of Object.entries(sections)) {
    const overviews = guides.filter((guide) => guide.page === page && guide.kind === 'overview');
    expect(overviews, page).toHaveLength(1);
    expect(findGuides(index, label + ' tour')[0].id, page).toBe(overviews[0].id);
    expect(overviews[0].related?.length, page).toBeGreaterThanOrEqual(2);
  }
  expect(guides.filter((guide) => !assigned.has(guide.id)).map((guide) => guide.id)).toEqual([]);
});

it('finds every task and overview by its displayed title', () => {
  const index = indexGuides(guides);
  const mismatches = guides.filter(
    (guide) => findGuides(index, guide.title, guide.page)[0]?.id !== guide.id,
  );
  expect(mismatches.map((guide) => guide.title)).toEqual([]);
  expect(new Set(guides.map((guide) => guide.title)).size).toBe(guides.length);
});

it('finds a spoken-language question from the written tutorial captions', () => {
  const index = indexGuides(guides);
  const match = findGuides(index, 'North quotes five per pack')[0];
  expect(match?.id).toBe('quote-cost');
  expect(match?.matchedChapter).toEqual(recording('quote-cost')!.chapters[1]);
  expect(findGuides(index, 'pack prices')[0].matchedChapter).toBeUndefined();
  expect(findGuides(index, '')[0].matchedChapter).toBeUndefined();
});

it('suggests a learning path for the current screen', () => {
  expect(startingPath('purchase-orders').ids).toContain('po-draft');
  expect(startingPath('bom-editor').ids).toContain('edit-bom');
  expect(startingPath('settings').ids).toContain('permissions');
  expect(startingPath('inventory').ids).toContain('find-part');
  expect(startingPath('vault').ids).toContain('vault-files');
});

it('links each changed lesson from the release to its revised written step', () => {
  const changed = guides.filter((g) => g.revision);
  expect(changed.map((g) => g.id)).toEqual(
    expect.arrayContaining([
      'navigation',
      'book-print',
      'book-start',
      'net-demand',
      'route-shortage',
      'plan-list',
      'po-approve',
      'po-delivery',
      'po-receive',
      'po-return',
      'vault-files',
      'vault-access',
    ]),
  );
  for (const guide of changed) {
    const revision = guide.revision!;
    expect(revision.number).toBeGreaterThan(1);
    expect(revision.note.length).toBeGreaterThan(20);
    expect(
      guide.steps.filter(([step]) => step === revision.step),
      guide.id,
    ).toHaveLength(1);
  }
});

it('opens a guide for each path and follow-up without duplicate or missing IDs', () => {
  const ids = new Set(guides.map((guide) => guide.id));
  expect(ids.size).toBe(guides.length);
  for (const guide of guides) {
    expect(guide.id).toMatch(/^[a-z0-9-]+$/);
    expect(sections[guide.page]).toBeTruthy();
    expect(guide.steps.length).toBeGreaterThanOrEqual(3);
    for (const id of guide.related ?? []) expect(ids.has(id), id).toBe(true);
  }
  for (const path of paths) {
    expect(new Set(path.ids).size).toBe(path.ids.length);
    for (const id of path.ids) expect(ids.has(id), id).toBe(true);
  }
});

it.each([
  ['How can I mark a tutorial complete?', 'learn-help'],
  ['Find checklist serial text match', 'checklist-match'],
  ['Add component to its own work order', 'packet-components'],
  ['copies per packet', 'packet-print'],
  ['older suggestions inbox', 'suggestion-review'],
  ['copy assembly submit one ECN', 'copy-assembly'],
  ['keep blank lines in BOM comments', 'bom-comments'],
  ['check Inventory and resume a requested part', 'external-part'],
  ['material impact net shortage', 'material-impact'],
  ['compare Vault earlier version', 'vault-versions'],
  ['why check MRP Date Lock', 'delivery-risk'],
  ['split promises on two dates', 'split-promise'],
  ['clear order filters', 'order-filters'],
  ['quantity has too many decimal places', 'po-precision'],
  ['new release against a blanket', 'po-blanket'],
  ['link a no charge replacement delivery', 'replacements'],
  ['How do I change my pasword?', 'password'],
  ['why is my inventory offline', 'connection'],
  ['how do I check my version', 'updates'],
  ['switch back to the top menus', 'navigation'],
  ['search pages with Ctrl K', 'navigation'],
  ['get a new user a temporary password', 'invite'],
  ['create employee button disabled', 'invite'],
  ['search multiple terms', 'find-part'],
  ['classify several items at once', 'assign-type'],
  ['vendor prices', 'supplier-prices'],
  ['purchase history for this part', 'part-purchasing'],
  ['print a receiver', 'receiver-documents'],
  ['receiver Excel', 'receiver-documents'],
  ['make a book from sales orders', 'book-start'],
  ['missing checklist template', 'book-start'],
  ['force wo even if we have enough in stock', 'book-components'],
  ['my book print failed', 'book-print'],
  ['preview a production checklist by serial', 'book-print'],
  ['generate production report pdf', 'production-report'],
  ['manual work order quantity', 'work-order'],
  ['why is an assembly missing from work orders', 'work-order'],
  ['open shortage in MRP', 'route-shortage'],
  ['why is it asking me to make 39', 'net-demand'],
  ['why is pack size unknown', 'supplier-terms'],
  ['multiple RFQs for selected parts', 'multi-quote'],
  ['start a supplier quote', 'quote'],
  ['enter an entire vendor quote at once', 'whole-quote'],
  ['record several prices on one RFQ', 'whole-quote'],
  ['compare freight and pack prices', 'quote-cost'],
  ['why is the lowest total more expensive with shipping', 'quote-cost'],
  ['why is delivered total missing', 'quote-cost'],
  ['freight on a split PO', 'po-charges'],
  ['setup fee preventing submit', 'po-charges'],
  ['split an RFQ between vendors', 'quote-award'],
  ['create a draft PO', 'po-draft'],
  ['approve purchase order', 'po-approve'],
  ['why is issue to pc/MRP disabled', 'po-approve'],
  ['who can receive purchase orders', 'purchase-permissions'],
  ['set a maximum approval limit', 'purchase-permissions'],
  ['the order is above my limit', 'po-approve'],
  ['change a PO delivery date', 'po-change'],
  ['receive only part of an order', 'po-receive'],
  ['slip quantity disputed', 'po-receive'],
  ['inspection sample approved plan', 'po-inspect'],
  ['refer a blocked count', 'po-correct'],
  ['carrier pickup', 'po-return'],
  ['credit follow-up owner', 'supplier-credit'],
  ['split a shared delivery', 'supplier-credit'],
  ['check a box label', 'box-labels'],
  ['hold for inspection', 'po-inspect'],
  ['received ten rejected two', 'po-return'],
  ['I got 10 parts and 2 were bad', 'po-return'],
  ['We received all 10 but had to reject two of them. Are we still short?', 'po-return'],
  ['wrong count correct receiver', 'po-correct'],
  ['supplier credit expected', 'supplier-credit'],
  ['reorder returned parts', 'supplier-credit'],
  ['late purchase orders report', 'buyer-report'],
  ['how often are suppliers on time', 'supplier-delivery'],
  ['supplier delivery reliability', 'supplier-delivery'],
  ['label boxes for inspection', 'box-labels'],
  ['print receiving labels', 'box-labels'],
  ['did the PO go through', 'po-delivery'],
  ['duplicate a BOM on the parent line', 'inline-bom'],
  ['new assembly from a component line', 'inline-bom'],
  ['who else uses this assembly', 'where-used'],
  ['duplicate a bill of materials', 'duplicate-bom'],
  ['new parent part', 'new-bom'],
  ['Spanish decals for one serial number', 'copy-branch'],
  ['Spanish decals', 'duplicate-bom'],
  ['how much plate instead of flat stock', 'edit-bom'],
  ['submit a preliminary for review', 'review-bom'],
  ['approve an E.C.N.', 'approve-ecn'],
  ['find a drawing pdf', 'drawings'],
  ['how do I connect to Autodesk Vault', 'vault-files'],
  ['search for an Inventor file version', 'vault-files'],
  ['Vault is disconnected', 'vault-access'],
  ['unassigned component in a Vault BOM', 'vault-details'],
  ['create a component while editing a BOM line', 'inline-component'],
  ['export inventory to xlsx', 'export-excel'],
  ['spreadsheet of bom quantities', 'export-excel'],
])('takes a real question to the right instructions for %s', (query, expected) => {
  expect(findGuides(indexGuides(guides), query)[0]?.id).toBe(expected);
});
