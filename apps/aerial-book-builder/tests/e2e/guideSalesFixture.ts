import type { Page } from '@playwright/test';
import type {
  SalesChange,
  SalesDetail,
  SalesDocument,
  SalesEvent,
  SalesNativeLine,
  SalesPartPage,
  SalesReceipt,
  SalesReportPage,
  SalesSourcePage,
} from '../../src/service/generated/types.gen';
import { estimate, validateDocument } from '../../src/service/salesState';

type Meta = Pick<SalesSourcePage, 'context' | 'generation_id'>;
type Request = (path: string, body: Record<string, unknown>, meta: Meta) => Promise<unknown>;
type Scenario = 'standard' | 'blanket';

declare global {
  interface Window {
    __salesGuide?: Request;
  }
}

const captured = '2026-10-08T12:00:00Z';
const original: SalesNativeLine = {
  source_line_id: 'demand:SO-10:FAB-001:1',
  order_number: 'SO-10',
  customer: 'Sample Equipment',
  account_number: 'DEMO-01',
  customer_po: 'PO-101',
  ordered_on: '2026-10-01',
  required_on: '2026-10-19',
  ship_date: null,
  serial: '',
  part_number: 'FAB-001',
  description: 'Boom mounting bracket',
  quantity: '10',
  fulfilled: '3',
  remaining: '7',
  unit: 'EA',
  part_assy: 'P',
  backlog: false,
};

const amounts = (total: string) => ({
  gross: total,
  discount: '0.00',
  net: total,
  tax: '0.00',
  total,
});
const part = 'a'.repeat(32);
const copy = 'b'.repeat(32);

function exampleDocument(draft: boolean): SalesDocument {
  return {
    ordered_on: draft ? '2026-10-08' : '2026-10-02',
    account_number: original.account_number,
    customer: original.customer,
    customer_po: draft ? '' : 'PO-102',
    contact: draft ? '' : 'Sample Receiving',
    bill_to: draft ? '' : 'Sample Equipment, Accounts',
    ship_to: draft ? '' : 'Sample Equipment, East dock',
    ship_via: draft ? '' : 'Truck',
    terms: draft ? '' : 'Net 30',
    currency: draft ? null : 'USD',
    comments: '',
    lines: [
      {
        line_id: draft ? copy : part,
        part_number: original.part_number,
        description: original.description,
        quantity: original.quantity,
        unit: original.unit,
        serial: '',
        requested_on: draft ? null : '2026-10-20',
        promised_on: draft ? null : '2026-10-21',
        required_on: original.required_on,
        unit_price: draft ? null : '12.50',
        tax_pct: draft ? null : '0',
        discount_pct: '0',
        blanket: false,
        releases: [],
        comments: '',
      },
    ],
  };
}

function mixedOrder(): SalesDocument {
  const doc = exampleDocument(false);
  const regular = {
    ...doc.lines[0],
    line_id: 'd'.repeat(32),
    quantity: '4',
    requested_on: '2027-01-12',
    promised_on: '2027-01-14',
    required_on: '2027-01-08',
  };
  return {
    ...doc,
    ordered_on: '2026-12-07',
    customer_po: 'PO-105',
    lines: [
      regular,
      {
        ...regular,
        line_id: 'e'.repeat(32),
        part_number: 'FAB-002',
        description: 'Mounting plate',
        blanket: true,
        quantity: '50',
        unit_price: '2.00',
        requested_on: null,
        promised_on: null,
        required_on: null,
        releases: [
          {
            line_id: 'f'.repeat(32),
            quantity: '10',
            requested_on: regular.requested_on,
            promised_on: regular.promised_on,
            required_on: regular.required_on,
          },
        ],
      },
    ],
  };
}

// The examples use whole pieces. Only the original open order has a prior delivery.
function schedule(doc: SalesDocument, status: SalesEvent['status']): SalesDetail['balances'] {
  const result: SalesDetail['balances'] = {};
  for (const line of doc.lines) {
    const scheduled = line.releases.reduce((sum, release) => sum + Number(release.quantity), 0);
    for (const delivery of [line, ...line.releases]) {
      const id = delivery.line_id;
      if (!id) throw Error('Guide delivery has no identity');
      const filled = id === part ? 3 : 0;
      const remaining = Number(delivery.quantity) - filled;
      const unreleased = delivery === line && line.blanket ? remaining - scheduled : 0;
      const firm = status === 'open' ? String(remaining - unreleased) : '0';
      result[id] = {
        amounts: estimate({ ...doc, lines: [{ ...line, quantity: delivery.quantity }] }),
        blocked: null,
        first_promised_on: status === 'draft' ? null : delivery.promised_on,
        firm,
        projected: firm,
        remaining: String(remaining),
        fulfilled: String(filled),
        unreleased: String(unreleased),
      };
    }
  }
  return result;
}

