import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { uiText } from './interfaceLanguage';
import { expect, it } from 'vitest';
import type { ProcedureContent, ProcedureResponse, ProcedureSummary } from './generated/types.gen';
import {
  answerResult,
  checkContent,
  contentIssue,
  displayedProcedure,
  moveStep,
  newProcedure,
  operationFields,
  parseStation,
  revisionChanges,
  validOperationLink,
  verifyInstruction,
} from './procedureWork';
import { ProcedureSheet } from './ProcedureSheet';
import ProcedureUse from './ProcedureUse';
import { LeanCommands } from './leanCommands';
import { LeanDraftContext, draftKey, instructionScope } from './leanDrafts';
import { changeRun, operationHeld, receiveRun, startRun } from './procedureRun';

const content: ProcedureContent = {
  procedure_id: 'INS-10',
  title: 'Gauge inspection',
  station: 'Bay 4',
  part_number: 'CLIP',
  language: 'en',
  revision_note: 'Read the left edge.',
  requires_reverification: true,
  signoffs: 1,
  steps: [
    {
      title: 'Identify',
      instruction: 'Face the label.',
      warning: 'Check the fixture',
      expected: 'Arrow visible',
      check: { kind: 'pass' },
    },
    {
      title: 'Measure',
      instruction: 'Read the gauge.',
      expected: '12 to 14 mm',
      check: { kind: 'measure', unit: 'mm', minimum: '12', maximum: '14' },
    },
  ],
  translations: [
    {
      language: 'es',
      title: 'Inspección',
      steps: [
        {
          title: 'Identificar',
          instruction: 'Mire la etiqueta.',
          warning: 'Revise el soporte',
          expected: 'Flecha visible',
        },
        { title: 'Medir', instruction: 'Lea el medidor.', expected: '12 a 14 mm' },
      ],
    },
  ],
};
it('keeps source and translation repair targets independent of the displayed validation text', () => {
  const t = uiText('es');
  const draft = structuredClone(content);
  draft.steps[1].check!.minimum = '25';
  expect(contentIssue(draft, t)).toEqual({
    step: 1,
    translation: -1,
    message: 'Paso 2 · El mínimo supera el máximo. Revise ambos límites.',
  });
  expect(checkContent(draft)).toBe('Step 2 · The minimum exceeds the maximum. Check both limits.');
  draft.steps[1].check!.minimum = '12';
  draft.translations![0].steps[0].warning = '';
  expect(contentIssue(draft, t)).toEqual({
    step: 0,
    translation: 0,
    message: 'es · Paso 1 · Traduzca la advertencia.',
  });
  draft.paper = {
    cover: true,
    cover_notes: {
      language: 'en',
      sections: [{ position: 1, heading: 'Step 2 · Save', text: '' }],
    },
  };
  const cover = contentIssue(draft, t);
  expect(cover?.message).toContain('Step 2 · Save');
  expect(cover?.step).toBeUndefined();
  expect(cover?.translation).toBeUndefined();
});

const selected: ProcedureSummary = {
  procedure_id: 'INS-10',
  revision: '3',
  title: 'Gauge inspection',
  station: 'Bay 4',
  part_number: 'CLIP',
  operation: null,
  status: 'approved',
  revision_note: 'Read the left edge.',
  languages: ['en', 'es'],
  requires_reverification: true,
  approvals: 1,
  signoffs: 1,
  changed_at: '2026-12-24',
};
const current = { ...selected, revision: '4' };
it('blocks saving a copied cover excerpt that has lost its step', () => {
  expect(
    checkContent({
      ...content,
      paper: {
        cover: true,
        cover_notes: {
          language: content.language,
          sections: [
            {
              position: 1,
              heading: 'Purpose',
              text: 'Match the blue alignment mark.',
              quote: { step: 40, field: 'expected' },
            },
          ],
        },
      },
    }),
  ).toContain('Purpose');
});

const detail: ProcedureResponse = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  contract: 'companion-v1',
  author: null,
  selected,
  current,
  latest: current,
  content,
  grid: ['111', '101', '111'],
  reviews: [],
  history: [selected, current],
  held: false,
  next_offset: null,
};

it('keeps warnings, checks and translated steps together through revisions and print', () => {
  expect(checkContent(content)).toBeNull();
  const moved = moveStep(content, 1, 0);
  expect(displayedProcedure(moved, 'es').steps[0]).toMatchObject({
    title: 'Medir',
    check: { unit: 'mm' },
  });
  expect(moved.translations?.[0].steps[1].warning).toBe('Revise el soporte');
  expect(content.steps[0].title).toBe('Identify');
  const bad = structuredClone(content);
  bad.translations![0].steps[0].warning = null;
  expect(checkContent(bad)).toMatch(/warning/);
  expect(() => displayedProcedure(content, 'fr')).toThrow(/translation/);
  const html = renderToStaticMarkup(
    createElement(ProcedureSheet, { detail, language: 'es', job: 'J55', operation: 'Inspect' }),
  );
  for (const label of [
    'INS-10',
    'Revise el soporte',
    'Inspección',
    'Medir',
    '14',
    'mm',
    'J55',
    'Inspect',
    'SOP/INS-10',
    'Revisión 3',
    'Revisión 4',
    'Advertencia',
    'Resultado esperado',
    'Verificación obligatoria',
    'Cumple / No cumple',
    '12 a 14 mm',
    'Realizado por',
    'Excepciones',
    'Nota original (inglés)',
    'lang="en"',
    'Read the left edge.',
  ])
    expect(html).toContain(label);
  expect(html).not.toContain('Face the label.');
  expect(html).not.toMatch(/Expected result|12 to 14|Required check|Warning/);
});

