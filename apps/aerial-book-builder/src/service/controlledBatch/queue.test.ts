import { expect, it } from 'vitest';
import { draftFor } from './draft';
import { confirmRow, editRow, fileConflict, seenPage, type Row } from './queue';

function selected(name: string, hash: string): Row {
  return {
    id: name,
    name,
    selected: true,
    draft: { ...draftFor(name), reason: 'Approved the new fixture.' },
    intake: {
      file: { media_type: 'application/pdf', sha256: hash.repeat(64), byte_length: 10 },
      bytes: new Uint8Array(10),
    },
  };
}

it('catches number and byte duplicates before upload and allows excluding a conflicting item', () => {
  const original = selected('DW-02-A.pdf', 'a');
  const label = selected('dw-02-b.pdf', 'b');
  const copy = selected('DW-03-B.pdf', 'a');
  expect(fileConflict(original, [original, label])).toMatch(/number/i);
  expect(fileConflict(original, [original, copy])).toMatch(/same file/i);
  expect(fileConflict(original, [original, { ...copy, selected: false }])).toBeUndefined();
  expect(fileConflict({ ...original, draft: draftFor('unmarked.jpg') }, [original])).toMatch(
    /number/i,
  );
});

it('requires each rendered page of this upload, explicit review and unchanged metadata', () => {
  const row = { ...selected('SOP-21-A.pdf', 'b'), upload: 'u1', history: { labels: [] } };
  const seen = seenPage(row, 'u1', 1, 2);
  expect(confirmRow(seenPage(seen, 'u1', 1, 2), false).approval).toBeUndefined();
  expect(confirmRow(seenPage(seen, 'old', 2, 2), false).approval).toBeUndefined();
  expect(confirmRow(seenPage(seen, 'u1', 3, 2), false).approval).toBeUndefined();
  expect(confirmRow(seenPage(seen, 'u1', 2, 65), false).approval).toBeUndefined();
  const read = seenPage(seen, 'u1', 2, 2);
  expect(read.approval).toBeUndefined();
  const confirmed = confirmRow(read, false);
  expect(confirmed.approval).toMatchObject({
    code: 'SOP-21',
    confirmed: true,
    expected_revision: '0',
    upload_id: 'u1',
  });
  expect(editRow(confirmed, { title: 'A new title' }).approval).toBeUndefined();
  expect(editRow(confirmed, { code: 'DW-88' }).history).toBeUndefined();
  expect(editRow({ ...confirmed, pending: true }, { code: 'DW-88' })).toEqual({
    ...confirmed,
    pending: true,
  });
});
