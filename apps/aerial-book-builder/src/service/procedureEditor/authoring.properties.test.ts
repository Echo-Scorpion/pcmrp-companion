import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { uiText, UiLanguageContext } from '../interfaceLanguage';
import { StepDetails, StepOutline } from '../SopAuthorTools';
import { ProcedureSheet } from '../ProcedureSheet';
import { operationFields, validOperationLink } from '../procedureWork';
import type { ProcedureResponse, ProcedureSummary } from '../generated/types.gen';
import { exampleDraft } from './examples';

const noop = () => {};

it('renders one current keyboard stop and identifies missing source fields in the selected interface language', () => {
  for (const language of ['en', 'es'] as const)
    for (const count of [1, 2, 39, 40]) {
      const t = uiText(language);
      const draft = exampleDraft(count);
      draft.steps[0].instruction = '';
      if (count > 1) draft.steps[count - 1].expected = '';
      for (const active of new Set([0, Math.floor(count / 2), count - 1])) {
        const html = renderToStaticMarkup(
          createElement(
            UiLanguageContext.Provider,
            { value: language },
            createElement(StepOutline, {
              draft,
              active,
              choose: noop,
              move: noop,
              copy: noop,
              insert: noop,
            }),
          ),
        );
        expect(html).toContain(t('each extra'));
        expect(html).toContain(t('Complete before saving') + ' · ' + t('Instruction'));
        if (count > 1)
          expect(html).toContain(t('Complete before saving') + ' · ' + t('Expected result'));
        if (language === 'es') expect(html).not.toMatch(/each extra|Complete before saving/);
        const controls = Array.from(
          html.matchAll(/<button[^>]*draggable="true"[^>]*>.*?<\/button>/gs),
          (match) => match[0],
        );
        expect(controls).toHaveLength(count);
        expect(controls.filter((row) => row.includes('aria-current="step"'))).toEqual([
          controls[active],
        ]);
        expect(controls.filter((row) => /tabindex="0"/i.test(row))).toEqual([controls[active]]);
        expect(controls[active]).toContain('en action ' + active);
        expect(controls[active]).toContain('Alt+ArrowUp Alt+ArrowDown');
        expect(html.match(/disabled=""/g) ?? []).toHaveLength(count === 40 ? 2 : 0);
      }
    }
});

it('localizes every detail action and blank heading without offering duplicate quick headings', () => {
  const step = exampleDraft(1).steps[0];
  for (const language of ['en', 'es'] as const)
    for (let count = 0; count <= 4; count++) {
      const t = uiText(language);
      const fields = Array.from({ length: count }, (_, n) => ({ label: '', text: 'Work ' + n }));
      const view = () =>
        renderToStaticMarkup(
          createElement(
            UiLanguageContext.Provider,
            { value: language },
            createElement(StepDetails, { step: { ...step, fields }, change: noop }),
          ),
        );
      const html = view();
      for (let n = 0; n < count; n++) {
        expect(html).toContain('aria-label="' + t('Remove detail') + ' ' + (n + 1) + '"');
        expect(html).toContain(t('Detail') + ' ' + (n + 1));
        expect(html).toContain('Work ' + n);
      }
      if (language === 'es')
        expect(html).not.toMatch(/Remove detail|Key points|Reasons why|Detail [1-4]/);
      for (const label of ['Key points', 'Reasons why'] as const) {
        expect(html.includes(t(label))).toBe(count < 4);
        if (count && count < 4) {
          fields[0].label = ' ' + label.toUpperCase() + ' ';
          expect(view()).not.toContain('>' + t(label) + '</button>');
          fields[0].label = '';
        }
      }
    }
});

it('keeps a numbered operation distinct for every valid slot through the full label boundary', () => {
  const job = 'WO-QA';
  for (const length of [1, 95, 96, 97, 255, 256]) {
    const operation = 'A'.repeat(length - 1) + '🔧';
    const numbered = [];
    for (let operationId = 1; operationId <= 40; operationId++) {
      const link = { job, operation, operationId };
      expect(validOperationLink(link)).toBe(true);
      const saved = operationFields(link);
      expect(saved).toEqual({ job, operation, operation_id: operationId });
      numbered.push(JSON.stringify(saved));
      expect(validOperationLink({ ...link, job: ' ' })).toBe(false);
      expect(validOperationLink({ ...link, operation: ' ' })).toBe(false);
    }
    expect(new Set(numbered).size).toBe(40);
    for (const operationId of [-1, 0, 1.5, 40.1, 41, NaN, Infinity])
      expect(validOperationLink({ job, operation, operationId })).toBe(false);
  }
  expect(validOperationLink({ job, operation: 'A'.repeat(257), operationId: 1 })).toBe(false);
});

it('retains pinned revision language, held state, limits and operation identity for English and regional Spanish', () => {
  const content = exampleDraft(2, 4);
  const selected: ProcedureSummary = {
    procedure_id: content.procedure_id,
    revision: '7',
    title: content.title,
    station: content.station,
    part_number: null,
    operation: null,
    status: 'approved',
    revision_note: content.revision_note,
    languages: ['en', 'es', 'fr-CA', 'pt', 'es-MX'],
    requires_reverification: true,
    approvals: 1,
    signoffs: 1,
    changed_at: '2026-12-24',
  };
  const current = { ...selected, revision: '8' };
  const operation = 'Finish ' + 'x'.repeat(249);
  for (const language of ['en', 'es', 'es-MX'])
    for (const held of [false, true])
      for (const operationId of [1, 2, 40]) {
        const detail: ProcedureResponse = {
          contract: 'companion-v1',
          context: {
            instance_id: '11111111-1111-4111-8111-111111111111',
            actor_sid: 'S-1-5-21-1-2-3-1001',
          },
          selected,
          current,
          latest: current,
          author: null,
          content,
          reviews: [],
          history: [selected, current],
          grid: ['111', '101', '111'],
          held,
          next_offset: null,
        };
        const html = renderToStaticMarkup(
          createElement(ProcedureSheet, {
            detail,
            language,
            job: 'JOB-PRACTICE',
            operation,
            operationId,
            serial: 'SN-A',
          }),
        );
        const spanish = language !== 'en';
        expect(html).toContain(
          (spanish ? 'Operación ' : 'Operation ') + operationId + ' · ' + operation,
        );
        expect(html.includes(spanish ? 'En espera' : 'Hold · Contact')).toBe(held);
        for (const n of [0, 1]) {
          expect(html).toContain(language + ' align ' + n);
          expect(html).toContain(language + ' stop ' + n);
          expect(html).toContain(n + (spanish ? ' a ' : ' to ') + (n + 1) + ' mm');
        }
        for (const n of [7, 8]) expect(html).toContain((spanish ? 'Revisión ' : 'Revision ') + n);
        for (const label of ['JOB-PRACTICE', 'SN-A', content.revision_note])
          expect(html).toContain(label);
        if (spanish) expect(html).not.toContain('en align');
      }
});
