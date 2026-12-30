import { describe, expect, it } from 'vitest';
import type { UserAccessResponse } from './generated/types.gen';
import { systemIds } from './companySystems';
import { findGuides, indexGuides } from './guides/guideSearch';
import { guides } from './guides/library';
import { workflowLabels, type Workflow } from './workspacePages';
import { uiText } from './interfaceLanguage';
import { localeCodes } from '../localization/locales';
import {
  canFindTask,
  findTasks,
  pageTasks,
  extraTasks,
  helpQuery,
  looksLikeRecord,
} from './workspaceTasks';
import { guideAccessFor } from './guides/guideAccess';
import { visibleGuides } from './guides/guideVisibility';

const employee: UserAccessResponse = {
  contract: 'companion-v1',
  context: { instance_id: 'demo', actor_sid: 'Pat' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    prepare_purchases: true,
    approve_purchases: true,
    receive_purchases: true,
    edit_bom_drafts: true,
    release_boms: true,
  },
  systems: { revision: '1', enabled: systemIds, supervised: systemIds },
};
const pages = Object.keys(workflowLabels) as Workflow[];

it('opens each search example in the selected language without expanding permissions', () => {
  const limited = {
    ...employee,
    permissions: { ...employee.permissions, prepare_purchases: false },
  };
  for (const code of localeCodes) {
    const t = uiText(code);
    const find = (value: string, access = employee) =>
      findTasks(value, pages, access, undefined, (id) => t(workflowLabels[id]), t).map(
        (task) => task.page,
      );
    for (const [phrase, target] of [
      ['Print a book', 'books'],
      ['Where is a part used?', 'inventory'],
      ['Order a part', 'purchase-orders'],
      ['Make a label', 'kanban'],
      ['Find a drawing', 'drawings'],
    ] as const)
      expect(find(t(phrase))[0], code + ' · ' + phrase).toBe(target);
    expect(find(t('Order a part'), limited)).not.toContain('purchase-orders');
    expect(find('INS-10')).toEqual([]);
  }
});

it('finds Spanish page labels and cues within the existing access scope', () => {
  const name = (id: Workflow) => uiText('es')(workflowLabels[id]);
  const find = (query: string, access = employee) =>
    findTasks(query, pages, access, undefined, name).map((task) => task.page);
  expect(find('Procedimientos')).toEqual(['procedures']);
  expect(find('Competencias')).toEqual(['skills']);
  expect(find('imprimir libro')).toContain('books');
  expect(find('¿Dónde se usa una pieza?')).toContain('inventory');
  expect(find('Pedir una pieza')).toContain('purchase-orders');
  expect(find('Crear una etiqueta')).toContain('kanban');
  expect(find('Buscar un plano')).toContain('drawings');
  expect(find('capacitación')).toContain('skills');
  expect(find('Procedures')).toEqual(['procedures']);
  const restricted = {
    ...employee,
    systems: { revision: '2', enabled: systemIds.filter((id) => id !== 'skills'), supervised: [] },
  };
  expect(find('Competencias', restricted)).not.toContain('skills');
  expect(
    find('Pedir una pieza', {
      ...employee,
      permissions: { ...employee.permissions, prepare_purchases: false },
    }),
  ).not.toContain('purchase-orders');
});

