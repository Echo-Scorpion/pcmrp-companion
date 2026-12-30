import type { Caption } from './kanbanLabels';
import type { InterfaceLocale } from '../localization/locales';
import { client } from './generated/client.gen';
import type {
  CardsQuery,
  CardsResponse,
  CardView,
  ConfirmLabels,
  KanbanCard,
  LeanReceipt,
  LeanVersion,
  RefillCommand,
  RefillEvent,
  RefillHistory,
  ServiceContext,
} from './generated/types.gen';
import { leanRead, leanWrite } from './leanClient';
import { matchesCardBatch } from './bulkReceipts';

// The additions are optional on records created by earlier Companion releases.
export type KanbanSize = 'credit' | 'a6' | 'a5' | 'a4' | 'compact' | 'standard' | 'large';
export type KanbanLayout = 'pull' | 'bin' | 'both' | 'first' | 'second' | 'back';
export type KanbanTemplate = 'standard' | 'write_on';
export type KanbanColor = 'auto' | 'blue' | 'amber' | 'green' | 'red' | 'violet' | 'black';
export type KanbanTarget = 'refill' | 'procedure' | 'procedure2' | 'supplier' | 'supplier2';
export type KanbanStatus = 'due' | 'queued' | 'printed' | 'placed';
export type KanbanPrintAction = 'queue' | 'unqueue' | 'printed' | 'place';
export type KanbanDecision = 'approve' | 'return' | 'withdraw';
export type KanbanHeadings = Partial<Record<Caption, string | null>> & {
  trigger: string;
  refill: string;
  source: string;
  purchase: string;
};
export type KanbanDesign = {
  tags?: string[];
  headings?: KanbanHeadings | null;
  color?: KanbanColor;
  template?: KanbanTemplate;
  qr_target?: KanbanTarget;
  item_code?: string | null;
  barcode?: string | null;
  code128?: string | null;
  barcode_on_bins?: boolean;
  custom_field_1?: string | null;
  custom_field_2?: string | null;
  print_language?: InterfaceLocale | null;
  header_color?: string | null;
  header_text_color?: 'black' | 'white' | null;
};
export type KanbanEmailFields = {
  email?: string | null;
  to_more?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string | null;
  message?: string | null;
};
export type KanbanSupplier = KanbanEmailFields & {
  second_email?: (KanbanEmailFields & { email: string }) | null;
  links?: string[];
  price?: string | null;
  currency?: string | null;
  carriage?: string | null;
};
export type Card = Omit<KanbanCard, 'design' | 'supplier'> & {
  design?: KanbanDesign | null;
  supplier?: KanbanSupplier | null;
};
export type KanbanLineKey = { order_id: string; revision: string; line_id: string };
export type KanbanSupply = KanbanLineKey & {
  po_number: string;
  line_number: number;
  supplier: string;
  open_quantity: string;
  stock_unit: string;
  expected_date: string | null;
  promised_date?: string | null;
  split: boolean;
  linked_card?: string | null;
};
export type Signal = Omit<RefillEvent, 'line'> & { line?: KanbanSupply | null };
export type ReleasedCard = Omit<CardView, 'card' | 'refill'> & {
  card: Card;
  refill: Signal | null;
  procedure_grid?: string[] | null;
  second_procedure_grid?: string[] | null;
  supplier_grid?: string[] | null;
  second_supplier_grid?: string[] | null;
  barcode_pattern?: string | null;
  has_supplier?: boolean;
  print_status?: KanbanStatus | null;
  print_id?: string;
  first_bin_status?: 'due' | 'printed' | 'placed' | null;
  second_bin_status?: 'due' | 'printed' | 'placed' | null;
  pending?: boolean;
  late?: boolean;
  requested_at?: string | null;
};
export type KanbanPolicy = {
  approval_required: boolean;
  operator_actions: 'view' | 'request' | 'confirm';
  private_tags: string[];
  headings: KanbanHeadings;
};
export type KanbanAccess = {
  restricted_tags?: string[];
  revision: string;
  can_request: boolean;
  can_confirm: boolean;
  can_configure: boolean;
  policy?: KanbanPolicy | null;
};
export type CardQuery = CardsQuery & {
  source_kind?: Card['source_kind'] | null;
  tag?: string | null;
  label_status?: KanbanStatus | null;
  signal?: Signal['state'] | 'ready' | 'late' | 'partial' | null;
  group_by?: 'area' | 'source' | 'tag' | 'state' | null;
  history_offset?: number;
  summary_only?: boolean;
};
export type CardPage = Omit<CardsResponse, 'items' | 'history' | 'access'> & {
  items: ReleasedCard[];
  history: (Omit<RefillHistory, 'refill'> & { refill: Signal })[];
  next_history?: number | null;
  total?: number;
  access?: KanbanAccess | null;
};
export type KanbanChange = { expected_version: string; card: Card };
type Message = { expected_context: ServiceContext };
type Save = Message & {
  rows: KanbanChange[];
  note?: string | null;
  expected_policy?: string;
};
export type KanbanPatch = Pick<
  Partial<Card>,
  | 'description'
  | 'source_kind'
  | 'area'
  | 'bin'
  | 'second_bin'
  | 'source'
  | 'trigger'
  | 'refill'
  | 'order_quantity'
  | 'order_unit'
  | 'lead_days'
  | 'supplier'
