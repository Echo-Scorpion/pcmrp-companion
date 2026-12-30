import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkCopies,
  checkedReview,
  drawingReference,
  reviewDrawing,
  sameRelease,
} from './drawingReviewClient';
import { compareVaultDrawing } from './vaultDrawing';
import type { DrawingReference, DrawingRelease, DrawingReviewResult } from './generated/types.gen';
import type { VaultDetail, VaultProperty } from './vaultDetail';

const { read, native } = vi.hoisted(() => ({ read: vi.fn(), native: vi.fn() }));
vi.mock('./client', () => ({
  readEngineeringWorkspace: read,
  changeEngineeringWorkspace: vi.fn(),
}));
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: native }));

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner = { context, onAccessLost: vi.fn() };
const library = {
  resource_id: '22222222-2222-4222-8222-222222222222',
  generation_id: 'b'.repeat(64),
};
const saved = {
  ...library,
  generation_id: 'a'.repeat(64),
  item_id: 'matching-item',
  sha256: 'd'.repeat(64),
  byte_length: 120,
};
const original = {
  ...saved,
  ...library,
  filename: 'Assembly-A.pdf',
  sha256: 'c'.repeat(64),
  page_count: 2,
};
const basis = {
  description: 'Reviewed assembly',
  source_revision: 'B',
  bom_revision: 'B.1',
  effective_date: '2025-01-01',
  serial_scope: '17-19',
};
const release: DrawingRelease = {
  original,
  basis,
  part_number: 'TEST-01',
  drawing_number: 'D-07',
  drawing_revision: 'C',
  approved_at: '2026-12-01T12:00:00Z',
  published_at: '2026-12-02T09:00:00Z',
  print_basis: 'part_match',
};
const result: DrawingReviewResult = {
  action: 'drawing_review',
  part_number: 'TEST-01',
  release,
  review_token: null,
  attention: null,
  basis: null,
};
const success = (value: unknown) => ({
  response: new Response(null, { status: 200 }),
  data: { contract: 'companion-v1', context, result: value },
});
const signal = new AbortController().signal;

beforeEach(() => vi.resetAllMocks());

