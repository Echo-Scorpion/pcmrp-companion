import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { leanGuideHandler } from '../../../tests/e2e/leanGuideFixture';
import type { SopMyFeedbackItem } from '../generated/types.gen';
import { LeanCommands } from '../leanCommands';
import { draftKey, LeanDraftContext } from '../leanDrafts';
import type { LeanOwner } from '../leanClient';
import type { ApprovedSheet } from './service';
import { FeedbackForm } from './FeedbackOnly';
import { FeedbackRow } from './MyFeedback';
import { FeedbackSettings } from './FeedbackSettings';
import ProcedureUse from '../ProcedureUse';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
  supervise: false,
  procedures: true,
  purchasing: false,
};
const item: SopMyFeedbackItem = {
  procedure_id: 'INS-10',
  revision: '2',
  record_id: 'R21',
  title: 'Measure',
  station: 'Bay 4',
  step: 1,
  language: 'en',
  note: 'Label the edges.',
  job: null,
  recorded_at: '2026-12-24T11:22:33Z',
  resolution: null,
  resolved_at: null,
};
const current = leanGuideHandler()(
  '/lean/procedure',
  JSON.stringify({ procedure_id: 'INS-10', expected_context: context }),
).data as ApprovedSheet;

it('keeps the exact old sheet and history visible while new feedback is switched off', () => {
  const html = renderToStaticMarkup(
    createElement(FeedbackForm, {
      owner,
      detail: {
        ...current,
        selected: { ...current.selected, revision: '2' },
        feedback_enabled: false,
      },
      reload: vi.fn(),
    }),
  );
  expect(html).toContain('Feedback is off for this procedure');
  expect(html).toContain('Earlier sheet. Revision 3 is current.');
  expect(html).toContain('My feedback on this revision');
  expect(html).toContain('Refresh sheet');
  expect(html).not.toMatch(/<textarea|<form|Submit feedback/);
});

it('keeps the signed work controls without exposing settings, report form or a feedback code to a reader when off', () => {
  const render = (enabled: boolean) =>
    renderToStaticMarkup(
      createElement(ProcedureUse, {
        owner,
        detail: { ...current, feedback_enabled: enabled },
        language: 'en',
        link: {},
      }),
    );
  const off = render(false);
  expect(off).toContain('Feedback is off for this procedure');
  expect(off).toContain('My feedback on this revision');
  expect(off).toContain('Print preview');
  expect(off).not.toMatch(/Report a problem|Submit feedback|FEEDBACK\/INS-10/);
  expect(render(true)).toContain('Report a problem');
  expect(renderToStaticMarkup(createElement(FeedbackSettings, { owner, back: vi.fn() }))).toBe('');
});

it('shows just the sheet identity and feedback options, never the work controls or linked instructions', () => {
  const show = (revision: string) =>
    renderToStaticMarkup(
      createElement(FeedbackForm, {
        owner,
        detail: { ...current, selected: { ...current.selected, revision } },
        reload: vi.fn(),
      }),
    );
  const old = show('2');
  expect(old).toContain('Earlier sheet');
  expect(old).toContain('Revision 3 is current');
  expect(old).toContain('INS-10');
  expect(old).toContain('Revision 2');
  expect(old).toContain('Match the clip');
  expect(old).toContain('Measure the spacing');
  expect(old).toContain('Submit feedback');
  expect(old).not.toMatch(
    /Check the part number|Start timer|Record checks|Print preview|I read|Open linked|Morgan Park|S-1-5/,
  );
  expect(show('3')).not.toContain('Earlier sheet');
});

it('remounts a refreshed sheet with only that authorized revision’s comment and step', () => {
  const scope = 'signed desk';
  const note = 'Please show both edges of the clip.';
  const values = new Map<string, unknown>([
    [draftKey(scope, ['sop-feedback', 'INS-10', '2']), note],
    [draftKey(scope, ['sop-feedback-step', 'INS-10', '2']), 2],
  ]);
  function render(revision: string, visit = scope) {
    return renderToStaticMarkup(
      createElement(
        LeanDraftContext.Provider,
        { value: { scope: visit, values } },
        createElement(FeedbackForm, {
          owner,
          detail: {
            ...current,
            selected: { ...current.selected, revision },
            current: { ...current.current, revision: '4' },
          },
          reload: vi.fn(),
        }),
      ),
    );
  }
  const refreshed = render('2');
  expect(refreshed).toContain('Revision 4 is current.');
  expect(refreshed).toContain('>' + note + '</textarea>');
  expect(refreshed).toMatch(/<option value="2" selected="">Step 2/);
  const otherSheet = render('3');
  const otherVisit = render('2', 'another authorized desk');
  values.clear();
  for (const html of [otherSheet, otherVisit, render('2')]) {
    expect(html).not.toContain(note);
    expect(html).toMatch(/<option value="0" selected="">this procedure/);
  }
});

it('separates the original note and supervisor resolution without exposing identities', () => {
  const render = (row: SopMyFeedbackItem) =>
    renderToStaticMarkup(createElement(FeedbackRow, { item: row }));
  const pending = render(item);
  expect(pending).toContain('Awaiting review');
  expect(pending).toContain('Step 1');
  expect(pending).toContain('Label the edges.');
  expect(pending).not.toContain('Supervisor resolution');
  const answered = render({
    ...item,
    resolution: 'Updated the drawing.',
    resolved_at: '2026-12-25T11:00:00Z',
  });
  expect(answered).toContain('Supervisor resolution');
  expect(answered).toContain('Updated the drawing.');
  expect(answered).toContain('Label the edges.');
  expect(answered).not.toContain('Awaiting review');
  expect(answered).not.toContain('S-1-5');
});
