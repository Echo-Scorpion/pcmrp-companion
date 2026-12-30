import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ControlledDetailView } from './ControlledDetailView';
import { ControlledEditor } from './ControlledEditor';
import { PrintedCopy } from './ControlledOutput';
import { ControlledResponses, type ResponseEdits } from './ControlledResponses';
import {
  controlledClient,
  selectedRecord,
  verifyOutput,
  type ControlledClient,
} from './controlledClient';
import { selectionFor } from './controlledModel';
import { useControlledLoad } from './useControlledTask';
import type { ControlledDetail, ControlledLink } from './generated/types.gen';

vi.mock('./useControlledTask', async (original) => ({
  ...(await original<typeof import('./useControlledTask')>()),
  useControlledLoad: vi.fn(),
}));

const actor = { sid: 'S-1-5-21-1-2-3-1001', name: 'Test reviewer', at: '2026-12-24T00:00:00Z' };
const scope = {
  part: 'BRACKET',
  job: 'WO-15',
  serial: '23',
  operation: '20 WELD',
  bom_revision: 'D',
  occurrence: 'ROOT/010/020',
};
const link: ControlledLink = {
  link_id: 'ab52018c-3817-4b07-823a-01077da81d0f',
  scope,
  note: 'Check the left tab.',
  issued: actor,
  version: '1',
  stage: 'draft',
  exceptions: [],
  updated: actor,
};
const form: ControlledDetail = {
  contract: 'companion-v1',
  context: { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: actor.sid },
  publication: {
    kind: 'form',
    code: 'FI-15',
    revision: '1',
    label: 'A',
    title: 'Bracket inspection',
    scope: { part: scope.part },
    approved: actor,
    reason: 'Inspection',
    withdrawn: null,
    withdrawal_reason: null,
    status: 'current',
    latest_revision: '1',
    latest_label: 'A',
  },
  definition: {
    fields: [{ key: 'surface', kind: 'pass_fail', label: 'Surface', required: true }],
    instructions: 'Look for cracks.',
    file: null,
    pages: null,
    source: null,
    reference: null,
  },
  link: null,
  entry: null,
};

const sheet = { media_type: 'application/pdf' as const, byte_length: 1, sha256: '0'.repeat(64) };
const drawing: ControlledDetail = {
  ...form,
  publication: {
    ...form.publication,
    kind: 'drawing',
    code: 'DW-15',
    title: 'Bracket orientation',
  },
  definition: { ...form.definition, fields: [], file: sheet, pages: 2, source: 'Engineering' },
  link: { ...link, stage: null, version: '0', updated: null },
};

function printDrawing(detail: ControlledDetail) {
  return renderToStaticMarkup(
    createElement(PrintedCopy, {
      detail,
      original: { file: sheet, encoded: 'AA==', bytes: new Uint8Array(1) },
      blank: false,
    }),
  );
}

function screen(detail: ControlledDetail, supervisor = true, checking = false) {
  vi.mocked(useControlledLoad).mockReturnValue({
    data: checking ? undefined : detail,
    error: undefined,
    retry: vi.fn(),
  });
  return renderToStaticMarkup(
    createElement(ControlledDetailView, {
      client: controlledClient(
        detail.publication.kind === 'form' ? 'forms' : 'documents',
        detail.context,
        vi.fn(),
      ),
      editBom: false,
      supervisor,
      selection: selectionFor(detail),
      history: vi.fn(),
      follow: vi.fn(),
      revise: vi.fn(),
      saved: vi.fn(),
    }),
  );
}

it('shows no approval or output while access is being rechecked and blocks a withdrawal during print preparation', async () => {
  const waiting = screen(drawing, true, true);
  expect(waiting).toContain('Checking access and revision');
  expect(waiting).not.toMatch(/Approved|Preview original|Download original|Print all pages/);
  const withdrawn: ControlledDetail = {
    ...drawing,
    publication: {
      ...drawing.publication,
      status: 'withdrawn',
      withdrawn: actor,
      withdrawal_reason: 'Unsafe',
    },
  };
  const read = vi
    .fn<ControlledClient['read']>()
    .mockResolvedValueOnce(drawing)
    .mockResolvedValueOnce(withdrawn);
  const changed = vi.fn();
  const signal = new AbortController().signal;
  const ready = await verifyOutput({ read }, drawing, signal, changed);
  await expect(verifyOutput({ read }, ready, signal, changed)).rejects.toThrow('record changed');
  expect(changed).toHaveBeenCalledOnce();
  const stopped = new AbortController();
  stopped.abort();
  await expect(verifyOutput({ read }, ready, stopped.signal, changed)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen(withdrawn)).toContain('Unsafe');
  expect(screen(withdrawn)).toContain('Withdrawn original');
  expect(printDrawing(withdrawn)).toContain('WITHDRAWN · Historical copy');
  expect(printDrawing(withdrawn)).not.toContain('Approved copy');
});

