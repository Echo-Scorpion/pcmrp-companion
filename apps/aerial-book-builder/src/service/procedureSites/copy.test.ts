import { describe, it, expect } from 'vitest';
import type { ProcedureResponse, SopReviewers } from '../generated/types.gen';
import { copyProblem, makeCopy, copyScope } from './copy';
const original = { procedure_id: 'PLATE', revision: '3', status: 'approved', signoffs: 1 };
const detail = {
  sites: ['North', 'South'],
  latest: original,
  current: original,
  selected: original,
  content: {
    procedure_id: 'PLATE',
    folder: 'North / Bench',
    title: 'Align',
    signoffs: 1,
    tags: ['Blue'],
    steps: [{ title: 'Measure' }],
    requires_reverification: false,
  },
} as unknown as ProcedureResponse;
const selection = { site: 'South', subfolder: 'Inspection', id: 'jig-2', signoffs: 1 as const };
const review = {
  sites: ['North', 'South'],
  people: [
    { name: 'Pat', sid: 'A' },
    { name: 'Lee', sid: 'B' },
  ],
  route: { required: ['B'], rules: ['Inspect'], independent: true, unavailable: [] },
  copy_preview: {
    title: 'Align',
    source_site: 'North',
    destination_site: 'South',
    source: { procedure_id: 'PLATE', revision: '3' },
    digest: '1'.repeat(64),
  },
} as unknown as SopReviewers;
describe('Create an independent destination draft', () => {
  it('requires current, unrestricted approved work and a distinct authorized destination', () => {
    expect(copyProblem(detail)).toBe('');
    expect(copyProblem({ ...detail, held: true })).toContain('hold');
    expect(copyProblem({ ...detail, source_snapshot: 'abc' })).toContain('Documents');
    expect(copyProblem({ ...detail, latest: { ...detail.latest, revision: '4' } })).toContain(
      'latest',
    );
    expect(copyScope(detail, { ...selection, site: 'North' })).toBeUndefined();
    expect(copyScope(detail, { ...selection, site: 'Unknown' })).toBeUndefined();
    expect(copyScope(detail, { ...selection, id: 'plate' })).toBeUndefined();
    expect(copyScope(detail, selection)).toEqual({
      procedure_id: 'JIG-2',
      copy_from: review.copy_preview!.source,
      folder: 'South / Inspection',
      signoffs: 1,
      tags: ['Blue'],
    });
  });
  it('preserves title, steps and tags, starts a new version, binds to both locations and requires different reviewers', () => {
    const command = makeCopy(detail, selection, review, 'A', ['B'], 'Use the south bench');
    expect(command).toMatchObject({
      expected_revision: '0',
      expected_status: null,
      approvers: ['B'],
      content: {
        title: 'Align',
        folder: 'South / Inspection',
        tags: ['Blue'],
        steps: detail.content.steps,
        procedure_id: 'JIG-2',
        requires_reverification: true,
      },
      site_copy: { reviewed: '1'.repeat(64), source: review.copy_preview!.source },
    });
    expect(detail.content.folder).toBe('North / Bench');
    expect(() => makeCopy(detail, selection, review, 'A', ['A'], 'Copy')).toThrow();
    expect(() =>
      makeCopy(detail, selection, { ...review, sites: ['South'] }, 'A', ['B'], 'Copy'),
    ).toThrow();
    expect(() =>
      makeCopy(detail, selection, { ...review, copy_preview: null }, 'A', ['B'], 'Copy'),
    ).toThrow();
    expect(() =>
      makeCopy(detail, selection, { ...review, people: [] }, 'A', ['B'], 'Copy'),
    ).toThrow();
    expect(() =>
      makeCopy(
        detail,
        selection,
        { ...review, route: { ...review.route!, independent: false } },
        'A',
        ['B'],
        'Copy',
      ),
    ).toThrow();
  });
});
