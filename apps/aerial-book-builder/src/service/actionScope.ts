import { createContext } from 'react';
import { isContext, sameContext } from '../lib/remoteProtocol';
import type {
  DeliverySupport,
  ReviewQueueDetail,
  ServiceContext,
  UserAccessResponse,
} from './generated/types.gen';
import type { OrderPanelProps, PurchaseMode } from './purchaseBoard';
import { pendingPosts } from './purchasePosting';
import { hasPermission } from './userAccess';

export const ActionMode = createContext<PurchaseMode | undefined>(undefined);
export type ActionNote = { title: string; effect: string; destination?: string };
export type ReceiptStep = Extract<
  DeliverySupport['operations'][number],
  'receive_po' | 'accept_receipt' | 'reject_receipt' | 'correct_receipt'
>;
type Access = UserAccessResponse | null;

const names = {
  service: 'Shared Companion',
  practice: 'UTEM-Practice',
  detached: 'Detached practice copy',
};
const check: ActionNote = {
  title: 'Check access',
  effect: 'Refresh and verify your access and destination before continuing.',
};

function authenticated(
  mode: PurchaseMode | undefined,
  access: Access,
  context: ServiceContext,
): access is UserAccessResponse {
  return (
    !!mode &&
    Object.hasOwn(names, mode) &&
    !!access &&
    access.contract === 'companion-v1' &&
    isContext(access.context) &&
    sameContext(access.context, context) &&
    (access.role === 'Operator' || access.role === 'Administrator') &&
    !!access.permissions
  );
}

function note(mode: PurchaseMode, title: string, effect: string, destination?: string): ActionNote {
  return { title: names[mode] + ' · ' + title, effect, destination };
}

export function purchaseScope(
  view: OrderPanelProps,
  access: Access,
  receipt?: ReceiptStep,
): ActionNote | null {
  if (!view.active) return null;
  const { purchaseMode: mode, record, buyer } = view;
  if (
    !mode ||
    !authenticated(mode, access, buyer.context) ||
    !sameContext(record.context, buyer.context) ||
    record.contract !== 'companion-v1' ||
    !hasPermission(access, access, 'purchasing')
  )
    return check;
  const { order, delivery } = record;
  if (
    view.checkPosting ||
    order.pending_operation ||
    order.status === 'sending' ||
    order.status === 'uncertain'
  )
    return note(
      mode,
      'Posting unconfirmed',
      'Check the original posting before entering another transaction.',
    );
  if (!receipt && order.status === 'draft')
    return view.prepare && hasPermission(access, access, 'prepare_purchases')
      ? note(
          mode,
          'Draft only',
          'Saving or submitting for approval adds no incoming stock and sends nothing to pc/MRP.',
        )
      : note(mode, 'Review only', 'Ask a buyer to prepare this order.');
  if (receipt) {
    if (!view.receive || !hasPermission(access, access, 'receive_purchases'))
      return note(
        mode,
        'Receiver required',
        'Order approval does not grant receiving or inspection access.',
      );
  } else if (!view.approve || !hasPermission(access, access, 'approve_purchases')) {
    return note(
      mode,
      'Approver required',
      'Ask an approver to review this order. Receiving permission is separate.',
    );
  }
  if (!receipt && order.document.blanket)
    return note(mode, 'Agreement only', 'Approval sets limits. Each release needs its own order.');
  const action = receipt ?? order.document.change ?? 'issue_po';
  if (
    !delivery ||
    !Array.isArray(delivery.operations) ||
    delivery.available !== delivery.operations.length > 0 ||
    delivery.operations.some((operation) => !Object.hasOwn(pendingPosts, operation)) ||
    new Set(delivery.operations).size !== delivery.operations.length
  )
    return check;
  if (!delivery.operations.includes(action)) {
    if (receipt)
      return note(
        mode,
        'Unavailable',
        'This receiving action is unavailable here. Check with Receiving before moving stock.',
      );
    const effect =
      action === 'cancel_po'
        ? 'The open balance stays in place.'
        : action === 'amend_po'
          ? 'The issued PO stays unchanged.'
          : 'No PO is issued.';
    return note(mode, 'Approval only', 'Approval records the decision in Companion. ' + effect);
  }
  // DeliverySupport describes operations. Only the explicit readiness check
  // can identify a posting destination on a shared connection.
  if (mode === 'service')
    return note(
      mode,
      'Check destination',
      'Open Posting readiness to verify the destination and permission for this action.',
    );
  return note(
    mode,
    receipt ? 'Receiving' : 'Order posting',
    'This action can update the practice copy only. It cannot change live stock or orders.',
  );
}

