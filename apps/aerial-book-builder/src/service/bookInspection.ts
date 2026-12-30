import { CommandJournal } from '../lib/commandJournal';
import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { pause } from '../pilot/lifecycle';
import { checkBookAccess, sameBookBasis } from './bookBasis';
import { prepareServiceBook, queryInventory, readLibraryStatus, readServiceBook } from './client';
import { documentIdentity } from './documentOriginal';
import type {
  BookInspectionQuery,
  BookStatusQuery,
  BookWorkResponse,
  LibrarySelection,
} from './generated/types.gen';
import { validLibraryStatus } from './librarySession';
import { businessDate, readReportBasis, type ReportBasis } from './reportProtocol';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export type BookOrigin = {
  book: BookWorkResponse;
  onAccessLost: () => void;
};
type Read = BookOrigin & { signal: AbortSignal };

export function preparationId(book: BookWorkResponse) {
  const id = book.delivery?.preparation_id ?? book.reviewed?.preparation_id;
  if (!id || !documentIdentity.test(id) || (book.operation === 'prepare' && id !== book.job_id))
    throw new Error('Saved preparation unavailable.');
  return id;
}

async function readReview(
  { book, signal, onAccessLost }: Read,
  query: Omit<BookStatusQuery, 'job_id'>,
) {
  signal.throwIfAborted();
  const id = preparationId(book);
  const reply = await readServiceBook({ headers, body: { job_id: id, ...query }, signal });
  signal.throwIfAborted();
  checkBookAccess(reply, book.context, onAccessLost);
  const result = reply.data;
  if (
    !result ||
    result.contract !== 'companion-v1' ||
    result.operation !== 'prepare' ||
    result.state !== 'completed' ||
    result.job_id !== id ||
    result.reviewed?.preparation_id !== id ||
    result.generation_id !== book.generation_id ||
    result.policy_revision !== book.policy_revision ||
    result.business_date !== book.business_date
  ) {
    throw new Error('The retained inputs could not be verified.');
  }
  return result.reviewed;
}

export async function readBookInspection(request: Read, query: BookInspectionQuery) {
  const details = (await readReview(request, { inspection: query })).inspection;
  if (
    !details ||
    details.kind !== query.kind ||
    (details.kind === 'changes' && details.compare_to !== query.compare_to)
  )
    throw new Error('Book review details unavailable.');
  const rows = details.kind === 'units' ? details.units : details.rows;
  const start = query.offset ?? 0;
  if (
    !Number.isSafeInteger(details.total) ||
    !Array.isArray(rows) ||
    rows.length > 100 ||
    details.total < start + rows.length ||
    (!rows.length && details.total)
  )
    throw new Error('Incomplete Book review details.');
  return details;
}

// Recovery uses the original command ID and basis. Selection is always reread from
// the same immutable preparation, never from the active editor or local storage.
type ComparisonIntent = ReportBasis & { original: string; library: LibrarySelection | null };
const digest = /^[a-f0-9]{64}$/;
function validComparison(value: unknown): value is ComparisonIntent {
  return (
    record(value) &&
    isContext(value.expected_context) &&
    typeof value.original === 'string' &&
    documentIdentity.test(value.original) &&
    typeof value.generation_id === 'string' &&
    digest.test(value.generation_id) &&
    counter(value.policy_revision) &&
    businessDate(value.business_date) &&
    (value.library === null ||
      (record(value.library) &&
        canonicalUuid(value.library.resource_id) &&
        typeof value.library.generation_id === 'string' &&
        digest.test(value.library.generation_id)))
  );
}