it('localizes a hold and keeps the original limits, revision note and work references intact', () => {
  const regional = structuredClone(detail);
  regional.content.translations![0].language = 'es-MX';
  regional.held = true;
  regional.current = selected;
  const print = (language: string) =>
    renderToStaticMarkup(
      createElement(ProcedureSheet, {
        detail: regional,
        language,
        job: 'WO-1',
        operation: 'Inspect',
        operationId: 2,
        serial: 'S90',
      }),
    );
  const es = print('es-MX');
  for (const label of [
    'En espera',
    'supervisor',
    'Operación 2 · Inspect',
    'Trabajo WO-1',
    'Serie S90',
    '12 a 14 mm',
    'Read the left edge.',
    'SOP/INS-10',
  ])
    expect(es).toContain(label);
  expect(es).not.toMatch(/Revisión 4|Earlier approved/);
  const en = print('en');
  for (const label of [
    'Hold · Contact',
    'Operation 2 · Inspect',
    'Job WO-1',
    'Serial S90',
    '12 to 14 mm',
    'Expected result',
    'Approved · Read the left edge.',
    'SOP/INS-10',
  ])
    expect(en).toContain(label);
  expect(en).not.toContain('Nota original');
});

it('detects revised limits, stale print previews and incomplete or out-of-range checks', () => {
  const step = content.steps[1];
  expect(answerResult(step.check, '14')).toBe('pass');
  expect(answerResult(step.check, '14.01')).toBe('fail');
  expect(answerResult(step.check, 'NaN')).toBe('missing');
  expect(answerResult(content.steps[0].check, 'fail')).toBe('fail');
  const newer = structuredClone(content);
  newer.steps[1].check!.maximum = '15';
  expect(revisionChanges(content, newer)).toContain('Step 2 · Check');
  expect(() => verifyInstruction(detail, detail)).not.toThrow();
  expect(() =>
    verifyInstruction(detail, { ...detail, current: { ...current, revision: '5' } }),
  ).toThrow(/changed/);
  expect(() =>
    verifyInstruction(detail, { ...detail, selected: { ...selected, status: 'draft' } }),
  ).toThrow(/changed/);
  expect(parseStation('SOP/INS-10')).toEqual({ procedureId: 'INS-10' });
  expect(parseStation('KB/INS-10/3')).toBeNull();
});

it('identifies the work before accepting measurements and disables new observations while held', () => {
  function view(job: string, held = false, language = 'en') {
    return renderToStaticMarkup(
      createElement(ProcedureUse, {
        owner: {
          commands: new LeanCommands(),
          context: detail.context,
          supervise: false,
          purchasing: false,
          procedures: true,
          valid: () => true,
          lost: () => {},
        },
        detail: { ...detail, held },
        language,
        link: { job, operation: 'Inspect' },
      }),
    );
  }
  const translated = view('J55', true, 'es');
  for (const label of [
    'Advertencia',
    'Revise el soporte',
    'Flecha visible',
    'Verificación obligatoria',
    'Resultado del paso 1',
    'No cumple',
    'En espera',
  ])
    expect(translated).toContain(label);
  expect(translated).toMatch(/Resultado del paso 1<select[^>]*disabled/);
  const before = view('');
  expect(before.indexOf('Job')).toBeLessThan(before.indexOf('Step 1 result'));
  expect(before).toMatch(/Step 1 result<select[^>]*disabled/);
  expect(view('J55')).not.toMatch(/Step 1 result<select[^>]*disabled/);
  const held = view('J55', true);
  expect(held).toContain('Hold on this operation');
  expect(held).toMatch(/Step 1 result<select[^>]*disabled/);
  expect(held).toMatch(/type="checkbox"[^>]*disabled/);
});

const assignment = {
  procedureId: 'INS-10',
  revision: '3',
  job: 'J55',
  operation: 'Inspect',
  serial: 'S1',
};
const measured = {
  ...startRun(assignment),
  answers: { 0: 'pass', 1: '14.2' },
  note: 'Out of range',
  notes: { 0: 'General feedback', 2: 'Check the illustration' },
  confirmed: true,
  notice: 'Earlier message',
};

