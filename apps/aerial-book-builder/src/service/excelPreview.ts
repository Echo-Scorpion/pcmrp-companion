const pageSize = 10;

// Picker pages refer to the original sheet indexes. Filtering never renumbers
// an occurrence or changes the identity of a checked row.
export function previewPage(rowCount: number, indexes: readonly number[] | undefined, at: number) {
  const count = indexes?.length ?? rowCount;
  const last = Math.max(0, Math.ceil(count / pageSize) - 1);
  const page = Math.max(0, Math.min(at, last));
  const first = page * pageSize;
  const visible = Array.from({ length: Math.min(pageSize, count - first) }, (_, i) =>
    indexes ? indexes[first + i] : first + i,
  );
  return { count, page, last, first, visible };
}

export function previewPageInput(value: string, last: number) {
  const requested = Number(value);
  return Number.isSafeInteger(requested) && requested >= 1 && requested <= last + 1
    ? requested - 1
    : null;
}
