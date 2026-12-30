import { imageBounds } from './accountProfile/personalPhoto';
import { UiFailure } from './interfaceLanguage/issue';
import type { LeanOwner } from './leanClient';
import { photoData } from './leanPhoto';
import { leanCode, leanId, leanLabel } from './leanValues';
import type { SkillsPersonChange } from './skillsClient';

// Only person is sent to the service. File names live in the open review.
export type PersonPreview = { person: SkillsPersonChange; fileName?: string };
type Context = LeanOwner['context'];

export function reviewPeople(people: readonly SkillsPersonChange[]): PersonPreview[] {
  return people.map((person) => ({ person }));
}

export function revisePortrait(rows: readonly PersonPreview[], id: string, alt?: string) {
  return rows.map((row): PersonPreview => {
    if (row.person.employee_id !== id || !row.person.photo) return row;
    const person = { ...row.person };
    if (alt === undefined) {
      delete person.photo;
      return { person };
    }
    person.photo = { ...row.person.photo, alt };
    return { person, fileName: row.fileName };
  });
}

// Count the same UTF-8 command as leanWrite, including the service context.
// The shared writer checks the bound again immediately before dispatch.
function oversized(rows: readonly PersonPreview[], context: Context) {
  const people = rows.map(({ person }) => person);
  const command = JSON.stringify({ people, expected_context: context });
  return new TextEncoder().encode(command).length > 256 * 1024;
}

export function importProblem(rows: readonly PersonPreview[], context: Context) {
  for (const { person } of rows) {
    if (person.photo && !leanLabel(person.photo.alt)) {
      return new UiFailure('Describe the photo for {id} in 1 to 96 characters.', {
        id: person.employee_id,
      });
    }
  }
  if (oversized(rows, context)) {
    return new UiFailure('The record exceeds 256 KB. Reduce photo sizes or split the batch.');
  }
  return undefined;
}

function fileId(file: File, number: number) {
  // Do not interpret paths, names, clock numbers or Unicode lookalikes as IDs.
  // A period within an ID is valid. Strip only the final image extension.
  const match = /^([A-Za-z0-9._-]+)\.(png|jpe?g)$/i.exec(file.name);
  const id = match && leanCode(match[1]);
  if (!match || !id || !leanId.test(id)) {
    throw new UiFailure(
      'File {number} must be a PNG or JPEG named with an employee ID, like E-18.jpg.',
      { number },
    );
  }
  const mime = match[2].toLowerCase() === 'png' ? 'image/png' : 'image/jpeg';
  if (file.type !== mime || !file.size || file.size > 10_000_000) {
    throw new UiFailure(
      'Choose a nonempty PNG or JPEG up to 10 MB for {id}. Check the file type and extension.',
      { id },
    );
  }
  return id;
}

// Reject truncated input and animated PNGs before the browser chooses a frame.
// The employee editor's decoder still verifies and re-encodes the actual pixels.
function singleImage(mime: string, bytes: Uint8Array) {
  imageBounds(mime, bytes);
  if (mime === 'image/jpeg') return bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let data = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const size = view.getUint32(at);
    const type = view.getUint32(at + 4);
    at += size + 12;
    if (type === 0x6163544c) return false; // acTL
    if (type === 0x49444154) data = true; // IDAT
    if (type === 0x49454e44) return data && !size && at === bytes.length; // IEND
  }
  return false;
}

async function decode(file: File, id: string, signal: AbortSignal) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    if (!singleImage(file.type, bytes)) throw Error();
    const photo = await photoData(file, false);
    signal.throwIfAborted();
    if (!photo.data || photo.data.length > 160_000) throw Error();
    return photo;
  } catch {
    signal.throwIfAborted();
    throw new UiFailure(
      'Cannot read the photo for {id}. Choose a smaller, single PNG or JPEG up to 25 megapixels and 16,384 pixels per side.',
      { id },
    );
  }
}

export async function attachPortraits(
  rows: readonly PersonPreview[],
  files: readonly File[],
  context: Context,
  signal: AbortSignal,
): Promise<PersonPreview[]> {
  signal.throwIfAborted();
  if (files.length > 100) throw new UiFailure('Choose up to 100 employee photos at a time.');
  const byId = new Map(rows.map(({ person }, index) => [person.employee_id, index]));
  const chosen = new Set<string>();
  const plan = files.map((file, position) => {
    const id = fileId(file, position + 1);
    const index = byId.get(id);
    if (index === undefined) {
      throw new UiFailure(
        'No matching employee ID {id}. Rename the file to match an ID in the preview.',
        { id },
      );
    }
    if (chosen.has(id)) {
      throw new UiFailure('Choose only one photo for {id}. Remove the duplicate and try again.', {
        id,
      });
    }
    const { person } = rows[index];
    if (person.photo) {
      throw new UiFailure('Remove the current photo for {id} before choosing a replacement.', {
        id,
      });
    }
    chosen.add(id);
    // Bind the employee now. A caller may reorder its source while a file is being read.
    return { file, id, index, person: { ...person } };
  });

  // Decode one file at a time. Never publish a partial selection if any file fails.
  const next = [...rows];
  for (const { file, id, index, person } of plan) {
    signal.throwIfAborted();
    const photo = await decode(file, id, signal);
    signal.throwIfAborted();
    next[index] = {
      fileName: file.name,
      person: { ...person, photo: { ...photo, alt: person.employee } },
    };
    if (oversized(next, context)) {
      throw new UiFailure('The record exceeds 256 KB. Reduce photo sizes or split the batch.');
    }
  }
  return next;
}
