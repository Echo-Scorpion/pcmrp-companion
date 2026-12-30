import { describe, expect, it, vi } from 'vitest';
import { releaseReceiptFromHistory, waitForBomRelease } from './bomReleaseConfirmation';
import type { BomAuditEvent, ReviewQueueEntry } from './generated/types.gen';

const entry: ReviewQueueEntry = {
  parent_part_number: 'MOUNT',
  source_revision: 'A',
  revision: 3,
  revision_label: '2',
  description: 'Oil filter mount',
  status: 'approved',
  reason: 'Replace flat stock with plate',
  release_due: true,
  effective_date: '2026-12-09',
  serial_scope: '',
  source_fingerprint: 'a'.repeat(64),
  submission_id: '056eb3aa-139d-49f8-9769-8702453f1871',
  submitted_at: '2026-12-09T10:00:00.100001+00:00',
  submitted_by: 'Engineering',
};

const operation = '39abdc2f-a3cb-50dd-97ea-a5f20bb027be';
const otherOperation = 'bea556c6-fb24-5bac-b833-9b8ba23629c0';
const submit: BomAuditEvent = {
  action: 'submit',
  status: 'submitted',
  actor_sid: 'S-1-5-21-1-2-3-1001',
  source_revision: entry.source_revision,
  revision: entry.revision,
  reason: entry.reason,
  saved_at: entry.submitted_at,
  effective_date: entry.effective_date,
  serial_scope: entry.serial_scope,
};
const approve: BomAuditEvent = {
  ...submit,
  action: 'approve',
  status: 'approved',
  reason: 'Approved proposed change',
  saved_at: '2026-12-09T10:00:01+00:00',
};
const queued: BomAuditEvent = {
  ...approve,
  action: 'release_queued',
  operation_id: operation,
  effective_date: null,
  reason: 'Send approved BOM to pc/MRP',
  saved_at: '2026-12-09T10:00:02+00:00',
};
const result: BomAuditEvent = {
  ...queued,
  action: 'release_result',
  release_outcome: 'verified',
  saved_at: '2026-12-09T10:00:03+00:00',
};
const verified: BomAuditEvent = {
  ...approve,
  action: 'verify',
  status: 'verified',
  operation_id: operation,
  saved_at: '2026-12-09T10:00:03.000001+00:00',
};

