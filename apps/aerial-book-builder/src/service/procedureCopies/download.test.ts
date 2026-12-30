import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import type { SopCopyItem } from '../generated/types.gen';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { saveOriginal } from './client';
import { downloadPdf, validPdfPassword } from './download';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(vi.fn()),
  supervise: true,
  procedures: true,
  purchasing: false,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const password = crypto.randomUUID();
const state = {
  version: '1',
  current: '2',
  status: 'issued',
  held: false,
  replace: false,
} as const;
const identifiers = {
  copy_id: 'P' + 'C'.repeat(24),
  procedure_id: 'INS-10',
  revision: '2',
  sha256: 'f'.repeat(64),
};
const item: SopCopyItem = {
  ...state,
  ...identifiers,
  title: 'Clamp check',
  location: 'Bay 1',
  events: [],
  paper: {},
  pages: 1,
  size: 9800,
  language: 'en',
};

function listed(changes: Partial<SopCopyItem> = {}) {
  call.mockResolvedValueOnce({
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(
      JSON.stringify({
        contract: 'companion-v1',
        context,
        items: [{ ...item, ...changes }],
        next_offset: null,
      }),
    ),
  });
}
beforeEach(() => {
  call.mockReset();
  vi.clearAllMocks();
});

it('rejects a malformed opt-in without handing a blank or truncated password to Windows', async () => {
  for (const text of ['x'.repeat(12), 'x'.repeat(64), 'a b c d e f g', password])
    expect(validPdfPassword(text)).toBe(true);
  for (const text of [
    '',
    'x'.repeat(11),
    'x'.repeat(65),
    ' ' + password,
    password + ' ',
    password + '\n',
    password + 'é',
  ]) {
    expect(validPdfPassword(text)).toBe(false);
    await expect(downloadPdf({}, text, 'Save cancelled.')).rejects.toThrow(/12 to 64/);
  }
  expect(call).not.toHaveBeenCalled();
});

it('checks the register before and after saving a protected station PDF and keeps the password out of both reads', async () => {
  listed();
  call.mockResolvedValueOnce({ saved: true, protected: true });
  listed();
  expect(await saveOriginal(owner, item, signal, password)).toMatch(
    /Protected PDF saved. Print one/,
  );
  expect(call.mock.calls.map(([name]) => name)).toEqual([
    'service.http',
    'service.procedure.save-pdf',
    'service.http',
  ]);
  for (const index of [0, 2]) {
    expect(call.mock.calls[index][1]?.path).toBe('/lean/sop-copies');
    expect(JSON.stringify(call.mock.calls[index][1]).includes(password)).toBe(false);
  }
  const { password: sent, ...selection } = call.mock.calls[1][1]!;
  expect(sent === password).toBe(true);
  expect(selection).toEqual({ ...identifiers, expected_context: context, expected_state: state });
  expect(owner.commands.snapshot()).toBeNull();
});

it('never starts a protected save with obsolete paper or a revoked session', async () => {
  for (const changes of [{ supervise: false }, { procedures: false }, { valid: () => false }])
    await expect(saveOriginal({ ...owner, ...changes }, item, signal, password)).rejects.toThrow();
  await expect(saveOriginal(owner, item, AbortSignal.abort(), password)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  listed({ held: true });
  await expect(saveOriginal(owner, item, signal, password)).rejects.toThrow(/changed/);
  expect(call).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(call.mock.calls).includes(password)).toBe(false);
});

it('distinguishes cancellation, changed state, an unconfirmed save and a late hold from a reference-only success', async () => {
  const save = () => saveOriginal(owner, item, signal, password);
  listed();
  call.mockResolvedValueOnce({ saved: false });
  expect(await save()).toBe('Save cancelled.');
  listed();
  call.mockResolvedValueOnce({ saved: false, changed: true });
  await expect(save()).rejects.toThrow(/changed while choosing/);
  listed();
  call.mockResolvedValueOnce({ saved: true });
  await expect(save()).rejects.toThrow(/Could not save the protected PDF/);
  listed();
  call.mockResolvedValueOnce({ saved: true, protected: true });
  listed({ held: true });
  await expect(save()).rejects.toThrow(/off the station/);
  listed({ held: true });
  call.mockResolvedValueOnce({ saved: true, protected: true });
  expect(await saveOriginal(owner, { ...item, held: true }, signal, password)).toMatch(
    /off the shop floor/,
  );
  expect(owner.commands.snapshot()).toBeNull();
});
