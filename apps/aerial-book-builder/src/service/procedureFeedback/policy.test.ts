import { expect, it, vi } from 'vitest';
import type { SopFeedbackPolicy } from '../generated/types.gen';
import { checkedPolicy, changeRequest, savePolicy } from './policy';

const policy: SopFeedbackPolicy = {
  contract: 'companion-v1',
  context: {
    actor_sid: 'S-1-5-21-1-2-3-1001',
    instance_id: '11111111-1111-4111-8111-111111111111',
  },
  revision: '2',
  procedure_id: null,
  enabled: null,
  existing_total: 12,
  existing_enabled: 7,
  future_enabled: true,
};
const named = { ...policy, procedure_id: 'SOP-1', enabled: false };
const signal = new AbortController().signal;

it('distinguishes a future default, all existing IDs, both, and a single instruction', () => {
  for (const scope of ['all', 'existing', 'future'] as const) {
    const command = changeRequest(policy, scope, false, '  Close intake  ');
    expect(command).toEqual({
      expected_revision: '2',
      scope,
      enabled: false,
      note: 'Close intake',
      ...(scope === 'future' ? {} : { expected_total: 12 }),
    });
  }
  expect(changeRequest(named, 'procedure', true, 'Reopen')).toEqual({
    expected_revision: '2',
    scope: 'procedure',
    procedure_id: 'SOP-1',
    enabled: true,
    note: 'Reopen',
  });
  expect(() => changeRequest(policy, 'procedure', false, 'Close')).toThrow();
  expect(() => changeRequest(named, 'all', false, 'Close')).toThrow();
  expect(() => changeRequest(named, 'procedure', true, ' ')).toThrow();
});
it('rejects wrong procedure, invalid policy versions and inconsistent counts', () => {
  expect(checkedPolicy(named, 'SOP-1')).toBe(named);
  for (const bad of [
    { ...named, revision: '-1' },
    { ...named, enabled: null },
    { ...named, existing_total: 1 },
    { ...named, procedure_id: 'SOP-2' },
    { ...named, existing_enabled: 12 },
  ])
    expect(() => checkedPolicy(bad, 'SOP-1')).toThrow();
});
it('rechecks supervisor access and the exact count before changing the existing group', async () => {
  const api = {
    valid: vi.fn(() => true),
    read: vi.fn(async () => policy),
    save: vi.fn(async () => ({
      outcome: 'sop_configured' as const,
      reference: 'Feedback',
      revision: '3',
    })),
  };
  const change = changeRequest(policy, 'existing', false, 'Close intake');
  await savePolicy(policy, change, api, signal);
  expect(api.save).toHaveBeenCalledExactlyOnceWith(change);
  api.save.mockClear();
  for (const revised of [
    { ...policy, revision: '3' },
    { ...policy, existing_total: 13 },
  ]) {
    api.read.mockResolvedValueOnce(revised);
    await expect(savePolicy(policy, change, api, signal)).rejects.toThrow();
  }
  api.valid.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await expect(savePolicy(policy, change, api, signal)).rejects.toThrow();
  expect(api.save).not.toHaveBeenCalled();
});
it('binds the change and its receipt to the previewed procedure and revision', async () => {
  const api = {
    valid: () => true,
    read: async () => named,
    save: vi.fn(async () => ({
      outcome: 'sop_configured' as const,
      reference: 'SOP-2',
      revision: '3',
    })),
  };
  const change = changeRequest(named, 'procedure', true, 'Reopen');
  await expect(
    savePolicy(named, { ...change, procedure_id: 'SOP-2' }, api, signal),
  ).rejects.toThrow();
  expect(api.save).not.toHaveBeenCalled();
  await expect(savePolicy(named, change, api, signal)).rejects.toThrow(
    'Check the saved feedback settings',
  );
  api.save.mockResolvedValueOnce({ outcome: 'sop_configured', reference: 'SOP-1', revision: '4' });
  await expect(savePolicy(named, change, api, signal)).rejects.toThrow(
    'Check the saved feedback settings',
  );
});
