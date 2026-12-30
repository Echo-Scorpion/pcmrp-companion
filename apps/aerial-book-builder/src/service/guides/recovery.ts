// Route only reviewed categories. Never copy form values or service messages into Help.
export const recoveryTopics = [
  {
    key: 'trouble-dispatch',
    guide: 'use-dispatch',
    step: 'Pause or report a block',
    button: 'Report a blocked operation',
    issue: 'Work has stopped for a missing part',
  },
  {
    key: 'trouble-sales',
    guide: 'use-sales',
    step: 'Check the new order',
    button: 'Check the new order',
    issue: 'Copied order details are incorrect',
  },
  {
    key: 'trouble-documents',
    guide: 'use-documents',
    step: 'Check the scope',
    button: 'Check the drawing reference',
    issue: 'A drawing is linked to the wrong operation',
  },
  {
    key: 'trouble-forms',
    guide: 'use-forms',
    step: 'Review the evidence',
    button: 'Find the signed result',
    issue: 'A signed check needs review',
  },
  {
    key: 'trouble-kanban',
    guide: 'use-kanban',
    step: 'Check the other bin',
    button: 'Avoid a duplicate refill',
    issue: 'A bin already has an open refill',
  },
  {
    key: 'trouble-procedures',
    guide: 'use-procedures',
    step: 'Record the exception',
    button: 'Record an exception',
    issue: 'An observed value is outside its limit',
  },
  {
    key: 'trouble-skills',
    guide: 'use-skills',
    step: 'Confirm the level',
    button: 'Review a qualification',
    issue: 'An employee has a qualification gap',
  },
  {
    key: 'trouble-picking',
    guide: 'use-picking',
    step: 'Correct a mistake',
    button: 'Correct a picking error',
    issue: 'The picked quantity is wrong',
  },
  {
    key: 'trouble-lead-times',
    guide: 'use-lead-times',
    step: 'Investigate excluded lines',
    button: 'Review excluded receipts',
    issue: 'A receipt is missing from the lead time estimate',
  },
  {
    key: 'trouble-planning',
    guide: 'use-planning',
    step: 'Read the result',
    button: 'Review the planning constraint',
    issue: 'A job cannot meet the required date',
  },
  {
    key: 'trouble-agent-api',
    guide: 'use-agent-api',
    step: 'Disconnect and check the history',
    button: 'End an agent connection',
    issue: 'I want to stop an agent from reading data',
  },
  {
    key: 'ecn-uncertain',
    guide: 'release-status',
    step: 'Check pending work',
    button: 'Help checking a release',
    issue: 'An ECN release is unconfirmed',
  },
  {
    key: 'lost-order',
    guide: 'po-delivery',
    step: 'Check the original order',
    button: 'Help with a lost reply',
    issue: 'A PO or receipt reply was lost',
  },
  {
    key: 'pending-order',
    guide: 'po-delivery',
    step: 'Check before retrying',
    button: 'Help with verification',
    issue: 'A posting is waiting for confirmation in pc/MRP',
  },
  {
    key: 'source-check',
    guide: 'plan-list',
    step: 'Recover from a missed check',
    button: 'Why is purchasing paused?',
    issue: 'A missed source check paused PO changes',
  },
  {
    key: 'book-template',
    guide: 'book-start',
    step: 'Check the checklist setting',
    button: 'Help with checklist templates',
    issue: 'Book preparation failed with a missing checklist',
  },
  {
    key: 'book-reply',
    guide: 'book-print',
    step: 'Recover a request',
    button: 'Help with a Book request',
    issue: 'A Book preparation or generation reply is missing',
  },
  {
    key: 'work-reply',
    guide: 'work-order',
    step: 'Check a saved request',
    button: 'Help with a saved request',
    issue: 'A Work Order request is unconfirmed',
  },
  {
    key: 'report-result',
    guide: 'report-history',
    step: 'Check its status',
    button: 'Help with an uncertain report',
    issue: 'A report or print result is uncertain',
  },
  {
    key: 'vault-session',
    guide: 'vault-access',
    step: 'Check the active session',
    button: 'Help reconnecting to Vault',
    issue: 'The Vault session changed or closed',
  },
  {
    key: 'vault-connect',
    guide: 'vault-access',
    step: 'Check the sign-in window',
    button: 'Help signing in to Vault',
    issue: 'Vault sign-in or connector setup failed',
  },
  {
    key: 'vault-confirm',
    guide: 'vault-access',
    step: 'Look for a confirmation',
    button: 'Help using open Vault',
    issue: 'Vault did not show a confirmation',
  },
  {
    key: 'vault-items',
    guide: 'vault-access',
    step: 'Check item search access',
    button: 'Help with item search',
    issue: 'Vault item search is unavailable',
  },
  {
    key: 'vault-denied',
    guide: 'vault-access',
    step: 'Escalate missing access',
    button: 'Help with Vault access',
    issue: 'Vault access is restricted',
  },
  {
    key: 'connection',
    guide: 'connection',
    step: 'Follow the message',
    button: 'Help with the connection',
    issue: 'Inventory is offline or access is unavailable',
  },
  {
    key: 'ecn-conflict',
    guide: 'release-status',
    step: 'Handle a conflict',
    button: 'Help with a release conflict',
    issue: 'An ECN conflicts with the current revision',
  },
  {
    key: 'book-print',
    guide: 'book-print',
    step: 'Check before resuming',
    button: 'Help with a paused print',
    issue: 'Book printing stopped between groups',
  },
  {
    key: 'inventory-results',
    guide: 'find-part',
    step: 'Narrow the list',
    button: 'Help narrowing the search',
    issue: 'Inventory shows too many matches',
  },
  {
    key: 'password-reset',
    guide: 'password',
    step: 'Check access',
    button: 'Help with my password',
    issue: 'I forgot my Companion password',
  },
  {
    key: 'shortage-routing',
    guide: 'route-shortage',
    step: 'Return or adjust routing',
    button: 'Help with shortage routing',
    issue: 'A part type or destination is missing from Shortages',
  },
  {
    key: 'part-exists',
    guide: 'parts',
    step: 'Check the number',
    button: 'Help finding an existing part',
    issue: 'This part number may already have a draft',
  },
  {
    key: 'request-pending',
    guide: 'external-part',
    step: 'Return when Inventory is ready',
    button: 'Help resuming a BOM',
    issue: 'A requested component is missing from Inventory',
  },
  {
    key: 'import-problems',
    guide: 'import-bom',
    step: 'Resolve problems',
    button: 'Help reviewing an import',
    issue: 'A BOM import has warnings or flagged rows',
  },
  {
    key: 'drawing-preview',
    guide: 'drawings',
    step: 'Recheck before use',
    button: 'Help with a drawing preview',
    issue: 'A drawing preview failed',
  },
  {
    key: 'quote-total',
    guide: 'quote-cost',
    step: 'Resolve a missing delivered total',
    button: 'Help with a quote total',
    issue: 'A supplier quote has no delivered total',
  },
  {
    key: 'po-quantity',
    guide: 'po-precision',
    step: 'Correct a quantity',
    button: 'Help with quantity limits',
    issue: 'A purchase or stock quantity exceeds the limit',
  },
  {
    key: 'po-freight',
    guide: 'po-charges',
    step: 'Check freight after receiving',
    button: 'Why is freight locked?',
    issue: 'PO freight is locked after receiving',
  },
  {
    key: 'po-price',
    guide: 'po-precision',
    step: 'Check the price conversion',
    button: 'Help with price precision',
    issue: 'The cost per stock unit needs too many decimal places',
  },
  {
    key: 'po-empty',
    guide: 'order-filters',
    step: 'Recover an empty list',
    button: 'Help clearing filters',
    issue: 'No matching orders appear in a PO search',
  },
  {
    key: 'checklist-match',
    guide: 'checklist-match',
    step: 'Handle a missing match',
    button: 'Help finding a checklist',
    issue: 'No matching serial was found in the checklist PDF',
  },
  {
    key: 'split-total',
    guide: 'split-promise',
    step: 'Check the total and late units',
    button: 'Help with a delivery schedule',
    issue: 'The split delivery total cannot be saved',
  },
  {
    key: 'purchase-access',
    guide: 'purchase-permissions',
    step: 'Check your own access',
    button: 'Help with Purchasing access',
    issue: 'I cannot open purchase orders or supplier quotes',
  },
] as const;

export type RecoveryTopic = (typeof recoveryTopics)[number];
export type RecoveryKey = RecoveryTopic['key'];

export function recoveryFor(key: unknown) {
  return recoveryTopics.find((topic) => topic.key === key);
}

export type HelpRequest = {
  query: string;
  pageOnly?: boolean;
  recovery?: RecoveryTopic;
};

export function helpRequest(detail?: unknown): HelpRequest {
  if (!detail || typeof detail !== 'object') return { query: '' };
  if ('recovery' in detail) return { query: '', recovery: recoveryFor(detail.recovery) };
  return {
    query: 'query' in detail && typeof detail.query === 'string' ? detail.query.slice(0, 160) : '',
    pageOnly: 'pageOnly' in detail && detail.pageOnly === true,
  };
}
