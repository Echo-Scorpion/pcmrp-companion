import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { controlledClient } from './controlledClient';
import { ReceiptCounts } from './sessionWork';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const signal = new AbortController().signal;
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const envelope = { contract: 'companion-v1', context };
const link_id = '11111111-1111-4111-8111-111111111112';
const otherId = '11111111-1111-4111-8111-111111111113';
const publication = {
  code: 'FI-07',
  label: 'A',
  revision: '1',
  latest_revision: '1',
  kind: 'form',
  status: 'current',
};

function reply(data: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
  };
}

beforeEach(() => {
  call.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No browser networking');
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('counts one acknowledged form action across explicit retries of every response stage', async () => {
  for (const stage of ['draft', 'complete', 'correct'] as const) {
    for (const version of [1n, 9n, 9007199254740993n]) {
      call.mockClear();
      const confirmed = vi.fn();
      const counts = new ReceiptCounts(confirmed);
      const forms = controlledClient('forms', context, vi.fn(), counts);
      const body = {
        link_id,
        stage,
        expected_version: String(version),
        signed: stage !== 'draft',
        answers: [{ key: 'gauge', value: '2.0000' }],
        reason: stage === 'correct' ? 'Rechecked' : '',
      };
      const receipt = {
        ...envelope,
        link_id,
        code: publication.code,
        revision: '1',
        version: String(version + 1n),
      };
      call
        .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
        .mockResolvedValueOnce(reply({ ...receipt, link_id: otherId }))
        .mockResolvedValueOnce(reply({ ...receipt, version: String(version + 2n) }))
        .mockResolvedValueOnce(reply(receipt));
      for (let attempt = 1; attempt <= 3; attempt++) {
        await expect(forms.respond(body, signal)).rejects.toThrow();
        expect(call).toHaveBeenCalledTimes(attempt);
        expect(counts.snapshot()).toBe(1);
        expect(confirmed).not.toHaveBeenCalled();
      }
      await expect(forms.respond(body, signal)).resolves.toEqual(receipt);
      expect(counts.snapshot()).toBe(0);
      expect(confirmed).toHaveBeenCalledOnce();
      const commands = call.mock.calls.map(([, request]) => request!);
      expect(commands).toHaveLength(4);
      expect(new Set(commands.map((r) => r.commandId)).size).toBe(1);
      expect(commands[0].commandId).toMatch(/^[a-f0-9-]{36}$/);
      for (const command of commands) {
        expect(command.path).toBe('/forms/respond');
        expect(JSON.parse(String(command.body))).toEqual({ ...body, expected_context: context });
      }
    }
  }
});

it('accepts only the requested issued version and invalidates form access on an owner or instance change', async () => {
  for (const version of ['1', '2', '3']) {
    const record = {
      ...envelope,
      publication,
      definition: {
        fields: [{ key: 'finish', kind: 'pass_fail', label: 'Surface', required: true }],
      },
      link: { link_id, version: '3', stage: 'correct' },
      entry: {
        version,
        stage: version === '1' ? 'draft' : version === '2' ? 'complete' : 'correct',
      },
    };
    const selection = { link_id, version };
    const deny = vi.fn();
    const forms = controlledClient('forms', context, deny);
    call.mockResolvedValueOnce(reply(record));
    await expect(forms.read(selection, signal)).resolves.toMatchObject(record);
    for (const mismatch of [
      { link: { ...record.link, link_id: otherId } },
      { entry: { ...record.entry, version: version === '1' ? '2' : '1' } },
      { definition: { fields: [] } },
      { publication: { ...publication, latest_revision: '2' } },
    ]) {
      call.mockResolvedValueOnce(reply({ ...record, ...mismatch }));
      await expect(forms.read(selection, signal)).rejects.toThrow(/unexpected/i);
      expect(deny).not.toHaveBeenCalled();
    }
    for (const changed of [{ actor_sid: 'S-1-5-21-1-2-3-1002' }, { instance_id: otherId }]) {
      const changedClient = controlledClient('forms', context, deny);
      call.mockResolvedValueOnce(reply({ ...record, context: { ...context, ...changed } }));
      await expect(changedClient.read(selection, signal)).rejects.toThrow(/Access changed/);
      expect(deny).toHaveBeenCalledOnce();
      deny.mockClear();
    }
  }
});