it('discards observations, notes and confirmation whenever the assignment changes', () => {
  for (const update of [
    { job: 'J56' },
    { operation: 'Final' },
    { operationId: 2 },
    { serial: 'S2' },
    { revision: '4' },
    { procedureId: 'INS-11' },
  ]) {
    expect(changeRun(measured, update)).toEqual(startRun({ ...assignment, ...update }));
  }
  expect(measured.answers[1]).toBe('14.2');
  expect(measured.confirmed).toBe(true);
});

it('keeps two released operations named Finish separate in observations, holds and printing', () => {
  const first = { ...assignment, operation: 'Finish', operationId: 1 };
  const second = { ...first, operationId: 2 };
  expect(instructionScope({ ...first, operation: ' Finish ' })).toBe(instructionScope(first));
  expect(instructionScope(second)).not.toBe(instructionScope(first));
  const held = startRun(first, true);
  expect(operationHeld(changeRun(held, { operationId: 2 }))).toBe(false);
  expect(operationHeld(changeRun(held, { operation: 'Renamed' }))).toBe(true);
  expect(operationHeld(changeRun(held, { serial: 'S2' }))).toBe(true);
  expect(operationFields(second)).toEqual({ job: 'J55', operation: 'Finish', operation_id: 2 });
  const label = 'Finish ' + 'x'.repeat(249);
  const source = { ...second, operation: label };
  expect(validOperationLink(source)).toBe(true);
  expect(operationFields(source).operation).toBe(label);
  expect(newProcedure(source).operation).toBe(label);
  expect(checkContent({ ...content, operation: label })).toBeNull();
  expect(checkContent({ ...content, operation: label + 'x' })).toMatch(/256/);
  expect(validOperationLink({ ...source, operation: undefined })).toBe(false);
  expect(validOperationLink({ ...source, job: undefined })).toBe(false);
  for (const operationId of [0, 1.2, 41, NaN])
    expect(validOperationLink({ ...source, operationId })).toBe(false);
  const sheet = renderToStaticMarkup(
    createElement(ProcedureSheet, {
      detail,
      language: 'en',
      job: source.job,
      operation: label,
      operationId: source.operationId,
    }),
  );
  expect(sheet).toContain('Job J55 · Operation 2 · ' + label);
});

it('resumes only the original job, instruction and operation with fresh holds and confirmation', () => {
  const link = { ...assignment, operationId: 1, occurrence: 'Assembly A · line 4' };
  const scope = instructionScope(link);
  const values = new Map<string, unknown>([
    [draftKey(scope, ['run', 'INS-10', '3', 'en']), { ...measured, scope: link }],
    [draftKey(scope, ['step', 'INS-10', '3', 'en']), 1],
  ]);
  function open(change: Partial<typeof link>, held = false) {
    const visit = { ...link, ...change };
    return renderToStaticMarkup(
      createElement(
        LeanDraftContext.Provider,
        { value: { scope: instructionScope(visit), values } },
        createElement(ProcedureUse, {
          owner: {
            commands: new LeanCommands(),
            context: detail.context,
            supervise: false,
            purchasing: false,
            procedures: true,
            valid: () => true,
            lost: () => {},
          },
          detail: { ...detail, held },
          language: 'en',
          link: visit,
        }),
      ),
    );
  }
  const resumed = open({});
  expect(resumed).toContain('14.2');
  expect(resumed).toContain('Out of range');
  expect(resumed).toContain('Check the illustration');
  expect(resumed).not.toContain('Earlier message');
  expect(resumed).not.toMatch(/type="checkbox"[^>]*checked/);
  expect(open({}, true)).toContain('Hold on this operation');
  for (const change of [
    { operationId: 2 },
    { job: 'J56' },
    { serial: 'S2' },
    { occurrence: 'Other' },
    { revision: '4' },
  ])
    expect(open(change)).not.toContain('Out of range');
});

it('leaves a failed reading with its original job and keeps the operation held across serial changes', () => {
  const held = receiveRun(
    measured,
    measured.scope,
    'run',
    { outcome: 'held', reference: 'R55' },
    2,
  );
  expect(held.notice).toContain('R55');
  expect(held.answers).toEqual({});
  expect(held.notes).toEqual({});
  expect(held).toMatchObject({ note: '', confirmed: false });
  expect(operationHeld(changeRun(held, { serial: 'S2' }))).toBe(true);
  expect(operationHeld(changeRun(held, { revision: '4' }))).toBe(true);
  const next = changeRun(held, { job: 'J56' });
  expect(operationHeld(next)).toBe(false);
  expect(next.answers).toEqual({});
  expect(next.notes).toEqual({});
  expect(next.notice).toBe('');
  expect(operationHeld(changeRun(next, { job: ' j55 ' }))).toBe(true);
  const active = { ...next, answers: { 1: '12.5' }, note: 'New observation' };
  const late = receiveRun(active, measured.scope, 'run', { outcome: 'held', reference: 'R55' }, 2);
  expect(late.answers).toEqual(active.answers);
  expect(late.note).toBe(active.note);
  expect(late.notice).toBe('');
  expect(operationHeld(late)).toBe(false);
});
