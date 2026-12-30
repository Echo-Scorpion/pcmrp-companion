import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import type { SopApprovalPdfs } from '../generated/types.gen';
import { LeanCommands } from '../leanCommands';
import { lean, type LeanOwner } from '../leanClient';
import { issueText } from '../interfaceLanguage/issue';
import { LeanRejection } from '../leanCommands';
import { uiText } from '../interfaceLanguage';
import { approval, preview, saveApproval, previewMedia } from './client';
import { choices } from './choices';
import { originalPreview } from './originals';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const owner: LeanOwner = {
  commands: new LeanCommands(vi.fn()),
  context,
  supervise: true,
  procedures: true,
  purchasing: false,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const key = { procedure_id: 'INS-10', revision: '3' };
const pdf = '%PDF-1.7\nfixture\n%%EOF\n';
const item = {
  language: 'en',
  volume: 1,
  pages: 1,
  size: pdf.length,
  sha256: 'c63eacfdc2e885fda2cffe9a1535f6a059136b4ed396ff851a21e162803a8248',
  source_sha256: '4'.repeat(64),
};
const listing: SopApprovalPdfs = {
  ...key,
  contract: 'companion-v1',
  context,
  approved_by: 'Sam',
  approved_at: '2026-12-10T12:34:00Z',
  state: { current: '5', held: false, archived: false },
  items: [item],
  previous_revision: '1',
  next_revision: '5',
};
function reply(changes: Partial<SopApprovalPdfs> = {}) {
  call.mockResolvedValueOnce({
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify({ ...listing, ...changes })),
  });
}
beforeEach(() => {
  call.mockReset();
  vi.clearAllMocks();
});

it('explains a blocked approval in both languages without directing the reviewer to issue paper or edit Word', async () => {
  for (const [error, message, spanish] of [
    ['sop_copy_busy', 'Another file is being checked.', 'Se está verificando otro archivo.'],
    ['sop_output', 'Could not save the approval PDF.', 'No se pudo guardar el PDF de aprobación.'],
  ]) {
    call.mockResolvedValueOnce({
      status: 409,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(JSON.stringify({ error })),
    });
    const failed = await lean
      .review(
        owner,
        { ...key, decision: 'approve', reviewed_languages: ['en'], note: 'Looks good' },
        signal,
      )
      .catch((reason: unknown) => reason);
    if (!(failed instanceof LeanRejection) || !failed.localized)
      throw Error('Expected an approval error');
    expect(failed.message).toContain(message);
    expect(issueText(failed.localized, uiText('es'))).toContain(spanish);
    expect(owner.commands.snapshot()).toBeNull();
  }
});

it('lists approved revisions without fetching bytes and verifies the requested language and part before showing it', async () => {
  reply();
  const record = await approval(owner, key, signal);
  expect(record).toEqual(listing);
  reply({ data: btoa(pdf) });
  expect(await preview(owner, { record, item }, signal)).toBe(btoa(pdf));
  for (const [i, [, sent]] of call.mock.calls.entries()) {
    expect(sent).toMatchObject({ path: '/lean/sop-approval-pdfs', commandId: '' });
    expect(JSON.parse(String(sent!.body))).toEqual({
      ...key,
      expected_context: context,
      ...(i ? { file: { language: 'en', volume: 1 } } : { include_attachments: true }),
    });
  }
});

