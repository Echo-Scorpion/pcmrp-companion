import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { workbookProblem } from '../excelWorkbook';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { readReport } from './service';
import { exportReport } from './workbook';
import { auditCsv, csvCell } from './auditCsv';
import { day, record, snapshot, task } from './testData';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const { context, contract } = snapshot();
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
  procedures: true,
  supervise: true,
  purchasing: false,
};
const signal = new AbortController().signal;
const reply = (value: object, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify({ context, contract, ...value })),
});
const request = (i: number) => JSON.parse(String(call.mock.calls[i][1]?.body));

const view = { by: 'station' as const, search: '', sid: '' };
const audit = {
  comment: '=DANGER(), "bin"\nLine 2',
  quantity: 2,
  passed: [1],
  resolution: 'Fixed.',
  started_at: day + 'T16:00:04Z',
  planned_seconds: 58,
};
const entry = record({
  record_id: 'R-1',
  task_id: task().task_id,
  due_on: day,
  operator_name: 'Alex',
  failed: [2],
  critical_failed: [2],
  stopped: true,
});
const data = snapshot({ audit_ready: true, records: [entry] });
const detail = snapshot({ ...data, dates: [], records: [{ ...entry, audit }] });
beforeEach(() => {
  vi.clearAllMocks();
  call.mockReset();
});

it('uses only the visible filtered record IDs and retains comments and elapsed time with the original result', async () => {
  call.mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(reply(data));
  const book = await exportReport(owner, {}, data, view, signal);
  expect(workbookProblem(book)).toBeNull();
  expect(request(0)).toMatchObject({
    audit_ids: ['R-1'],
    start_date: data.start_date,
    end_date: data.end_date,
  });
  expect(request(1)).toEqual({ expected_context: context });
  const sheet = book.sheets.find((s) => s.name === 'Activity')!;
  const fields = Object.fromEntries(sheet.columns.map((name, n) => [name, sheet.rows[0][n]]));
  expect(fields).toMatchObject({
    Complied: 'No',
    'Passed steps': '1',
    'Failed steps': '2',
    'Critical failures': '2',
    'Duration (s)': 60,
    'Planned (s)': 58,
    Started: audit.started_at,
    Comment: audit.comment,
    'Signed by': 'Sample signer',
    'Entered operator': 'Alex',
    Serial: '00072',
    Stopped: 'Yes',
  });
  const csv = auditCsv(book);
  expect(csv.charAt(0)).toBe('\uFEFF');
  expect(csv).toContain('"\'=DANGER(), ""bin""\nLine 2"');
  expect(csv).toContain('"00072"');
  expect(csv).toContain('"Overdue · Not started"');
  expect(csv).not.toContain('"Report filters"');
});

it('fails closed for missing run details, misidentified records, partial proof and changed evidence', async () => {
  for (const result of [
    [],
    [entry],
    [{ ...entry, audit, record_id: 'R-x' }],
    [{ ...entry, audit: { ...audit, passed: [2] } }],
    [{ ...entry, audit: { ...audit, started_at: day + 'T17:00:00Z' } }],
  ]) {
    call
      .mockReset()
      .mockResolvedValueOnce(reply({ ...detail, records: result }))
      .mockResolvedValueOnce(reply(data));
    await expect(exportReport(owner, {}, data, view, signal)).rejects.toThrow();
  }
  call.mockReset().mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(reply(snapshot()));
  await expect(exportReport(owner, {}, data, view, signal)).rejects.toThrow(/changed/i);
});

it('fetches an all-history dashboard across both page boundaries and rejects a replay', async () => {
  const all = { ...data, start_date: '2000-01-01' };
  const second = record({ record_id: 'R-2' });
  const initial = { ...all, dates: [], next_page: { source: 'records', offset: 1 } };
  const middle = {
    ...all,
    records: [second],
    dates: [],
    next_page: { source: 'dates', offset: 0 },
  };
  const final = { ...all, records: [] };
  call
    .mockResolvedValueOnce(reply(initial))
    .mockResolvedValueOnce(reply(middle))
    .mockResolvedValueOnce(reply(final));
  const merged = await readReport(owner, { full_history: true }, signal);
  expect(merged.records.map((r) => r.record_id)).toEqual(['R-1', 'R-2']);
  expect(merged.dates).toEqual([task()]);
  expect(request(0)).toMatchObject({ full_history: true, page: { source: 'records', offset: 0 } });
  expect(request(2)).toMatchObject({ page: { source: 'dates', offset: 0 } });
  call.mockResolvedValueOnce(reply(initial)).mockResolvedValueOnce(reply(initial));
  await expect(readReport(owner, { full_history: true }, signal)).rejects.toThrow();
});

it('exports all matching pages of a failed-run drill, excluding unrelated reads and scheduled checks', async () => {
  const rows = Array.from({ length: 103 }, (_, i) => ({ ...entry, record_id: 'R-' + i }));
  const report = snapshot({
    ...data,
    records: [...rows, record({ record_id: 'other', action: 'read' })],
  });
  for (const group of [rows.slice(0, 100), rows.slice(100)])
    call.mockResolvedValueOnce(
      reply({ ...detail, records: group.map((row) => ({ ...row, audit })) }),
    );
  call.mockResolvedValueOnce(reply(report));
  const csv = auditCsv(
    await exportReport(owner, {}, report, { ...view, selected: { metric: 'failed' } }, signal),
  );
  expect(request(0).audit_ids).toHaveLength(100);
  expect(request(1).audit_ids).toEqual(['R-100', 'R-101', 'R-102']);
  expect(csv).toContain('"R-102"');
  expect(csv).not.toMatch(/"other"|"Scheduled checks"/);
});

it('quotes commas and newlines and neutralizes spreadsheet commands even behind Unicode spaces', () => {
  for (const expression of [
    '=A1',
    ' +SUM(1,2)',
    '\t@alert',
    '\u200b-7',
    '\u00a0＝DDE',
    '＠value',
    '－summary',
    '＋formula',
    '\rmessage',
  ])
    expect(csvCell(expression)).toBe('"\'' + expression + '"');
  expect(csvCell('O"Brien, José\nLine 2')).toBe('"O""Brien, José\nLine 2"');
  expect(csvCell(-2)).toBe('"-2"');
  expect(csvCell(null)).toBe('""');
});
