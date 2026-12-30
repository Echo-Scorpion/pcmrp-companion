import { expect, it } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { draftLanguages, readingCopy } from '../procedureLanguage/languageChoice';
import {
  applyTranslations,
  editField,
  nextField,
  reviewPhrases,
  reviewTranslations,
  translationFields,
} from '../procedureLanguage/translationReview';
import { checkDraft } from '../procedureLayouts/check';
import { answerResult, displayedProcedure, measurementProblem } from '../procedureWork';
import { exampleDraft } from './examples';

it('identifies only later duplicate language slots in the author language and blocks every already used code', () => {
  const valid = new Set(['en', 'es', 'es-MX', 'fil']);
  const codes = [...valid, '', 'Es', 'en-ca', 'ES-MX', 'long'];
  for (const source of codes)
    for (const first of codes)
      for (const second of codes) {
        const ordered = [source, first, second];
        const english = draftLanguages(source, [first, second], uiText('en'));
        const spanish = draftLanguages(source, [first, second], uiText('es'));
        for (const [at, code] of ordered.entries()) {
          expect(spanish[at].value).toBe(code);
          const allowed = valid.has(code) && ordered.indexOf(code) === at;
          expect(!!spanish[at].problem).toBe(!allowed);
          expect(!!english[at].problem).toBe(!allowed);
          if (!allowed) expect(spanish[at].problem).not.toBe(english[at].problem);
          const others = ordered.slice();
          others.splice(at, 1);
          expect(spanish[at].used).toEqual(others);
        }
      }
});

it('uses only the exact complete language offered on this revision and leaves all check rules in the source', () => {
  const initial = exampleDraft(3, 4);
  const [es, , , mx] = initial.translations!;
  const selected = { revision: '23', languages: ['en', 'es', 'es-MX', 'es-US'] };
  const options = [undefined, 'es', 'es-MX', 'es-US', 'en'];
  for (const status of ['draft', 'reviewing', 'returned', 'approved'] as const)
    for (const variant of ['ready', 'missing', 'short', 'duplicate', 'unlisted']) {
      const content = {
        ...initial,
        translations:
          variant === 'missing'
            ? [es]
            : variant === 'short'
              ? [es, { ...mx, steps: mx.steps.slice(1) }]
              : variant === 'duplicate'
                ? [es, mx, mx]
                : [es, mx],
      };
      const revision = {
        content,
        selected: {
          ...selected,
          status,
          languages: variant === 'unlisted' ? ['en', 'es'] : selected.languages,
        },
      };
      const eligible = variant === 'ready' ? ['en', 'es', 'es-MX'] : ['en', 'es'];
      for (const preferred of options)
        for (const explicit of options) {
          const selection = readingCopy(revision, preferred, explicit);
          const expected = [explicit, status === 'approved' ? preferred : undefined, 'en'].find(
            (value) => value && eligible.includes(value),
          );
          expect(selection.languages).toEqual(eligible);
          expect(selection.language).toBe(expected);
          const shown = displayedProcedure(content, selection.language);
          expect(shown.title).toBe(expected === 'en' ? content.title : expected + ' fixture');
          expect(shown.steps.map((s) => [s.check, s.critical, s.require_photo])).toEqual(
            content.steps.map((s) => [s.check, s.critical, s.require_photo]),
          );
        }
    }
});

it('keeps literal identifiers, quantities, sign, units and repetitions under human review across scripts', () => {
  const draft = exampleDraft(1, 1);
  const local = { ...draft.translations![0], title: '' };
  for (const prefix of ['AX', 'Ж', '部', 'N\u0303', 'ع'])
    for (const unit of ['µm', 'mm', 'N·m', 'kPa']) {
      const literal = prefix + '-12';
      const text = literal + ' ≤ -2.5 ' + unit + ' × 2';
      draft.title = 'Read ' + text;
      const propose = (value: string) =>
        reviewPhrases(draft, local, new Map([[draft.title, 'Ver ' + value]]));
      expect(propose(text)).toMatchObject([{ proposed: 'Ver ' + text }]);
      for (const revised of [
        text.replace(prefix, 'Z'),
        text.replace('-12', '-13'),
        text.replace('≤', '≥'),
        text.replace('-2.5', '2.5'),
        text.replace('2.5', '2,5'),
        text.replace(unit, 'cm'),
        text.replace('× 2', '× 3'),
        text + ' × 2',
      ])
        expect(propose(revised)).toMatchObject([{ reason: 'values', proposed: null }]);
    }
});

