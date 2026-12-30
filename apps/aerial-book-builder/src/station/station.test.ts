import { describe, expect, it, vi } from 'vitest';
import { ticket, trainingAddress, readLink, mark, deadline } from './keys';
import { openTraining, StationProblem } from './requests';

const secret = 'C8DED02EE5B955A2976DFEC462D38F3A';
const room = '018A38F7A6433F00CCE814E622A83226';
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '22222222-2222-4222-8222-222222222222',
};
const body = { contract: 'companion-v1', context };
const response = (data: object, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

it('never accepts a station key, staff label, URL or truncated QR as a private lesson', async () => {
  expect(ticket(' LEARN/' + secret + ' ', 'LEARN')).toBe(secret);
  expect(ticket(secret.match(/.{4}/g)!.join('-').toLowerCase(), 'LEARN')).toBe(secret);
  for (const raw of [
    'DESK/' + secret,
    'TR/0123456789AB',
    'LEARN/' + secret + 'x',
    secret.slice(1),
    'https://example.com/#lesson=' + secret,
    'LEARN/' + secret + '\nnext',
  ])
    expect(ticket(raw, 'LEARN')).toBeNull();
  expect(await mark(secret)).toMatch(/^[a-f0-9]{64}$/);
  expect(await mark(room)).not.toBe(await mark(secret));
});

it('isolates desk and lesson links, accepts only a configured TLS origin and never embeds a name or id', () => {
  const link = trainingAddress('https://school.example:8443', 'LEARN', secret);
  expect(link).toBe('https://school.example:8443/training/#lesson=' + secret);
  expect(readLink(new URL(link!).hash)).toEqual({ lesson: secret });
  expect(readLink('#desk=' + secret + '&lesson=' + secret)).toBeNull();
  expect(readLink('#redirect=https://example.invalid')).toBeNull();
  for (const invalid of [
    '',
    undefined,
    'file:///c:/practice',
    'http://localhost',
    'https://foo@school.example',
    'https://school.example/users',
    'https://school.example?query',
    'https://school.example#x',
    'https://school.example/../',
  ])
    expect(trainingAddress(invalid, 'DESK', room)).toBeNull();
});
it('keeps a personal course separate from both paired credentials', () => {
  expect(ticket('PERSONAL/' + secret, 'LEARN')).toBeNull();
  expect(ticket('PERSONAL/' + secret, 'DESK')).toBeNull();
  expect(ticket('LEARN/' + secret, 'PERSONAL')).toBeNull();
  expect(readLink('#personal=' + secret)).toEqual({ personal: secret });
  expect(readLink('#personal=' + secret + '&desk=' + room)).toBeNull();
  expect(trainingAddress('https://staff.example', 'PERSONAL', secret)).toBe(
    'https://staff.example/training/#personal=' + secret,
  );
});
it('keeps idle time bounded and measures elapsed time including a suspended window', () => {
  expect(deadline(0, 0)).toBe(120_000);
  expect(deadline(30000, 60)).toBe(90000);
  expect(deadline(4, 9000)).toBe(120004);
});

describe('station web requests', () => {
  it('refuses altered or mismatched bytes even when the response repeats the expected identifier', async () => {
    const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    const picture = { ...body, sha256, mime: 'image/png', data: 'YWJj' };
    const api = vi
      .fn()
      .mockResolvedValueOnce(response(body))
      .mockResolvedValueOnce(response(picture))
      .mockResolvedValueOnce(response({ ...picture, data: 'YWJk' }));
    const signal = new AbortController().signal;
    const site = await openTraining(signal, api);
    const query = { station: room, ticket: secret, skill_id: 'SAW', sha256 };
    await expect(site.media(query, signal)).resolves.toMatchObject(picture);
    await expect(site.media(query, signal)).rejects.toMatchObject({ locked: true });
  });
  it('accepts an account-only personal assignment and refuses it under a shared station key', async () => {
    const lesson = {
      ...body,
      assignment: { code: '112233445566' },
      course: { sections: [] },
      results: [],
    };
    const api = vi
      .fn()
      .mockResolvedValueOnce(response(body))
      .mockResolvedValueOnce(response(lesson))
      .mockResolvedValueOnce(response(lesson))
      .mockResolvedValueOnce(
        response({ ...lesson, assignment: { ...lesson.assignment, archived: true } }),
      );
    const signal = new AbortController().signal;
    const site = await openTraining(signal, api);
    const personal = { ticket: secret, station: 'PERSONAL' };
    await expect(site.lesson(personal, signal)).resolves.toMatchObject(lesson);
    await expect(site.lesson({ ticket: secret, station: room }, signal)).rejects.toMatchObject({
      locked: true,
    });
    await expect(site.lesson(personal, signal)).rejects.toMatchObject({ locked: true });
  });
  it('sends secrets only in a constrained POST body and remembers the signed host context', async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce(response(body))
      .mockResolvedValueOnce(
        response({
          ...body,
          assignment: { station_pass: true, code: '112233445566' },
          course: { sections: [] },
          results: [],
        }),
      );
    const signal = new AbortController().signal;
    const site = await openTraining(signal, api);
    await site.lesson({ ticket: secret, station: room }, signal);
    expect(api.mock.calls.map((c) => c[0])).toEqual([
      '/training/api/session',
      '/training/api/lesson',
    ]);
    expect(api.mock.calls[0][1].body).toBe('{}');
    const options = api.mock.calls[1][1];
    expect(options).toMatchObject({
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'same-origin',
    });
    expect(JSON.parse(options.body)).toEqual({
      expected_context: context,
      ticket: secret,
      station: room,
    });
  });
  it('never repeats an uncertain submission or silently accepts a result from a different account', async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce(response(body))
      .mockResolvedValueOnce(response({ error: 'capacity' }, 503))
      .mockResolvedValueOnce(response({ ...body, context: { ...context, actor_sid: 'changed' } }));
    const signal = new AbortController().signal;
    const site = await openTraining(signal, api);
    const auth = { station: room, ticket: secret };
    const command = crypto.randomUUID();
    const values = {
      ...auth,
      code: 'F01122889C32',
      skill_id: 'TOOLS',
      expected_version: '1',
      confirmed: true as const,
    };
    await expect(site.answer(values, command, signal)).rejects.toMatchObject({ uncertain: true });
    expect(api).toHaveBeenCalledTimes(2);
    expect(new Headers(api.mock.calls[1][1].headers).get('X-PCMRP-Command-Id')).toBe(command);
    await expect(site.lesson(auth, signal)).rejects.toMatchObject({ locked: true });
  });
  it('clears invalid or revoked passes without returning an internal error or logged identity', async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce(response(body))
      .mockResolvedValueOnce(response({ error: 'lean_missing', private: room }, 409));
    const signal = new AbortController().signal;
    const site = await openTraining(signal, api);
    const reason = await site.lesson({ station: room, ticket: secret }, signal).catch((e) => e);
    expect(reason).toBeInstanceOf(StationProblem);
    expect(reason.locked).toBe(true);
    expect(reason.message).not.toContain(room);
  });
});
