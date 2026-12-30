import { expect, it, vi } from 'vitest';
import type { ProcedureLogEntry, ProcedureResponse } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { activityWorkbook } from './sopActivity';
import { saveExcel } from './excelWorkbook';
import { sidecarCall } from '../hooks/useSidecar';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
vi.mock('./leanClient', () => ({ lean: { log: vi.fn(), procedure: vi.fn() } }));
const context = { instance_id: '1', actor_sid: 'test' };
const owner = { context, valid: () => true } as LeanOwner;
const entry: ProcedureLogEntry = {
  record_id: 'R1',
  actor: 'test',
  revision: '3',
  recorded_at: '2026-12-24T11:12:13Z',
  started_at: '2026-12-24T11:11:03Z',
  action: 'run',
  operation: 'Fit',
  serial: '00013',
  step: null,
  job: '00004',
  quantity: 2,
  operator_name: 'Operator',
  answers: [
    {
      step: 1,
      value: '14.020',
      comment: 'Gap',
      evidence: { sha256: 'a'.repeat(64), size: 78, mime: 'image/png', role: 'show', alt: 'Gauge' },
    },
  ],
  critical_failed: [1],
  failed: [1],
  note: 'Remove clip',
  resolution: null,
  resolved_at: null,
  resolved_by: null,
  language: 'es',
};
const page = { contract: 'companion-v1' as const, context, entries: [entry], next_offset: null };
const detail = {
  content: {
    procedure_id: 'SOP1',
    language: 'es',
    steps: [
      {
        title: 'Medir',
        critical: true,
        check: { kind: 'measure', maximum: '14', minimum: '12', unit: 'mm' },
      },
    ],
  },
  selected: { revision: '3', status: 'approved' },
} as ProcedureResponse;

it('exports the original measurement precision, proof reference and person separately from the signer', async () => {
  vi.mocked(lean.log).mockResolvedValue(page);
  vi.mocked(lean.procedure).mockResolvedValue(detail);
  const book = await activityWorkbook(
    owner,
    { procedure_id: 'SOP1' },
    new AbortController().signal,
  );
  expect(book.sheets[0].rows[0]).toEqual(
    expect.arrayContaining(['00004', '00013', 'Operator', 'test', 70, 2, 'Open hold']),
  );
  expect(book.sheets[1].rows[0]).toEqual(
    expect.arrayContaining([
      'Medir',
      '14.020',
      'mm',
      '12',
      '14',
      'Gap',
      'Gauge',
      'a'.repeat(64),
      'Failed',
    ]),
  );
  vi.mocked(sidecarCall).mockResolvedValue({ saved: true });
  await expect(saveExcel(book)).resolves.toBe(true);
  expect(sidecarCall).toHaveBeenCalledWith('service.export-excel', book);
});
it('refuses to mix an old page with a new resolution', async () => {
  vi.mocked(lean.log)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, entries: [{ ...entry, resolution: 'Changed' }] });
  vi.mocked(lean.procedure).mockResolvedValue(detail);
  await expect(
    activityWorkbook(owner, { procedure_id: 'SOP1' }, new AbortController().signal),
  ).rejects.toThrow('changed');
});