describe('the native release receipt for the selected submission', () => {
  it('recovers a committed release after its reply is lost', () => {
    expect(releaseReceiptFromHistory(entry, [verified, result, queued, approve, submit])).toEqual({
      operationId: operation,
      status: 'verified',
    });
  });

  it('accepts either form of native verification for the queued operation', () => {
    for (const confirmation of [result, verified]) {
      expect(
        releaseReceiptFromHistory(entry, [confirmation, queued, approve, submit], operation),
      ).toEqual({
        operationId: operation,
        status: 'verified',
      });
    }
  });

  it('uses the most recent result when the same operation is reconciled', () => {
    const firstResult = {
      ...result,
      release_outcome: 'not_confirmed',
      saved_at: '2026-12-09T10:00:02.500000+00:00',
    };
    expect(
      releaseReceiptFromHistory(entry, [result, firstResult, queued, approve, submit]),
    ).toEqual({
      operationId: operation,
      status: 'verified',
    });
  });

  it.each(['retryable', 'conflict', 'readback_mismatch', 'not_confirmed'])(
    'retains the recorded %s outcome',
    (outcome) => {
      const events = [{ ...result, release_outcome: outcome }, queued, approve, submit];
      expect(releaseReceiptFromHistory(entry, events, operation)).toEqual({
        operationId: operation,
        status: outcome,
      });
    },
  );

  it('keeps the receipt pending while the native writer is working', () => {
    expect(releaseReceiptFromHistory(entry, [queued, approve, submit])).toEqual({
      operationId: operation,
      status: 'queued',
    });
  });

  it('does not borrow the receipt from another revision or source series', () => {
    for (const other of [{ revision: 4 }, { source_revision: 'B' }]) {
      const foreign = [verified, result, queued, approve, submit].map((row) => ({
        ...row,
        ...other,
      }));
      expect(releaseReceiptFromHistory(entry, [...foreign, approve, submit])).toBeUndefined();
    }
  });

  it('recognizes its receipt when a newer revision is now active', () => {
    const latest = { ...approve, revision: 4, saved_at: '2026-12-10T00:00:00+00:00' };
    expect(
      releaseReceiptFromHistory(entry, [latest, verified, result, queued, approve, submit]),
    ).toEqual({
      operationId: operation,
      status: 'verified',
    });
  });

  it.each([{ effective_date: '2026-12-10' }, { serial_scope: 'SERIAL-2' }])(
    'rejects an approval for a different effective date or serial scope',
    (scope) => {
      expect(
        releaseReceiptFromHistory(entry, [
          verified,
          result,
          queued,
          { ...approve, ...scope },
          submit,
        ]),
      ).toBeUndefined();
    },
  );

  it('requires the exact submission, even when timestamps differ by less than a millisecond', () => {
    const nearSubmit = { ...submit, saved_at: '2026-12-09T10:00:00.100002+00:00' };
    expect(
      releaseReceiptFromHistory(entry, [verified, result, queued, approve, nearSubmit]),
    ).toBeUndefined();
    expect(releaseReceiptFromHistory(entry, [verified, result, queued, approve])).toBeUndefined();
  });

  it('rejects the release for a later submission of the same revision', () => {
    const resubmitted = { ...submit, saved_at: '2026-12-09T10:00:00.900003+00:00' };
    const recalled: BomAuditEvent = {
      ...submit,
      action: 'recall_bom',
      status: 'preliminary',
      saved_at: '2026-12-09T10:00:00.900002+00:00',
    };
    const retired: BomAuditEvent = {
      ...submit,
      action: 'retire_bom',
      status: 'retired',
      saved_at: '2026-12-09T10:00:00.900001+00:00',
    };
    expect(
      releaseReceiptFromHistory(entry, [
        verified,
        result,
        queued,
        approve,
        resubmitted,
        recalled,
        retired,
        submit,
      ]),
    ).toBeUndefined();
  });

  it('rejects a different expected operation and a crossed queue/result pair', () => {
    const events = [verified, result, queued, approve, submit];
    expect(releaseReceiptFromHistory(entry, events, otherOperation)).toBeUndefined();
    expect(
      releaseReceiptFromHistory(entry, [
        verified,
        result,
        { ...queued, operation_id: otherOperation },
        approve,
        submit,
      ]),
    ).toBeUndefined();
  });

  it('does not take a manual verification or a result without a queued native ID as proof', () => {
    expect(
      releaseReceiptFromHistory(entry, [{ ...verified, operation_id: null }, approve, submit]),
    ).toBeUndefined();
    expect(releaseReceiptFromHistory(entry, [verified, result, approve, submit])).toBeUndefined();
    const malformed = [verified, result, queued].map((row) => ({ ...row, operation_id: 'broken' }));
    expect(releaseReceiptFromHistory(entry, [...malformed, approve, submit])).toBeUndefined();
  });
});

it('continues reading while a previously retryable operation is being confirmed', async () => {
  vi.useFakeTimers();
  try {
    const previous = { ...result, release_outcome: 'retryable' };
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        action: 'history',
        total: 4,
        rows: [previous, queued, approve, submit],
      })
      .mockResolvedValue({
        action: 'history',
        total: 6,
        rows: [verified, result, previous, queued, approve, submit],
      });
    const receipt = waitForBomRelease(entry, read, new AbortController().signal, operation);
    await vi.runAllTimersAsync();
    expect(await receipt).toEqual({ operationId: operation, status: 'verified' });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('recovers after a transient read failure and follows the next history page for the submission', async () => {
  vi.useFakeTimers();
  try {
    const firstPage = [verified, result];
    const secondPage = [queued, approve, submit];
    const read = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ action: 'history', total: 5, rows: firstPage })
      .mockResolvedValueOnce({ action: 'history', total: 5, rows: secondPage });
    const receipt = waitForBomRelease(entry, read, new AbortController().signal, operation);
    await vi.runAllTimersAsync();
    expect(await receipt).toEqual({ operationId: operation, status: 'verified' });
    expect(read.mock.calls.map(([, offset]) => offset)).toEqual([0, 0, 2]);
  } finally {
    vi.useRealTimers();
  }
});

it('stops reading when the service reports that the authenticated workspace changed', async () => {
  vi.useFakeTimers();
  try {
    const lostAccess = new Error('Reconnect to the shared service.');
    const read = vi.fn().mockRejectedValue(lostAccess);
    const receipt = waitForBomRelease(entry, read, new AbortController().signal);
    const expected = expect(receipt).rejects.toBe(lostAccess);
    await vi.runAllTimersAsync();
    await expected;
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('discards a late read when the operator leaves the selected proposal', async () => {
  vi.useFakeTimers();
  try {
    const navigation = new AbortController();
    const read = vi.fn(async () => {
      navigation.abort();
      return {
        action: 'history' as const,
        total: 5,
        rows: [verified, result, queued, approve, submit],
      };
    });
    const receipt = waitForBomRelease(entry, read, navigation.signal);
    const expected = expect(receipt).rejects.toMatchObject({ name: 'AbortError' });
    await vi.runAllTimersAsync();
    await expected;
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