> &
  Pick<KanbanDesign, 'tags' | 'color' | 'template' | 'headings' | 'qr_target'> & {
    clear_supplier?: true;
    clear_description?: true;
    clear_second_bin?: true;
  };
type Bulk = Message & {
  cards: LeanVersion[];
  patch: KanbanPatch;
  note: string;
  expected_policy?: string;
  expected_review?: boolean;
};
type Review = Message & { submission: string; decision: KanbanDecision; note: string };
type Settings = Message & { expected_revision: string; policy: KanbanPolicy };
type Printing = ConfirmLabels & {
  action?: KanbanPrintAction;
  size?: KanbanSize;
  layout?: KanbanLayout;
  expected_prints?: string[];
};
type CardRecord = {
  card: Card;
  author: string;
  author_name: string | null;
  reviewer: string | null;
  reviewer_name: string | null;
  review_note: string | null;
  has_supplier: boolean;
};
export type Publication = CardRecord & { version: string; note: string | null; changed_at: string };
export type Submission = CardRecord & {
  submission: string;
  base_version: string;
  previous: Card | null;
  note: string;
  submitted_at: string;
  decision: KanbanDecision | null;
  decision_at: string | null;
};
export type PrintRecord = {
  version: string;
  action: KanbanPrintAction;
  size: KanbanSize | null;
  layout: KanbanLayout | null;
  actor: string;
  actor_name: string | null;
  recorded_at: string;
};
export type DeskQuery = Message & {
  view: 'pending' | 'reviewed' | 'history' | 'supply' | 'phone';
  card_id?: string;
  version?: string;
  search?: string;
  offset?: number;
};
type Desk = {
  context: ServiceContext;
  contract: 'companion-v1';
  phone_url?: string | null;
  phone_grid?: string[] | null;
  access: KanbanAccess;
  submissions: Submission[];
  versions: Publication[];
  prior_card?: Card | null;
  prints: PrintRecord[];
  supply: KanbanSupply[];
  next_offset: number | null;
};

// All routes share the generated client's native transport, access checks and exact-command recovery.
function post<R>(url: string) {
  return ({
    body,
    headers,
    signal,
  }: {
    body: object;
    headers: Record<string, string>;
    signal: AbortSignal;
  }) =>
    client.post<{ 200: R }, { default: { error: string } }>({
      url,
      signal,
      body,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
}
const postRefill = post<LeanReceipt>('/lean/refill');
export const kanban = {
  cards: leanRead<CardQuery, CardPage>(post<CardPage>('/lean/cards')),
  save: leanWrite<Save>('save-cards', post<LeanReceipt>('/lean/save-cards')),
  print: leanWrite<Printing>('confirm-labels', post<LeanReceipt>('/lean/confirm-labels')),
  refill: leanWrite<RefillCommand & { line?: KanbanLineKey }>('refill', postRefill),
  placement: (request: string, complete: boolean) =>
    leanWrite<RefillCommand>(
      'refill',
      postRefill,
      (receipt, body) =>
        body.action === 'refill' &&
        receipt.outcome === (complete ? 'refilled' : 'partly_refilled') &&
        receipt.reference === [body.card_id, body.version, request].join('/') &&
        receipt.revision === (BigInt(body.expected_event) + 1n).toString(),
    ),
  desk: leanRead<DeskQuery, Desk>(post<Desk>('/lean/kanban-desk')),
  bulk: leanWrite<Bulk>('kanban-bulk', post<LeanReceipt>('/lean/kanban-bulk'), matchesCardBatch),
  review: leanWrite<Review>('kanban-review', post<LeanReceipt>('/lean/kanban-review')),
  settings: leanWrite<Settings>('kanban-settings', post<LeanReceipt>('/lean/kanban-settings')),
};
export function sentForReview(receipt: { outcome: string }) {
  return receipt.outcome === 'kanban_submitted';
}