it('reads only the selected media in a signed revision and rejects replaced and unrelated bytes', async () => {
  // Same bounded structural WebM fixture as test_sop_rules.py.
  const encoded = 'GkXfo4dCgoR3ZWJtGFOAZ6gVSalmi0SJiECjiAAAAAAAFlSua4Wug4OBAR9DtnWJdGVzdCBkYXRh';
  const media = {
    mime: 'video/webm',
    duration_ms: 2500,
    role: 'show',
    size: 57,
    sha256: '0ab56eef7a7d9e2f9c2c59168cc2b1c685e4282519d09d9cd5c65d66618a9105',
    alt: 'Inspect',
  } as const;
  const attachments = [{ step: 1, captions: { es: ['Inspeccione'] }, media: [media] }];
  reply({ attachments });
  const record = await approval(owner, key, signal);
  const load = () => previewMedia(owner, { record, media }, signal);
  reply({ media_data: encoded });
  const video = await load();
  expect(video.type).toBe('video/webm');
  expect(new Uint8Array(await video.arrayBuffer())).toEqual(
    Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
  );
  expect(choices(record, 'es', false, uiText('es'))[0].label).toBe('Paso 1 · Video · Inspeccione');
  expect(JSON.parse(String(call.mock.calls[1][1]!.body))).toEqual({
    ...key,
    expected_context: context,
    media_sha256: media.sha256,
  });
  for (const changes of [
    { media_data: encoded.slice(0, -2) + 'AB' },
    { media_data: null },
    { items: [{ ...item, source_sha256: '5'.repeat(64) }] },
    { data: btoa(pdf) },
    { state: { ...listing.state, held: true } },
    { revision: '2' },
  ]) {
    reply({ media_data: encoded, ...changes });
    await expect(load()).rejects.toThrow();
  }
  call.mockReset();
  await expect(
    previewMedia(owner, { record, media: { ...media, sha256: '0'.repeat(64) } }, signal),
  ).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
});

it('shows controlled references only to a document reader and never requests another page or revision', async () => {
  const source = { code: 'DW-15', revision: '2', page: 3, sha256: item.sha256 };
  const record = {
    ...listing,
    attachments: [{ step: 6, media: [], captions: {}, document_source: source }],
  };
  expect(choices(record, 'en', false, uiText('en'))).toHaveLength(0);
  expect(choices(record, 'en', true, uiText('en'))[0].label).toBe(
    'Step 6 · DW-15 · Revision 2 · Page 3',
  );
  const request = { record, step: 6, source };
  await expect(originalPreview(owner, request, signal)).rejects.toThrow();
  for (const change of [
    { page: 1 },
    { code: 'DW-16' },
    { revision: '1' },
    { manual: true as const },
    { sha256: '5'.repeat(64) },
  ]) {
    await expect(
      originalPreview(
        { ...owner, documents: true },
        { ...request, source: { ...source, ...change } },
        signal,
      ),
    ).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
});

it('cannot use the listing to smuggle content, duplicate files, mixed sources or invalid revision navigation', async () => {
  for (const change of [
    { data: btoa(pdf) },
    { media_data: btoa(pdf) },
    { attachments: [{ step: 0, captions: {}, media: [] }] },
    {
      attachments: [
        {
          step: 1,
          captions: {},
          media: [],
          document_source: { code: 'DW1', revision: '1', page: 1, sha256: item.sha256 },
        },
      ],
    },
    { items: [item, item] },
    { revision: '6' },
    { procedure_id: 'INS-11' },
    { next_revision: '3' },
    { previous_revision: '9' },
    { items: [item, { ...item, volume: 3 }] },
    { items: [item, { ...item, language: 'es', source_sha256: '3'.repeat(64) }] },
    { items: [{ ...item, size: 9 * 1024 * 1024 }] },
    { items: [{ ...item, language: 'EN' }] },
    { state: { current: null, archived: false, held: false } },
  ]) {
    reply(change);
    await expect(approval(owner, key, signal)).rejects.toThrow();
  }
  reply({ items: [] });
  expect((await approval(owner, key, signal)).items).toEqual([]);
});

it('refuses another file, altered bytes, wrong language, a changed release or an obsolete supervisor session', async () => {
  for (const change of [
    { data: btoa(pdf.replace('fixture', 'changed')) },
    { data: '!!!' },
    { items: [] },
    { items: [{ ...item, language: 'es' }] },
    { items: [{ ...item, source_sha256: '3'.repeat(64) }] },
    { revision: '5' },
    { state: { current: null, archived: true, held: false } },
    { state: { ...listing.state, held: true } },
  ]) {
    reply({ data: btoa(pdf), ...change });
    await expect(preview(owner, { record: listing, item }, signal)).rejects.toThrow();
  }
  call.mockReset();
  for (const changed of [{ supervise: false }, { procedures: false }, { valid: () => false }]) {
    await expect(approval({ ...owner, ...changed }, key, signal)).rejects.toThrow();
    await expect(saveApproval({ ...owner, ...changed }, listing, item, signal)).rejects.toThrow();
  }
  expect(call).not.toHaveBeenCalled();
  reply({ context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } });
  await expect(preview(owner, { record: listing, item }, signal)).rejects.toThrow();
  expect(owner.lost).toHaveBeenCalled();
});

