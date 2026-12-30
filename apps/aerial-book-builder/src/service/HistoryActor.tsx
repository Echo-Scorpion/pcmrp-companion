// Names are a display aid. Keep the audit identity inspectable even if it has no label yet.
export function HistoryActor({ id, name }: { id?: string | null; name?: string | null }) {
  if (!id) return null;
  const label = name?.trim().split('\\').at(-1)?.trim();
  const isSid = /^S-\d+-/i.test(id);
  const fallback = isSid ? 'Account ending in ' + id.split('-').at(-1) : id;
  return (
    <bdi title={isSid ? 'Account ID ' + id : undefined} style={{ overflowWrap: 'anywhere' }}>
      {label && !/^S-\d+-/i.test(label) ? label : fallback}
    </bdi>
  );
}
