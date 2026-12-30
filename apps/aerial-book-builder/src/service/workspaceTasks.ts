import type { UserAccessResponse, UserPermissions } from './generated/types.gen';
import type { UiKey, UiText } from './interfaceLanguage';
import type { SystemId } from './companySystems';
import {
  exactPages,
  preferredPages,
  searchName,
  workflowLabels,
  type Workflow,
} from './workspacePages';
import { allowedShortcut, type QueueName } from './workspaceShortcuts';

export type WorkspaceTask = {
  page: Workflow;
  hint: UiKey;
  guide: string;
  cues: string;
  queue?: QueueName;
  section?: 'printing' | 'navigation' | 'types';
  permission?: keyof UserPermissions;
  supervise?: SystemId;
};

export type TaskSearch = {
  find: (query: string) => WorkspaceTask[];
  open: (task: WorkspaceTask) => void;
};

export const taskExamples = [
  'Print a book',
  'Where is a part used?',
  'Order a part',
  'Make a label',
  'Find a drawing',
] as const satisfies readonly UiKey[];

export function searchHelp(query: string) {
  window.dispatchEvent(new CustomEvent('companion:help', { detail: { query } }));
}

function page(
  page: Workflow,
  hint: UiKey,
  cues: string,
  guide = workflowLabels[page] + ' overview',
): WorkspaceTask {
  return { page, hint, cues, guide };
}

// Keep Help lazy. These short searches use its public query entry point. Each
// hint names a control or first step on the actual page, never an automatic edit.
export const pageTasks: Record<Workflow, WorkspaceTask> = {
  inventory: page(
    'inventory',
    'Search by number or description. Open a part to check stock and demand.',
    'stock|on hand|inventory|find part|part number|look up part|how many left|how many have|how many shelf|bin location|find bolt|find item|part location|recount',
    'Find a part by number or description',
  ),
  books: page(
    'books',
    'Select a sales order or aerial to preview the Book before printing.',
    'book|binder|print book|production book|print aerial|print binder|book label|binder label|checklist serial|imprimir libro',
    'Make a Book from sales orders or aerials',
  ),
  reports: page(
    'reports',
    'Choose sales orders or enter assembly numbers to see how many to build.',
    'production report|assembly total|production order report|report pdf|print report',
    'Generate a production report PDF',
  ),
  'work-orders': page(
    'work-orders',
    'For one Work Order (WO), choose “Search assemblies”, enter how many to build and select Add.',
    'wo|work order|print work order|manual quantity|print ticket|print wo',
    'Create a Work Order with a manual quantity',
  ),
  shortages: page(
    'shortages',
    'Find a part to check how many are missing and which orders need it.',
    'shortage|short part|missing part|running short|out of stock|late part|what short',
  ),
  mrp: page(
    'mrp',
    'Material requirements planning shows what to buy or make. Open a quantity to see why.',
    'mrp|material requirements|make or buy|what buy|what order|what need buy|what need order|replenish',
    'Find and print material requirements',
  ),
  quotes: page(
    'quotes',
    'RFQ means request for quotation. Open a saved request to compare prices.',
    'rfq|quote|supplier price|compare price|compare offer|quotation',
    'Record supplier replies and compare offers',
  ),
  'purchase-orders': page(
    'purchase-orders',
    'A PO is a purchase order. Search by order number to check delivery.',
    'po|purchase order|order status|supplier order|purchase order status|track delivery',
  ),
  drawings: page(
    'drawings',
    'Find a part and select a drawing to preview its PDF.',
    'drawing|blueprint|drawing file|find pdf|drawing print|buscar plano',
    'Find a drawing and keep a PDF offline',
  ),
  parts: page(
    'parts',
    'Search inventory to check whether the part number already exists.',
    'part master|part record|existing part|preliminary part',
  ),
  'bom-editor': page(
    'bom-editor',
    'A bill of materials (BOM) lists the parts in an assembly. Search by assembly number.',
    'bom|bill material|assembly component|what goes into|parts in assembly|parts list',
    'Find and open an assembly BOM',
  ),
  'bom-bulk': page(
    'bom-bulk',
    'Find every use of a component and check which positions would change.',
    'bulk change|mass change|bulk replace|replace across|replace component across|replace multiple|replace everywhere',
  ),
  ecns: page(
    'ecns',
    'An ECN is an engineering change notice. Open a notice to see its status.',
    'ecn|engineering change|change notice|release status',
  ),
  documents: page(
    'documents',
    'Search Library by number or part. Check the revision before opening the original.',
    'document|file|approved file|file library|approved document|pinned revision|original file',
  ),
  vault: page(
    'vault',
    'Connect to Autodesk Vault to find a design file and check its version.',
    'vault|autodesk|cad|inventor|file|file version|cad file|design file',
    'Connect to Autodesk Vault and check a file version',
  ),
  settings: page(
    'settings',
    'Choose Printing for printers or Navigation to switch menus.',
    'setting|preference',
  ),
  dispatch: page(
    'dispatch',
    'Choose an assigned job. Check the operation before you start the clock.',
    'my work|assigned work|my job|next job|assigned job|clock in|clock out|start job|pause job|finish job|assigned work order',
    'Start, pause and finish an assigned operation',
  ),
  picking: page(
    'picking',
    'Select a Work Order and choose Build pick sheet to see what to gather.',
    'pick|picklist|pull part|gather part|stage material|return pick|issue material',
    'Prepare a pick sheet from a printed Work Order',
  ),
  kanban: page(
    'kanban',
    'For a bin label, open its card and choose “Preview labels”.',
    'kanban|label|sticker|bin card|bin label|bin sticker|refill card|qr code|barcode|crear etiqueta|tarjeta kanban|etiqueta de contenedor',
    'Make and print a new Kanban card for a bin',
  ),
  procedures: page(
    'procedures',
    'Enter the procedure ID or scan the station label to read the approved steps.',
    'sop|procedure|instruction|work instruction|station steps|standard operating procedure|procedimiento|instrucciones|tareas|pasos',
  ),
  skills: page(
    'skills',
    'In My training, choose your course or enter your code and choose Open slip.',
    'skill|training|my training|training slip|open slip|my course|start course|continue course|my target|quiz|trainer check|competencia|curso|formacion|capacitacion',
    'Complete your training and check your result',
  ),
  planning: page(
    'planning',
    'Choose a demand to compare parts, dates and work center capacity.',
    'capacity|schedule job|production schedule|plan job|schedule work|planning scenario|job ready',
  ),
  sales: page(
    'sales',
    'Search by customer, order, part or serial to check an open sales order.',
    'sales order|customer order|customer po|customer delivery|selling|enter order',
  ),
  'lead-times': page(
    'lead-times',
    'Search by supplier or part to see how many days it took to get usable stock.',
    'lead time|leadtime|how long delivery|how long supplier|delivery time|build time',
  ),
  forms: page(
    'forms',
    'Open Issued forms and choose the form for your job and operation.',
    'form|inspection form|fill form|check sheet|record measurement|sign inspection',
  ),
  'agent-api': page(
    'agent-api',
    'Check which lookups an assistant can use with your sign-in.',
    'assistant|mcp|agent|connect assistant|api',
  ),
};

