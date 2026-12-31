import { unsafeDocumentText } from '../controlledModel';

export function validSharedLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    Array.from(value).length <= 28 &&
    !/[\p{C},/|]/u.test(value) &&
    !unsafeDocumentText(value)
  );
}

export const tagKey = (value: string) => value.trim().toLowerCase().normalize('NFC');

export function appendRestricted(values: string[], tag: string, allowed: string[]) {
  if (!allowed.includes(tag) || !tag.trim() || tag.includes(',')) return null;
  const existing = values.map((value) => value.trim()).filter(Boolean);
  if (existing.length >= 8 || existing.some((label) => tagKey(label) === tagKey(tag))) return null;
  return [...existing, tag];
}

export function validTagSettings(value: unknown) {
  if (value == null) return true;
  if (
    typeof value !== 'object' ||
    !('revision' in value) ||
    typeof value.revision !== 'string' ||
    !/^(0|[1-9]\d*)$/.test(value.revision) ||
    !('allow_new' in value) ||
    typeof value.allow_new !== 'boolean' ||
    !('choices' in value) ||
    !Array.isArray(value.choices) ||
    value.choices.length > 500
  )
    return false;
  return (
    value.choices.every(validSharedLabel) &&
    new Set(value.choices.map(tagKey)).size === value.choices.length
  );
}
