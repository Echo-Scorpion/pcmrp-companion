type Source = 'query' | 'result' | 'field' | 'other';
type Key = Pick<
  KeyboardEvent,
  'key' | 'isComposing' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'
>;

export function guideKey(event: Key, source: Source) {
  const { key, isComposing, altKey, shiftKey, ctrlKey, metaKey } = event;
  if (isComposing || altKey || shiftKey) return;
  if (ctrlKey || metaKey) return key.toLowerCase() === 'k' ? 'search' : undefined;
  // Slash is also part of a shop code (P/O) or caption. Leave normal text
  // entry, select boxes and the player's own navigation alone.
  if (key === '/' && source !== 'field' && source !== 'query') return 'search';
  if (source === 'query' && key === 'Enter') return 'open';
  if ((source === 'query' || source === 'result') && key === 'ArrowDown') return 'next';
  if (source !== 'result') return;
  if (key === 'ArrowUp') return 'previous';
  if (key === 'Home') return 'first';
  if (key === 'End') return 'last';
}
