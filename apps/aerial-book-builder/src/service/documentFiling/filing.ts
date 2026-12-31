import type { ControlledPublication, DocumentType } from '../generated/types.gen';
import { documentKinds, unsafeDocumentText } from '../controlledModel';

export const defaultTypes: DocumentType[] = (['drawing', 'sop', 'checklist'] as const).map(
  (kind) => ({ id: kind, name: documentKinds[kind], kind }),
);

export function publicationType(record: Pick<ControlledPublication, 'kind' | 'document_type'>) {
  return record.document_type?.name ?? documentKinds[record.kind];
}

export function typeForApproval(choice: DocumentType) {
  if (choice.id === choice.kind && choice.name === documentKinds[choice.kind]) return;
  return choice;
}

export function nextDocumentNumber(start: string | null | undefined, used: string[]) {
  if (!start || !/^DOC-[0-9]{6,36}$/.test(start)) return;
  let number = BigInt(start.slice(4));
  const blocked = new Set(used.map((code) => code.trim().toUpperCase()));
  while (number < 10n ** 36n) {
    const candidate = 'DOC-' + number.toString().padStart(6, '0');
    if (!blocked.has(candidate)) return candidate;
    number++;
  }
}

export const separator = ' › ';
const key = (text: string) => text.normalize('NFC').toLowerCase().trim();

export function folderChoices(
  folders: string[],
  parent: string,
  search: string,
  delim = separator,
) {
  const prefix = parent ? parent + delim : '';
  const needle = key(search);
  const found = new Map<string, string>();
  for (const path of folders) {
    if (!path.startsWith(prefix) || path === parent) continue;
    const fragments = path.slice(prefix.length).split(delim);
    const node = needle ? path : prefix + fragments[0];
    if (key(node).includes(needle) && !found.has(key(node))) found.set(key(node), node);
  }
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

export function childFolder(
  parent: string,
  name: string,
  folders: string[],
  delim = separator,
  limit = 60,
) {
  const value = name.trim().normalize('NFC');
  const full = parent ? parent + delim + value : value;
  if (
    !value ||
    /^[.]{1,2}$/.test(value) ||
    /[›,/\\\p{C}]/u.test(value) ||
    unsafeDocumentText(value) ||
    Array.from(full).length > limit ||
    folderChoices(folders, parent, '', delim).some((path) => key(path) === key(full))
  )
    return;
  return full;
}
