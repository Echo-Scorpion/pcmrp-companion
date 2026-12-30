export const CORE_PATHS = {
  books: '/production/books',
  productionOrders: '/production/one-off-production-orders',
  workOrders: '/production/one-off-work-orders',
  inventory: '/inventory',
  drawings: '/engineering/drawings',
} as const;

export const CORE_HOME = CORE_PATHS.books;

export const CORE_NAVIGATION = [
  { id: 'production', label: 'Book Builder', path: CORE_PATHS.books },
  { id: 'production-orders', label: 'Production Orders', path: CORE_PATHS.productionOrders },
  { id: 'work-orders', label: 'Work Orders', path: CORE_PATHS.workOrders },
  { id: 'inventory', label: 'Inventory', path: CORE_PATHS.inventory },
  { id: 'engineering', label: 'Drawings', path: CORE_PATHS.drawings },
] as const;

export function coreTabId(path: string) {
  const selected = CORE_NAVIGATION.find((entry) => entry.path === path) ?? CORE_NAVIGATION[0];
  return 'core-tab-' + selected.id;
}

/** Old preferences must not resurrect retired routes. Keep core query selections. */
export function resolveCorePath(value: unknown): string {
  if (typeof value !== 'string') return CORE_HOME;
  const pathname = value.split(/[?#]/, 1)[0];
  return CORE_NAVIGATION.some((item) => item.path === pathname) ? value : CORE_HOME;
}
