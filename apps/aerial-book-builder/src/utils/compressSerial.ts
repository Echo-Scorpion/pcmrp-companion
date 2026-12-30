/**
 * Compress aerial serial numbers into a short filename-friendly string.
 *
 * Contiguous ranges with a common prefix are compressed:
 *   UTLN34044, UTLN34045, UTLN34046 -> UTLN34044-6
 *   UTLN34049, UTLN34050, UTLN34051 -> UTLN34049-51
 *
 * Non-contiguous or mixed-prefix lists fall back to comma-space joined.
 */
export function compressSerial(parts: string[]): string {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];

  // Find longest common prefix
  let prefix = parts[0];
  for (let i = 1; i < parts.length; i++) {
    while (!parts[i].startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
      if (prefix.length === 0) return parts.join(', ');
    }
  }

  // Extract numeric suffixes after the common prefix
  const suffixes: number[] = [];
  for (const part of parts) {
    const suffixStr = part.slice(prefix.length);
    if (!suffixStr || !/^\d+$/.test(suffixStr)) {
      return parts.join(', ');
    }
    suffixes.push(parseInt(suffixStr, 10));
  }

  // Check if numeric suffixes form a contiguous range
  const sorted = [...suffixes].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      return parts.join(', ');
    }
  }

  // Build compressed form: first_full-differing_suffix_of_last
  const sortedParts = [...parts].sort(
    (a, b) => parseInt(a.slice(prefix.length), 10) - parseInt(b.slice(prefix.length), 10),
  );
  const first = sortedParts[0];
  const last = sortedParts[sortedParts.length - 1];

  // Find differing suffix
  let commonLen = 0;
  for (let i = 0; i < Math.min(first.length, last.length); i++) {
    if (first[i] === last[i]) {
      commonLen++;
    } else {
      break;
    }
  }
  const diffSuffix = last.slice(commonLen);

  return `${first}-${diffSuffix}`;
}