// More specific requests take priority over broad page terms. The same
// permission checks apply to the result, its hint and its Help shortcut.
export const extraTasks: WorkspaceTask[] = [
  {
    ...page(
      'skills',
      'Find the employee and select a skill to check training and expiry dates.',
      'trained|qualified|qualification|certified|certification|who station|who work station|who run machine|who trained|training matrix|employee training|shift coverage',
    ),
    supervise: 'skills',
  },
  page(
    'inventory',
    'Search for a part, open its number and expand “Where this part is used”.',
    'where used|where part used|what use|which use|where use|parent assembly|used in|uses part|what fits|donde usa pieza',
    'Read stock, demand and where a part is used',
  ),
  page(
    'bom-editor',
    'Use Where used to trace a component through its parent assemblies.',
    'where used|where part used|parent assembly|used in|trace component|where used bom|donde usa pieza',
    'See who else uses an assembly',
  ),
  {
    ...page(
      'purchase-orders',
      'Choose “Start from a quote” to draft an order from a supplier’s reply.',
      'buy|order part|order new part|order bolt|order more|order replacement|order material|order supply|buy part|buy new part|buy more|new po|create po|new purchase order|draft po|purchase part|pedir pieza',
      'Create a draft PO from a quote',
    ),
    permission: 'prepare_purchases',
  },
  {
    ...page(
      'quotes',
      'Choose “New request”, add the parts and select a supplier to ask for a price.',
      'ask supplier price|request price|new rfq|request quote|get quote|new quote',
      'Start a supplier quote request',
    ),
    permission: 'prepare_purchases',
  },
  {
    ...page(
      'purchase-orders',
      'Open the order, then choose “Box labels” in Receiver documents.',
      'label|box label|receiving label|receiver label|receipt label|carton label|packing slip label',
      'Print receiving labels for boxes',
    ),
    permission: 'receive_purchases',
  },
  {
    ...page(
      'purchase-orders',
      'Open the order in Receiving and compare the packing slip with the count that arrived.',
      'receive|receiving|delivery arrived|receive order|receive po|receive purchase order|receiving po|receiving purchase order|parts arrived|check delivery|packing slip',
      'Receive all or part of a purchase order',
    ),
    queue: 'receiving',
  },
  {
    ...page(
      'purchase-orders',
      'Open an order in Awaiting approval and check the supplier, prices and quantities.',
      'approve po|review po|approve purchase order|review purchase order|awaiting approval',
      'Approve a purchase order and check whether it was issued',
    ),
    queue: 'approval',
  },
  {
    ...page(
      'ecns',
      'Check Awaiting approval and open a change to review the affected parts.',
      'review ecn|approve ecn|review engineering change|approve engineering change',
      'Review and approve an ECN',
    ),
    queue: 'ecn_review',
  },
  {
    ...page(
      'parts',
      'Check the number first. Choose New part to start a draft.',
      'new part|create part|add part',
      'Create, duplicate or edit an inventory part',
    ),
    permission: 'edit_bom_drafts',
  },
  {
    ...page(
      'parts',
      'Open the existing part to propose an edit. For a different number, choose “Duplicate part”.',
      'edit part|change part number|change description|copy part|duplicate part',
      'Create, duplicate or edit an inventory part',
    ),
    permission: 'edit_bom_drafts',
  },
  {
    ...page(
      'settings',
      'Open Printing and choose a printer and copies for the job.',
      'printing|printer|change printer|set printer|printer setup|label printer|print settings',
      'Set a preferred printer and copies',
    ),
    section: 'printing',
  },
  {
    ...page(
      'settings',
      'In Navigation, switch Use Top Menus on or off for this computer.',
      'navigation|menu|menu layout|sidebar|side menu|top menu|layout',
      'Check your menu, printer and drafts on a shared computer',
    ),
    section: 'navigation',
  },
  {
    ...page(
      'settings',
      'Open Part types and select a type to check its rules.',
      'part type|new part type|part classification',
      'Set up part types and where shortages go',
    ),
    section: 'types',
  },
  page(
    'kanban',
    'Find the bin card and check the remaining quantity before requesting a refill.',
    'refill|refill bin|request refill|empty bin|refill request',
    'Request a refill and close it once',
  ),
];

