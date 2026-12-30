import { describe, expect, it, vi } from 'vitest';
import type {
  ControlledDetail,
  SkillsItemPreview,
  SkillsTrainingItem,
} from '../generated/types.gen';
import { bindItem, currentManual, readOriginal, reviewed, sameManual } from './reference';

const manual = { code: 'DRAW-2', revision: '4', sha256: 'd'.repeat(64) };
const procedure = { procedure_id: 'A', revision: '2' };
const item = {
  skill_id: 'CHECK',
  skill: 'Check spacing',
  course_id: 'HAND',
  level: 1,
  manual,
} as SkillsTrainingItem;
const link = { skill_id: 'CHECK', skill: 'Check spacing', previous_manual: manual, procedure };
const detail = {
  publication: {
    code: manual.code,
    revision: '4',
    latest_revision: '4',
    status: 'current',
    kind: 'drawing',
    withdrawn: null,
    title: 'Spacing',
  },
  definition: {
    file: { sha256: manual.sha256, media_type: 'application/pdf', byte_length: 800 },
    pages: 3,
  },
} as ControlledDetail;
const report = {
  link,
  targets: 1,
  assessed: 1,
  courses: [],
  open_assignments: 0,
  preview: 'b'.repeat(64),
} as SkillsItemPreview;
const file = detail.definition.file!;
const original = { encoded: 'fixture', bytes: new Uint8Array(800), file };

describe('Training material changes', () => {
  it('never transfers a grade, assignment or file data from a course row', () => {
    expect(bindItem(item, { procedure })).toEqual(link);
    expect(currentManual(detail)).toEqual(manual);
    expect(sameManual(manual, { ...manual, revision: '5' })).toBe(false);
  });
  it('requires matching scope, counts, material and a complete review token', () => {
    expect(reviewed(report, link)).toBe(true);
    for (const change of [
      { targets: 0 },
      { assessed: -1 },
      { targets: 1.5 },
      { open_assignments: 2 },
      { preview: 'no' },
      { link: { ...link, skill: 'Other' } },
      { link: { ...link, previous_manual: { ...manual, revision: '1' } } },
      { link: { ...link, procedure: { ...procedure, revision: '1' } } },
    ]) {
      expect(reviewed({ ...report, ...change }, link)).toBe(false);
    }
  });
  it('only shows an original that remains current through the full download', async () => {
    const read = vi.fn(async () => detail);
    const bytes = vi.fn(async () => original);
    const access = { valid: () => true, read, original: bytes };
    expect(await readOriginal(manual, access, new AbortController().signal)).toEqual({
      ...original,
      title: 'Spacing',
    });
    expect(read).toHaveBeenCalledTimes(2);
    read.mockResolvedValueOnce(detail).mockResolvedValueOnce({
      ...detail,
      publication: { ...detail.publication, status: 'withdrawn' },
    });
    await expect(readOriginal(manual, access, new AbortController().signal)).rejects.toThrow();
    bytes.mockResolvedValueOnce({ ...original, file: { ...file, sha256: 'a'.repeat(64) } });
    await expect(readOriginal(manual, access, new AbortController().signal)).rejects.toThrow();
  });
  it('does not request content on another revision, account loss or inactive view', async () => {
    const bytes = vi.fn(async () => original);
    const access = { valid: () => true, read: async () => detail, original: bytes };
    await expect(
      readOriginal({ ...manual, revision: '3' }, access, new AbortController().signal),
    ).rejects.toThrow();
    await expect(
      readOriginal(manual, { ...access, valid: () => false }, new AbortController().signal),
    ).rejects.toThrow();
    await expect(readOriginal(manual, access, AbortSignal.abort())).rejects.toThrow();
    expect(bytes).not.toHaveBeenCalled();
  });
});
