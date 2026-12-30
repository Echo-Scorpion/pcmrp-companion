import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeanOwner } from './leanClient';
import { photoData } from './leanPhoto';
import { parsePeople, peopleHeader, personHeader } from './skillsTools';
import {
  attachPortraits,
  importProblem,
  reviewPeople,
  revisePortrait,
  type PersonPreview,
} from './skillsImportPortraits';

// Only the browser rasterizer is replaced here. The Playwright case decodes
// both file formats, checks the reviewed pixels and reopens the saved bytes.
vi.mock('./leanPhoto', () => ({ photoData: vi.fn() }));

const context: LeanOwner['context'] = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '84cefec0-7858-40d5-9e81-ca6a32fed599',
};
const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
  ),
  (c) => c.charCodeAt(0),
);
const file = (name: string, data: BlobPart = png, type = 'image/png') =>
  new File([data], name, { type });
const signal = () => new AbortController().signal;
const source = ['001,Alex Test,Bay 4,Day', '1,Alex Test,Bay 5,Night', 'e.3,Sam Test,Bay 6,Day'];
const review = () => reviewPeople(parsePeople(source.join('\n'), new Set()));
const payload = (rows: PersonPreview[]) => ({
  people: rows.map((r) => r.person),
  expected_context: context,
});

beforeEach(() => {
  vi.mocked(photoData)
    .mockReset()
    .mockImplementation(async (f) => ({
      mime: 'image/jpeg' as const,
      data: btoa('decoded ' + f.name),
    }));
});

