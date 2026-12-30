// Catalog lookups coalesce a burst of typing. Clearing a field restores the
// unfiltered page on the next turn, still cancellable on navigation.
export const catalogTypingMs = 120;
export function catalogSearchDelay(text: string) {
  return text.trim() ? catalogTypingMs : 0;
}