it('retains local fields only against their original response and never rebases them onto a newer draft', () => {
  const edits: ResponseEdits = {
    linkId: link.link_id,
    version: '0',
    correct: false,
    values: { surface: 'Pass' },
    note: 'Local observation',
    reason: '',
    signed: true,
  };
  function editor(detail: ControlledDetail) {
    return renderToStaticMarkup(
      createElement(ControlledResponses, {
        client: controlledClient('forms', form.context, vi.fn()),
        supervisor: false,
        editBom: false,
        detail,
        edits,
        onEdit: vi.fn(),
        onDone: vi.fn(),
        onVersion: vi.fn(),
      }),
    );
  }
  const original = { ...form, link: { ...link, stage: null, version: '0', updated: null } };
  const active = editor(original);
  expect(active).toContain('Local observation');
  expect(active).toContain('Complete and sign');
  const newer = editor({
    ...form,
    link,
    entry: {
      stage: 'draft',
      version: '1',
      answers: [{ key: 'surface', value: 'Fail' }],
      exceptions: ['surface'],
      recorded: actor,
      note: 'Other entry',
      reason: '',
    },
  });
  expect(newer).toContain('Other entry');
  const withdrawn = editor({
    ...original,
    publication: { ...form.publication, withdrawn: actor, status: 'withdrawn' },
  });
  for (const disabled of [newer, withdrawn]) {
    expect(disabled).toContain('Local observation');
    expect(disabled).toContain('read-only');
    expect(disabled).toContain('disabled=""');
    expect(disabled).not.toMatch(/Complete and sign|Save draft/);
  }
});

it('lets supervisors withdraw a superseded revision in history and keeps its withdrawn draft read-only', () => {
  const old: ControlledDetail = {
    ...form,
    publication: {
      ...form.publication,
      status: 'superseded',
      latest_revision: '2',
      latest_label: 'B',
    },
  };
  const history = screen(old);
  expect(history).toContain('Withdraw</button>');
  expect(history).not.toContain('Issue form</button>');
  expect(screen(old, false)).not.toContain('Withdraw</button>');
  const withdrawn: ControlledDetail = {
    ...old,
    publication: {
      ...old.publication,
      status: 'withdrawn',
      withdrawn: actor,
      withdrawal_reason: 'Unsafe directions',
    },
  };
  expect(screen(withdrawn)).not.toContain('Withdraw</button>');
  expect(
    renderToStaticMarkup(createElement(PrintedCopy, { detail: withdrawn, blank: true })),
  ).toMatch(/<thead>.*WITHDRAWN · Historical copy.*<\/thead>/);
  const evidence = screen({
    ...withdrawn,
    link,
    entry: {
      stage: 'draft',
      version: '1',
      answers: [{ key: 'surface', value: 'Pass' }],
      exceptions: [],
      recorded: actor,
      note: '',
      reason: '',
    },
  });
  expect(evidence).toContain('Unsafe directions');
  expect(evidence).toContain('Pass');
  expect(evidence).not.toContain('Complete and sign');
  expect(evidence).not.toContain('Save draft');
  expect(
    screen({
      ...form,
      publication: {
        ...form.publication,
        revision: '2',
        label: 'B',
        latest_revision: '2',
        latest_label: 'B',
      },
    }),
  ).toContain('Issue form</button>');
});

