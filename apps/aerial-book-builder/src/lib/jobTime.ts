/** SQLite job timestamps are UTC even though CURRENT_TIMESTAMP omits the zone. */
export function parseJobTimestamp(value: string): Date {
  const timestamp = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  return new Date(timestamp);
}
