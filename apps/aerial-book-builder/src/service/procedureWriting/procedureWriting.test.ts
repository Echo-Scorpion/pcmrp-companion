import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { newProcedure } from '../procedureWork';
import { ProcedureWriting } from './index';
import { WritingDialog } from './WritingDialog';

it('opens from a non-submitting button without exposing draft contents or requesting access', () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Protected synthetic note';
  const html = renderToStaticMarkup(
    createElement(ProcedureWriting, {
      draft,
      active: 0,
      apply: () => {
        throw Error('Unexpected application');
      },
    }),
  );
  expect(html).toContain('Writing assistant');
  expect(html).toContain('type="button"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).not.toContain('Protected synthetic note');
  expect(html).not.toContain('<dialog');
});

it('collects plain notes locally, explains optional fields and gives authors a review step', () => {
  const html = renderToStaticMarkup(
    createElement(WritingDialog, {
      draft: newProcedure({}),
      active: 0,
      apply: () => {},
      close: () => {},
    }),
  );
  expect(html).toContain('aria-labelledby');
  expect(html).toContain('Rough notes');
  expect(html).toContain('Review steps');
  expect(html).toContain('Warning:');
  expect(html).toContain('Expected:');
  expect(html).toContain('Why:');
  expect(html).toContain('offline');
  expect(html).toContain('spellCheck="false"');
  expect(html).not.toContain('type="submit"');
  expect(html).not.toContain('to draft');
});

it('compares alternatives beside the original with no edit selected and the warning visible', () => {
  const draft = newProcedure({});
  draft.steps[0] = {
    title: 'Measure the part',
    instruction: 'Please utilize gauge B-12 and then record the reading.',
    expected: 'Mark is visible.',
    warning: 'DO NOT remove <cap>.',
    check: { kind: 'measure', minimum: '0.02', maximum: '0.04', unit: 'mm' },
  };
  const html = renderToStaticMarkup(
    createElement(WritingDialog, {
      draft,
      active: 0,
      apply: () => {
        throw Error('Unexpected application');
      },
      close: () => {},
    }),
  );
  expect(html).toContain('Please utilize gauge B-12 and then record the reading.');
  expect(html).toContain('DO NOT remove &lt;cap&gt;.');
  expect(html).toContain('0.02 to 0.04 mm');
  expect(html).toContain('Plain wording');
  expect(html).toContain('Direct wording');
  expect(html).toContain('Separate actions');
  expect(html).toMatch(/type="radio"[^>]*checked=""/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply to step 1/);
  expect(html).toContain('Start from notes');
});

it('shows a copied reason as an optional edit and never preselects it', () => {
  const draft = newProcedure({});
  draft.steps[0].title = 'Inspect B';
  draft.steps[0].instruction = 'Mark pin B so that the inspector can locate pin B.';
  const html = renderToStaticMarkup(
    createElement(WritingDialog, {
      draft,
      active: 0,
      apply: () => {},
      close: () => {},
    }),
  );
  expect(html).toContain('Copy to Reasons why');
  expect(html).toContain('the inspector can locate pin B.');
  expect(html).not.toContain('checked=""');
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply to step 1/);
});

it('is explicit when a source language has no wording or clarity rules', () => {
  const draft = newProcedure({});
  draft.language = 'es';
  draft.steps[0].instruction = 'Marcar B.';
  const html = renderToStaticMarkup(
    createElement(WritingDialog, {
      draft,
      active: 0,
      apply: () => {},
      close: () => {},
    }),
  );
  expect(html).toContain('English');
  expect(html).toContain('Marcar B.');
  expect(html).not.toContain('No wording change suggested');
});

it('flags incomplete measurements without presenting them as accepted limits', () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Measure the gap.';
  draft.steps[0].check = { kind: 'measure' };
  const html = renderToStaticMarkup(
    createElement(WritingDialog, {
      draft,
      active: 0,
      apply: () => {},
      close: () => {},
    }),
  );
  expect(html).not.toContain('undefined');
  expect(html).toContain('Complete the measurement');
});
