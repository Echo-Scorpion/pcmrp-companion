import { Buffer } from 'node:buffer';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { controlledClient } from '../controlledClient';
import { draftFor } from './draft';
import { confirmRow, editRow, historyProblem, type Row } from './queue';
import { approveFiles, checkFiles, recover, prepareRevision } from './approval';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const client = controlledClient('documents', context, vi.fn());
const signal = new AbortController().signal;
const upload = '11111111-1111-4111-8111-111111111122';

function reply(data: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: Buffer.from(
      JSON.stringify({ context, contract: 'companion-v1', ...data }),
    ).toString('base64'),
  };
}

function row(code: string, hash = 'a'): Row {
  const name = code + '-B.pdf';
  return {
    id: code,
    name,
    selected: true,
    intake: {
      file: { media_type: 'application/pdf', sha256: hash.repeat(64), byte_length: 10 },
      bytes: new Uint8Array(10),
    },
    draft: { ...draftFor(name), reason: 'Wider guard for the new fixture.' },
  };
}
function record(file: Row, label = 'A') {
  const { code, kind, title, reason } = file.draft;
  return {
    link: null,
    entry: null,
    publication: {
      code,
      kind,
      title,
      reason,
      label,
      revision: '1',
      latest_revision: '1',
      latest_label: label,
      status: 'current',
      scope: {},
      withdrawn: null,
      approved: { sid: context.actor_sid, name: 'Lee', at: '2026-01-01T00:00:00Z' },
    },
    card: { file: file.intake!.file, work_count: 1, source: 'Engineering' },
    definition: {
      file: file.intake!.file,
      pages: 1,
      source: 'Engineering',
      reference: null,
      source_version: null,
      instructions: '',
      fields: [],
    },
  };
}
const history = (...items: ReturnType<typeof record>[]) => reply({ items, next_offset: null });
const ready = (draft: Row) =>
  confirmRow({ ...draft, upload, history: { labels: [] }, seen: { pages: [1], total: 1 } }, false);
beforeEach(() => {
  call.mockReset();
});

it('finds the same original in history without re-uploading, including after a fresh sign-in', async () => {
  const file = row('DW-1');
  const older = record(file);
  Object.assign(older.publication, {
    latest_revision: '2',
    latest_label: 'C',
    status: 'superseded',
  });
  const newer = record(row('DW-1', 'b'), 'C');
  Object.assign(newer.publication, { revision: '2', latest_revision: '2' });
  call.mockResolvedValueOnce(history(newer, older));
  let result = file;
  await checkFiles(client, [file], signal, (r) => (result = r));
  expect(result.history?.matching?.publication.revision).toBe('1');
  expect(result.selected).toBe(false);
  expect(result.upload).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(1);
});

it('waits for file validation before preview and preserves a valid upload when its neighbor fails', async () => {
  const files = [row('DW-40'), row('DW-41', 'b')];
  const update = (r: Row) => {
    files[files.findIndex((file) => file.id === r.id)] = r;
  };
  call
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(reply({ error: 'invalid_original' }, 422))
    .mockImplementationOnce(async (_, request) => {
      expect(files.every((file) => !file.upload)).toBe(true);
      const { upload_id, file } = JSON.parse(String(request?.body));
      return reply({ upload_id, received: file.byte_length });
    });
  await checkFiles(client, files, signal, update);
  expect(files[0].upload).toBeUndefined();
  expect(files[0].error).toMatch(/PDF/);
  expect(files[1].upload).toBeTruthy();
  expect(files[1].approval).toBeUndefined();
  const prior = files[1].upload;
  files[0] = { ...files[0], selected: false };
  call.mockResolvedValueOnce(history());
  await checkFiles(client, files, signal, update);
  expect(files[1].upload).toBe(prior);
  expect(call.mock.calls.map(([, r]) => r?.path)).toEqual([
    '/documents/list',
    '/documents/list',
    '/documents/upload',
    '/documents/upload',
    '/documents/list',
  ]);
});

it('requires explicit replacement of the exact current revision and blocks a repeated label or withdrawal', async () => {
  const file = row('DW-2');
  const previous = record(row('DW-2', 'b'));
  previous.definition.instructions = 'Wear gloves';
  Object.assign(previous.definition, {
    source: 'Vault',
    reference: 'PART-107',
    source_version: '005',
  });
  previous.publication.scope = { part: '123' };
  call.mockResolvedValueOnce(history(previous)).mockResolvedValueOnce(reply(previous));
  let result = file;
  await checkFiles(client, [file], signal, (r) => (result = r));
  expect(historyProblem(result)).toMatch(/in use/i);
  expect(result.upload).toBeUndefined();
  result = await prepareRevision(client, result, signal);
  expect(result).toMatchObject({
    replacing: '1',
    draft: {
      scope: { part: '123' },
      instructions: 'Wear gloves',
      source: 'Vault',
      reference: 'PART-107',
      sourceVersion: '',
    },
  });
  expect(editRow(result, { code: 'DW-23' }).draft).toEqual({ ...file.draft, code: 'DW-23' });
  expect(historyProblem(result)).toBeUndefined();
  expect(historyProblem({ ...result, draft: { ...result.draft, label: 'A' } })).toMatch(/label/i);
  previous.publication.status = 'withdrawn';
  Object.assign(previous.publication, { withdrawn: previous.publication.approved });
  call.mockResolvedValueOnce(history(previous));
  await checkFiles(client, [result], signal, (r) => (result = r));
  expect(historyProblem(result)).toMatch(/withdrawn/i);
  expect(result.replacing).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(3);
});

