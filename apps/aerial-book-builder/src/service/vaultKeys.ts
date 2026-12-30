import { departmentIndex } from './workspaceMenuKeys';

// Keyboard navigation is limited to rows already loaded in this Vault view.
// Never wrap from the final loaded row to the first while another page is pending.
export function vaultRowTarget(
  key: string,
  from: number | 'search',
  count: number,
): number | 'search' | undefined {
  if (count < 1) return;
  if (from === 'search') return key === 'ArrowDown' ? 0 : undefined;
  if (from < 0 || from >= count) return;
  switch (key) {
    case 'ArrowDown':
      return Math.min(count - 1, from + 1);
    case 'ArrowUp':
      return from === 0 ? 'search' : from - 1;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    case 'Escape':
      return 'search';
  }
}

export function vaultTabTarget(key: string | undefined, index: number, count: number, rtl = false) {
  if (index < 0 || index >= count) return;
  return departmentIndex(key, index, count, rtl);
}
