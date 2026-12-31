import { ReceiptCounts } from './sessionWork';
import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import {
  controlledClient,
  ControlledProblem,
  encodeChunk,
  prepareIntake,
  verifiedBytes,
} from './controlledClient';
import {
  designProblem,
  normalizeField,
  outside,
  packAnswers,
  scopeProblem,
} from './controlledModel';
import type { ControlledDetail, ControlledField, ControlledReceipt } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const envelope = { context, contract: 'companion-v1' } as const;
const scope = { part: 'BRACKET', job: 'WO-01', operation: '20', serial: '23' };
it('keeps released identifiers intact with an exact long-name operation fallback', () => {
  const value = 'A'.repeat(255) + 'B';
  const work = { ...scope, operation: 'Operation 1' };
  for (const key of ['part', 'serial', 'order_number', 'bom_revision']) {
    expect(scopeProblem({ ...work, [key]: value }, true, true)).toBeUndefined();
    expect(scopeProblem({ ...work, [key]: value + 'C' }, true, true)).toContain('256');
  }
  expect(scopeProblem({ ...work, operation: 'X'.repeat(121) }, true, true)).toContain('120');
});

const fields: ControlledField[] = [
  {
    key: 'reading',
    label: 'Weld width',
    kind: 'measurement',
    required: true,
    unit: 'mm',
    minimum: '2.501',
  },
  { key: 'confirm', label: 'Reviewed', kind: 'signoff', required: true },
];
const template = {
  code: 'WELD',
  expected_revision: '0',
  scope: {},
  label: 'A',
  title: 'Weld',
  reason: 'New',
  confirmed: true,
  fields,
};
const receipt: ControlledReceipt = { ...envelope, code: 'WELD', revision: '1' };
const issue = { ...receipt, link_id: 'ab52018c-3817-4b07-823a-01077da81d0f', version: '0' };
const pin = { code: receipt.code, revision: '1', scope };
const withdraw = { code: receipt.code, revision: '1', reason: 'Review' };
const signal = new AbortController().signal;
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

it('enforces field design, exact decimal limits, context and fresh draft signoffs', () => {
  expect(designProblem(fields)).toBeUndefined();
  expect(designProblem([...fields, fields[0]])).toContain('distinct');
  expect(designProblem([{ ...fields[0], unit: '' }])).toContain('unit');
  expect(designProblem([{ ...fields[0], maximum: '1' }])).toContain('Minimum');
  expect(designProblem([{ ...fields[0], kind: 'choice', choices: ['Yes', 'YES'] }])).toContain(
    'choices',
  );
  expect(outside(fields[0], '2.50099999')).toBe(true);
  expect(outside(fields[0], '2.5010')).toBe(false);
  expect(
    outside({ ...fields[0], minimum: '999999999999999.00000001' }, '999999999999999.00000000'),
  ).toBe(true);
  expect(normalizeField({ ...fields[0], kind: 'text' })).not.toHaveProperty('minimum');
  expect(packAnswers(fields, { reading: '0', confirm: true }, true)).toEqual([
    { key: 'reading', value: '0' },
  ]);
  expect(packAnswers(fields, { reading: ' 2.5020 ', confirm: true }, false)).toEqual([
    { key: 'reading', value: '2.5020' },
    { key: 'confirm', value: true },
  ]);
  expect(scopeProblem({ ...scope, occurrence: 'L' }, true, true)).toContain('BOM revision');
  expect(scopeProblem({ ...scope, serial: '' }, true, true)).toContain('serial');
  expect(scopeProblem(scope, true, true)).toBeUndefined();
});

it('sends exact context and a command ID only on writes through the signed Companion transport', async () => {
  const docs = controlledClient('documents', context, vi.fn());
  const forms = controlledClient('forms', context, vi.fn());
  for (const client of [docs, forms]) {
    call
      .mockResolvedValueOnce(reply({ ...envelope, items: [], next_offset: null }))
      .mockResolvedValueOnce(reply(issue))
      .mockResolvedValueOnce(reply(receipt));
    expect((await client.list({ scope, view: 'links' }, signal)).items).toEqual([]);
    expect((await client.pin(pin, signal)).link_id).toBe(issue.link_id);
    await client.withdraw(withdraw, signal);
  }
  call
    .mockResolvedValueOnce(reply(receipt))
    .mockResolvedValueOnce(reply({ ...issue, version: '1' }));
  await forms.approveForm(template, signal);
  await forms.respond(
    { link_id: issue.link_id, expected_version: '0', stage: 'draft', answers: [], signed: false },
    signal,
  );
  const requests = call.mock.calls.map(([method, params]) => {
    expect(method).toBe('service.http');
    expect(JSON.parse(String(params?.body)).expected_context).toEqual(context);
    if (String(params?.path).endsWith('/list')) expect(params?.commandId).toBe('');
    else expect(params?.commandId).toMatch(/^[a-f0-9-]{36}$/);
    return params?.path;
  });
  expect(requests).toEqual([
    '/documents/list',
    '/documents/pin',
    '/documents/withdraw',
    '/forms/list',
    '/forms/issue',
    '/forms/withdraw',
    '/forms/approve',
    '/forms/respond',
  ]);
});