async function currentInputs({ book, signal, onAccessLost }: Read): Promise<ComparisonIntent> {
  const actor = book.context;
  const [source, library] = await Promise.all([
    queryInventory({ headers, body: { limit: 1 }, signal }),
    readLibraryStatus({ headers, body: {}, signal }),
  ]);
  signal.throwIfAborted();
  checkBookAccess(source, actor, onAccessLost);
  checkBookAccess(library, actor, onAccessLost);
  const basis = readReportBasis(source.data, actor.instance_id);
  if (
    !sameContext(basis.expected_context, actor) ||
    !validLibraryStatus(library.data, actor.instance_id)
  )
    throw new Error('Current inputs unavailable.');
  const { resource_id, generation_id } = library.data;
  return {
    ...basis,
    original: preparationId(book),
    library: resource_id && generation_id ? { resource_id, generation_id } : null,
  };
}

export async function compareBook(request: Read) {
  const { book, onAccessLost, signal } = request;
  const actor = book.context;
  const original = preparationId(book);
  // An older service can still open and print the saved Book. Check it supports
  // inspection before admitting any extra work.
  await readBookInspection(request, { kind: 'units' });
  const selected =
    book.reviewed?.components?.selection ??
    (await readReview(request, { components: {} })).components?.selection;
  if (!selected) throw new Error('Selection unavailable.');

  const journal = new CommandJournal(
    actor.instance_id,
    localStorage,
    'service-book-comparison',
    validComparison,
  );
  const pending = () =>
    journal
      .load()
      .find(({ body }) => body.original === original && sameContext(actor, body.expected_context));
  const proposed = pending()?.body ?? (await currentInputs(request));
  const command = await navigator.locks.request(
    `pcmrp-service:v1:${actor.instance_id}:book-comparison`,
    () => {
      signal.throwIfAborted();
      return pending() ?? journal.retain(proposed);
    },
  );
  signal.throwIfAborted();
  const { generation_id, policy_revision, business_date, library } = command.body;
  const reply = await prepareServiceBook({
    headers: { ...headers, 'X-PCMRP-Command-Id': command.id },
    body: {
      expected_context: actor,
      generation_id,
      policy_revision,
      business_date,
      library,
      check_current_library: true,
      sales_order: selected.sales_order,
      aerials: selected.aerials,
      sections: selected.sections,
      forced_work_order_part_numbers: selected.forced_work_order_part_numbers,
    },
  });
  signal.throwIfAborted();
  checkBookAccess(reply, actor, onAccessLost);
  if ([400, 409, 422].includes(reply.response?.status ?? 0)) journal.acknowledge(command.id);
  const accepted = reply.data;
  if (
    !accepted ||
    accepted.contract !== 'companion-v1' ||
    accepted.operation !== 'prepare' ||
    !documentIdentity.test(accepted.job_id) ||
    accepted.job_id === original ||
    accepted.generation_id !== generation_id ||
    accepted.policy_revision !== policy_revision ||
    accepted.business_date !== business_date
  )
    throw new Error('Comparison review unavailable.');
  let next: BookWorkResponse = accepted;

  for (let attempt = 0; next.state === 'queued' || next.state === 'running'; attempt++) {
    if (attempt >= 240) throw new Error('Still waiting on the comparison.');
    await pause(signal, 100);
    signal.throwIfAborted();
    const status = await readServiceBook({
      headers,
      body: { job_id: next.job_id, wait_ms: 750 },
      signal,
    });
    signal.throwIfAborted();
    checkBookAccess(status, actor, onAccessLost);
    if (
      !status.data ||
      status.data.contract !== 'companion-v1' ||
      !sameBookBasis(next, status.data)
    )
      throw new Error('Comparison inputs changed.');
    next = status.data;
  }
  if (next.state !== 'completed' || next.reviewed?.preparation_id !== next.job_id) {
    journal.acknowledge(command.id);
    throw new Error('No completed comparison is available.');
  }
  const changes = await readBookInspection(request, { kind: 'changes', compare_to: next.job_id });
  if (changes.kind !== 'changes') throw new Error('Comparison unavailable.');
  journal.acknowledge(command.id);
  return { current: next, changes };
}
