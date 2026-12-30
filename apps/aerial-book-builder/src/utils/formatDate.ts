/**
 * Format an ISO date string to US style: "Feb 15, 2026".
 * Returns "--" for null/undefined, and the raw string on parse failure.
 */
export function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '--';
  try {
    const text = String(dateStr).trim();
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00` : text;
    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) {
      return dateStr;
    }
    return parsed.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}
