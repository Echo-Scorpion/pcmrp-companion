export const tagKey = (value: string) => value.trim().toLowerCase().normalize('NFC');

export function appendRestricted(values: string[], tag: string, allowed: string[]) {
  if (!allowed.includes(tag) || !tag.trim() || tag.includes(',')) return null;
  const existing = values.map((value) => value.trim()).filter(Boolean);
  if (existing.length >= 8 || existing.some((label) => tagKey(label) === tagKey(tag))) return null;
  return [...existing, tag];
}
