import { afterEach, expect, it, vi } from 'vitest';
import { newProcedure } from '../procedureWork';
import { acceptWriting, reviewStep, currentChoice } from '../procedureWriting/writing';
import { digest } from '../sopFiles';
import { polishBlock, polishWords, reasonSource, explainPhoto } from './wording';
import type { LocalModel, ModelResult } from './model';

afterEach(() => vi.unstubAllGlobals());
const signal = new AbortController().signal;
const source = 'Please check the XR-9 pin at 12 mm.';
const options = [
  'Check the XR-9 pin at 12 mm.',
  'Inspect the XR-9 pin at 12 mm.',
  'Verify the XR-9 pin at 12 mm.',
];
function local(result: ModelResult): LocalModel {
  return { availability: async () => 'available', generate: vi.fn(async () => result) };
}

it('offers three distinct model suggestions without replacing the original or clearing untouched fields', async () => {
  const draft = newProcedure({});
  draft.steps[0].instruction = source;
  const review = reviewStep(draft, 0);
  const model = local({ kind: 'polish', options });
  const generated = await polishWords(model, signal, 'en', source);
  expect(model.generate).toHaveBeenCalledWith(
    { kind: 'polish', language: 'en', text: source },
    signal,
  );
  expect(generated.map((item) => item.text)).toEqual(options);
  review.rows[0].options = generated;
  const accepted = acceptWriting(draft, review, [{ wording: 2, title: false }]).content;
  expect(accepted.steps[0].instruction).toBe(options[1]);
  expect(draft.steps[0].instruction).toBe(source);
  expect(() => acceptWriting({ ...draft }, review, [{ wording: 1, title: false }])).toThrow(
    /changed/i,
  );
});

it.each([
  'Avoid contact.',
  'Never remove the guard.',
  'Check only after cooling.',
  'Do not close.',
  'Wear PPE.',
  'Clamp before cutting.',
  'Stop.',
])('reserves constrained wording for manual review: %s', (text) => {
  expect(polishBlock('en', text)).toBeTruthy();
});

it.each([
  'Check the XR-9 pin at 14 mm.',
  'Check the XR-9 pin at 12 cm.',
  'Verify the XR-8 pin at 12 mm.',
  'Never check the XR-9 pin at 12 mm.',
  'Check the XR-9 pin clockwise at 12 mm.',
  'Check the XR-9 pin twice at 12 mm.',
  'Verify the XR-9 pin at 12 mm.\u202e',
  'Check it.',
  options[2],
  source,
])(
  'rejects the whole set when one alternative changes facts, repeats or is unsuitable: %s',
  async (changed) => {
    const model = local({ kind: 'polish', options: [changed, ...options.slice(1)] });
    await expect(polishWords(model, signal, 'en', source)).rejects.toThrow();
  },
);

function example() {
  const draft = newProcedure({});
  draft.steps[0].instruction = 'Fit the clip.';
  draft.steps[0].fields = [{ label: 'Key points', text: 'Seat the clip in its groove.' }];
  return draft;
}

it('requires a fresh selection when suggestions at the same position change', () => {
  const row = reviewStep(example(), 0).rows[0];
  row.options = [{ label: 'First', text: 'Check the clip.' }];
  row.reason = 'The clip stays aligned.';
  const selected = { title: false, text: row.options[0].text, explanation: row.reason };
  expect(currentChoice(row, selected)).toEqual({ wording: 1, title: false, reason: true });
  row.options[0].text = 'Inspect the clip.';
  row.reason = 'The clip stays in its groove.';
  expect(currentChoice(row, selected)).toEqual({ wording: 0, title: false, reason: false });
});

it('needs a matching process photo, key points, a free field and aligned translations', () => {
  const draft = example();
  const step = draft.steps[0];
  expect(reasonSource(draft, 0, {}).blocked).toMatch(/photo/i);
  step.photo = { data: 'AA==', mime: 'image/png', alt: 'Seated clip' };
  expect(reasonSource(draft, 0, {}).blocked).toBe('');
  step.photo_role = 'bad';
  expect(reasonSource(draft, 0, {}).blocked).toMatch(/photo/i);
  step.photo_role = 'show';
  draft.translations = [{ language: 'es', title: '', steps: [] }];
  expect(reasonSource(draft, 0, {}).blocked).toMatch(/translation/i);
  delete draft.translations;
  step.fields?.push({ label: 'Reasons why', text: 'Kept' });
  expect(reasonSource(draft, 0, {}).blocked).toMatch(/reason/i);
  step.fields = [];
  expect(reasonSource(draft, 0, {}).blocked).toMatch(/key points/i);
});

it('binds the verified local attachment to key points, closes the decoded image and rejects invented quantities', async () => {
  const draft = example();
  const photo = new Blob(['synthetic'], { type: 'image/png' });
  const sha256 = await digest(photo);
  draft.steps[0].media = [
    { mime: 'image/png', sha256, size: photo.size, role: 'good', alt: 'Side view' },
  ];
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 60, height: 60, close }));
  const request = reasonSource(draft, 0, { [sha256]: photo });
  const model = local({ kind: 'reason', reason: 'The clip stays aligned.' });
  await expect(explainPhoto(model, signal, request)).resolves.toBe('The clip stays aligned.');
  expect(model.generate).toHaveBeenCalledWith(
    { kind: 'reason', language: 'en', image: photo, keyPoints: 'Seat the clip in its groove.' },
    signal,
  );
  expect(close).toHaveBeenCalledOnce();
  const changed = reasonSource(draft, 0, {
    [sha256]: new Blob(['different'], { type: 'image/png' }),
  });
  await expect(explainPhoto(model, signal, changed)).rejects.toThrow();
  expect(model.generate).toHaveBeenCalledOnce();
  await expect(
    explainPhoto(
      local({ kind: 'reason', reason: 'A 20 mm slot holds the clip.' }),
      signal,
      request,
    ),
  ).rejects.toThrow();
});
