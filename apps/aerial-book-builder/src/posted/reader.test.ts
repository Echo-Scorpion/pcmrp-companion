import { expect, it, vi } from 'vitest';
import { destination, fetchGuide, verifiedFile } from './reader';

const token = 'C'.repeat(32);
const view = { token, view: 'steps' } as const;
const send = (value: object) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
  );
const signal = new AbortController().signal;
const one = {
  status: 'steps',
  title: 'Measure',
  procedure_id: 'INS-10',
  language: 'en',
  languages: ['en'],
  revision: '1',
  steps: [{ title: 'Clamp', instruction: 'Check', expected: 'Seated' }],
};

it('accepts only exact printed fragments', () => {
  for (const kind of ['steps', 'folder', 'pdf']) {
    expect(destination('#' + kind + '=' + token)).toEqual({ token, view: kind });
  }
  for (const key of [
    '',
    'steps=' + token,
    '#folder=x',
    '#steps=' + token + '?x',
    '#pdf=' + token + '&other=no',
    '#status=' + token,
    '#file=' + token,
    '#steps=' + token.toLowerCase(),
    '#steps=' + token + '%20',
  ])
    expect(destination(key)).toBeNull();
});
it('keeps access in the body with no employee sign-in or URL parameters', async () => {
  const request = send(one);
  expect(await fetchGuide(view, signal, request)).toEqual(one);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    '/posted/api/view',
    expect.objectContaining({
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify(view),
    }),
  );
});
it('declines wrong revisions, other data and ambiguous output', async () => {
  for (const response of [
    { ...one, revision: '2' },
    { ...one, language: 'es' },
    { ...one, steps: [] },
    { ...one, status: 'folder' },
    { ...one, steps: [{ ...one.steps[0], link: {} }] },
  ])
    await expect(
      fetchGuide({ ...view, revision: '1', language: 'en' }, signal, send(response)),
    ).rejects.toThrow();
  expect(await fetchGuide(view, signal, send({ status: 'password' }))).toEqual({
    status: 'password',
  });
});
it('rejects a redirected or invalid media reply', async () => {
  const content = {
    status: 'media',
    mime: 'image/png',
    sha256: 'a'.repeat(64),
    data: 'AQID',
  } as const;
  await expect(verifiedFile(content, content.mime, 3)).rejects.toThrow();
  await expect(verifiedFile(content, 'video/webm', 3)).rejects.toThrow();
  await expect(
    fetchGuide(view, signal, async () => new Response('private server detail', { status: 404 })),
  ).rejects.toThrow(/unavailable/);
});
