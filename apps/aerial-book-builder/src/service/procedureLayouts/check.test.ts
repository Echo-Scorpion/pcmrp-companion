import { uiText } from '../interfaceLanguage';
import { expect, it } from 'vitest';
import { checkContent, newProcedure } from '../procedureWork';
import type { ProcedureContent } from '../generated/types.gen';
import { checkDraft } from './check';

function fixture(): ProcedureContent {
  return {
    ...newProcedure({}),
    title: 'Fixture check',
    procedure_id: 'INS-2',
    station: 'Bench',
    revision_note: 'Initial setup',
    steps: [
      { title: 'Setup', instruction: 'Position the fixture.', expected: 'The fixture sits flat.' },
      {
        title: 'Inspection',
        instruction: 'Measure the gap.',
        expected: 'The gap is 3 mm.',
        critical: true,
        check: { kind: 'measure', minimum: '2.9', maximum: '3.1', unit: '' },
      },
    ],
  };
}

it('translates findings independently of editable headings and repair targets', () => {
  const draft = fixture();
  draft.steps[0].fields = [{ label: 'Save', text: '' }];
  const es = checkDraft(draft, undefined, uiText('es'));
  const en = checkDraft(draft);
  expect(es.map((row) => row.target)).toEqual(en.map((row) => row.target));
  expect(es[0].location).toBe('Paso 1 · Setup');
  expect(es[0].message).toBe('Complete “Save” o quite este detalle.');
  expect(es[1].message).toContain('unidad de medida');
});

it('points to missing or reversed limits and keeps a safety reminder separate from save rules', () => {
  const draft = fixture();
  const check = draft.steps[1].check!;
  expect(checkDraft(draft)).toMatchObject([
    {
      kind: 'complete',
      target: { step: 1, field: 'unit' },
      message: expect.stringMatching(/unit/i),
    },
    {
      kind: 'review',
      target: { step: 1, field: 'warning' },
      message: expect.stringMatching(/critical.*warning/i),
    },
  ]);
  check.unit = 'mm';
  check.minimum = '4';
  expect(checkDraft(draft)[0].message).toMatch(/minimum.*maximum/i);
  expect(checkContent(draft)).toMatch(/minimum/);
  check.minimum = '2.9';
  expect(checkContent(draft)).toBeNull();
  expect(checkDraft(draft)).toHaveLength(1);
  draft.steps[1].warning = 'Stop when the fixture shifts.';
  expect(checkDraft(draft)).toEqual([]);
});

it('identifies empty work, custom prompts and revision fields without writing answers', () => {
  const draft = newProcedure({});
  draft.steps[0].title = 'Setup';
  draft.steps[0].fields = [{ label: 'Gauge', text: '' }];
  const before = structuredClone(draft);
  const findings = checkDraft(draft);
  expect(findings.map((f) => f.target.field)).toEqual([
    'id',
    'title',
    'station',
    'instruction',
    'expected',
    'detail-0',
    'note',
  ]);
  expect(findings.find((f) => f.target.field === 'detail-0')?.message).toMatch(/Gauge/);
  expect(draft).toEqual(before);
  draft.steps[0].fields![0].text = 'G-1';
  expect(checkDraft(draft).some((f) => f.message.includes('Gauge'))).toBe(false);
});

it('routes missing warnings and changed wording to the exact field in the matching language', () => {
  const original = fixture();
  original.steps[1].check!.unit = 'mm';
  original.steps[1].warning = 'Stay clear of the stop.';
  original.translations = [
    {
      language: 'es',
      title: 'Comprobación',
      steps: [
        { title: 'Inicio', instruction: 'Coloque la pieza.', expected: 'La pieza queda plana.' },
        {
          title: 'Inspección',
          instruction: 'Mida la separación.',
          expected: 'La separación es de 3 mm.',
          warning: 'Manténgase alejado del tope.',
        },
      ],
    },
  ];
  const draft = structuredClone(original);
  draft.translations![0].steps[1].warning = null;
  draft.steps[0].instruction = 'Position both fixtures.';
  draft.steps[1].expected = 'The gap is 4 mm.';
  const issues = checkDraft(draft, { content: original });
  expect(issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'complete',
        location: expect.stringMatching(/Spanish.*Step 2/),
        message: expect.stringMatching(/warning/i),
        target: { language: 0, field: 'translation-6' },
      }),
      expect.objectContaining({
        kind: 'review',
        location: expect.stringMatching(/Spanish.*Step 1/),
        message: expect.stringMatching(/source changed/i),
        target: { language: 0, field: 'translation-3' },
      }),
      expect.objectContaining({
        kind: 'review',
        message: expect.stringMatching(/numbers or units/i),
        target: { language: 0, field: 'translation-8' },
      }),
    ]),
  );
  expect(checkDraft(original, { content: original })).toEqual([]);
});

it('follows outdated links through a move, leaves replacements alone and keeps private details out', () => {
  const original = fixture();
  original.steps[1].check!.unit = 'mm';
  original.steps[1].warning = 'Stop if the fixture moves.';
  original.steps[0].link = { procedure_id: 'HELP', revision: '1' };
  original.steps[0].document_source = {
    code: 'DW-SEC',
    revision: '5',
    page: 2,
    detail: 'Sensitive',
    sha256: 'a'.repeat(64),
  };
  const previous = {
    content: original,
    links_changed: [{ procedure_id: 'HELP', revision: '2' }],
    source_status: [{ step: 1, state: 'withdrawn' as const, current_revision: null }],
  };
  const draft = structuredClone(original);
  draft.steps.reverse();
  const issues = checkDraft(draft, previous);
  expect(issues.map((row) => row.target)).toEqual([
    { step: 1, field: 'link' },
    { step: 1, field: 'document' },
  ]);
  expect(JSON.stringify(issues)).not.toMatch(/DW-SEC|Sensitive/);
  draft.steps[1].link!.revision = '2';
  draft.steps[1].document_source!.revision = '6';
  expect(checkDraft(draft, previous)).toEqual([]);
  expect(
    checkDraft(original, { ...previous, links_changed: [], source_review_required: true }),
  ).toEqual([]);
});

it('flags a lost warning for review and distinguishes invalid checks from optional safety advice', () => {
  const prior = fixture();
  prior.steps[0].warning = 'Check the clamp before use.';
  prior.steps[1].warning = 'Stop if the fixture shifts.';
  prior.steps[1].check!.unit = 'mm';
  const draft = structuredClone(prior);
  draft.steps[0].warning = null;
  draft.steps[0].check = { kind: 'choice', options: ['OK', 'ok'] };
  draft.steps[1].check = null;
  const items = checkDraft(draft, { content: prior });
  expect(items).toMatchObject([
    { kind: 'complete', target: { step: 0, field: 'choices' } },
    {
      kind: 'review',
      target: { step: 0, field: 'warning' },
      message: expect.stringMatching(/removed/i),
    },
    { kind: 'complete', target: { step: 1, field: 'check' } },
  ]);
  draft.steps[0].warning = '   ';
  expect(checkDraft(draft, { content: prior })[1]).toMatchObject({
    kind: 'complete',
    target: { step: 0, field: 'warning' },
  });
});
