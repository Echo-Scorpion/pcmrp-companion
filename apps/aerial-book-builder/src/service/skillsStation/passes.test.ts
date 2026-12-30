import { beforeEach, expect, it, vi } from 'vitest';
import type { LeanOwner } from '../leanClient';
import { training, type SkillsSlip } from '../skillsClient';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { available, changeOne, pickStatus, verifyBatch } from './passes';

vi.mock('../skillsClient', () => ({
  training: { passes: vi.fn(), pass: vi.fn(), slips: vi.fn() },
}));
vi.mock('../procedureFeedback/paper', () => ({ verifyPrintedCode: vi.fn() }));
const owner = {} as LeanOwner;
const signal = new AbortController().signal;
const subject = 'C7504752DD33';
const old = { subject, version: '3', active: true, expires_at: '2099-01-01T13:00:00Z' };
const fresh = { ...old, version: '4' };
const key = 'F'.repeat(32);
const slip = { assignment: { station_pass: true, code: subject } } as SkillsSlip;
const shown = { subject, version: '4', expires: fresh.expires_at, key, grid: ['0'] };
const ready = { ...old, candidate: key, qr: shown.grid };
const receipt = { revision: '4', reference: subject, outcome: 'saved' };
const rows = (...items: object[]) => ({ items }) as Awaited<ReturnType<typeof training.passes>>;
const load = vi.mocked(training.passes);
const issue = vi.mocked(training.pass);
beforeEach(() => {
  vi.resetAllMocks();
  issue.mockResolvedValue(receipt as Awaited<ReturnType<typeof training.pass>>);
});

it('separates desk QR codes and learner slips and only saves a fingerprint with the checked version', async () => {
  load.mockResolvedValueOnce(rows(ready)).mockResolvedValueOnce(rows(fresh));
  expect(await changeOne(owner, old, 'replace', signal)).toEqual({ status: fresh, shown });
  expect(verifyPrintedCode).toHaveBeenCalledWith('LEARN/' + key, shown.grid);
  expect(issue).toHaveBeenCalledWith(
    owner,
    { subject, expected_version: '3', fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) },
    signal,
  );
  expect(JSON.stringify(issue.mock.calls)).not.toContain(key);
  issue.mockResolvedValueOnce({ ...receipt, reference: 'STATION' } as Awaited<
    ReturnType<typeof training.pass>
  >);
  load
    .mockResolvedValueOnce(rows({ ...ready, subject: 'STATION' }))
    .mockResolvedValueOnce(rows({ ...fresh, subject: 'STATION' }));
  await changeOne(owner, { ...old, subject: 'STATION' }, 'replace', signal);
  expect(verifyPrintedCode).toHaveBeenLastCalledWith('DESK/' + key, shown.grid);
});
it('will not overwrite another trainer or activate a mismatched grid', async () => {
  load.mockResolvedValueOnce(rows({ ...ready, version: '4' })).mockResolvedValueOnce(rows(ready));
  await expect(changeOne(owner, old, 'issue', signal)).rejects.toThrow(/changed/);
  await expect(changeOne(owner, old, 'replace', signal)).rejects.toThrow(/changed/);
  vi.mocked(verifyPrintedCode).mockRejectedValueOnce(new Error('wrong grid'));
  await expect(changeOne(owner, old, 'replace', signal)).rejects.toThrow(/wrong grid/);
  expect(issue).not.toHaveBeenCalled();
});
it('will not hand out a pass replaced before confirmation or disclose an existing key on revocation', async () => {
  load.mockResolvedValueOnce(rows(ready)).mockResolvedValueOnce(rows({ ...fresh, version: '5' }));
  await expect(changeOne(owner, old, 'replace', signal)).rejects.toThrow(/changed/);
  load.mockResolvedValueOnce(rows({ ...fresh, expires_at: null, active: false }));
  const result = await changeOne(owner, old, 'revoke', signal);
  expect(result.shown).toBeUndefined();
  expect(issue).toHaveBeenLastCalledWith(
    owner,
    { subject, expected_version: '3', fingerprint: null },
    signal,
  );
  expect(load.mock.calls.at(-1)?.[1]).toEqual({ subjects: [subject] });
});
it('checks every assignment and key again immediately before printing', async () => {
  vi.mocked(training.slips).mockResolvedValue({ slips: [slip] } as Awaited<
    ReturnType<typeof training.slips>
  >);
  load.mockResolvedValueOnce(rows(fresh)).mockResolvedValueOnce(rows(old));
  await verifyBatch(owner, [slip], [shown], signal);
  await expect(verifyBatch(owner, [slip], [shown], signal)).rejects.toThrow(/changed/);
  await expect(
    verifyBatch(owner, [slip], [{ ...shown, subject: 'STATION' }], signal),
  ).rejects.toThrow(/changed/);
  await expect(verifyBatch(owner, [slip, slip], [shown, shown], signal)).rejects.toThrow(/changed/);
  expect(available(shown, fresh, Date.parse(shown.expires))).toBe(false);
  expect(() => pickStatus([fresh, fresh], subject)).toThrow(/changed/);
});