describe('published drawings', () => {
  it('requests only a Companion part and defaults to the published view', async () => {
    read.mockResolvedValue(success(result));
    await expect(reviewDrawing(owner, 'TEST-01', signal)).resolves.toEqual(result);
    expect(read.mock.calls[0][0].body).toEqual({
      query: { action: 'drawing_review', part_number: 'TEST-01', published_only: true },
    });
    expect(native).not.toHaveBeenCalled();
    expect(drawingReference(original)).toEqual({ ...saved, ...library, sha256: original.sha256 });
  });
  it('does not return drafts, mismatched subjects, malformed originals or review privileges to a floor reader', () => {
    for (const changed of [
      { ...result, part_number: 'OTHER' },
      { ...result, release: { ...release, part_number: 'OTHER' } },
      { ...result, release: { ...release, published_at: null } },
      { ...result, release: { ...release, original: { ...original, sha256: 'wrong' } } },
      { ...result, release: { ...release, original: { ...original, byte_length: 0 } } },
      { ...result, release: { ...release, original: { ...original, filename: '../outside.pdf' } } },
      { ...result, release: { ...release, original: { ...original, page_count: 0 } } },
      { ...result, review_token: 'b'.repeat(64), basis },
      { ...result, attention: 'withdrawn' as const },
    ])
      expect(() => checkedReview(changed, 'TEST-01', true)).toThrow();
    const engineering = {
      ...result,
      release: { ...release, published_at: null },
      review_token: 'b'.repeat(64),
      basis,
    };
    expect(checkedReview(engineering, 'TEST-01', false)).toEqual(engineering);
    expect(checkedReview({ ...result, release: null }, 'TEST-01', true).release).toBeNull();
  });
  it('pins a publication until the user opens the changed reference', () => {
    expect(sameRelease(release, { ...release })).toBe(true);
    expect(sameRelease(release, { ...release, published_at: '2026-12-03T09:00:00Z' })).toBe(false);
    expect(sameRelease(release, { ...release, drawing_revision: 'D' })).toBe(false);
    expect(
      sameRelease(release, {
        ...release,
        original: { ...original, generation_id: '9'.repeat(64) },
      }),
    ).toBe(false);
  });
  it('drops replies after navigation or a changed actor', async () => {
    const stop = new AbortController();
    read.mockImplementationOnce(async () => {
      stop.abort();
      return success(result);
    });
    await expect(reviewDrawing(owner, 'TEST-01', stop.signal)).rejects.toThrow();
    const reply = success(result);
    read.mockResolvedValueOnce({
      ...reply,
      data: { ...reply.data, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
    });
    await expect(reviewDrawing(owner, 'TEST-01', signal)).rejects.toThrow();
    expect(owner.onAccessLost).toHaveBeenCalledOnce();
  });
});

describe('saved originals', () => {
  const edition = {
    part_number: release.part_number,
    drawing_number: release.drawing_number,
    drawing_revision: 'B',
  };
  const row = {
    saved,
    filename: 'Assembly-B.pdf',
    edition,
    replacement: { ...edition, drawing_revision: 'C' },
    outcome: 'superseded',
    current: original,
  };
  const response = {
    action: 'drawing_copies',
    ...library,
    checked_at: release.published_at,
    observed_at: release.approved_at,
    rows: [row],
  };
  function found(copies: DrawingReference[] = [saved]) {
    native
      .mockResolvedValueOnce({ context, copies: copies.map((value) => ({ ...value, context })) })
      .mockResolvedValue({ available: true });
  }
  it('rechecks device bytes and keeps a superseded original untouched', async () => {
    found();
    read.mockResolvedValue(success(response));
    const checked = await checkCopies(owner, library, signal);
    expect(checked.rows).toEqual([{ ...row, verified: true }]);
    expect(checked.checked_at).toBe(release.published_at);
    expect(read.mock.calls[0][0].body.query).toEqual({
      action: 'drawing_copies',
      ...library,
      copies: [saved],
    });
    expect(native.mock.calls).toEqual([
      ['service.drawing.copies', context],
      ['service.drawing.status', { ...saved, context }],
    ]);
  });
  it('sends a bounded sequential review for each group of eight and flags a damaged local original', async () => {
    const refs = Array.from({ length: 9 }, (_, index) => ({
      ...saved,
      item_id: 'drawing-' + index,
    }));
    found(refs);
    native.mockRejectedValueOnce(new Error('corrupt PDF'));
    read.mockImplementation(async ({ body }) =>
      success({
        ...response,
        rows: body.query.copies.map((ref: DrawingReference) => ({
          ...row,
          saved: ref,
          outcome: 'changed',
          edition: null,
          replacement: null,
          current: { ...original, item_id: ref.item_id },
        })),
      }),
    );
    const checked = await checkCopies(owner, library, signal);
    expect(checked.rows).toHaveLength(9);
    expect(checked.rows[0].verified).toBe(false);
    expect(checked.rows[1].verified).toBe(true);
    expect(read.mock.calls.map((call) => call[0].body.query.copies.length)).toEqual([8, 1]);
  });
  it('drops stale selections, unsafe substitutions and incomplete results', async () => {
    for (const unsafe of [
      { ...response, generation_id: 'a'.repeat(64) },
      { ...response, rows: [] },
      { ...response, rows: [{ ...row, saved: original }] },
      {
        ...response,
        rows: [{ ...row, replacement: { ...row.replacement, part_number: 'OTHER' } }],
      },
      { ...response, rows: [{ ...row, outcome: 'unchanged' }] },
      { ...response, rows: [{ ...row, outcome: 'ambiguous' }] },
      { ...response, rows: [{ ...row, outcome: 'missing' }] },
    ]) {
      found();
      read.mockResolvedValueOnce(success(unsafe));
      await expect(checkCopies(owner, library, signal)).rejects.toThrow();
    }
    expect(native.mock.calls.every((call) => call[0] === 'service.drawing.copies')).toBe(true);
  });
  it('stops before the service or local PDF when account or local references cannot be trusted', async () => {
    found([saved, saved]);
    await expect(checkCopies(owner, library, signal)).rejects.toThrow();
    found([{ ...saved, resource_id: '33333333-3333-4333-8333-333333333333' }]);
    await expect(checkCopies(owner, library, signal)).rejects.toThrow();
    native.mockRejectedValueOnce('Shared drawing access unavailable');
    await expect(checkCopies(owner, library, signal)).rejects.toThrow();
    expect(owner.onAccessLost).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('Vault comparisons', () => {
  const property: VaultProperty = {
    id: '1',
    name: 'Part Number',
    system: false,
    type: 'text',
    status: 'value',
    value: 'TEST-01',
  };
  const drawing: VaultProperty = { ...property, id: '2', name: 'Drawing Number', value: 'D-07' };
  const detail: VaultDetail = {
    subject: {
      kind: 'file',
      name: 'D-07.pdf',
      id: '99',
      master: '7',
      version: 9,
      revision: 'D',
      state: 'Work in Progress',
    },
    section: 'properties',
    coverage: 'complete',
    properties: [property, drawing],
    links: [],
  };
  it('compares the exact readable version independently from the lifecycle or filename', () => {
    expect(compareVaultDrawing(detail, release)).toBe('different');
    expect(
      compareVaultDrawing(
        {
          ...detail,
          subject: { ...detail.subject, version: 8, id: '98', revision: 'C', state: 'Released' },
        },
        release,
      ),
    ).toBe('matches');
    expect(
      compareVaultDrawing(
        { ...detail, subject: { ...detail.subject, revision: undefined } },
        release,
      ),
    ).toBe('unknown');
    expect(compareVaultDrawing({ ...detail, properties: [] }, release)).toBe('unlinked');
    expect(read).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
  });
  it('leaves ambiguous, withheld, partial or unrelated metadata unlinked', () => {
    for (const properties of [
      [property, drawing, drawing],
      [property, { ...drawing, id: property.id }],
      [property],
      [property, { ...drawing, value: 'd-07' }],
      [{ ...property, value: 'OTHER' }, drawing],
      [property, { ...drawing, status: 'truncated' as const }],
    ])
      expect(compareVaultDrawing({ ...detail, properties }, release)).toBe('unlinked');
    for (const coverage of ['partial', 'withheld', 'unavailable'] as const)
      expect(compareVaultDrawing({ ...detail, coverage }, release)).toBe('incomplete');
    expect(compareVaultDrawing({ ...detail, more: 'a'.repeat(32) }, release)).toBe('incomplete');
    expect(compareVaultDrawing({ ...detail, section: 'uses' }, release)).toBe('incomplete');
  });
});