it('passes only the reviewed identifiers and state to the native picker and separates refusal, changed state and success', async () => {
  call
    .mockResolvedValueOnce({ saved: false })
    .mockResolvedValueOnce({ saved: false, changed: true })
    .mockResolvedValueOnce({ saved: true });
  const save = () => saveApproval(owner, listing, item, signal);
  expect(await save()).toBe('Save cancelled.');
  await expect(save()).rejects.toThrow(/changed/);
  const label = await save();
  expect(uiText('es')(label)).toContain('auditoría');
  expect(call.mock.calls[2]).toEqual([
    'service.procedure.save-pdf',
    { expected_context: context, ...key, expected_state: listing.state, approval: item },
  ]);
});

it('protects the selected audit volume once without persisting the password or changing ordinary saves', async () => {
  const password = crypto.randomUUID();
  call
    .mockResolvedValueOnce({ saved: false })
    .mockResolvedValueOnce({ saved: false, changed: true })
    .mockResolvedValueOnce({ saved: true, protected: true })
    .mockResolvedValueOnce({ saved: true });
  const save = () => saveApproval(owner, listing, item, signal, password);
  expect(await save()).toBe('Save cancelled.');
  await expect(save()).rejects.toThrow(/changed/);
  expect(await save()).toBe('Protected copy saved. Keep it off the shop floor.');
  expect(await saveApproval(owner, listing, item, signal)).toContain('Audit PDF saved.');
  for (const [method, params] of call.mock.calls.slice(0, 3)) {
    expect(method).toBe('service.procedure.save-pdf');
    const { password: sent, ...identifiers } = params!;
    expect(sent === password).toBe(true);
    expect(identifiers).toEqual({
      ...key,
      expected_context: context,
      expected_state: listing.state,
      approval: item,
    });
  }
  expect(call.mock.calls[3][1]).not.toHaveProperty('password');
  expect(owner.commands.snapshot()).toBeNull();
});

it('keeps a password out of a revoked, mismatched or aborted approval and redacts errors', async () => {
  const password = crypto.randomUUID();
  for (const changes of [{ supervise: false }, { procedures: false }, { valid: () => false }])
    await expect(
      saveApproval({ ...owner, ...changes }, listing, item, signal, password),
    ).rejects.toThrow();
  await expect(
    saveApproval(owner, listing, { ...item, volume: 4 }, signal, password),
  ).rejects.toThrow();
  const previous = { ...listing, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-99' } };
  await expect(saveApproval(owner, previous, item, signal, password)).rejects.toThrow();
  await expect(saveApproval(owner, listing, item, AbortSignal.abort(), password)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  call.mockRejectedValueOnce(new Error(password)).mockResolvedValueOnce({ saved: true });
  for (let i = 0; i < 2; ++i) {
    await expect(saveApproval(owner, listing, item, signal, password)).rejects.toThrow(
      'Could not save the protected PDF. Refresh, check access and choose a new file name.',
    );
  }
  expect(call).toHaveBeenCalledTimes(2);
  expect(owner.commands.snapshot()).toBeNull();
});