describe('find a task with the words used on the floor', () => {
  it.each([
    ['I need to order a part', 'purchase-orders'],
    ['I need to buy a part', 'purchase-orders'],
    ['I need to order a motor', 'purchase-orders'],
    ['Where do I go to order a part?', 'purchase-orders'],
    ['I need to order a new part', 'purchase-orders'],
    ['Buy more bolts', 'purchase-orders'],
    ['Print a book', 'books'],
    ['I need to make a book', 'books'],
    ['make a label', 'kanban'],
    ['I need to make a label', 'kanban'],
    ['replace a bin sticker', 'kanban'],
    ['print a box label', 'purchase-orders'],
    ['check who is trained', 'skills'],
    ['Who can work at this station?', 'skills'],
    ['Who can run this machine?', 'skills'],
    ['where the files are', 'documents'],
    ['Where can I find my files?', 'documents'],
    ['find the CAD file', 'vault'],
    ['see where a bolt is used', 'inventory'],
    ['Where is FAB-205 used?', 'inventory'],
    ['What uses this bracket?', 'inventory'],
    ['Which assemblies use this bolt?', 'inventory'],
    ['how much do we have in stock?', 'inventory'],
    ['How many bolts are on the shelf?', 'inventory'],
    ['print one work order', 'work-orders'],
    ['How do I print 2 work orders?', 'work-orders'],
    ['Where do I go to print a book?', 'books'],
    ['show the production report', 'reports'],
    ['which parts are short?', 'shortages'],
    ['what do we need to buy?', 'mrp'],
    ['what do we need to order?', 'mrp'],
    ['make or buy', 'mrp'],
    ['ask a supplier for a price', 'quotes'],
    ['What is an RFQ?', 'quotes'],
    ['where is my next job?', 'dispatch'],
    ['pull parts for a job', 'picking'],
    ['look up work instructions', 'procedures'],
    ['plan a job', 'planning'],
    ['how long does delivery take?', 'lead-times'],
    ['fill out an inspection form', 'forms'],
    ['customer order', 'sales'],
    ['find a drawing', 'drawings'],
    ['print a blueprint', 'drawings'],
    ['add a new part', 'parts'],
    ['What is a B.O.M.?', 'bom-editor'],
    ['replace a component across assemblies', 'bom-bulk'],
    ['engineering change notice', 'ecns'],
    ['connect an assistant', 'agent-api'],
    ['change my printer', 'settings'],
    ['switch to top menus', 'settings'],
    ['turn off top menus', 'settings'],
    ['PO', 'purchase-orders'],
    ['P/O', 'purchase-orders'],
    ['RFQ', 'quotes'],
    ['E.C.N.', 'ecns'],
    ['WO', 'work-orders'],
    ['S/O', 'sales'],
    ['MRP', 'mrp'],
    ['orders work', 'work-orders'],
    ['PO & receiving', 'purchase-orders'],
    ['helpful-not-a-page', undefined],
    ['not a page', undefined],
    ['FAB-205', undefined],
    ['PO-183', undefined],
    ['S/O 23', undefined],
  ])('routes “%s” to %s', (query, expected) => {
    expect(findTasks(query, pages, employee)[0]?.page).toBe(expected);
  });
  it('keeps separate label, file and where-used routes, with a first step and a targeted guide', () => {
    expect(findTasks('make a label', pages, employee).map((r) => r.page)).toEqual([
      'kanban',
      'purchase-orders',
    ]);
    expect(findTasks('where are the files?', pages, employee).map((r) => r.page)).toContain(
      'vault',
    );
    expect(findTasks('where used', pages, employee).map((r) => r.page)).toContain('bom-editor');
    for (const page of pages) {
      const found = findTasks('  ' + workflowLabels[page].toUpperCase() + '  ', pages, employee);
      expect(found.map((r) => r.page)).toEqual([page]);
      expect(found[0].hint.length).toBeGreaterThan(15);
    }
    const index = indexGuides(guides);
    for (const task of [...Object.values(pageTasks), ...extraTasks]) {
      const first = findGuides(index, task.guide)[0];
      expect(first?.page, task.guide + ' → ' + first?.title).toBe(task.page);
    }
  });
  it('sends a reviewer to their own queue and a printer question to the right setting', () => {
    expect(findTasks('Approve a PO', pages, employee)[0]?.queue).toBe('approval');
    expect(findTasks('Review ECNs', pages, employee)[0]?.queue).toBe('ecn_review');
    expect(findTasks('change printer', pages, employee)[0]?.section).toBe('printing');
    expect(findTasks('menu layout', pages, employee)[0]?.section).toBe('navigation');
    expect(findTasks('receive a PO', pages, employee)[0]?.queue).toBe('receiving');
    expect(findTasks('receive a purchase order', pages, employee)[0]?.queue).toBe('receiving');
    expect(findTasks('review an engineering change', pages, employee)[0]?.queue).toBe('ecn_review');
    expect(findTasks('edit a part', pages, employee)[0]?.hint).toContain('existing part');
    expect(findTasks('copy a part', pages, employee)[0]?.hint).toContain('Duplicate part');
    expect(findTasks('what do I need to buy?', pages, employee)[0]?.page).toBe('mrp');
    expect(findTasks('PO', pages, employee)[0]?.queue).toBeUndefined();
  });
  it('preserves department searches and the existing sales-order route without Sales', () => {
    const purchasing: Workflow[] = ['mrp', 'quotes', 'purchase-orders', 'lead-times'];
    const results = findTasks('Purchasing', pages, employee, (id) =>
      purchasing.includes(id) ? 'Purchasing' : '',
    );
    expect(results.map((r) => r.page)).toEqual(expect.arrayContaining(purchasing));
    const base = pages.filter((page) => page !== 'sales' && page !== 'kanban');
    expect(findTasks('Sales Orders', base, employee)).toEqual([pageTasks.books]);
    expect(findTasks('print a bin label', base, employee)).toEqual([]);
    expect(findTasks('label', base, employee).map((r) => r.page)).toEqual(['purchase-orders']);
  });
  it('does not turn a named order or a request to make something into a buying suggestion', () => {
    expect(findTasks('I need a work order', pages, employee)).toEqual([pageTasks['work-orders']]);
    expect(findTasks('I want to see a sales order', pages, employee)).toEqual([pageTasks.sales]);
    expect(findTasks('I need to make a bin label', pages, employee)).toEqual([pageTasks.kanban]);
    expect(findTasks('I need to order a new part', pages, employee).map((r) => r.page)).toEqual([
      'purchase-orders',
    ]);
  });
  it('never promotes a hidden page, a restricted action or an old role after a change', () => {
    const limited: UserAccessResponse = {
      ...employee,
      systems: { revision: '2', enabled: ['skills', 'lead-times'], supervised: [] },
      permissions: {
        ...employee.permissions,
        purchasing: false,
        release_boms: false,
        edit_bom_drafts: false,
      },
    };
    for (const query of [
      'make a label',
      'who is trained',
      'order a part',
      'PO',
      'approve a PO',
      'supplier quotes',
      'kanban',
      'lead times',
      'documents',
      'sales orders',
    ]) {
      const found = findTasks(query, pages, limited);
      expect(
        found.every((r) => ['books', 'inventory', 'drawings', 'vault'].includes(r.page)),
        query,
      ).toBe(true);
    }
    expect(findTasks('review ECNs', pages, limited).some((r) => r.queue)).toBe(false);
    expect(findTasks('print a book', ['settings'], employee)).toEqual([]);
    const reader = {
      ...employee,
      permissions: {
        ...employee.permissions,
        prepare_purchases: false,
        approve_purchases: false,
        receive_purchases: false,
      },
    };
    expect(
      findTasks('order a part', pages, reader).some((r) => r.hint.includes('Start from a quote')),
    ).toBe(false);
    expect(findTasks('approve a PO', pages, reader).some((r) => r.queue)).toBe(false);
    expect(findTasks('make a label', pages, reader).map((r) => r.page)).toEqual(['kanban']);
  });
  it('finds a personal course without offering another employee’s training record', () => {
    const learner: UserAccessResponse = {
      ...employee,
      systems: { revision: '2', enabled: ['skills'], supervised: [] },
    };
    const visible = indexGuides(visibleGuides(guideAccessFor(learner)));
    for (const query of ['Skills', 'my training', 'open a training slip', 'take the quiz']) {
      const [task] = findTasks(query, pages, learner);
      expect(task.hint, query).toContain('My training');
      expect(findGuides(visible, task.guide)[0]?.id).toBe('course-learner');
    }
    const [matrix] = findTasks('who is trained', pages, employee);
    expect(matrix.hint).toContain('employee');
    expect(canFindTask(matrix, learner)).toBe(false);
    expect(findTasks('training matrix', pages, learner)).toEqual([]);
    expect(findTasks('my training', pages, { ...learner, systems: null })).toEqual([]);
  });
  it('reserves the existing Help command and keeps identifiers out of task guessing', () => {
    expect(helpQuery('  tutorials order a part ')).toBe('order a part');
    expect(helpQuery('help')).toBe('');
    expect(helpQuery('helpful')).toBeUndefined();
    for (const number of ['PO-13', 'RFQ 42', '200', 'SO1', 'BOM-123', 'FAB-205', 'X 201 A'])
      expect(looksLikeRecord(number)).toBe(true);
  });
});