describe('Skills employee import portraits', () => {
  it('rejects non-ASCII IDs before case folding could assign a portrait to another employee', () => {
    const examples = ['ı-7', 'ß', 'ſ', 'ﬃ', 'ı', 'ŉ', '１', 'a-ı', 'а', 'K', 'Α'];
    for (const id of examples) {
      for (const header of ['', 'Employee ID,Name,Station,Shift\r\n']) {
        expect(() => parsePeople(header + id + ',Alex,Bay 1,Day', new Set()), id).toThrow(/row 1/);
      }
    }
    const codes = ['i-7', 'ss', 's', 'ffi', 'i', '1', '001', 'a-i'];
    expect(
      parsePeople(codes.map((id) => id + ',Łódź,Bay 1,Day').join('\n'), new Set()).map(
        (person) => person.employee_id,
      ),
    ).toEqual(codes.map((id) => id.toUpperCase()));
  });

  it('preserves both templates, leading zeros and every ordering of the file selection', async () => {
    const names = ['001.png', '1.PNG', 'e.3.Png'];
    for (const separator of [',', '\t']) {
      for (const extended of [false, true]) {
        const text = [
          extended ? peopleHeader : personHeader,
          ...source.map((line, i) => line + (extended ? ',000' + i + ',QA,Prep|Lift' : '')),
        ]
          .join('\r\n')
          .replaceAll(',', separator);
        const parsed = parsePeople(text, new Set());
        const original = reviewPeople(parsed);
        expect(payload(original).people).toEqual(parsed);
        for (const first of names) {
          for (const second of names.filter((name) => name !== first)) {
            const third = names.find((name) => name !== first && name !== second)!;
            const files = [first, second, third].map((name) => file(name));
            const next = await attachPortraits(original, files, context, signal());
            expect(next.map((entry) => entry.fileName)).toEqual(names);
            expect(payload(next).people).toEqual(
              parsed.map((person, i) => ({
                ...person,
                photo: {
                  mime: 'image/jpeg',
                  data: btoa('decoded ' + names[i]),
                  alt: person.employee,
                },
              })),
            );
            expect(importProblem(next, context)).toBeUndefined();
          }
        }
        expect(original.every((entry) => !entry.person.photo && !entry.fileName)).toBe(true);
        expect(parsed[0].details?.clock_number).toBe(extended ? '0000' : undefined);
      }
    }
    expect(vi.mocked(photoData).mock.calls.every(([, original]) => !original)).toBe(true);
  });

  it('matches the 100-row limit one image at a time and rejects ambiguous spreadsheet IDs', async () => {
    for (const rows of [
      'a.1,Taylor,Bay 5,Day\nA.1,Casey,Bay 1,Day',
      '001,Taylor,Bay 5,Day\n001,Casey,Bay 1,Day',
    ]) {
      expect(() => parsePeople(rows, new Set())).toThrow(/duplicate row/i);
    }
    const ids = Array.from({ length: 100 }, (_, i) => String(i).padStart(3, '0'));
    const people = parsePeople(ids.map((id) => id + ',Alex,Bay 5,Day').join('\n'), new Set());
    const files = ids.map((id) => file(id + '.png')).reverse();
    let active = 0;
    let peak = 0;
    vi.mocked(photoData).mockImplementation(async (input) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { mime: 'image/jpeg' as const, data: btoa(input.name) };
    });
    const next = await attachPortraits(reviewPeople(people), files, context, signal());
    expect(peak).toBe(1);
    expect(photoData).toHaveBeenCalledTimes(100);
    expect(next.map(({ person }) => atob(person.photo!.data))).toEqual(
      ids.map((id) => id + '.png'),
    );
    expect(people.every((person) => !person.photo)).toBe(true);
  });

  it('refuses duplicate, ambiguous and unsupported picks before decoding any picture', async () => {
    const rows = review();
    const duplicates = [
      [file('e.3.png'), file('E.3.JPG', png, 'image/jpeg')],
      [file('001.png'), file('001.png')],
    ];
    for (const choices of duplicates) {
      await expect(attachPortraits(rows, choices, context, signal())).rejects.toThrow(/one photo/i);
    }
    for (const name of ['E-9.png', '0001.png', '1.backup.png']) {
      await expect(
        attachPortraits(rows, [file('1.png'), file(name)], context, signal()),
      ).rejects.toThrow(/employee ID/i);
    }
    for (const bad of [
      file('https://example.invalid/1.png'),
      file('001 .png'),
      file('1.svg', png, 'image/svg+xml'),
      file('1.gif'),
      file('1.png', png, 'image/jpeg'),
      file('1.png', png, ''),
      file('1.png', ''),
      file('1.png', new Uint8Array(10_000_001)),
    ]) {
      await expect(attachPortraits(rows, [bad], context, signal())).rejects.toThrow(/PNG|JPEG/i);
    }
    await expect(
      attachPortraits(
        rows,
        Array.from({ length: 101 }, () => file('1.png')),
        context,
        signal(),
      ),
    ).rejects.toThrow(/100/);
    expect(photoData).not.toHaveBeenCalled();
  });

  it('does not bind a name, clock number, or an existing portrait to another employee', async () => {
    const original = reviewPeople(
      parsePeople(peopleHeader + '\nE-18,TAYLOR,A,Day,0099,Shop,', new Set()),
    );
    for (const id of ['0099', 'TAYLOR']) {
      await expect(
        attachPortraits(original, [file(id + '.png')], context, signal()),
      ).rejects.toThrow(/employee ID/i);
    }
    const linked = await attachPortraits(original, [file('E-18.png')], context, signal());
    await expect(attachPortraits(linked, [file('e-18.png')], context, signal())).rejects.toThrow(
      /Remove/,
    );
    const renamed = revisePortrait(linked, 'E-18', 'Safety badge');
    expect(renamed[0].person.photo?.alt).toBe('Safety badge');
    expect(linked[0].person.photo?.alt).toBe('TAYLOR');
    for (const text of [' ', 'A'.repeat(97), 'A\u0000B']) {
      expect(importProblem(revisePortrait(linked, 'E-18', text), context)?.message).toContain(
        'E-18',
      );
    }
    const removed = revisePortrait(renamed, 'E-18');
    expect(removed).toEqual(original);
    expect(payload(removed).people[0]).not.toHaveProperty('remove_photo');
    const corrected = await attachPortraits(removed, [file('e-18.png')], context, signal());
    expect(corrected[0].fileName).toBe('e-18.png');
    expect(payload(corrected).people[0]).not.toHaveProperty('fileName');
  });

  it('rejects invalid signatures, trailing data, oversized dimensions and animation before decode', async () => {
    const wide = png.slice();
    new DataView(wide.buffer).setUint32(16, 16385);
    const large = png.slice();
    new DataView(large.buffer).setUint32(16, 5001);
    new DataView(large.buffer).setUint32(20, 5000);
    // Insert an acTL header with two frames and preserve IDAT. Only the pre-decode
    // chunk check is under test, so this synthetic chunk has a zero checksum.
    const animated = new Blob([
      png.slice(0, 33),
      Uint8Array.of(0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
      png.slice(33),
    ]);
    for (const bad of [
      file('1.jpg', png, 'image/jpeg'),
      file('1.png', '<svg/>'),
      file('1.png', png.slice(0, 24)),
      file('1.png', new Blob([png, 'extra'])),
      file('1.png', wide),
      file('1.png', large),
      file('1.png', animated),
    ]) {
      await expect(attachPortraits(review(), [bad], context, signal())).rejects.toThrow(/PNG|JPEG/);
    }
    expect(photoData).not.toHaveBeenCalled();
  });

  it('allows either exact dimension limit and enforces the normalized data ceiling', async () => {
    const rows = review();
    // The codec is mocked. Only the pre-decode bounds inspect these synthetic headers.
    for (const [width, height] of [
      [16_384, 1],
      [1, 16_384],
      [5000, 5000],
    ]) {
      const data = png.slice();
      const header = new DataView(data.buffer);
      header.setUint32(16, width);
      header.setUint32(20, height);
      vi.mocked(photoData).mockResolvedValueOnce({ mime: 'image/jpeg', data: 'A'.repeat(160_000) });
      const next = await attachPortraits(rows, [file('001.png', data)], context, signal());
      expect(next[0].person.photo?.data).toHaveLength(160_000);
    }
    for (const data of ['', 'A'.repeat(160_004)]) {
      vi.mocked(photoData).mockResolvedValueOnce({ mime: 'image/jpeg', data });
      await expect(attachPortraits(rows, [file('001.png')], context, signal())).rejects.toThrow(
        /001/,
      );
    }
    expect(rows[0].person).not.toHaveProperty('photo');
  });

  it('rejects a whole failed selection without losing earlier matches or exposing decoder details', async () => {
    const previous = await attachPortraits(review(), [file('001.png')], context, signal());
    const before = structuredClone(previous);
    vi.mocked(photoData)
      .mockResolvedValueOnce({ mime: 'image/jpeg', data: 'YQ==' })
      .mockRejectedValueOnce(new Error('private decoder detail'));
    const result = attachPortraits(previous, [file('1.png'), file('E.3.png')], context, signal());
    await expect(result).rejects.toThrow(/E\.3/);
    await expect(result).rejects.not.toThrow(/private decoder detail/);
    expect(previous).toEqual(before);
    expect(payload(previous).people.filter((row) => row.photo)).toHaveLength(1);
  });

  it('binds each selection to its original employee even if the source list is reordered during a read', async () => {
    const rows = review();
    const pending = attachPortraits(rows, [file('001.png'), file('1.png')], context, signal());
    // The first asynchronous file read has yielded. Reorder this original input in place.
    rows.reverse();
    const next = await pending;
    expect(next.map(({ person, fileName }) => [person.employee_id, fileName])).toEqual([
      ['001', '001.png'],
      ['1', '1.png'],
      ['E.3', undefined],
    ]);
    expect(rows.every(({ person }) => !person.photo)).toBe(true);
  });

  it('discards a late local file read before it can start decoding', async () => {
    const reviewBeforeEdit = review();
    const held = file('001.png');
    let release!: (bytes: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>((resolve) => {
      release = resolve;
    });
    const reader = vi.spyOn(held, 'arrayBuffer').mockReturnValueOnce(pending);
    const stop = new AbortController();
    const result = attachPortraits(reviewBeforeEdit, [held, file('1.png')], context, stop.signal);
    expect(reader).toHaveBeenCalledTimes(1);
    stop.abort();
    release(png.slice().buffer);
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(photoData).not.toHaveBeenCalled();
    expect(reviewBeforeEdit).toEqual(review());
  });

  it('stops at cancellation after a decode and never starts the next file', async () => {
    const rows = review();
    const stop = new AbortController();
    vi.mocked(photoData).mockImplementationOnce(async () => {
      stop.abort();
      return { mime: 'image/jpeg' as const, data: 'YQ==' };
    });
    await expect(
      attachPortraits(rows, [file('1.png'), file('001.png')], context, stop.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(photoData).toHaveBeenCalledTimes(1);
    expect(rows.every(({ person }) => person.photo === undefined)).toBe(true);
  });

  it('counts UTF-8 details, captions and expected_context at the exact 256 KiB command boundary', async () => {
    const rows = review();
    rows[2].person.employee = 'Älex 👨';
    const withPhotos = await attachPortraits(
      rows,
      [file('001.png'), file('1.png')],
      context,
      signal(),
    );
    const [a, b] = withPhotos.map(({ person }) => person.photo!);
    a.data = 'A'.repeat(140_000);
    b.data = '';
    const size = () => new Blob([JSON.stringify(payload(withPhotos))]).size;
    const room = 262_144 - size();
    b.data = 'A'.repeat(room - (room % 4));
    a.alt += 'x'.repeat(room % 4);
    expect(size()).toBe(262_144);
    expect(importProblem(withPhotos, context)).toBeUndefined();
    a.alt += 'x';
    expect(size()).toBe(262_145);
    expect(importProblem(withPhotos, context)?.message).toMatch(/256 KB/);
    expect(importProblem(revisePortrait(withPhotos, '1'), context)).toBeUndefined();
    vi.mocked(photoData).mockResolvedValue({ mime: 'image/jpeg', data: 'A'.repeat(160_000) });
    await expect(
      attachPortraits(rows, [file('001.png'), file('1.png')], context, signal()),
    ).rejects.toThrow(/256 KB/);
    expect(rows.every(({ person }) => !person.photo)).toBe(true);
  });
});
