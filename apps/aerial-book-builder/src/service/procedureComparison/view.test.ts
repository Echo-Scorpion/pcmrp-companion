import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ProcedureResponse, ProcedureStep } from '../generated/types.gen';
import { UiLanguageContext } from '../interfaceLanguage';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { ProcedureHistory, ReviewDraft } from '../ProcedureReview';
import { ComparisonView } from './ComparisonView';
import { comparisonAvailable } from './available';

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
  supervise: true,
  procedures: true,
  purchasing: false,
};
const start = { title: 'At the bench', instruction: 'Square the first clip', expected: 'Aligned' };
const step: ProcedureStep = {
  title: 'Measure',
  instruction: 'Read the spacing',
  expected: 'In range',
  check: { kind: 'measure', minimum: '12', maximum: '14', unit: 'mm' },
};

function detail(revision: string, steps: ProcedureStep[]): ProcedureResponse {
  const description = {
    procedure_id: 'INS-10',
    title: 'Spacing',
    station: 'Bay 4',
    part_number: null,
    operation: null,
    revision_note: 'Check the limit',
    requires_reverification: true,
  };
  const summary = {
    ...description,
    revision,
    status: 'approved' as const,
    languages: ['en'],
    changed_at: '2026-12-25',
    approvals: 1,
    signoffs: 1,
    step_count: steps.length,
  };
  return {
    selected: summary,
    current: summary,
    latest: summary,
    history: [summary],
    next_offset: null,
    content: { ...description, language: 'en', steps },
    author: null,
    held: false,
    reviews: [],
    grid: [],
    contract: 'companion-v1',
    context,
  };
}
const earlier = detail('2', [start, step]);
const later = detail('3', [start, { ...step, check: { ...step.check!, maximum: '14.5' } }]);

it('keeps the original illustrated view and shows only affected pairs with their real numbers', () => {
  const show = (only: boolean) =>
    renderToStaticMarkup(createElement(ComparisonView, { owner, earlier, later, only }));
  const all = show(false),
    changes = show(true);
  expect(all).toContain('Revision 2 → 3');
  expect(all).toContain('Changes only');
  expect(all).toContain('Compare language');
  expect(all).toContain('At the bench');
  expect(changes).not.toContain('At the bench');
  expect(changes).toContain('Step 2 · Measurement limits');
  expect(changes).toMatch(/14 mm/);
  expect(changes).toMatch(/14.5 mm/);
  expect(changes.match(/class="sop-step"/g)).toHaveLength(2);
});

it('renders the short comparison list in Spanish without rewriting the approved source', () => {
  const html = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(ComparisonView, { owner, earlier, later, only: false }),
    ),
  );
  expect(html).toContain('Paso 2 · Límites de medición');
  expect(html).toContain('Comparar idioma');
  expect(html).toContain('Read the spacing');
  expect(html).toContain('14.5 mm');
});

it('shows the added-step tutorial label exactly once and provides a review shortcut without approving anything', () => {
  const approved = detail('2', [start]);
  const draft = detail('3', [start, step]);
  draft.current = approved.selected;
  draft.selected.status = 'draft';
  draft.history.push(approved.selected);
  const markup = renderToStaticMarkup(
    createElement(ComparisonView, { owner, earlier: approved, later: draft }),
  );
  expect(markup.match(/Step 2 · Added/g)).toHaveLength(1);
  const history = renderToStaticMarkup(
    createElement(ProcedureHistory, {
      owner,
      detail: draft,
      page: vi.fn(),
      open: vi.fn(),
      offset: 0,
    }),
  );
  expect(history).toContain('Compare with 2');
  expect(history).toContain('Open revision 2');
  const review = renderToStaticMarkup(
    createElement(ReviewDraft, { owner, detail: draft, language: 'en', done: vi.fn() }),
  );
  expect(review).toContain('Review changes from approved revision 2');
  expect(review).toContain('Still to review');
  expect(review).not.toContain('Measurement limits');
});

it('locates translation-only changes without showing a pair of identical source instructions', () => {
  const translated = (revision: string, warning: string) => {
    const data = detail(revision, [start, step]);
    data.selected.languages = ['en', 'es'];
    data.content.translations = [
      { language: 'es', title: 'Distancia', steps: [start, { ...step, warning }] },
    ];
    return data;
  };
  const html = renderToStaticMarkup(
    createElement(ComparisonView, {
      owner,
      earlier: translated('2', 'Antes'),
      later: translated('3', 'Después'),
      only: true,
    }),
  );
  expect(html).toContain('Antes');
  expect(html).toContain('Después');
  expect(html).toContain('Spanish');
  expect(html).not.toContain('At the bench');
});

it('fails closed on a swapped revision, wrong account, incomplete language or private response', () => {
  const allowed = (data: ProcedureResponse, actor = owner) =>
    comparisonAvailable(actor, later, earlier.selected, data);
  expect(allowed(earlier)).toBe(true);
  expect(allowed(earlier, { ...owner, supervise: false })).toBe(true);
  expect(allowed(earlier, { ...owner, valid: () => false })).toBe(false);
  expect(allowed({ ...earlier, context: { ...context, actor_sid: 'S-1-5-21-5-6-7-1002' } })).toBe(
    false,
  );
  expect(allowed({ ...earlier, content: { ...earlier.content, procedure_id: 'OTHER' } })).toBe(
    false,
  );
  expect(allowed({ ...earlier, selected: { ...earlier.selected, revision: '4' } })).toBe(false);
  expect(
    allowed(
      { ...earlier, selected: { ...earlier.selected, status: 'draft' } },
      { ...owner, supervise: false },
    ),
  ).toBe(false);
  expect(
    allowed({
      ...earlier,
      content: {
        ...earlier.content,
        translations: [{ language: 'fr', title: 'Titre', steps: [] }],
      },
    }),
  ).toBe(false);
});
