import { expect, it } from 'vitest';
import { newProcedure } from '../service/procedureWork';
import { keepReferenced, normalized } from './draft';

it('clears a removed or incorrect thumbnail and keeps files still used on another step', () => {
  const file = new Blob(['demo']);
  const media = {
    mime: 'image/jpeg' as const,
    size: 4,
    sha256: 'a'.repeat(64),
    role: 'show' as const,
    alt: 'Example',
  };
  const draft = newProcedure({});
  const step = { ...draft.steps[0], media: [media] };
  const files = { [media.sha256]: file, unused: file };
  const content = {
    ...draft,
    thumbnail_sha256: media.sha256,
    steps: [step, { ...step, media: [{ ...media, role: 'bad' as const }] }],
  };
  expect(keepReferenced(content, files).files).toEqual({ [media.sha256]: file });
  expect(
    keepReferenced({ ...content, steps: [content.steps[1]] }, files).content.thumbnail_sha256,
  ).toBeUndefined();
  expect(keepReferenced({ ...content, steps: draft.steps }, files).files).toEqual({});
});
it('shows the same trimmed tags, language and warnings on review and save', () => {
  const draft = newProcedure({});
  const content = normalized(
    {
      ...draft,
      procedure_id: ' wi-3 ',
      language: 'es',
      steps: [{ ...draft.steps[0], instruction: ' Usar  0.5 mm. ', warning: ' No quitar. ' }],
    },
    ' Norte, Banco, ',
  );
  expect(content).toMatchObject({
    procedure_id: 'WI-3',
    tags: ['Norte', 'Banco'],
    steps: [{ instruction: 'Usar  0.5 mm.', warning: 'No quitar.' }],
  });
});
