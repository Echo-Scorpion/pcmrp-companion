import { expect, it } from 'vitest';
import type { ProcedureContent, ProcedureStep, ProcedureTranslation } from '../generated/types.gen';
import { compareContent } from './comparison';

const step = (title: string, changes: Partial<ProcedureStep> = {}): ProcedureStep => ({
  title,
  instruction: 'Do ' + title,
  expected: title + ' complete',
  ...changes,
});
const copy = (...steps: ProcedureStep[]): ProcedureContent => ({
  procedure_id: 'VERIFY',
  title: 'Check the clip',
  language: 'en',
  station: 'Bay 4',
  revision_note: 'Recheck alignment',
  requires_reverification: true,
  steps,
});
const [a, b, c, d] = ['Align', 'Measure', 'Pack', 'Label'].map((name) => step(name));
const changed = (before: ProcedureContent, after: ProcedureContent) =>
  compareContent(before, after).rows.filter((row) => row.kind !== 'same');

it('marks a source-only change as technical in every review language', () => {
  const source = { code: 'WELD', revision: '1', page: 1, sha256: 'a'.repeat(64) };
  const original = copy({ ...a, document_source: source });
  for (const document_source of [
    null,
    { ...source, page: 2 },
    { ...source, detail: 'Corner C' },
    { ...source, revision: '2', sha256: 'b'.repeat(64) },
  ]) {
    expect(changed(original, copy({ ...a, document_source }))).toMatchObject([
      { kind: 'edited', technical: true, fields: ['Controlled document source'] },
    ]);
  }
});

it('keeps inserted and removed steps separate without treating shifted numbering as a move', () => {
  expect(changed(copy(a, b, c), copy(d, a, b, c))).toMatchObject([{ kind: 'added', after: 0 }]);
  expect(changed(copy(a, b, c), copy(a, c))).toMatchObject([{ kind: 'removed', before: 1 }]);
  expect(changed(copy(a, b, c), copy(a, d, c))).toMatchObject([
    { kind: 'added', after: 1 },
    { kind: 'removed', before: 1 },
  ]);
});

it('finds a unique moved step once, reports simultaneous edits, and shows both sides of a swap', () => {
  const before = copy(a, b, c, d);
  const moved = changed(before, copy(a, d, b, c));
  expect(moved).toMatchObject([{ kind: 'moved', before: 3, after: 1, fields: [] }]);
  expect(changed(before, copy(a, { ...d, warning: 'Wear gloves' }, b, c))).toMatchObject([
    { kind: 'moved', before: 3, after: 1, fields: ['Warning'] },
  ]);
  expect(changed(before, copy(b, a, c, d))).toMatchObject([
    { kind: 'moved', before: 1, after: 0 },
    { kind: 'moved', before: 0, after: 1 },
  ]);
  expect(changed(before, copy({ ...a, title: 'Center' }, b, c, d))).toMatchObject([
    { kind: 'edited', fields: ['Title'] },
  ]);
  expect(before.steps).toEqual([a, b, c, d]);
});

it('recognizes a unique step crossing identical work without assigning a position to either repeated copy', () => {
  const differences = changed(copy(a, a, b), copy(b, a, a));
  expect(differences.filter((row) => row.kind === 'moved')).toMatchObject([
    { before: 2, after: 0 },
  ]);
  expect(differences.filter((row) => row.kind === 'uncertain')).toHaveLength(4);
  expect(changed(copy(a, a, b), copy(c, a, a, b)).some((row) => row.kind === 'moved')).toBe(false);
});

it('keeps each side of every distinct four-step reorder exactly once', () => {
  const steps = [a, b, c, d];
  for (const first of steps)
    for (const second of steps)
      for (const third of steps) {
        const head = [first, second, third];
        if (new Set(head).size !== 3) continue;
        const arranged = [...head, ...steps.filter((item) => !head.includes(item))];
        const rows = compareContent(copy(...steps), copy(...arranged)).rows;
        expect(rows).toHaveLength(4);
        expect(rows.map((row) => row.before).sort()).toEqual([0, 1, 2, 3]);
        expect(rows.map((row) => row.after)).toEqual([0, 1, 2, 3]);
        expect(rows.every((row) => steps[row.before!] === arranged[row.after!])).toBe(true);
        expect(rows.some((row) => row.kind === 'moved')).toBe(
          steps.some((step, i) => step !== arranged[i]),
        );
      }
});

it('does not invent a match when repeated wording or conflicting anchors could pair different steps', () => {
  expect(changed(copy(a, a, b), copy(a, a, b))).toEqual([]);
  const repeated = changed(copy(a, a, b), copy(a, b));
  expect(repeated.length).toBeGreaterThan(0);
  expect(repeated.every((row) => row.kind === 'uncertain')).toBe(true);
  const conflict = changed(copy(a, b), copy({ ...b, title: a.title }, { ...a, title: b.title }));
  expect(conflict.every((row) => row.kind === 'uncertain')).toBe(true);
  const other = { ...a, instruction: 'Read the pointer' };
  expect(changed(copy(a, other), copy(other, a)).every((row) => row.kind === 'moved')).toBe(true);
});