it('keeps the same command through an uncertain reply and never silently retries a write', async () => {
  const forms = controlledClient('forms', context, vi.fn());
  call.mockRejectedValueOnce(new Error('local details')).mockResolvedValueOnce(reply(receipt));
  await expect(forms.approveForm(template, signal)).rejects.toThrow('could not confirm');
  expect(call).toHaveBeenCalledTimes(1);
  await forms.approveForm(template, signal);
  expect(call.mock.calls[0][1]?.commandId).toBe(call.mock.calls[1][1]?.commandId);
  call.mockResolvedValueOnce(reply({ error: 'stale_publication' }, 409));
  await expect(forms.approveForm(template, signal)).rejects.toThrow('revision changed');
  expect(call.mock.calls[1][1]?.commandId).not.toBe(call.mock.calls[2][1]?.commandId);
});

it('tracks only outstanding controlled decisions after an uncertain reply and a rejected edit', async () => {
  const confirmed = vi.fn();
  const counts = new ReceiptCounts(confirmed);
  const forms = controlledClient('forms', context, vi.fn(), counts);
  call
    .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
    .mockResolvedValueOnce(reply({ ...receipt, revision: '0' }))
    .mockResolvedValueOnce(reply({ error: 'stale_publication' }, 409))
    .mockResolvedValueOnce(reply({ ...receipt, code: 'NEW-FORM' }));
  const draft = { ...template, code: 'new-form' };
  await expect(forms.approveForm(draft, signal)).rejects.toThrow();
  await expect(forms.approveForm(draft, signal)).rejects.toThrow();
  expect(counts.snapshot()).toBe(1);
  await expect(forms.withdraw(withdraw, signal)).rejects.toThrow(/revision changed/);
  expect(counts.snapshot()).toBe(1);
  expect(confirmed).not.toHaveBeenCalled();
  await forms.approveForm(draft, signal);
  expect(counts.snapshot()).toBe(0);
  expect(confirmed).toHaveBeenCalledOnce();
});

it('never settles an edit with the receipt for a different publication, link or response', async () => {
  const client = controlledClient('forms', context, vi.fn());
  call
    .mockResolvedValueOnce(reply({ ...receipt, code: 'OTHER' }))
    .mockResolvedValueOnce(reply({ ...receipt, revision: '3' }))
    .mockResolvedValueOnce(reply(issue))
    .mockResolvedValueOnce(reply(receipt))
    .mockResolvedValueOnce(
      reply({ ...issue, link_id: 'beec0579-1711-4b28-8d92-03ec862bf605', version: '1' }),
    )
    .mockResolvedValueOnce(reply({ ...issue, version: '2' }));
  const entry = {
    link_id: issue.link_id,
    expected_version: '0',
    stage: 'draft' as const,
    answers: [],
    signed: false,
  };
  await expect(client.approveForm(template, signal)).rejects.toThrow(/unexpected/i);
  await expect(client.approveForm(template, signal)).rejects.toThrow(/unexpected/i);
  await expect(client.withdraw(withdraw, signal)).rejects.toThrow(/unexpected/i);
  await expect(client.pin(pin, signal)).rejects.toThrow(/unexpected/i);
  await expect(client.respond(entry, signal)).rejects.toThrow(/unexpected/i);
  await expect(client.respond(entry, signal)).rejects.toThrow(/unexpected/i);
  expect(call).toHaveBeenCalledTimes(6);
});

it('keeps the command ID and original response version when an interrupted save is deliberately retried', async () => {
  const forms = controlledClient('forms', context, vi.fn());
  const change = {
    link_id: issue.link_id,
    expected_version: '0',
    stage: 'draft' as const,
    answers: [{ key: 'reading', value: '3.250' }],
    signed: false,
  };
  const controller = new AbortController();
  let sent!: () => void;
  const dispatched = new Promise<void>((resolve) => {
    sent = resolve;
  });
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const saved = reply({ ...issue, version: '1' });
  call
    .mockImplementationOnce(async () => {
      sent();
      await delayed;
      return saved;
    })
    .mockResolvedValueOnce(saved);
  const interrupted = expect(forms.respond(change, controller.signal)).rejects.toThrow();
  await dispatched;
  controller.abort();
  finish();
  await interrupted;
  expect(call).toHaveBeenCalledOnce();
  await forms.respond(change, signal);
  const [first, second] = call.mock.calls.map(([, request]) => request!);
  expect(second.commandId).toBe(first.commandId);
  expect(second.body).toBe(first.body);
  expect(JSON.parse(String(second.body)).expected_version).toBe('0');
});

