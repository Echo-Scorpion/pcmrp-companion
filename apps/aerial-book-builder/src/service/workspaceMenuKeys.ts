type KeyPress = Pick<
  KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

// Leave native editing, input method composition and browser shortcuts alone.
export function menuKey(event: KeyPress) {
  if (event.defaultPrevented || event.isComposing || event.altKey) return;
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === 'k') return event.shiftKey ? 'quick' : 'search';
    return;
  }
  if (!event.shiftKey) return event.key;
}

export function navigationCommand(
  event: KeyPress,
  state: { side: boolean; quick: boolean; drawer: boolean; modal: boolean },
) {
  if (state.modal) return;
  const key = menuKey(event);
  if (key === 'Escape' && state.drawer) return 'dismiss';
  if (key === 'search' && state.side) return 'sidebar';
  if ((key === 'search' || key === 'quick') && state.quick) return 'quick';
}

export function searchKey(event: KeyPress, surface: 'sidebar' | 'quick', query: string) {
  const key = menuKey(event);
  if (key === 'Escape') return surface === 'sidebar' && query ? 'clear' : 'dismiss';
  if (key === 'search' || key === 'quick') return surface === 'quick' ? 'select' : undefined;
  if (key === 'Enter' || key === 'ArrowUp' || key === 'ArrowDown') return key;
}

// The parent trigger sits outside the list at -1. Down enters at the first
// page, Up at the last. Home and End stay within the current group.
export function menuIndex(key: string | undefined, index: number, count: number) {
  if (!count) return;
  if (key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowUp') return index <= 0 ? count - 1 : index - 1;
  if (index < 0) return;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
}

// Catalog tiles stop at the ends rather than wrapping like the department menu.
export function libraryIndex(
  key: string | undefined,
  index: number,
  count: number,
  columns: number,
  rtl: boolean,
) {
  if (index < 0 || index >= count || columns < 1) return;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowUp') return Math.max(0, index - columns);
  if (key === 'ArrowDown') return Math.min(count - 1, index + columns);
  if (key === 'ArrowRight' || key === 'ArrowLeft') {
    const advance = key === (rtl ? 'ArrowLeft' : 'ArrowRight');
    return advance ? Math.min(count - 1, index + 1) : Math.max(0, index - 1);
  }
}

export function departmentIndex(
  key: string | undefined,
  index: number,
  count: number,
  rtl: boolean,
) {
  if (key === 'Home' || key === 'End') return menuIndex(key, index, count);
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
  const forward = key === (rtl ? 'ArrowLeft' : 'ArrowRight');
  return menuIndex(forward ? 'ArrowDown' : 'ArrowUp', index, count);
}

// Guide and remove buttons are Tab stops within a result. Treat them as
// part of that result when the user switches back to arrow navigation.
export function searchRowIndex(rows: HTMLButtonElement[], target: EventTarget | null) {
  const row = target instanceof Element ? target.closest('[data-quick-row]') : null;
  return rows.findIndex((item) => item === target || row?.contains(item));
}

export function outsideMenu(
  menu: Pick<HTMLElement, 'contains' | 'ownerDocument'> | null,
  target: Node | null,
  type: string,
) {
  if (!target || !menu || menu.contains(target)) return false;
  // Windows accessibility can briefly release focus to the document
  // before invoking a menu item. A pointer on the same background is real.
  const { body, documentElement } = menu.ownerDocument;
  return type === 'pointerdown' || (target !== body && target !== documentElement);
}
