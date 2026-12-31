import type { UiKey } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanPhoto } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';

const method = 'service.kanban.image-search';
const unavailable =
  'The public image search is unavailable. Try again later or choose a photo from this device.';
const changed = 'Your access or workspace changed. Reopen Kanban and check supervisor access.';
const invalid = 'The photo results could not be verified. Search again.';
const badWords =
  'Use up to five generic words with 2 to 24 letters each. Leave out codes, names, numbers and links.';
export const defaultProjectContact = 'https://utembuckets.com/contact/';
export const commonsLicense = 'https://creativecommons.org/publicdomain/zero/1.0/';
export const sourcePage = (id: number) => 'https://commons.wikimedia.org/?curid=' + id;

export type Choice = {
  id: number;
  title: string;
  creator: string | null;
  mime: 'image/jpeg';
  data: string;
};
export type PhotoPage = {
  query: string;
  offset: number;
  next_offset: number | null;
  items: Choice[];
  skipped: boolean;
};
type Credit = { id: number; creator: string | null; caption: string; source: string };

const messages: Record<string, UiKey> = {
  'card-image-config':
    'This installation needs a public project contact URL. Ask your administrator or use a local photo.',
  'card-image-mode':
    'Public image search requires the connected service in the main window. You can still choose a local photo.',
  'card-image-invalid':
    'Check the public search terms and reopen the search to review its contact page.',
  'card-image-rate':
    'Wikimedia search is paused. Wait before searching again or choose a local photo.',
  'library-denied':
    'Kanban supervisor access could not be confirmed. Reopen Kanban to check access.',
};

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input);
}

function verify(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.supervise || !owner.valid()) throw new UiFailure(changed);
}

function publicContact(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 100 &&
    /^https:\/\/(?:www\.)?[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.(?:org|com|net|us|ca|io|co|co\.uk|com\.au|edu)\/(?:contact(?:-us)?\/?)?$/u.test(
      value,
    ) &&
    value === value.trim()
  );
}

export function normalizeWords(raw: string) {
  if (!/^[a-zA-Z ]{2,48}$/.test(raw)) return null;
  const words = raw.trim().toLowerCase().split(/ +/);
  return words.length <= 5 && words.every((word) => word.length >= 2 && word.length <= 24)
    ? words.join(' ')
    : null;
}

async function invokeSearch(
  owner: LeanOwner,
  command: Record<string, unknown>,
  signal: AbortSignal,
) {
  verify(owner, signal);
  let response: unknown;
  try {
    response = await sidecarCall(method, {
      expected_context: {
        actor_sid: owner.context.actor_sid,
        instance_id: owner.context.instance_id,
      },
      command,
    });
  } catch (reason) {
    verify(owner, signal);
    const key = reason instanceof Error ? reason.message : String(reason);
    throw new UiFailure(Object.hasOwn(messages, key) ? messages[key] : unavailable);
  }
  verify(owner, signal);
  if (
    !record(response) ||
    !record(response.context) ||
    response.context.actor_sid !== owner.context.actor_sid ||
    response.context.instance_id !== owner.context.instance_id ||
    !publicContact(response.contact)
  )
    throw new UiFailure(invalid);
  return { ...response, contact: response.contact } as Record<string, unknown> & {
    contact: string;
  };
}

export async function openSearch(owner: LeanOwner, signal: AbortSignal) {
  const result = await invokeSearch(owner, { action: 'details' }, signal);
  return result.contact;
}

function plain(value: unknown, size: number): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length >= 1 &&
    value.length <= size &&
    !/[\p{C}\p{Zl}\p{Zp}<>[\]|@]/u.test(value) &&
    !value.includes('://')
  );
}

function jpeg(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 160000 ||
    value.length < 8 ||
    value.length % 4 ||
    !value.startsWith('/9j/')
  )
    return false;
  try {
    const bytes = atob(value);
    return bytes.endsWith('\xff\xd9') && btoa(bytes) === value;
  } catch {
    return false;
  }
}

function photo(value: unknown): value is Choice {
  return (
    record(value) &&
    Object.keys(value).sort().join() === 'creator,data,id,mime,title' &&
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    value.id >= 1 &&
    value.id <= 9_999_999_999 &&
    plain(value.title, 240) &&
    (value.creator === null || plain(value.creator, 72)) &&
    value.mime === 'image/jpeg' &&
    jpeg(value.data)
  );
}

export async function searchPhotos(
  owner: LeanOwner,
  raw: string,
  offset: number,
  consent: boolean,
  contact: string,
  signal: AbortSignal,
): Promise<PhotoPage> {
  const query = normalizeWords(raw);
  if (!query) throw new UiFailure(badWords);
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset >= 60 ||
    offset % 6 ||
    !publicContact(contact) ||
    consent !== true
  )
    throw new UiFailure('Check the public keywords and contact page before searching.');
  const response = await invokeSearch(
    owner,
    { action: 'search', contact, terms: { query, offset, consent: true } },
    signal,
  );
  const { items, next_offset, skipped } = response;
  if (
    response.contact !== contact ||
    response.query !== query ||
    response.offset !== offset ||
    (next_offset !== null && (next_offset !== offset + 6 || offset >= 54)) ||
    typeof skipped !== 'boolean' ||
    !Array.isArray(items) ||
    items.length > 6 ||
    !items.every(photo) ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw new UiFailure(invalid);
  return { query, offset, next_offset, skipped, items };
}

function suffix(choice: Pick<Choice, 'id' | 'creator'>) {
  return (
    ' [CC0 Commons #' +
    choice.id +
    (choice.creator && choice.creator.length <= 36 ? ' · ' + choice.creator : '') +
    ']'
  );
}
export const captionLimit = (choice: Pick<Choice, 'id' | 'creator'>) => 96 - suffix(choice).length;

export function attachPhoto(choice: Choice, description: string, verified: boolean): LeanPhoto {
  const check = 'Check the image and its source before using it.';
  if (!verified || !photo(choice)) throw new UiFailure(check);
  const fallback = choice.title.length <= captionLimit(choice) ? choice.title : 'Part photo';
  const caption = (description.trim() || fallback).replace(/\p{Zs}/gu, ' ');
  if (!plain(caption, captionLimit(choice))) throw new UiFailure(check);
  return { data: choice.data, mime: choice.mime, alt: caption + suffix(choice) };
}

export function creditFor(value?: LeanPhoto | null): Credit | null {
  if (!value || value.mime !== 'image/jpeg' || value.alt.length > 96) return null;
  const match = /^(.*) \[CC0 Commons #([1-9][0-9]{0,9})(?: · ([^[\]]+))?\]$/u.exec(value.alt);
  if (!match || !plain(match[1], 96) || (match[3] && !plain(match[3], 36))) return null;
  const id = Number(match[2]);
  return { id, caption: match[1], creator: match[3] ?? null, source: sourcePage(id) };
}