it('rejects contradictory approval status and stale latest evidence but permits exact history', async () => {
  const forms = controlledClient('forms', context, vi.fn());
  const publication = {
    code: 'WELD',
    label: 'A',
    revision: '1',
    latest_revision: '1',
    kind: 'form',
    status: 'current',
  };
  const historical = {
    ...envelope,
    publication,
    definition: { fields },
    link: { link_id: issue.link_id, version: '2', stage: 'correct' },
    entry: { version: '1', stage: 'complete' },
  };
  const target = { link_id: issue.link_id };
  call
    .mockResolvedValueOnce(
      reply({ ...historical, publication: { ...publication, latest_revision: '2' } }),
    )
    .mockResolvedValueOnce(reply(historical))
    .mockResolvedValueOnce(reply(historical));
  await expect(forms.read({ ...target, version: '1' }, signal)).rejects.toThrow(
    'unexpected record',
  );
  await expect(forms.read(target, signal)).rejects.toThrow('unexpected record');
  expect((await forms.read({ ...target, version: '1' }, signal)).entry?.version).toBe('1');
});

it('clears the workspace on denial or a changed service identity, even for reads', async () => {
  const deny = vi.fn();
  const forms = controlledClient('forms', context, deny);
  call
    .mockResolvedValueOnce(reply({ error: 'forbidden' }, 403))
    .mockResolvedValueOnce(
      reply({ ...envelope, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' }, items: [] }),
    )
    .mockResolvedValueOnce(reply({ error: 'context_changed' }, 409));
  await expect(forms.list({}, signal)).rejects.toThrow('Access changed');
  await expect(forms.list({}, signal)).rejects.toThrow('Access changed');
  await expect(
    forms.respond(
      {
        link_id: issue.link_id,
        expected_version: '1',
        stage: 'complete',
        answers: [],
        signed: true,
      },
      signal,
    ),
  ).rejects.toThrow('Access changed');
  expect(deny).toHaveBeenCalledTimes(3);
});

it('chunks selected bytes, keeps names private and verifies the exact retrieved original', async () => {
  const docs = controlledClient('documents', context, vi.fn());
  const file = new File(['%PDF-1.7\n', new Uint8Array(360 * 1024)], 'local-private.pdf', {
    type: 'application/pdf',
  });
  const intake = await prepareIntake(file);
  const progress = vi.fn();
  const original = { ...receipt, file: intake.file, data_base64: encodeChunk(intake.bytes) };
  const parts: Buffer[] = [];
  call.mockImplementation(async (_method, params) => {
    const raw = String(params?.body);
    expect(raw).not.toContain('local-private');
    expect(raw.length).toBeLessThan(256 * 1024);
    const request = JSON.parse(raw);
    if (params?.path === '/documents/upload') {
      const part = Buffer.from(request.data_base64, 'base64');
      parts.push(part);
      return reply({
        ...envelope,
        upload_id: request.upload_id,
        received: request.offset + part.length,
      });
    }
    if (params?.path === '/documents/content') return reply(original);
    expect(params?.path).toEqual('/documents/approve');
    expect(request.sha256).toBe(intake.file.sha256);
    return reply(receipt);
  });
  const { fields: _unused, ...base } = template;
  const value = {
    ...base,
    kind: 'drawing' as const,
    source: 'Engineering' as const,
    sha256: intake.file.sha256,
  };
  const upload_id = await docs.stageFile(intake, signal, progress);
  await docs.approveFile({ ...value, upload_id }, signal);
  expect(progress).toHaveBeenLastCalledWith(100);
  expect(parts.length).toBe(3);
  expect(Buffer.concat(parts).equals(Buffer.from(intake.bytes))).toBe(true);
  const details = {
    publication: { code: 'WELD', revision: '1' },
    definition: { file: intake.file },
  } as ControlledDetail;
  expect((await docs.original(details, signal)).encoded).toBe(original.data_base64);
  await expect(
    verifiedBytes(
      { ...original, data_base64: 'AAAA' + original.data_base64.slice(4) },
      intake.file,
    ),
  ).rejects.toThrow('verification');
  await expect(
    prepareIntake(new File(['<script>'], 'file.pdf', { type: 'application/pdf' })),
  ).rejects.toBeInstanceOf(ControlledProblem);
  await expect(
    prepareIntake(new File(['<svg>'], 'file.svg', { type: 'image/svg+xml' })),
  ).rejects.toBeInstanceOf(ControlledProblem);
  await expect(
    prepareIntake(new File([], 'empty.png', { type: 'image/png' })),
  ).rejects.toBeInstanceOf(ControlledProblem);
});

it.each(['SharePoint', 'Vault'] as const)(
  'requires the exact %s item and version before a new or retained approval can leave the client',
  async (source) => {
    const docs = controlledClient('documents', context, vi.fn());
    const { fields: _unused, ...base } = template;
    const value = { ...base, kind: 'drawing' as const, source, sha256: '0'.repeat(64) };
    const valid = { reference: 'Item 0147', source_version: '004.20' };
    for (const file of [{ upload_id: crypto.randomUUID() }, { reuse_revision: '1' }]) {
      for (const missing of [
        {},
        { reference: 'Item 0147, v004.20' },
        { source_version: '004.20' },
        { ...valid, source_version: ' ' },
        { ...valid, reference: ' ' },
      ]) {
        await expect(docs.approveFile({ ...value, ...file, ...missing }, signal)).rejects.toThrow(
          'source reference and source version',
        );
      }
      for (const unsafe of [
        'https://example.invalid/item',
        'C:/export/file.pdf',
        'api_key=sample',
      ]) {
        await expect(
          docs.approveFile({ ...value, ...file, ...valid, source_version: unsafe }, signal),
        ).rejects.toThrow('internal identifiers');
      }
    }
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValueOnce(reply(receipt));
    await docs.approveFile({ ...value, ...valid, upload_id: crypto.randomUUID() }, signal);
    expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toMatchObject({
      source,
      ...valid,
      label: 'A',
    });
  },
);

it('resumes a video at an acknowledged boundary, keeps bytes out of JSON and verifies streamed content', async () => {
  const size = 180 * 1024;
  const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
  bytes.set([0, 0, 0, 20, 102, 116, 121, 112]);
  bytes[bytes.length - 1] = 42;
  const selected = new File([bytes], 'private workshop.mp4', { type: 'video/mp4' });
  const whole = vi
    .spyOn(selected, 'arrayBuffer')
    .mockRejectedValue(new Error('Unexpected full read'));
  const docs = controlledClient('documents', context, vi.fn());
  const intake = await prepareIntake(selected);
  expect(whole).not.toHaveBeenCalled();
  expect(intake.file.byte_length).toBe(bytes.length);
  const offsets: number[] = [];
  let corrupt = false;
  call.mockImplementation(async (_method, params) => {
    const raw = String(params?.body);
    expect(raw).not.toContain('workshop');
    expect(raw.length).toBeLessThan(256 * 1024);
    const { offset, upload_id, data_base64 } = JSON.parse(raw);
    const part = bytes.slice(offset, offset + size);
    if (params?.path === '/documents/upload') {
      offsets.push(offset);
      expect(Buffer.from(data_base64, 'base64').equals(Buffer.from(part))).toBe(true);
      return reply({
        ...envelope,
        upload_id,
        received: offset + part.length,
        resume_at: offset ? bytes.length : 45 * size,
      });
    }
    expect(params?.path).toBe('/documents/content');
    if (corrupt && offset === 0) part[15] = 39;
    return reply({ ...receipt, file: intake.file, offset, data_base64: encodeChunk(part) });
  });
  const progress = vi.fn();
  await docs.stageFile(intake, signal, progress);
  expect(offsets).toEqual([0, 45 * size]);
  expect(progress).toHaveBeenLastCalledWith(100);
  const details = {
    publication: { code: receipt.code, revision: receipt.revision },
    definition: { file: intake.file },
  } as ControlledDetail;
  const video = await docs.original(details, signal);
  expect(video.blob?.size).toBe(bytes.length);
  expect(await video.blob?.slice(-1).text()).toBe('*');
  expect(video.encoded).toBe('');
  corrupt = true;
  await expect(docs.original(details, signal)).rejects.toThrow('verification');
}, 30000);

it('stops a cancelled video before transferring any more chunks', async () => {
  const control = new AbortController();
  const file = new File(
    [new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), new Uint8Array(380000)],
    'fixture.webm',
  );
  const intake = await prepareIntake(file);
  const docs = controlledClient('documents', context, vi.fn());
  call.mockImplementation(async (_method, params) => {
    const { upload_id } = JSON.parse(String(params?.body));
    return reply({ ...envelope, upload_id, received: 180 * 1024 });
  });
  await expect(docs.stageFile(intake, control.signal, () => control.abort())).rejects.toMatchObject(
    { name: 'AbortError' },
  );
  expect(call).toHaveBeenCalledTimes(1);
});
