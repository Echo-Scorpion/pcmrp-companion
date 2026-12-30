import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PartLookup, ReviewSummary } from './DrawingReview';
import type { DrawingRelease, DrawingReviewResult } from './generated/types.gen';

vi.mock('./engineeringWorkspaceClient', () => ({
  changeBomWorkspace: vi.fn(),
  readBomWorkspace: vi.fn(),
}));
vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const owner = {
  context: {
    actor_sid: 'S-1-5-21-1-2-3-1001',
    instance_id: '11111111-1111-4111-8111-111111111111',
  },
  onAccessLost: vi.fn(),
};
const original = {
  resource_id: '22222222-2222-4222-8222-222222222222',
  generation_id: 'b'.repeat(64),
  item_id: 'item-11',
  sha256: 'd'.repeat(64),
  byte_length: 128,
  filename: 'Bracket B.pdf',
  page_count: 1,
};
const basis = {
  description: 'Bracket',
  source_revision: 'R1',
  bom_revision: '2',
  effective_date: '2026-12-07',
  serial_scope: '11-27',
};
const release: DrawingRelease = {
  part_number: 'BR-001',
  drawing_number: 'BR-001-01',
  drawing_revision: 'B',
  basis,
  original,
  approved_at: '2026-12-08T13:00:00Z',
  published_at: null,
  print_basis: 'multiple_matches',
};
const result: DrawingReviewResult = {
  action: 'drawing_review',
  part_number: 'BR-001',
  basis,
  review_token: 'a'.repeat(64),
  attention: null,
  release,
};
function render(review: DrawingReviewResult, candidate: typeof original | undefined) {
  return renderToStaticMarkup(
    createElement(ReviewSummary, {
      owner,
      read: { result: review, loading: false, failed: false, refresh: vi.fn() },
      onOpen: vi.fn(),
      candidate,
    }),
  );
}
describe('drawing review controls', () => {
  it('provides a labeled exact part lookup without a filename, sign-in or automatic request', () => {
    const html = renderToStaticMarkup(
      createElement(PartLookup, { initial: '', published: true, onCheck: vi.fn() }),
    );
    expect(html).toContain('Part number</label>');
    expect(html).toContain('Find publication');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Autodesk');
  });
  it('keeps engineering controls out of a release-only response', () => {
    const html = render(
      {
        ...result,
        basis: null,
        review_token: null,
        release: { ...release, published_at: '2026-12-09T11:00:00Z' },
      },
      original,
    );
    expect(html).toContain('Published · BR-001-01 · Rev B');
    expect(html).toContain('Approved BOM 2');
    expect(html).toContain('Serials 11-27');
    expect(html).toContain('Several files match');
    expect(html).not.toContain('Review withdrawal');
    expect(html).not.toContain('Review publication');
    expect(html).not.toContain('Review selected PDF');
  });
  it('keeps a newer candidate distinct from the reviewed PDF and does not publish a future scope', () => {
    const candidate = { ...original, item_id: 'item-12', filename: 'Bracket C.pdf' };
    const html = render(result, candidate);
    expect(html).toContain('Selected PDF is a candidate');
    expect(html).toContain('View approved PDF');
    expect(html).toContain('Review selected PDF');
    expect(html).toContain('Review publication');
    expect(render({ ...result, attention: 'future' }, original)).not.toContain(
      'Review publication',
    );
    expect(render({ ...result, release: null }, undefined)).not.toContain('Review selected PDF');
  });
});
