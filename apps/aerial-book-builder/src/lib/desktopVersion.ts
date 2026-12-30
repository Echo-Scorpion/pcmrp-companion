// Same three numeric fields as the signed Windows release manifest.
export function isDesktopVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/.test(value);
}

export function compareDesktopVersions(left: string, right: string): number {
  return left.localeCompare(right, 'en', { numeric: true });
}
