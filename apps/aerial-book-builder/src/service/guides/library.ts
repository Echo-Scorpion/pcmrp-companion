import { dispatchLessons } from './dispatchLessons';
import { salesLessons } from './salesLessons';
import { documentsLessons } from './documentsLessons';
import { leanLessons } from './leanLessons';
import { pickLessons } from './pickLessons';
import { timingLessons } from './timingLessons';
import { planningLessons } from './planningLessons';
import { connectorLessons } from './connectorLessons';
import { shellLessons } from './shellLessons';
import { buyerTasks } from './buyerTasks';
import { bomcopyTasks } from './bomcopyTasks';
import { receiptsTasks } from './receiptsTasks';
import { mrpTasks } from './mrpTasks';
import { quotesTasks } from './quotesTasks';
import { inventoryTasks } from './inventoryTasks';
import { booksTasks } from './booksTasks';
import { vaultTasks } from './vaultTasks';
import { settingsTasks } from './settingsTasks';
import { recoveryTasks } from './recoveryTasks';
import { bomreviewTasks } from './bomreviewTasks';
import { engineeringTasks } from './engineeringTasks';
import { productionTasks } from './productionTasks';
import { basics, settings } from './basics';
import { inventory } from './inventory';
import { production } from './production';
import { purchasing } from './purchasing';
import { purchasingTasks } from './purchaseOrders';
import { receiving } from './receiving';
import { engineering } from './engineering';
import { revisions } from './revisions';
import { overviews } from './overviews';
import { operationsTutorials } from './operationsTutorials';
import { designTutorials } from './designTutorials';
import { supplyTutorials } from './supplyTutorials';
import { courses } from './courses';
import type { Guide, GuidePage } from './guide';

export const guides: Guide[] = [
  ...overviews,
  ...basics,
  ...inventory,
  ...production,
  ...purchasing,
  ...purchasingTasks,
  ...receiving,
  ...engineering,
  ...revisions,
  ...settings,
  ...operationsTutorials,
  ...designTutorials,
  ...supplyTutorials,
  ...dispatchLessons,
  ...salesLessons,
  ...documentsLessons,
  ...leanLessons,
  ...pickLessons,
  ...timingLessons,
  ...planningLessons,
  ...connectorLessons,
  ...shellLessons,
  ...buyerTasks,
  ...bomcopyTasks,
  ...receiptsTasks,
  ...mrpTasks,
  ...quotesTasks,
  ...inventoryTasks,
  ...booksTasks,
  ...vaultTasks,
  ...settingsTasks,
  ...recoveryTasks,
  ...bomreviewTasks,
  ...engineeringTasks,
  ...productionTasks,
  ...courses,
];

function taskPath(title: string, lessons: readonly Guide[]) {
  return { title, ids: lessons.filter((item) => item.kind !== 'overview').map((item) => item.id) };
}

export const paths: { title: string; ids: string[] }[] = [
  {
    title: 'Companion essentials',
    ids: [
      'welcome',
      'navigation',
      'learn-help',
      'suggest',
      'connection',
      'find-part',
      'stock-detail',
      'assign-type',
      'supplier-prices',
      'export-excel',
      'updates',
    ],
  },
  {
    title: 'Employee setup',
    ids: [
      'invite',
      'password',
      'permissions',
      'purchase-permissions',
      'part-types',
      'printer',
      'suggestion-review',
    ],
  },
  {
    title: 'BOMs and ECNs',
    ids: [
      'parts',
      'find-bom',
      'new-bom',
      'edit-bom',
      'bom-comments',
      'external-part',
      'inline-component',
      'inline-bom',
      'review-bom',
      'approve-ecn',
      'release-status',
    ],
  },
  {
    title: 'Engineering changes',
    ids: [
      'where-used',
      'drawings',
      'vault-files',
      'vault-details',
      'vault-versions',
      'vault-access',
      'duplicate-bom',
      'copy-branch',
      'copy-assembly',
      'material-impact',
      'bom-report',
      'revision-history',
      'bulk-replace',
      'import-bom',
    ],
  },
  {
    title: 'Purchasing and quotes',
    ids: [
      'plan-list',
      'net-demand',
      'delivery-risk',
      'supplier-terms',
      'part-purchasing',
      'quote',
      'multi-quote',
      'whole-quote',
      'quote-replies',
      'quote-cost',
      'quote-award',
    ],
  },
  {
    title: 'Purchase order approvals',
    ids: [
      'po-draft',
      'po-precision',
      'po-blanket',
      'po-charges',
      'po-approve',
      'po-change',
      'po-delivery',
      'split-promise',
      'order-filters',
      'buyer-report',
      'supplier-delivery',
    ],
  },
  {
    title: 'Receiving and returns',
    ids: [
      'po-receive',
      'freight-compare',
      'po-inspect',
      'po-correct',
      'po-return',
      'supplier-credit',
      'replacements',
      'receiver-documents',
      'box-labels',
    ],
  },
  {
    title: 'Production packets',
    ids: [
      'book-start',
      'book-components',
      'book-print',
      'checklist-match',
      'production-report',
      'report-history',
      'work-order',
      'packet-components',
      'packet-print',
      'route-shortage',
    ],
  },
  taskPath('Daily shortcuts and team access', [...shellLessons]),
  taskPath('Order follow-up and receiving', [...buyerTasks, ...quotesTasks, ...receiptsTasks]),
  taskPath('Materials, stock and planning', [...mrpTasks, ...inventoryTasks]),
  taskPath('Assembly design and approval', [
    ...bomcopyTasks,
    ...bomreviewTasks,
    ...engineeringTasks,
  ]),
  taskPath('Print, inspect and trace', [...booksTasks, ...productionTasks, ...vaultTasks]),
  taskPath('Administration and recovery', [...settingsTasks, ...recoveryTasks]),
  taskPath('Orders, jobs and picks', [...salesLessons, ...dispatchLessons, ...pickLessons]),
  taskPath('Cards, procedures and training', [...leanLessons]),
  taskPath('Document control and forms', [...documentsLessons]),
  taskPath('Capacity and lead times', [...timingLessons, ...planningLessons]),
  taskPath('Connecting an assistant', [...connectorLessons]),
  taskPath('Complete jobs', courses),
  {
    title: 'System overviews',
    ids: guides.filter((guide) => guide.kind === 'overview').map((guide) => guide.id),
  },
];

export function startingPath(page: GuidePage) {
  const taskIds = new Set(guides.filter((guide) => guide.page === page).map((guide) => guide.id));
  return paths.find((path) => path.ids.some((id) => taskIds.has(id))) ?? paths[0];
}