it('rechecks every number before the first approval and stops for a late conflict in the last row', async () => {
  const first = ready(row('DW-3'));
  const last = ready(row('DW-4', 'b'));
  call.mockResolvedValueOnce(history()).mockResolvedValueOnce(history(record(row('DW-4', 'c'))));
  let result = last;
  await expect(
    approveFiles(client, [first, last], false, signal, (r) => (result = r)),
  ).rejects.toThrow(/check/i);
  expect(result.approval).toBeUndefined();
  expect(call.mock.calls.map(([, request]) => request?.path)).toEqual([
    '/documents/list',
    '/documents/list',
  ]);
});

it('retries exactly the uncertain command, leaving earlier receipts and subsequent files alone', async () => {
  const files = [ready(row('DW-5')), ready(row('DW-6', 'b')), ready(row('DW-7', 'c'))];
  const update = (item: Row) => {
    files[files.findIndex((r) => r.id === item.id)] = item;
  };
  call
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(reply({ code: 'DW-5', revision: '1' }))
    .mockResolvedValueOnce(reply(record(files[0], 'B')))
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(approveFiles(client, files, false, signal, update)).rejects.toThrow();
  expect(files[0].verified?.publication.code).toBe('DW-5');
  expect(files[1].pending).toBe(true);
  expect(files[2].receipt).toBeUndefined();
  const other = controlledClient(
    'documents',
    { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' },
    vi.fn(),
  );
  await expect(recover(other, files[1], signal, update)).rejects.toThrow(/original approval/i);
  call
    .mockResolvedValueOnce(reply({ code: 'DW-6', revision: '1' }))
    .mockResolvedValueOnce(reply(record(files[1], 'B')));
  await recover(client, files[1], signal, update);
  expect(files[1].verified?.publication.code).toBe('DW-6');
  const requests = call.mock.calls
    .filter(([, r]) => r?.path === '/documents/approve')
    .map(([, r]) => r!);
  expect(requests).toHaveLength(3);
  expect(requests[1].commandId).toBeTruthy();
  expect(requests[1].commandId).toBe(requests[2].commandId);
  expect(requests[1].body).toBe(requests[2].body);
  expect(requests[0].commandId).not.toBe(requests[1].commandId);
});

it('rechecks a replacement for withdrawal after earlier rows finish', async () => {
  const first = ready(row('DW-12'));
  const last = row('DW-13', 'c');
  const original = record(row('DW-13', 'b'));
  const withdrawn = record(row('DW-13', 'b'));
  Object.assign(withdrawn.publication, {
    withdrawn: withdrawn.publication.approved,
    status: 'withdrawn',
  });
  let item = last;
  const update = (r: Row) => {
    if (r.id === last.id) item = r;
  };
  call.mockResolvedValueOnce(history(original)).mockResolvedValueOnce(reply(original));
  await checkFiles(client, [last], signal, update);
  item = await prepareRevision(client, item, signal);
  item = confirmRow({ ...item, upload, seen: { pages: [1], total: 1 } }, false);
  expect(item.approval?.expected_revision).toBe('1');
  call
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(history(original))
    .mockResolvedValueOnce(reply({ code: 'DW-12', revision: '1' }))
    .mockResolvedValueOnce(reply(record(first, 'B')))
    .mockResolvedValueOnce(history(withdrawn));
  await expect(approveFiles(client, [first, item], false, signal, update)).rejects.toThrow(
    /check/i,
  );
  expect(item.approval).toBeUndefined();
  expect(historyProblem(item)).toMatch(/withdrawn/);
  expect(
    call.mock.calls.filter(([, request]) => request?.path === '/documents/approve'),
  ).toHaveLength(1);
});

it('keeps a receipt through interruption and refuses mismatched evidence without resending approval', async () => {
  let file = ready(row('DW-8'));
  const stop = new AbortController();
  call
    .mockResolvedValueOnce(history())
    .mockResolvedValueOnce(reply({ code: 'DW-8', revision: '1' }));
  await expect(
    approveFiles(client, [file], false, stop.signal, (r) => {
      file = r;
      if (r.receipt) stop.abort();
    }),
  ).rejects.toThrow();
  expect(file.receipt?.code).toBe('DW-8');
  expect(file.verified).toBeUndefined();
  const update = (r: Row) => (file = r);
  const different = record(row('DW-8', 'd'), 'B');
  call.mockResolvedValueOnce(reply(different));
  await expect(recover(client, file, signal, update)).rejects.toThrow(/match/i);
  expect(file.verified).toBeUndefined();
  call.mockResolvedValueOnce(reply(record(file, 'B')));
  await recover(client, file, signal, update);
  expect(file.verified?.publication.label).toBe('B');
  expect(call.mock.calls.map(([, r]) => r?.path)).toEqual([
    '/documents/list',
    '/documents/approve',
    '/documents/detail',
    '/documents/detail',
  ]);
});
