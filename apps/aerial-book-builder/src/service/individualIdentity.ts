/** Match the service's canonical PartNumber and Unicode character bound. */
export function validIndividualPart(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value !== value.trim().toUpperCase()) return false;
  let characters = 0;
  for (const character of value) {
    if (++characters > 256 || character.charCodeAt(0) < 32) return false;
  }
  return true;
}