it('rechecks the approved reference and every selected row atomically before inserting bilingual wording', () => {
  const content = exampleDraft(3, 1);
  const item = {
    procedure_id: content.procedure_id,
    revision: '7',
    status: 'approved' as const,
    languages: ['en', 'es'],
  };
  const fresh = { content, selected: item, current: item, held: false };
  const draft = { ...content, procedure_id: 'DRAFT-2' };
  const local = structuredClone(content.translations![0]);
  local.title = '';
  local.steps.forEach((s) => {
    s.instruction = '';
  });
  const suggestions = reviewTranslations(draft, local, item, fresh);
  expect(suggestions).toHaveLength(4);
  for (let mask = 1; mask < 16; mask++) {
    const chosen = suggestions.filter((_, i) => mask & (1 << i));
    const output = applyTranslations(draft, local, item, fresh, chosen);
    expect(output.title).toBe(mask & 1 ? 'es fixture' : '');
    for (const [n, step] of output.steps.entries()) {
      expect(step.instruction).toBe(mask & (2 << n) ? 'es align ' + n : '');
      expect(step.expected).toBe(local.steps[n].expected);
    }
    for (const bad of [
      { ...fresh, current: null },
      { ...fresh, selected: { ...item, revision: '6' } },
      { ...fresh, current: { ...item, revision: '8' } },
      { ...fresh, current: { ...item, status: 'returned' as const } },
      { ...fresh, current: { ...item, languages: ['en', 'es-MX'] } },
      { ...fresh, held: true },
      { ...fresh, links_changed: [{ procedure_id: 'OTHER', revision: '4' }] },
      {
        ...fresh,
        content: { ...content, translations: [...content.translations!, ...content.translations!] },
      },
    ])
      expect(() => applyTranslations(draft, local, item, bad, chosen)).toThrow();
    const last = chosen[chosen.length - 1];
    const typed = editField(draft, local, last.index, 'Keep this');
    const snapshot = structuredClone(typed);
    expect(() => applyTranslations(draft, typed, item, fresh, chosen)).toThrow();
    expect(typed).toEqual(snapshot);
    expect(local.title).toBe('');
    expect(local.steps.map((step) => step.instruction)).toEqual(['', '', '']);
  }
});

it('cycles through exactly the blank translation fields and returns a usable correction for every subset', () => {
  const draft = exampleDraft(1, 1);
  const local = draft.translations![0];
  const fields = translationFields(draft, local);
  expect(fields).toHaveLength(7);
  for (let mask = 0; mask < 128; mask++) {
    let edited = local;
    const missing: number[] = [];
    for (const field of fields)
      if (mask & (1 << field.index)) {
        edited = editField(draft, edited, field.index, '');
        missing.push(field.index);
      }
    const after = translationFields(draft, edited);
    expect(
      checkDraft({ ...draft, translations: [edited] })
        .filter((f) => f.kind === 'complete')
        .map((f) => f.target),
    ).toEqual(missing.map((index) => ({ language: 0, field: 'translation-' + index })));
    for (let start = -1; start < fields.length; start++)
      expect(nextField(after, start)).toBe(missing.find((i) => i > start) ?? missing[0] ?? -1);
  }
});

it('agrees with an integer millionths oracle at each authored measurement boundary and rejects malformed input', () => {
  const points = [
    -999999999999999, -1000001, -1000000, -1, 0, 1, 999999, 1000000, 1000001, 999999999999999,
  ];
  function decimal(n: number) {
    const value = Math.abs(n);
    return (
      (n < 0 ? '-' : '') + Math.floor(value / 1e6) + '.' + String(value % 1e6).padStart(6, '0')
    );
  }
  const invalid = [
    '',
    '+1',
    '1e1',
    '01',
    '1.',
    '0.0000001',
    '1,1',
    '1000000000',
    '-1000000000',
    'NaN',
    '∞',
  ];
  for (const low of points)
    for (const high of points) {
      const check = {
        kind: 'measure' as const,
        unit: 'mm',
        minimum: decimal(low),
        maximum: decimal(high),
      };
      expect(measurementProblem(check)?.field).toBe(low > high ? 'minimum' : undefined);
      if (low > high) continue;
      for (const n of points)
        expect(answerResult(check, ' ' + decimal(n) + ' ')).toBe(
          n >= low && n <= high ? 'pass' : 'fail',
        );
      for (const text of invalid) {
        expect(measurementProblem({ ...check, minimum: text })?.field).toBe('minimum');
        expect(measurementProblem({ ...check, maximum: text })?.field).toBe('maximum');
        expect(answerResult(check, text)).toBe('missing');
      }
    }
});
