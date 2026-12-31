import { expect, it } from 'vitest';
import { draftFor, applyShared, draftProblem, publication } from './draft';

it('proposes editable numbers, labels and titles without guessing a source version', () => {
  expect(draftFor('SOP-0042_Rev-B - Inspect the clip.pdf')).toMatchObject({
    code: 'SOP-0042',
    label: 'B',
    title: 'Inspect the clip',
    kind: 'sop',
    sourceVersion: '',
    reference: '',
    reason: '',
  });
  expect(draftFor('DW-26-A.pdf')).toMatchObject({ code: 'DW-26', label: 'A', kind: 'drawing' });
  expect(draftFor('CHK-003 - Guard check - rev 02.jpg')).toMatchObject({
    code: 'CHK-003',
    title: 'Guard check',
    label: '02',
    kind: 'checklist',
  });
  expect(draftFor('SOP-010.pdf').code).toBe('SOP-010');
  expect(draftFor('SOP-010 - Review guard clearance.pdf')).toMatchObject({
    code: 'SOP-010',
    label: 'A',
    title: 'Review guard clearance',
  });
  expect(draftFor('DW-22 RevC - Reverse fixture.jpg')).toMatchObject({
    code: 'DW-22',
    label: 'C',
    title: 'Reverse fixture',
  });
  expect(draftFor('Lift inspection.png')).toMatchObject({ code: '', title: 'Lift inspection' });
  expect(draftFor('DW-' + '1'.repeat(45) + '.jpg').code).toBe('');
});

it('applies only supplied shared fields and requires the exact version when the source changes', () => {
  const original = {
    ...draftFor('DW-12 Rev A.pdf'),
    source: 'Vault' as const,
    reference: 'ITEM-1',
    sourceVersion: '04',
    folder: 'Engineering',
    scope: { part: '002' },
  };
  const draft = applyShared(original, {
    source: 'SharePoint',
    folder: '',
    tags: 'Left, Right',
    reason: 'Use the wider bracket.',
  });
  expect(draft).toMatchObject({
    code: 'DW-12',
    scope: { part: '002' },
    folder: 'Engineering',
    reference: '',
    sourceVersion: '',
  });
  expect(draftProblem(draft, false)).toMatch(/SharePoint/);
  const ready = { ...draft, reference: '00025', sourceVersion: '008' };
  expect(draftProblem(ready, false)).toBeUndefined();
  expect(publication(ready)).toMatchObject({
    reference: '00025',
    source_version: '008',
    organization: { tags: ['Left', 'Right'] },
  });
  expect(draftProblem({ ...ready, reason: '   ' }, false)).toBeUndefined();
  expect(draftProblem({ ...ready, reason: '...' }, false)).toMatch(/reason/i);
  expect(draftProblem({ ...ready, label: 'A?' }, false)).toMatch(/label/i);
  expect(draftProblem({ ...ready, title: 'C:\\private\\copy' }, false)).toMatch(/path/i);
  expect(draftProblem({ ...ready, tags: 'Left, left' }, false)).toMatch(/tag/i);
  const scope = { part: '002', operation: 'Weld', occurrence: 'ROOT/12', bom_revision: 'A' };
  expect(draftProblem({ ...ready, scope }, false)).toMatch(/permission/);
  expect(draftProblem({ ...ready, scope }, true)).toBeUndefined();
});

it('keeps the selected document type and clears a custom type when a built-in type is applied', () => {
  const type = { id: 'document-type', name: 'Part prints', kind: 'drawing' as const };
  const local = applyShared(draftFor('DW-26-A.pdf'), { kind: type.kind, documentType: type });
  expect(publication(local).organization?.document_type).toEqual(type);
  expect(publication(applyShared(local, { tags: 'Laser' })).organization?.document_type).toEqual(
    type,
  );
  expect(
    publication(applyShared(local, { kind: 'sop' })).organization?.document_type,
  ).toBeUndefined();
});
