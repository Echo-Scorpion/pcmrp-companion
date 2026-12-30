import { systemCatalog, systemIds, type SystemId } from './companySystems';
import type { UiText } from './interfaceLanguage';

export const isSystemPage = (id: string): id is SystemId => Object.hasOwn(systemCatalog, id);

export const systemLabels = Object.fromEntries(
  systemIds.map((id) => [id, systemCatalog[id][0]]),
) as {
  readonly [K in SystemId]: (typeof systemCatalog)[K][0];
};

export const partDestinationLabels = {
  inventory: 'Inventory',
  books: 'Book Builder',
  reports: 'Production Reports',
  'work-orders': 'Work Orders',
  shortages: 'Shortages',
  mrp: 'Purchasing MRP',
  quotes: 'Supplier Quotes',
  drawings: 'Drawings',
  'bom-editor': 'BOM Editor',
  settings: 'Settings',
} as const;

export const workflowLabels = {
  ...partDestinationLabels,
  ...systemLabels,
  'purchase-orders': 'Purchase orders',
  parts: 'Parts',
  ecns: 'ECNs',
  vault: 'Vault',
  'bom-bulk': 'Bulk Changes',
} as const;
export const isBomEditorPage = (value: string | undefined): value is 'bom-editor' | 'bom-bulk' =>
  value === 'bom-editor' || value === 'bom-bulk';

export type Workflow = keyof typeof workflowLabels;

const aliases: Partial<Record<Workflow, string>> = {
  inventory: 'stock search lookup items',
  books: 'print aerial sales orders',
  reports: 'production order print',
  'work-orders': 'workorders weld force wo',
  shortages: 'short parts',
  mrp: 'ordering replenishment material requirements',
  quotes: 'rfq request quotation vendor pricing',
  'purchase-orders': 'po approvals receiving receipts inspection returns vendor orders',
  'bom-editor': 'boms bills of materials assemblies',
  'bom-bulk': 'bom boms replace components',
  ecns: 'engineering changes approval release proposed',
  vault: 'autodesk engineering files versions revisions inventor cad',
  parts: 'inventory edit create part',
  dispatch: 'clock start stop time job employee assigned operation labor work order',
  picking: 'picklist stock stage issue warehouse allocation returns',
  sales: 'customer sales order delivery promises blanket release',
  documents: 'controlled documents drawing attachments revisions file',
  forms: 'dynamic documents inspection form checks checklist sign',
  kanban: 'bin refill material signal scan label card',
  procedures: 'SOPs steps how to instruction standard work',
  skills:
    'my training courses quizzes assignments matrix qualifications certifications renewal trainer station',
  planning: 'schedule capacity demand load orders material plan scenario',
  'lead-times': 'supplier vendor days receiving production delivery history',
  'agent-api': 'MCP agent API integrations assistant connections',
};

// A label pasted from another Windows application can use combining marks
// where the interface has a single accented character.
export const searchName = (value: string) =>
  value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

export const topMenuLabels = { mrp: 'MRP', quotes: 'Quotes' } as const;

export function exactPages(
  pages: readonly Workflow[],
  query: string,
  localized?: (id: Workflow) => string,
  text?: UiText,
): Workflow[] | undefined {
  const name = searchName(query);
  const exact =
    pages.find((page) => localized && searchName(localized(page)) === name) ??
    pages.find((page) => searchName(workflowLabels[page]) === name);
  if (exact) return [exact];

  // Some top menu buttons use short labels. Typing the BOMs heading
  // should show both destinations in the order printed in the submenu.
  const matches = (key: 'MRP' | 'Quotes' | 'BOMs') =>
    searchName(key) === name || (text && searchName(text(key)) === name);
  if (matches('BOMs'))
    return (['bom-editor', 'bom-bulk'] as const).filter((id) => pages.includes(id));
  for (const id of ['mrp', 'quotes'] as const)
    if (matches(topMenuLabels[id])) return pages.includes(id) ? [id] : [];
}

// Match only the caller's visible pages. A department or alias remains searchable
// until the employee has typed the complete name of a page they can use.
export function preferredPages(
  pages: readonly Workflow[],
  query: string,
  department: (id: Workflow) => string = () => '',
  localized?: (id: Workflow) => string,
  text?: UiText,
) {
  return (
    exactPages(pages, query, localized, text) ??
    pages.filter((page) =>
      matchesPage(page, query, department(page) + ' ' + (localized?.(page) ?? '')),
    )
  );
}

export function matchesPage(id: Workflow, query: string, label = '') {
  const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const content = fold([label, workflowLabels[id], aliases[id]].join(' '));
  const terms = fold(query)
    .split(/[\s*&]+/)
    .filter(Boolean);
  return terms.length ? terms.every((word) => content.includes(word)) : !query.trim();
}