it('marks a signed Pass as historical on screen and paper after a correction to Fail', async () => {
  const earlier: ControlledDetail = {
    ...form,
    link: { ...link, stage: 'correct', version: '2', exceptions: ['surface'] },
    entry: {
      stage: 'complete',
      version: '1',
      answers: [{ key: 'surface', value: 'Pass' }],
      exceptions: [],
      recorded: actor,
      note: '',
      reason: '',
    },
  };
  function print(detail: ControlledDetail, blank = false) {
    return renderToStaticMarkup(createElement(PrintedCopy, { detail, blank }));
  }
  const notice = 'Historical evidence. Latest response 2 · Corrected · Exception.';
  const original = { ...earlier, link: { ...link, stage: 'complete' as const } };
  const signal = new AbortController().signal;
  const read = vi
    .fn<ControlledClient['read']>()
    .mockResolvedValueOnce(original)
    .mockResolvedValue(earlier);
  const refresh = selectedRecord({ read }, { link_id: link.link_id });
  await refresh(signal);
  expect(await refresh(signal)).toBe(earlier);
  expect(read.mock.calls[1][0]).toEqual({ link_id: link.link_id, version: '1' });
  await expect(verifyOutput({ read }, original, signal, vi.fn())).rejects.toThrow('record changed');
  for (const output of [screen(earlier), print(earlier)]) {
    expect(output).toContain('Completed · Response 1 of 2');
    expect(output).toContain(notice);
    expect(output).toContain('Pass');
    expect(output).not.toContain('Approved copy');
  }
  expect(print(earlier)).toMatch(/<thead>.*Historical evidence.*<\/thead>/);
  const latest: ControlledDetail = {
    ...earlier,
    entry: {
      stage: 'correct',
      version: '2',
      answers: [{ key: 'surface', value: 'Fail' }],
      exceptions: ['surface'],
      recorded: actor,
      note: 'Reinspect before assembly.',
      reason: 'Surface crack confirmed.',
    },
  };
  for (const output of [screen(latest), print(latest)]) {
    expect(output).toContain('Corrected · Response 2 of 2');
    expect(output).toContain('Fail');
    expect(output).toContain('Exception');
    expect(output).toContain('Surface crack confirmed.');
    expect(output).not.toContain('Historical evidence');
    expect(output).not.toContain('Approved copy');
  }
  const blank = print(earlier, true);
  expect(blank).toContain('Blank form');
  expect(blank).not.toContain('Response 1');
  expect(blank).not.toContain('Historical evidence');
});

it('prints the exact placement and its own pin instructions on every page of the same drawing', () => {
  const left = drawing.link!;
  const right = {
    ...left,
    link_id: 'b012deaa-5e4d-49dd-ba8a-470b01b2e65e',
    scope: { ...scope, occurrence: 'ROOT/010/030' },
    note: 'Check the right tab.',
  };
  for (const [pin, other] of [
    [left, right],
    [right, left],
  ]) {
    const print = printDrawing({ ...drawing, link: pin });
    const pages = print.split('</section>').filter(Boolean);
    expect(pages).toHaveLength(2);
    for (const page of pages) {
      expect(page).toContain('Part number BRACKET');
      expect(page).toContain('Job WO-15');
      expect(page).toContain('Serial 23');
      expect(page).toContain('Operation 20 WELD');
      expect(page).toContain('BOM revision D');
      expect(page).toContain('BOM occurrence ' + pin.scope.occurrence);
      expect(page).toContain('Pin ' + pin.link_id);
      expect(page).toContain(pin.note);
      expect(page).not.toContain(other.note);
      expect(page).not.toContain(other.scope.occurrence!);
    }
  }
  const library = printDrawing({ ...drawing, link: null });
  expect(library).toContain('Part number BRACKET');
  expect(library).not.toContain('Pin instructions');
  expect(library).not.toContain(scope.occurrence);
});

it.each(['SharePoint', 'Vault'] as const)(
  'shows the %s reference and version on retained pages and requires both for fresh approval',
  (source) => {
    const item: ControlledDetail = {
      ...drawing,
      definition: {
        ...drawing.definition,
        source,
        reference: 'Item 0147',
        source_version: '004.20',
      },
    };
    const provenance = source + ' · Reference Item 0147 · Source version 004.20';
    expect(screen(item)).toContain(provenance);
    expect(printDrawing(item).split(provenance)).toHaveLength(3);
    const legacy = { ...item, definition: { ...item.definition, source_version: null } };
    expect(screen(legacy)).toContain('Reference Item 0147 · Source version not recorded');
    expect(printDrawing(legacy)).toContain('Source version not recorded');
    const editor = renderToStaticMarkup(
      createElement(ControlledEditor, {
        client: controlledClient('documents', item.context, vi.fn()),
        supervisor: true,
        editBom: false,
        basis: { ...item, link: null },
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(editor).toMatch(/Source reference \*<input[^>]*required/);
    expect(editor).toMatch(/Source version \*<input[^>]*required/);
    expect(editor).not.toContain('value="004.20"');
  },
);
