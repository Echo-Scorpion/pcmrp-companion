export function productionLookup(value: string) {
  const text = value.trim();
  if (!text) return { id: '', invalid: false };
  if (/^WO-[0-9A-F]{16}$/i.test(text)) return { id: text.toUpperCase(), invalid: false };
  if (/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(text))
    return { id: text.replaceAll('-', '').toLowerCase(), invalid: false };
  return { id: '', invalid: true };
}

export function lookupFields(id: string) {
  if (id.startsWith('WO-')) return { release_id: id };
  return id ? { preparation_id: id } : {};
}
