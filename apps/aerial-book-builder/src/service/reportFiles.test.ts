import { beforeEach, expect, it, vi } from 'vitest';
import type { ReportWorkResponse } from './generated/types.gen';
import { reportFileAction, reportSelection } from './reportFiles';
import { sidecarCall } from '../hooks/useSidecar';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const job: ReportWorkResponse = {
  contract: 'companion-v1',
  context: {
    instance_id: '11111111-1111-1111-1111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  job_id: '1'.repeat(32),
  operation: 'generate',
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
  business_date: '2026-11-04',
  state: 'completed',
  state_revision: '3',
  error: null,
  table: null,
  reviewed: null,
  pdf: {
    preparation_id: '2'.repeat(32),
    source: { last_load: null, is_stale: false, offline: false },
    artifact: {
      version: 1,
      artifact_id: '3'.repeat(32),
      sha256: 'b'.repeat(64),
      byte_length: 123,
      page_count: 1,
      page_sizes: [[612, 792]],
    },
  },
};
beforeEach(() => call.mockReset());

it('captures only owned Report metadata with no shared mutable rows or paths', () => {
  const input = structuredClone(job);
  Object.assign(input.pdf!, { server_path: 'private', replacement_bytes: 'unsafe' });
  const selected = reportSelection(input);
  expect(Object.keys(selected).sort()).toEqual(['artifact', 'context', 'job_id']);
  expect(selected).toEqual({
    context: job.context,
    job_id: job.job_id,
    artifact: job.pdf!.artifact,
  });
  input.pdf!.artifact.page_sizes[0][0] = 999;
  input.context.actor_sid = 'S-1-5-21-1-2-3-1002';
  expect(selected.artifact.page_sizes).toEqual([[612, 792]]);
  expect(selected.context).toEqual(job.context);
  expect(call).not.toHaveBeenCalled();
});

it.each([
  { ...job, state: 'running' },
  { ...job, operation: 'table' },
  { ...job, error: 'generation_failed' },
  { ...job, job_id: '0'.repeat(32) },
  { ...job, pdf: null },
  {
    ...job,
    pdf: { ...job.pdf, artifact: { ...job.pdf!.artifact, byte_length: 64 * 1024 * 1024 + 1 } },
  },
  { ...job, pdf: { ...job.pdf, artifact: { ...job.pdf!.artifact, page_count: 2 } } },
  { ...job, pdf: { ...job.pdf, artifact: { ...job.pdf!.artifact, page_sizes: [[NaN, 792]] } } },
])('rejects an unusable original before native dispatch %#', (input) => {
  expect(() => reportSelection(input as ReportWorkResponse)).toThrow();
  expect(call).not.toHaveBeenCalled();
});

it('uses native Save cancellation as a finite outcome without a replacement call', async () => {
  call.mockResolvedValueOnce({ saved: false });
  const selected = reportSelection(job);
  expect(await reportFileAction('save', selected)).toBe(false);
  expect(call).toHaveBeenCalledExactlyOnceWith('service.report.save', selected);
});

it.each([
  ['download', { available: false }],
  ['open', { launched: true, path: 'unsafe' }],
  ['save', { saved: 'true' }],
  ['status', null],
] as const)('rejects a malformed %s receipt without retry', async (action, response) => {
  call.mockResolvedValueOnce(response);
  await expect(reportFileAction(action, reportSelection(job))).rejects.toThrow('invalid receipt');
  expect(call).toHaveBeenCalledTimes(1);
});

it('preserves a native failure without repeating the file action', async () => {
  call.mockRejectedValueOnce('Native file action is still running');
  await expect(reportFileAction('download', reportSelection(job))).rejects.toBe(
    'Native file action is still running',
  );
  expect(call).toHaveBeenCalledTimes(1);
});
