import { expect, type Page } from '@playwright/test';
import type {
  BinderEntry,
  BinderQuery,
  BinderRecord,
  BinderResponse,
  BookWorkResponse,
  LibrarySelection,
  OperatorReadinessResponse,
  OperatorRecoveryResponse,
  OperatorTraceResponse,
} from '../../src/service/generated/types.gen';
import { context } from '../../src/service/reportTestFixtures';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';

const envelope = { context, contract: 'companion-v1' } as const;
const pending: OperatorRecoveryResponse = {
  ...envelope,
  documents_available: true,
  has_more_orders: false,
  jobs: [],
  orders: [],
};
const evidence: OperatorReadinessResponse = {
  ...envelope,
  recorded_at: '2026-12-07T16:45:00Z',
  backup: {
    kind: 'base',
    captured_at: '2026-12-07T14:00:00Z',
    uploaded_at: '2026-12-07T14:22:00Z',
  },
  restore: {
    completed_at: '2026-11-18T15:00:00Z',
    scope: 'isolated',
    coverage: ['database', 'documents'],
  },
  source_backup_at: '2026-12-06T13:00:00Z',
  source_restore: null,
};
const plain = { order_id: null, proposal_id: null, reason: null };
const trace: OperatorTraceResponse = {
  ...envelope,
  part_number: 'FAB-001',
  has_more: false,
  purchasing: true,
  events: [
    {
      ...plain,
      kind: 'publication',
      occurred_at: '2026-12-15T13:02:00.000000Z',
      revision: '27',
      summary: 'Company capture 2026-12-15 13:00 UTC · On hand 6 → -2',
    },
    {
      ...plain,
      kind: 'purchase',
      order_id: '42',
      occurred_at: '2026-12-14T14:00:00.000000Z',
      revision: '3',
      summary: 'Submit · submitted',
      reason: 'Cover the next frame build',
    },
    {
      ...plain,
      kind: 'part_ecn',
      proposal_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: '2026-12-11T15:00:00.000000Z',
      revision: '2',
      summary: 'Approved in Engineering',
      reason: 'Move the mounting slots to fit the new frame',
    },
    {
      ...plain,
      kind: 'classification',
      occurred_at: '2026-12-10T14:00:00.000000Z',
      revision: '1',
      summary: 'Part Type assigned · CNC Plasma',
    },
  ],
};

type NativeCall = (
  command: string,
  args: Window['__inventoryRequests'][number],
) => Promise<unknown>;

