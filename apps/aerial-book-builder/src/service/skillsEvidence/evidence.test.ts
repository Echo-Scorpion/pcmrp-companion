import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import {
  downloadCertificate,
  inspectCertificate,
  readPortrait,
  uploadCertificate,
} from './certificate';
import { Witnesses } from './Witnesses';
import { signingProblem } from './witnessRules';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner: LeanOwner = {
  commands: new LeanCommands(),
  context,
  supervise: true,
  purchasing: false,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const envelope = { context, contract: 'companion-v1' as const };
const access = new AbortController().signal;
const key = { employee_id: 'E1', skill_id: 'LIFT', expected_version: '2' };
const link = { employee_id: 'E1', skill_id: 'LIFT', version: '3' };
const original = new Blob(['%PDF-1.7\n', 'x'.repeat(184320), '%%EOF'], { type: 'application/pdf' });

afterEach(() => {
  vi.restoreAllMocks();
});

it('uploads bounded chunks with no local path and reassembles only the selected original', async () => {
  const selected = await inspectCertificate(original);
  const parts = new Map<number, string>();
  const upload = vi.spyOn(training, 'upload').mockImplementation(async (_, body) => {
    expect(body).toMatchObject(key);
    expect(body).not.toHaveProperty('filename');
    expect(body.upload_id).toBe(selected.upload_id);
    expect(atob(body.data_base64).length).toBeLessThanOrEqual(184320);
    parts.set(body.offset, body.data_base64);
    return {
      ...envelope,
      outcome: 'saved',
      revision: String(body.offset + atob(body.data_base64).length),
      reference: body.upload_id,
    };
  });
  await uploadCertificate(owner, key, selected, access);
  expect(upload).toHaveBeenCalledTimes(2);
  vi.spyOn(training, 'file').mockImplementation(async (_, request) => ({
    ...envelope,
    ...link,
    file: selected.file,
    offset: request.offset,
    data_base64: parts.get(request.offset!),
  }));
  const actual = await downloadCertificate(owner, link, selected.file, access);
  expect(await actual.text()).toBe(await original.text());
});

it('stops on truncated, cross-employee, substituted and corrupt downloads', async () => {
  const { file } = await inspectCertificate(original);
  const read = vi.spyOn(training, 'file');
  for (const patch of [
    { employee_id: 'OTHER' },
    { skill_id: 'X' },
    { version: '4' },
    { offset: 1 },
    { file: { ...file, media_type: 'image/jpeg' as const } },
    { data_base64: btoa('short') },
  ]) {
    read.mockResolvedValueOnce({
      ...envelope,
      ...link,
      file,
      offset: 0,
      data_base64: btoa('a'.repeat(184320)),
      ...patch,
    });
    await expect(downloadCertificate(owner, link, file, access)).rejects.toThrow();
  }
  read.mockImplementation(async (_, request) => ({
    ...envelope,
    ...link,
    file,
    offset: request.offset,
    data_base64: btoa('a'.repeat(request.offset ? original.size - 184320 : 184320)),
  }));
  await expect(downloadCertificate(owner, link, file, access)).rejects.toThrow();
});

it('checks current authorization during each chunk, on cancellation and on portrait requests', async () => {
  const selected = await inspectCertificate(original);
  const denied = { ...owner, supervise: false };
  const read = vi.spyOn(training, 'file');
  const send = vi.spyOn(training, 'upload');
  await expect(downloadCertificate(denied, link, selected.file, access)).rejects.toThrow();
  await expect(uploadCertificate(denied, key, selected, access)).rejects.toThrow();
  await expect(readPortrait(denied, 'E1', '4', access)).rejects.toThrow();
  await expect(
    downloadCertificate(owner, link, selected.file, AbortSignal.abort()),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  let valid = true;
  read.mockImplementationOnce(async () => {
    valid = false;
    return {
      ...envelope,
      ...link,
      file: selected.file,
      offset: 0,
      data_base64: btoa('a'.repeat(184320)),
    };
  });
  await expect(
    downloadCertificate({ ...owner, valid: () => valid }, link, selected.file, access),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValueOnce({
    ...envelope,
    employee_id: 'OTHER',
    skill_id: null,
    version: '4',
    photo: { mime: 'image/png', data: 'YQ==', alt: 'Sample' },
  });
  await expect(readPortrait(owner, 'E1', '4', access)).rejects.toThrow();
});

it('rejects empty, oversized and mislabeled certificates before staging', async () => {
  for (const file of [
    new Blob([], { type: 'application/pdf' }),
    new Blob(['<html>'], { type: 'image/png' }),
    new Blob(['%PDF-1.7\n'], { type: 'text/html' }),
    new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: 'image/jpeg' }),
  ])
    await expect(inspectCertificate(file)).rejects.toThrow();
});

it('distinguishes the named operator and trainer from the account recording their marks', () => {
  const pair = {
    trainer: {
      name: 'Trainer',
      ink: [
        [
          [1, 2],
          [20, 4],
        ] as [number, number][],
      ],
    },
    operator: { name: 'Learner', ink: [] },
  };
  expect(signingProblem(pair)).toBeFalsy();
  expect(signingProblem({ ...pair, operator: { name: '  ', ink: [] } })).toBeTruthy();
  expect(
    signingProblem({ ...pair, operator: { name: 'Learner', ink: pair.trainer.ink } }),
  ).toBeTruthy();
  const html = renderToStaticMarkup(createElement(Witnesses, { pair }));
  expect(html).toContain('Trainer signature');
  expect(html).toContain('Operator signature');
  expect(html).toContain('Signature of Trainer');
  expect(html).toContain('Learner');
});