// The service-inventory harness supplies the authenticated context and generation.
// Each story gets a fresh set of synthetic orders and a local revision history.
export function salesGuideFixture(scenario: Scenario = 'standard'): Request {
  let draft: SalesDocument | undefined;
  const order = exampleDocument(false);
  const history: SalesEvent[] = [];
  const edits: SalesEvent[] = [];
  const trainingId = scenario === 'blanket' ? '15' : '14';
  let training = scenario === 'blanket' ? mixedOrder() : undefined;
  const changes: SalesEvent[] = [];

  return async (path, body, { context, generation_id }) => {
    const envelope = { contract: 'companion-v1', context } as const;
    const record = (
      events: SalesEvent[],
      action: SalesEvent['action'],
      status: SalesEvent['status'],
      reason: string,
    ) => {
      events.unshift({
        action,
        status,
        revision: String(events.length + 1),
        reason,
        actor_name: 'Sample Supervisor',
        actor_sid: context.actor_sid,
        recorded_at:
          (events === changes ? '2026-12-07' : '2026-10-08') + 'T12:0' + events.length + ':00Z',
        fulfillment:
          action === 'fulfill'
            ? { line_id: part, quantity: '3', fulfilled_on: '2026-10-08' }
            : null,
      });
    };
    if (!history.length) {
      record(history, 'save', 'draft', '');
      record(history, 'confirm', 'open', 'Customer confirmed PO-102');
      record(history, 'fulfill', 'open', 'Three brackets delivered');
      if (training) {
        record(changes, 'save', 'draft', '');
        record(
          changes,
          'confirm',
          'open',
          'Customer confirmed the first release and the regular line.',
        );
      }
    }
    function detail(id: string): SalesDetail {
      const copied = id === '13';
      const doc = id === trainingId ? training : copied ? draft : id === '12' ? order : undefined;
      if (!doc) throw Error('Unknown guide order');
      const events = id === trainingId ? changes : copied ? edits : history;
      const { status, revision } = events[0];
      return {
        ...envelope,
        generation_id,
        order: {
          order_id: id,
          order_number: 'CS-0000' + id,
          revision,
          status,
          customer: doc.customer,
          customer_po: doc.customer_po,
          ordered_on: doc.ordered_on,
          due_on: doc.lines[0].required_on,
          line_count: doc.lines.length,
        },
        latest_revision: revision,
        document: doc,
        totals: estimate(doc),
        history: events,
        origin: copied
          ? {
              source: 'pcmrp',
              order_number: original.order_number,
              revision: null,
              generation_id,
              customer_po: original.customer_po,
              line_sources: { [copy]: original.source_line_id },
            }
          : null,
        balances: schedule(doc, status),
      };
    }
    if (path === '/sales/source') {
      const query = String(body.query || '')
        .trim()
        .toUpperCase();
      const items =
        original.order_number.includes(query) &&
        (!body.order_number || body.order_number === original.order_number)
          ? [original]
          : [];
      return {
        ...envelope,
        generation_id,
        captured_at: captured,
        total: items.length,
        items,
      } satisfies SalesSourcePage;
    }
    if (path === '/sales/parts') {
      const { part_number, description, unit, part_assy, backlog } = original;
      const query = String(body.query || '')
        .trim()
        .toLowerCase();
      const items = (part_number + ' ' + description).toLowerCase().includes(query)
        ? [{ part_number, description, unit, part_assy, backlog }]
        : [];
      return {
        ...envelope,
        generation_id,
        captured_at: captured,
        total: items.length,
        items,
      } satisfies SalesPartPage;
    }
    if (path === '/sales/orders') {
      const local = [...(training ? [trainingId] : []), ...(draft ? ['13'] : []), '12'].map(
        (id) => detail(id).order,
      );
      const imported = { ...original, status: 'open', due_on: original.required_on, line_count: 1 };
      const items = [
        ...(body.origin === 'companion' ? [] : [imported]),
        ...(body.origin === 'imported' ? [] : local),
      ].filter(
        (r) =>
          (!body.status || r.status === body.status) &&
          JSON.stringify(r)
            .toLowerCase()
            .includes(
              String(body.query ?? '')
                .trim()
                .toLowerCase(),
            ),
      );
      return { ...envelope, generation_id, captured_at: captured, items, total: items.length };
    }
    if (path === '/sales/list') {
      const ids = ['12'];
      if (draft) ids.unshift('13');
      if (training) ids.unshift(trainingId);
      const items = ids.map((id) => detail(id).order);
      return { ...envelope, items, total: items.length };
    }
    if (path === '/sales/detail') return detail(String(body.order_id));
    if (path === '/sales/report' && body.mode === 'open') {
      const current = detail('12');
      const balance = current.balances[part];
      const line = order.lines[0];
      const open_amounts = amounts('87.50');
      const open = current.order.status === 'open';
      return {
        ...envelope,
        generation_id,
        basis: 'c'.repeat(64),
        as_of: '2026-10-08',
        total: open ? 1 : 0,
        items: open
          ? [
              {
                order_id: current.order.order_id,
                order_number: current.order.order_number,
                revision: current.order.revision,
                status: current.order.status,
                customer: order.customer,
                customer_po: order.customer_po,
                line_id: part,
                kind: 'line',
                account_number: order.account_number,
                currency: 'USD',
                part_number: line.part_number,
                unit: line.unit,
                quantity: line.quantity,
                requested_on: line.requested_on,
                promised_on: line.promised_on,
                required_on: line.required_on,
                balance,
                open_amounts,
              },
            ]
          : [],
        groups: open
          ? [
              {
                group: 'All matching lines',
                currency: 'USD',
                unit: 'EA',
                lines: 1,
                remaining: '7',
                firm: '7',
                projected: '7',
                open_amounts,
              },
            ]
          : [],
      } satisfies SalesReportPage;
    }
    if (path !== '/sales/change') throw Error('Unexpected guide route ' + path);
    const change = body as SalesChange;
    const { action, order_id, expected_revision, template, reason } = change;
    if (
      change.expected_context.actor_sid !== context.actor_sid ||
      change.expected_context.instance_id !== context.instance_id
    )
      throw Error('Unexpected sales guide context');
    const doc = change.document;
    if (
      action === 'save' &&
      !training &&
      !draft &&
      scenario === 'standard' &&
      order_id === null &&
      expected_revision === null &&
      change.expected_generation === null &&
      doc &&
      !validateDocument(doc, false) &&
      doc.lines.length === 1 &&
      doc.lines[0].line_id === null &&
      doc.lines[0].part_number === original.part_number &&
      !doc.lines[0].blanket
    ) {
      training = { ...doc, lines: [{ ...doc.lines[0], line_id: 'c'.repeat(32) }] };
      record(changes, action, 'draft', '');
    } else if (
      action === 'confirm' &&
      order_id === trainingId &&
      training &&
      changes[0].status === 'draft' &&
      expected_revision === changes[0].revision &&
      change.expected_generation === generation_id &&
      reason.trim() &&
      !validateDocument(training, true) &&
      training.lines[0].unit === original.unit
    ) {
      record(changes, action, 'open', reason);
    } else if (
      action === 'amend' &&
      scenario === 'blanket' &&
      order_id === trainingId &&
      training &&
      expected_revision === changes[0].revision &&
      change.expected_generation === generation_id &&
      reason.trim() &&
      doc &&
      !validateDocument(doc, true) &&
      doc.lines.length === 2
    ) {
      const [regular, blanket] = doc.lines;
      const [first, second] = blanket.releases;
      if (
        regular.line_id !== training.lines[0].line_id ||
        regular.quantity !== '4' ||
        blanket.line_id !== training.lines[1].line_id ||
        !blanket.blanket ||
        blanket.quantity !== '50' ||
        blanket.releases.length !== 2 ||
        first.line_id !== training.lines[1].releases[0].line_id ||
        first.quantity !== '10' ||
        second.line_id !== null ||
        second.quantity !== '15'
      )
        throw Error('Expected an additional release on the existing blanket line');
      training = {
        ...doc,
        lines: [regular, { ...blanket, releases: [first, { ...second, line_id: '1'.repeat(32) }] }],
      };
      record(changes, action, 'open', reason);
    } else if (
      action === 'duplicate' &&
      !draft &&
      change.expected_generation === generation_id &&
      template?.source === 'pcmrp' &&
      template.order_number === original.order_number &&
      template.selected?.length === 1 &&
      template.selected[0] === original.source_line_id
    ) {
      draft = exampleDocument(true);
      record(edits, action, 'draft', '');
    } else if (
      action === 'save' &&
      draft &&
      order_id === '13' &&
      expected_revision === edits[0].revision &&
      change.document?.customer_po === 'PO-103' &&
      change.document.lines[0].line_id === copy
    ) {
      draft = change.document;
      record(edits, action, 'draft', '');
    } else if (
      order_id === '12' &&
      expected_revision === history[0].revision &&
      reason.trim() &&
      ((action === 'hold' && history[0].status === 'open') ||
        (action === 'resume' && history[0].status === 'held'))
    ) {
      record(history, action, action === 'hold' ? 'held' : 'open', reason);
    } else {
      throw Error('Unexpected sales guide change');
    }
    const current = detail(order_id ?? (action === 'duplicate' ? '13' : trainingId)).order;
    return {
      ...envelope,
      order_id: current.order_id,
      revision: current.revision,
      status: current.status,
    } satisfies SalesReceipt;
  };
}

export async function registerSalesGuide(page: Page, scenario: Scenario = 'standard') {
  await page.exposeFunction('__salesGuide', salesGuideFixture(scenario));
}