// Extend only the synthetic IPC edge for this page. The app owns all UI state,
// journals, print group selection, command IDs and requests for saved evidence.
export async function recoveryFixture(
  page: Page,
  story: 'receipt' | 'binder' | 'part' | 'handoff',
) {
  await page.evaluate(
    ({ story, pending, trace, evidence }) => {
      const api = window.__TAURI_INTERNALS__ as unknown as { invoke: NativeCall };
      if (!window.__inventoryScenario || !window.__inventoryRequests)
        throw Error('Missing service fixture');
      const original = api.invoke;
      const reply = (value: unknown) => ({
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        bodyBase64: btoa(
          Array.from(new TextEncoder().encode(JSON.stringify(value)), (b) =>
            String.fromCharCode(b),
          ).join(''),
        ),
      });
      const checks: BinderEntry[] = [];
      let group: string | undefined;
      const libraries = new Map<string, LibrarySelection>();
      api.invoke = async (command, args) => {
        if (command !== 'sidecar_call') return original(command, args);
        const { method, params } = args;
        if (story === 'handoff' && method === 'service.desktop.update-windows') {
          return [
            { current: true, mode: 'service', token: '0123456789abcde0' },
            { current: false, mode: 'practice', token: '0123456789abcde1' },
          ];
        }
        if (method !== 'service.http') return original(command, args);
        // Preserve the drawing selection the Book fixture actually admitted.
        if (story === 'part' && ['/books/prepare', '/books/job-status'].includes(params.path)) {
          const result = (await original(command, args)) as { status: number; bodyBase64: string };
          if (result.status !== 200) return result;
          const bytes = Uint8Array.from(atob(result.bodyBase64), (c) => c.charCodeAt(0));
          const book: BookWorkResponse = JSON.parse(new TextDecoder().decode(bytes));
          const request = JSON.parse(params.body);
          if (params.path === '/books/prepare' && request.library)
            libraries.set(book.job_id, request.library);
          if (book.reviewed && book.reviewed.library === undefined)
            book.reviewed.library = libraries.get(book.job_id);
          return reply(book);
        }
        if (!params.path.startsWith('/operations/')) return original(command, args);
        window.__inventoryRequests.push(args);
        const body = JSON.parse(params.body);
        const actor = body.target?.expected_context ?? body.expected_context;
        const context = pending.context;
        if (actor?.actor_sid !== context.actor_sid || actor?.instance_id !== context.instance_id)
          throw Error('Unexpected recovery identity');
        if (params.commandId && params.path !== '/operations/binder-check')
          throw Error('Review must be read only');
        if (params.path === '/operations/recovery') return reply(pending);
        if (
          story === 'handoff' &&
          params.path === '/operations/readiness' &&
          window.__inventoryScenario.role === 'Administrator'
        )
          return reply(evidence);
        if (
          story === 'part' &&
          params.path === '/operations/trace' &&
          body.part_number === trace.part_number
        )
          return reply(trace);
        if (
          story !== 'binder' ||
          !['/operations/binder-history', '/operations/binder-check'].includes(params.path)
        )
          throw Error('Unexpected recovery operation');
        const { target } = body as BinderQuery;
        group ??= JSON.stringify(target);
        if (target.kind !== 'individual' || group !== JSON.stringify(target))
          throw Error('Different print group');
        if (params.path === '/operations/binder-check') {
          const request = body as BinderRecord;
          if (!params.commandId || checks.length || request.expected_revision !== 0)
            throw Error('Unexpected repeat of a physical check');
          checks.push({
            check: request.check,
            revision: 1,
            command_id: params.commandId,
            recorded_at: new Date().toISOString(),
          });
        }
        return reply({
          context,
          contract: 'companion-v1',
          history: { target, before: null, checks, revision: checks.length },
        } satisfies BinderResponse);
      };
    },
    { story, pending, trace, evidence },
  );
}

// The first automatic lookup cannot confirm the posting. After reopening,
// Receiving has confirmed the same three pieces on Hold. No second write.
export async function interruptedReceipt(page: Page) {
  let reads = 0;
  const service = await mockPurchaseOrders(page, {
    initialOrder: recordedOrder(),
    lostReceipt(order, command, id) {
      reads++;
      if (reads === 1 || order.revision === '18') return order;
      const input = command.receipt!;
      const stamp = { actor: 'A. Receiver', recorded_at: '2026-12-14T15:00:00Z', reason: '' };
      const next = structuredClone(order);
      next.revision = '18';
      next.receipts.push({
        ...stamp,
        ...input,
        operation: 'receive_po',
        command_id: id,
        receiver_number: '000120',
        posted_revision: next.revision,
        freight_charged: '0.00',
        terms: order.receipts.at(-1)!.terms,
      });
      const balance = next.balances[0];
      balance.held_quantity = '5';
      balance.open_quantity = '3';
      balance.holds.push({
        packing_slip: input.packing_slip,
        received_date: input.received_date,
        receiver_number: '000120',
        quantity: input.stock_quantity,
      });
      next.history.unshift({
        ...stamp,
        revision: next.revision,
        status: next.status,
        action: 'receive_po',
      });
      return next;
    },
  });
  return {
    retainRevision() {
      const copy = structuredClone(service.order()!);
      expect(copy.revision).toBe('18');
      delete copy.receipts.at(-1)!.command_id;
      service.versions.set(copy.revision, copy);
    },
    check() {
      expect(reads).toBe(3);
      expect(service.actions.map((request) => request.action)).toEqual(['receive_po']);
      expect(service.actions[0].receipt).toMatchObject({
        area: 'Hold',
        packing_slip: 'S-095',
        stock_quantity: '3',
      });
    },
  };
}
