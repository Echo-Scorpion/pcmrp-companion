import { expect, it } from 'vitest';
import { preferredPages, workflowLabels, type Workflow } from './workspacePages';

it('prefers a visible exact page over an older alias without exposing pilot destinations', () => {
  const pages: Workflow[] = [
    'books',
    'purchase-orders',
    'sales',
    'work-orders',
    'inventory',
    'parts',
  ];
  expect(preferredPages(pages, ' sales   ORDERS ')).toEqual(['sales']);
  expect(preferredPages(['books'], 'Sales Orders')).toEqual(['books']);
  expect(preferredPages(pages, 'order')).toEqual([
    'books',
    'purchase-orders',
    'sales',
    'work-orders',
  ]);
  expect(preferredPages(pages, 'Inventory')).toEqual(['inventory']);
  expect(preferredPages(pages, 'sales & order')).toEqual(['books', 'sales']);
  for (const name of Object.keys(workflowLabels) as Workflow[]) {
    expect(preferredPages(Object.keys(workflowLabels) as Workflow[], workflowLabels[name])).toEqual(
      [name],
    );
  }
});