export type EngineeringStep = {
  context: ServiceContext;
  subject: 'BOM' | 'part ECN';
  pending: boolean;
  available: boolean;
  target?: string | null;
  due: boolean;
  routine?: ReviewQueueDetail['routine_delivery'];
  sourceChanged?: boolean;
  unconfirmed?: boolean;
  needsType?: boolean;
};

function companyLabel(target: string | null | undefined) {
  // Only the service's human-readable company label can appear here.
  if (
    typeof target !== 'string' ||
    target !== target.trim() ||
    !/^pc\/MRP · [\p{L}\p{N} ,&'()-]{1,100}$/u.test(target) ||
    /\b(?:S-\d+-\d+|password|server|host|username|token|domain|https?)\b/i.test(target)
  )
    return;
  return target;
}

export function engineeringScope(
  mode: PurchaseMode | undefined,
  access: Access,
  step: EngineeringStep,
): ActionNote {
  if (!mode || !authenticated(mode, access, step.context)) return check;
  if (!hasPermission(access, access, 'release_boms'))
    return note(
      mode,
      'Review only',
      'Engineering approval and release require separate permission from Purchasing.',
    );
  if (step.unconfirmed)
    return note(
      mode,
      'Release unconfirmed',
      'Review the original ECN. Resolving it can finish the same release if pc/MRP confirms it never ran or rolled back.',
    );
  if (step.routine === 'attention' || step.routine === 'checking')
    return note(
      mode,
      'Check release',
      'Review the original ECN and its release history before starting another change.',
    );
  if (step.routine === 'waiting')
    return note(mode, 'Already queued', 'Automatic delivery is pending. Follow the original ECN.');
  if (step.sourceChanged)
    return note(
      mode,
      'Review source',
      'Refresh this proposal before acting on the changed source.',
    );
  if (step.needsType && !hasPermission(access, access, 'assign_part_types'))
    return note(
      mode,
      'Part Type access required',
      'This change also needs permission to assign Part Types before release.',
    );
  const practice = step.target === 'pc/MRP practice copy';
  const destination = practice
    ? 'pc/MRP practice copy'
    : mode === 'service'
      ? companyLabel(step.target)
      : undefined;
  if (step.available && !destination)
    return note(
      mode,
      'Check destination',
      'Refresh this ECN and verify the destination before approving or sending.',
    );
  if (!step.due && step.subject === 'BOM')
    return note(
      mode,
      'Future BOM',
      mode === 'service'
        ? 'Approval can schedule automatic delivery to pc/MRP on the effective date.'
        : 'No immediate send. Review this practice revision on its effective date.',
      destination,
    );
  if (!step.available) {
    const effect =
      step.subject === 'BOM' && mode === 'service'
        ? 'Direct release is unavailable. Approval can still queue an eligible BOM to send automatically.'
        : 'The approved ' + step.subject + ' stays in Companion awaiting release.';
    return note(mode, 'No direct release', effect, destination);
  }
  const verb = step.pending ? 'Approval also requests release' : 'Release requests a change';
  return note(
    mode,
    step.subject,
    practice
      ? verb + ' to the practice copy only.'
      : verb + ' to live pc/MRP. Check this Engineering destination independently of Purchasing.',
    destination,
  );
}

export function policyScope(
  mode: PurchaseMode | undefined,
  access: Access,
  context: ServiceContext,
  kind: 'classification' | 'part-lead' | 'type-default',
) {
  if (!mode || !authenticated(mode, access, context)) return check;
  if (
    kind === 'classification'
      ? !hasPermission(access, access, 'assign_part_types')
      : access.role !== 'Administrator'
  )
    return check;
  const scope = mode === 'service' ? 'Shared planning' : 'Practice planning';
  return note(
    mode,
    scope,
    (kind === 'type-default'
      ? 'This changes the default for the Part Type. '
      : 'This changes the Companion override for this part. ') +
      'The pc/MRP part master stays unchanged.',
  );
}
