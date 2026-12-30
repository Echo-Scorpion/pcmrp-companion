import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { context } from './reportTestFixtures';
import type { DeliverySupport, UserAccessResponse } from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { ActionMode, engineeringScope, purchaseScope, type EngineeringStep } from './actionScope';
import { EngineeringScope, PolicyScope, PurchaseScope } from './ActionScopeNote';
import { UserAccessContext } from './userAccess';

const access: UserAccessResponse = {
  context,
  contract: 'companion-v1',
  role: 'Operator',
  permissions: {
    assign_part_types: true,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: true,
    prepare_purchases: true,
    approve_purchases: true,
    receive_purchases: true,
    release_boms: true,
    edit_bom_drafts: true,
  },
};
const review: EngineeringStep = {
  context,
  subject: 'BOM',
  pending: true,
  available: true,
  due: true,
  target: 'pc/MRP · Fixture Manufacturing',
};
function panel(ops: DeliverySupport['operations'] = []): OrderPanelProps {
  const order = recordedOrder();
  order.status = 'submitted';
  return {
    purchaseMode: 'service',
    buyer: { context, onAccessLost: vi.fn() },
    record: {
      contract: 'companion-v1',
      context,
      order,
      delivery: { available: !!ops.length, operations: ops },
    },
    prepare: true,
    approve: true,
    receive: true,
    active: true,
    pending: false,
    dirty: false,
    problem: '',
    edit: vi.fn(),
    open: vi.fn(),
    releases: vi.fn(),
    onDirty: vi.fn(),
    resetProblem: vi.fn(),
  };
}
function show(child: ReactNode) {
  return renderToStaticMarkup(
    createElement(
      UserAccessContext.Provider,
      { value: access },
      createElement(ActionMode.Provider, { value: 'service' }, child),
    ),
  );
}

it('explains approval-only purchasing and a separate eligible Engineering destination for the same user', () => {
  const view = panel();
  const purchase = show(createElement(PurchaseScope, { view }));
  expect(purchase).toContain('Shared Companion');
  expect(purchase).toContain('Approval only');
  expect(purchase).toContain('No PO is issued');
  const release = show(createElement(EngineeringScope, review));
  expect(release).toContain('Fixture Manufacturing');
  expect(release).toContain('live pc/MRP');
  expect(release).toContain('BOM');
  expect(view.edit).not.toHaveBeenCalled();
  expect(purchase + release).not.toMatch(/<button|<form/);
});

it.each(['practice', 'detached'] as const)(
  'limits %s issue, receiving and release to their own practice operations',
  (mode) => {
    const view = panel(['issue_po', 'receive_po']);
    view.purchaseMode = mode;
    expect(purchaseScope(view, access)?.effect).toContain('practice copy');
    expect(purchaseScope(view, access, 'receive_po')?.effect).toContain('practice copy');
    expect(purchaseScope(view, access, 'reject_receipt')?.title).toContain('Unavailable');
    const proposal = { ...review, target: 'pc/MRP practice copy' };
    expect(engineeringScope(mode, access, proposal).effect).toContain('practice copy');
    expect(engineeringScope(mode, access, review).title).toContain('Check destination');
  },
);

it('never turns an unrelated delivery grant, a prior rehearsal or a blank company into posting authority', () => {
  const view = panel(['receive_po']);
  expect(purchaseScope(view, access)?.title).toContain('Approval only');
  expect(purchaseScope(view, access, 'receive_po')?.effect).toContain('Posting readiness');
  view.record.order.document.change = 'cancel_po';
  expect(purchaseScope(view, access)?.effect).toContain('open balance');
  view.record.order.document.change = 'amend_po';
  expect(purchaseScope(view, access)?.effect).toContain('issued PO');
  expect(engineeringScope('service', access, { ...review, target: null }).title).toContain(
    'Check destination',
  );
});

it('gives no positive guidance for inconsistent delivery flags or an unverified company', () => {
  const view = panel(['issue_po', 'issue_po']);
  view.purchaseMode = 'practice';
  expect(purchaseScope(view, access)?.title).toBe('Check access');
  view.record.delivery = { available: false, operations: ['issue_po'] };
  expect(purchaseScope(view, access)?.title).toBe('Check access');
  expect(engineeringScope('service', access, { ...review, target: 'pc/MRP ·   ' }).title).toContain(
    'Check destination',
  );
});

it('observes revoked or mismatched access before any positive guidance', () => {
  const buyer = {
    ...access,
    permissions: { ...access.permissions, receive_purchases: false, release_boms: false },
  };
  const other = { ...access, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } };
  const view = panel(['issue_po', 'receive_po']);
  expect(purchaseScope(view, buyer, 'receive_po')?.title).toContain('Receiver required');
  expect(purchaseScope(view, other)?.title).toContain('Check access');
  expect(engineeringScope('service', other, review).title).toContain('Check access');
  expect(engineeringScope('service', buyer, review).title).toContain('Review only');
  view.approve = false;
  expect(purchaseScope(view, access)?.title).toContain('Approver required');
  view.active = false;
  expect(purchaseScope(view, access)).toBeNull();
});

it('distinguishes future approval, pending automatic delivery, source changes and unknown results', () => {
  const view = panel(['issue_po']);
  view.record.order.pending_operation = 'issue_po';
  expect(purchaseScope(view, access)?.effect).toContain('original');
  const step = (extra: Partial<EngineeringStep>) =>
    engineeringScope('service', access, { ...review, ...extra });
  expect(step({ due: false }).effect).toContain('effective date');
  expect(step({ available: false }).effect).toContain('automatically');
  expect(step({ subject: 'part ECN', available: false }).effect).toContain('awaiting release');
  expect(step({ routine: 'waiting' }).title).toContain('Already queued');
  expect(step({ routine: 'attention' }).effect).toContain('original');
  expect(step({ unconfirmed: true }).effect).toContain('original');
  expect(step({ sourceChanged: true }).title).toContain('Review source');
});

it.each([
  String.raw`pc/MRP · FAKE\\Account`,
  'pc/MRP · https://example.invalid',
  'pc/MRP · 192.0.2.10',
  '\\\\invalid\\share',
  'pc/MRP · S-1-5-21-1-2-3-1001',
])('does not echo internal details %#', (target) => {
  const rendered = show(createElement(EngineeringScope, { ...review, target }));
  expect(rendered).not.toContain(target);
  expect(rendered).toContain('Check destination');
});

it('identifies the part settings scope at the action without changing a permission', () => {
  const settings = show(createElement(PolicyScope, { context, kind: 'classification' }));
  expect(settings).toContain('Shared Companion');
  expect(settings).toContain('pc/MRP part master');
});