it('separates numeric limits and units from check type, critical status and evidence rules', () => {
  const measured = step('Measure', {
    check: { kind: 'measure', minimum: '1.0', maximum: '2', unit: 'mm' },
  });
  const revised = {
    ...measured,
    check: { ...measured.check!, maximum: '2.5', unit: 'cm' },
    critical: true,
    require_photo: true,
  };
  const [change] = changed(copy(a, measured), copy(a, revised));
  expect(change.fields).toEqual(
    expect.arrayContaining(['Measurement limits', 'Unit', 'Critical step', 'Photo required']),
  );
  expect(change.fields).not.toContain('Check type');
  expect(
    changed(copy(measured), copy({ ...measured, check: { kind: 'pass' } }))[0].fields,
  ).toContain('Check type');
});

it('distinguishes media content, descriptions, example labels, marks and plain copy', () => {
  const media = {
    sha256: 'a'.repeat(64),
    alt: 'Fixed edge',
    size: 85,
    mime: 'image/png',
    role: 'show',
  } as const;
  const photo = { data: 'AAAA', mime: 'image/png', alt: 'Mark' } as const;
  const source = { ...a, media: [media], photo };
  expect(changed(copy(source), copy({ ...source, photo_role: null }))).toEqual([]);
  const [captions] = changed(
    copy(source),
    copy({
      ...source,
      media: [{ ...media, alt: 'Fixed end', role: 'good' }],
      photo: { ...photo, alt: 'Mark A' },
    }),
  );
  expect(captions.fields).toEqual(
    expect.arrayContaining(['Media descriptions', 'Example type', 'Photo description']),
  );
  expect(captions.fields).not.toContain('Media files');
  const [files] = changed(
    copy(source),
    copy({
      ...source,
      media: [{ ...media, sha256: 'b'.repeat(64) }],
      photo: { ...photo, data: 'BBBB' },
      instruction_marks: [{ start: 0, text: 'Do', style: 'bold' }],
    }),
  );
  expect(files.fields).toEqual(
    expect.arrayContaining(['Media files', 'Photo', 'Instruction formatting']),
  );
  expect(files.fields).not.toContain('Instruction');
  expect(JSON.stringify(files)).not.toContain('BBBB');
});

it('compares translated wording by matched step and language instead of array order', () => {
  const spanish: ProcedureTranslation = {
    language: 'es',
    title: 'Inspección',
    steps: [step('Alinear'), step('Medir'), step('Empacar')],
  };
  const french: ProcedureTranslation = {
    language: 'fr',
    title: 'Inspection',
    steps: [step('Aligner'), step('Mesurer'), step('Emballer')],
  };
  const earlier = { ...copy(a, b, c), translations: [spanish, french] };
  const move = (t: ProcedureTranslation) => ({ ...t, steps: [t.steps[2], t.steps[0], t.steps[1]] });
  const later = { ...copy(c, a, b), translations: [move(french), move(spanish)] };
  expect(changed(earlier, later)).toMatchObject([{ kind: 'moved', translations: [] }]);
  later.translations[1].steps[2] = {
    ...spanish.steps[1],
    warning: 'Deténgase',
    expected_marks: [{ text: 'Medir', start: 0, style: 'italic' }],
  };
  expect(changed(earlier, later)[1]).toMatchObject({
    before: 1,
    after: 2,
    kind: 'edited',
    fields: [],
    translations: [{ language: 'es', fields: ['Warning', 'Expected result formatting'] }],
  });
  const removed = compareContent(earlier, { ...earlier, translations: [spanish] });
  expect(removed.details.map((item) => item.field)).toContain('French copy');
  expect(removed.rows.every((row) => row.kind === 'same')).toBe(true);
});

it('normalizes service defaults and names real changes to reviewer assignment and printing', () => {
  const earlier = copy(a);
  const later = {
    ...copy({ ...a, warning: null, fields: [], media: [], critical: false, require_photo: false }),
    signoffs: 1 as const,
    paper: {
      orientation: 'portrait' as const,
      steps_per_page: 4 as const,
      colour: 'navy' as const,
    },
  };
  expect(compareContent(earlier, later).details).toEqual([]);
  expect(changed(earlier, later)).toEqual([]);
  const detail = compareContent(
    earlier,
    { ...later, station: 'Cell 2', paper: { cover: true }, requires_reverification: false },
    [{ name: 'Same', sid: 'S-1' }],
    [{ name: 'Same', sid: 'S-2' }],
  );
  expect(detail.details.map((item) => item.field)).toEqual(
    expect.arrayContaining(['Station', 'Re-verification rule', 'Cover page', 'Assigned reviewers']),
  );
});