export function helpQuery(query: string) {
  return query.trim().match(/^(?:help|documentation|tutorials?|guides?)\b\s*(.*)$/i)?.[1];
}

export function looksLikeRecord(query: string) {
  return (
    /\d/.test(query) &&
    !/^(?:how|what|where|which|who|i need|we need|print|make|buy)\s/i.test(query)
  );
}

export function preferRecordLookup(query: string) {
  return looksLikeRecord(query) || !/\s/.test(query);
}

function words(value: string) {
  return (
    value
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/\b([a-z])[./]([a-z])(?:[./]([a-z]))?\.?\b/g, '$1$2$3')
      .replace(/\bso\b/g, 'sales order')
      .replace(/\bvendors?\b/g, 'supplier')
      .replace(/\b(?:buying|(?:need|want|like) to order)\b/g, 'buy')
      .replace(/\b(?:orders?|ordering)\b/g, 'order')
      .replace(/\b(?:picks|picked|picking)\b/g, 'pick')
      .replace(/\b(?:supplies|assemblies)\b/g, (word) => word.slice(0, -3) + 'y')
      .replace(/\b([a-z]{3,})s\b/g, '$1')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

const indexed = [...Object.values(pageTasks), ...extraTasks].map((task) => ({
  task,
  cues: task.cues.split('|').map(words),
}));

export function canFindTask(task: WorkspaceTask, access: UserAccessResponse) {
  const supervised = access.systems?.supervised;
  return (
    allowedShortcut(task, access) &&
    (!task.supervise || (Array.isArray(supervised) && supervised.includes(task.supervise))) &&
    (!task.permission ||
      access.role === 'Administrator' ||
      access.permissions[task.permission] === true)
  );
}

export function findTasks(
  query: string,
  pages: readonly Workflow[],
  access: UserAccessResponse,
  department?: (id: Workflow) => string,
  localized?: (id: Workflow) => string,
  text?: UiText,
): WorkspaceTask[] {
  const name = searchName(query);
  if (!name || helpQuery(name) !== undefined || looksLikeRecord(name)) return [];
  const permitted = pages.filter((id) => allowedShortcut({ page: id }, access));
  const exact = exactPages(permitted, name, localized, text);
  if (exact) return exact.map((id) => pageTasks[id]);

  // The original Book Builder accepts sales order numbers even when the
  // separate Sales Orders system is off. Keep its existing page alias.
  if (
    !permitted.includes('sales') &&
    permitted.includes('books') &&
    /^(?:sales orders?|s[./]?o)$/.test(name)
  ) {
    return [pageTasks.books];
  }
  // Resolve exact, authored examples before tokenizing English search cues.
  // Keep the same ranking and permission checks for every interface language.
  const example = text && taskExamples.find((key) => searchName(text(key)) === name);
  const terms = new Set(words(example ?? name));
  const matches = new Map<Workflow, WorkspaceTask>();
  let best = 0;
  // Match whole words in any order. A precise but unavailable task such as
  // "bin label" must not fall through to a different, less specific label.
  for (const { task, cues } of indexed) {
    for (const cue of cues) {
      if (cue.length < best || !cue.every((word) => terms.has(word))) continue;
      if (cue.length > best) {
        best = cue.length;
        matches.clear();
      }
      if (!matches.has(task.page) && permitted.includes(task.page) && canFindTask(task, access))
        matches.set(task.page, task);
    }
  }
  if (!best)
    return preferredPages(permitted, name, department, localized).map((id) => pageTasks[id]);
  return [...matches.values()];
}
