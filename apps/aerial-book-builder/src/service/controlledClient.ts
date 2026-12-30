import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import {
  chunkBytes,
  documentLimit,
  documentType,
  inlineLimit,
  isVideo,
  sheetMime,
  streamed,
} from './controlledMedia/formats';
import { ControlledProblem, readStream, validFile, videoDigest } from './controlledMedia/transfer';
import { wordMime } from './procedureManuals/manual';
import type { ReceiptCounts } from './sessionWork';
import { sourceProblem } from './controlledModel';
import {
  categoryProblem,
  type LibraryDetail,
  type LibraryPage,
  type LibraryQuery,
  type Organization,
} from './controlledLibrary';
import {
  approveControlledDocument,
  approveDynamicForm,
  issueDynamicForm,
  listControlledDocuments,
  listDynamicForms,
  pinControlledDocument,
  readControlledContent,
  readControlledDocument,
  readDynamicForm,
  recordDynamicForm,
  uploadControlledChunk,
  withdrawControlledDocument,
  withdrawDynamicForm,
} from './client';
import type {
  ControlledContent,
  ControlledDetail,
  ControlledDocumentApproval,
  ControlledFile,
  ControlledFormApproval,
  ControlledPin,
  ControlledReceipt,
  ControlledScope,
  ControlledSelection,
  ControlledSubmission,
  ControlledWithdrawal,
  ServiceContext,
} from './generated/types.gen';
import type { InventorySession } from './inventorySession';

export type ControlledSystem = 'documents' | 'forms';
type Input<T> = Omit<T, 'expected_context'>;
export type WorkSelection = Input<ControlledSelection> & { for_export?: boolean };
export type WorkQuery = LibraryQuery;
type Approval<T> = Input<T> & { organization?: Organization | null };
export type ControlledPageProps = {
  active: boolean;
  session: InventorySession;
  target?: ControlledScope;
  initialSelection?: WorkSelection;
  onLinked?: (receipt: ControlledReceipt, scope: ControlledScope) => void;
  onHelp?: () => void;
};

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const writeHeaders = (id: string) => ({ ...headers, 'X-PCMRP-Command-Id': id });

const problems: Record<string, string> = {
  unlisted_tag:
    'This tag is unavailable. Choose an existing tag from Settings or ask an administrator to add it.',
  stale_document_type:
    'Document types changed. Refresh and confirm the current type before approval.',
  stale_publication:
    'The revision changed. Refresh and review the latest approval before continuing.',
  duplicate_label: 'That revision label already exists. Choose a new one.',
  invalid_original:
    'This file could not be verified. Use a finalized video, UTF-8 text, a passive Excel workbook, a flat PDF, an image or an SOP manual without active content or encryption.',
  upload_changed: 'The upload expired or changed. Select the file again.',
  upload_limit:
    'Document intake is busy or full. Retry later or ask a supervisor to check storage.',
  scope_mismatch:
    'Complete the work references and keep the exact part, operation and occurrence for this revision.',
  source_mismatch:
    'Keep the original source, reference and version. Select a new file to change them.',
  already_issued: 'This revision is already linked to that work. Open the existing record.',
  stale_response:
    'Someone has already saved a response. Review the latest evidence before entering more.',
  invalid_response: 'Check the field types, required values, choices and signoffs.',
  exception_note_required: 'Describe the failed check or out-of-range reading before signing.',
  withdrawn_form: 'This revision was withdrawn. Ask a supervisor to issue the replacement.',
  changed_command: 'This request changed. Refresh and review the recorded result.',
  not_found: 'That revision or issue could not be found. Refresh the list.',
  invalid: 'Check the values and lengths. Use plain text without paths, links or credentials.',
  capacity: 'Companion is busy. Try again in a moment.',
};
const accessLost = 'Access changed. Recheck your sign-in before opening these records.';
const uncertain =
  'Companion could not confirm this request. Retry the same entries or refresh to check the record.';
const invalid = 'Companion returned an unexpected record. Refresh and try again.';

export { ControlledProblem } from './controlledMedia/transfer';
export const messageFor = (error: unknown) =>
  error instanceof ControlledProblem ? error.message : uncertain;

type Envelope = { contract: string; context: ServiceContext };
type Reply<T> = Promise<{ data?: T; error?: unknown; response?: Response }>;

function validStatus({ publication, link, entry }: ControlledDetail, selection: WorkSelection) {
  const { status, revision, latest_revision, withdrawn } = publication;
  if (
    !counter(revision) ||
    !counter(latest_revision) ||
    BigInt(revision) > BigInt(latest_revision) ||
    status !== (withdrawn ? 'withdrawn' : revision === latest_revision ? 'current' : 'superseded')
  )
    return false;
  if (!link) return !entry;
  if (!counter(link.version, true)) return false;
  if (link.version === '0') return !entry && !link.stage;
  return (
    publication.kind === 'form' &&
    !!entry &&
    counter(entry.version) &&
    entry.version === (selection.version ?? link.version) &&
    BigInt(entry.version) <= BigInt(link.version) &&
    (entry.version !== link.version || entry.stage === link.stage)
  );
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function encodeChunk(bytes: Uint8Array) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x4000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
  return btoa(binary);
}

export type Intake = { file: ControlledFile; bytes: Uint8Array<ArrayBuffer>; blob?: Blob };
export async function prepareIntake(
  selected: File,
  signal?: AbortSignal,
  progress?: (percent: number) => void,
): Promise<Intake> {
  const media_type = documentType(selected);
  if (!media_type)
    throw new ControlledProblem(
      'Choose a supported document, image, spreadsheet, text file or video.',
    );
  if (!selected.size || !Number.isSafeInteger(selected.size))
    throw new ControlledProblem('Choose a nonempty file with a readable size.');
  if (media_type === wordMime && selected.size > inlineLimit)
    throw new ControlledProblem('Choose a DOCX manual up to 8 MiB or use a flat PDF.');
  if (isVideo(media_type)) {
    const header = new Uint8Array(await selected.slice(0, 12).arrayBuffer());
    const signature = String.fromCharCode(...header);
    if (
      media_type === 'video/webm'
        ? !signature.startsWith('\x1a\x45\xdf\xa3')
        : signature.slice(4, 8) !== 'ftyp'
    )
      throw new ControlledProblem('Choose a finalized MP4, MOV or WebM video.');
    const sha256 = await videoDigest(selected, signal, progress);
    return {
      file: { media_type, byte_length: selected.size, sha256 },
      bytes: new Uint8Array(),
      blob: selected,
    };
  }
  if (selected.size > documentLimit)
    throw new ControlledProblem('Choose a document up to 32 MiB. Videos use a separate transfer.');
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await selected.arrayBuffer());
  signal?.throwIfAborted();
  const signature =
    media_type === wordMime || media_type === sheetMime
      ? 'PK\x03\x04'
      : media_type === 'application/pdf'
        ? '%PDF-'
        : media_type === 'image/png'
          ? '\x89PNG\r\n\x1a\n'
          : media_type === 'image/jpeg'
            ? '\xff\xd8\xff'
            : '';
  if (
    bytes.length !== selected.size ||
    String.fromCharCode(...bytes.subarray(0, signature.length)) !== signature
  )
    throw new ControlledProblem('The file does not match its type. Export a fresh copy.');
  return { file: { media_type, byte_length: bytes.length, sha256: await digest(bytes) }, bytes };
}

export async function verifiedBytes(original: ControlledContent, expected: ControlledFile) {
  if (
    !['application/pdf', 'image/png', 'image/jpeg', wordMime].includes(expected.media_type) ||
    !/^[a-f0-9]{64}$/.test(expected.sha256) ||
    original.file.sha256 !== expected.sha256 ||
    original.file.media_type !== expected.media_type ||
    original.file.byte_length !== expected.byte_length ||
    expected.byte_length < 1 ||
    expected.byte_length > inlineLimit ||
    original.data_base64.length !== Math.ceil(expected.byte_length / 3) * 4
  )
    throw new ControlledProblem(invalid);
  const binary = atob(original.data_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length !== expected.byte_length || (await digest(bytes)) !== expected.sha256)
    throw new ControlledProblem('The original failed verification. No copy was opened.');
  return bytes;
}

export function controlledClient(
  system: ControlledSystem,
  context: ServiceContext,
  deny: () => void,
  counts?: ReceiptCounts,
) {
  const forms = system === 'forms';
  const request = { expected_context: context };

  async function checked<T extends Envelope>(
    operation: Reply<T>,
    signal: AbortSignal,
    commandId?: string,
  ): Promise<T> {
    const { data, error, response } = await operation;
    if (commandId) counts?.responded(commandId, response?.status);
    signal.throwIfAborted();
    const code = record(error) && typeof error.error === 'string' ? error.error : '';
    if (
      response?.status === 401 ||
      response?.status === 403 ||
      code === 'context_changed' ||
      (data && (!isContext(data.context) || !sameContext(data.context, context)))
    ) {
      deny();
      throw new ControlledProblem(accessLost);
    }
    if (!data || response?.status !== 200 || data.contract !== headers['X-PCMRP-Contract'])
      throw new ControlledProblem(Object.hasOwn(problems, code) ? problems[code] : uncertain, code);
    return data;
  }

  function write(
    kind: 'approve' | 'respond' | 'link' | 'withdraw',
    body:
      | Input<ControlledDocumentApproval>
      | Input<ControlledFormApproval>
      | Input<ControlledSubmission>
      | Input<ControlledPin>
      | Input<ControlledWithdrawal>,
    signal: AbortSignal,
    send: (id: string) => Reply<ControlledReceipt>,
  ) {
    return retainedWrite(
      'controlled/' + system + '/' + kind,
      context,
      body,
      async (id) => {
        counts?.sent(id);
        const receipt = await checked(send(id), signal, id);
        // A well-formed reply is insufficient on its own. Settle only the
        // publication, issue or response the employee actually submitted.
        if (
          typeof receipt.code !== 'string' ||
          !/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(receipt.code) ||
          !counter(receipt.revision)
        )
          throw new ControlledProblem(invalid);
        if ('expected_version' in body) {
          if (
            !canonicalUuid(receipt.link_id) ||
            receipt.link_id !== body.link_id ||
            !counter(receipt.version) ||
            BigInt(receipt.version) !== BigInt(body.expected_version) + 1n
          )
            throw new ControlledProblem(invalid);
        } else {
          const revision =
            'expected_revision' in body
              ? String(BigInt(body.expected_revision) + 1n)
              : body.revision;
          if (receipt.code !== body.code.trim().toUpperCase() || receipt.revision !== revision)
            throw new ControlledProblem(invalid);
          if (
            kind === 'link'
              ? !canonicalUuid(receipt.link_id) || receipt.version !== '0'
              : receipt.link_id != null || receipt.version != null
          )
            throw new ControlledProblem(invalid);
        }
        counts?.verified(id);
        return receipt;
      },
      signal,
    );
  }

  return {
    system,
    context,
    async list(query: WorkQuery, signal: AbortSignal) {
      const list = forms ? listDynamicForms : listControlledDocuments;
      const page = await checked<LibraryPage>(
        list({ headers, body: { ...request, ...query }, signal }),
        signal,
      );
      if (
        !Array.isArray(page.items) ||
        page.items.length > 30 ||
        page.items.some(
          (item) =>
            (item.publication.kind === 'form') !== forms ||
            Boolean(item.link) !== (query.view === 'links'),
        ) ||
        (page.next_offset !== null &&
          (page.items.length !== 30 || page.next_offset !== (query.offset ?? 0) + 30)) ||
        (page.summary &&
          (!Number.isSafeInteger(page.summary.total) ||
            page.summary.total < page.items.length ||
            !counter(page.summary.snapshot, true) ||
            !Array.isArray(page.summary.folders) ||
            !Array.isArray(page.summary.tags) ||
            !record(page.summary.counts) ||
            page.summary.total !== page.summary.counts[query.state ?? query.status ?? 'all']))
      )
        throw new ControlledProblem(invalid);
      return page;
    },
    async read(selection: WorkSelection, signal: AbortSignal) {
      const read = forms ? readDynamicForm : readControlledDocument;
      const detail = await checked<LibraryDetail>(
        read({ headers, body: { ...request, ...selection }, signal }),
        signal,
      );
      if (
        (detail.publication.kind === 'form') !== forms ||
        !/^[A-Z0-9][A-Z0-9_.-]{0,39}$/.test(detail.publication.code) ||
        !/^[A-Z0-9][A-Z0-9_.-]{0,19}$/.test(detail.publication.label) ||
        (selection.code && detail.publication.code !== selection.code.toUpperCase()) ||
        (selection.revision && detail.publication.revision !== selection.revision) ||
        (selection.link_id ?? null) !== (detail.link?.link_id ?? null) ||
        (selection.version && detail.entry?.version !== selection.version) ||
        !validStatus(detail, selection) ||
        (forms && !detail.definition.fields?.length) ||
        (!forms &&
          (!detail.definition.file ||
            (detail.definition.file.media_type === wordMime &&
              (detail.publication.kind !== 'sop' || detail.definition.pages !== 1)) ||
            !detail.definition.pages ||
            detail.definition.pages < 1 ||
            detail.definition.pages > 64))
      )
        throw new ControlledProblem(invalid);
      return detail;
    },
    async original(
      detail: Pick<ControlledDetail, 'publication'> & {
        definition: Pick<ControlledDetail['definition'], 'file'>;
      },
      signal: AbortSignal,
      progress?: (percent: number) => void,
    ): Promise<Intake & { encoded: string }> {
      const { code, revision } = detail.publication;
      const file = detail.definition.file;
      if (!file || forms || !validFile(file)) throw new ControlledProblem(invalid);
      async function part(offset?: number) {
        const original = await checked<ControlledContent>(
          readControlledContent({
            headers,
            body: {
              ...request,
              code,
              revision,
              sha256: file!.sha256,
              ...(offset != null && { offset }),
            },
            signal,
          }),
          signal,
        );
        if (original.code !== code || original.revision !== revision)
          throw new ControlledProblem(invalid);
        return original;
      }
      if (streamed(file)) {
        const blob = await readStream(file, signal, part, progress);
        if (isVideo(file.media_type)) return { file, blob, bytes: new Uint8Array(), encoded: '' };
        const bytes = new Uint8Array(await blob.arrayBuffer());
        signal.throwIfAborted();
        return { file, bytes, encoded: encodeChunk(bytes) };
      }
      const original = await part();
      const bytes = await verifiedBytes(original, file);
      signal.throwIfAborted();
      return { encoded: original.data_base64, bytes, file };
    },
    stageFile(intake: Intake, signal: AbortSignal, progress: (percent: number) => void) {
      return retainedWrite(
        'controlled/stage',
        context,
        intake.file,
        async (id) => {
          const length = intake.file.byte_length;
          for (let offset = 0; offset < length; ) {
            signal.throwIfAborted();
            const chunk = intake.blob
              ? new Uint8Array(await intake.blob.slice(offset, offset + chunkBytes).arrayBuffer())
              : intake.bytes.subarray(offset, offset + chunkBytes);
            signal.throwIfAborted();
            if (chunk.length !== Math.min(chunkBytes, length - offset))
              throw new ControlledProblem(invalid);
            const body = {
              ...request,
              upload_id: id,
              file: intake.file,
              offset,
              data_base64: encodeChunk(chunk),
            };
            const stored = await checked(
              uploadControlledChunk({ headers: writeHeaders(crypto.randomUUID()), body, signal }),
              signal,
            );
            const next = stored.resume_at ?? stored.received;
            if (
              stored.upload_id !== id ||
              stored.received !== offset + chunk.length ||
              !Number.isSafeInteger(next) ||
              next < stored.received ||
              next > length ||
              (next !== length && next % chunkBytes !== 0) ||
              (next !== stored.received && !streamed(intake.file))
            )
              throw new ControlledProblem(invalid);
            offset = next;
            progress(Math.floor((100 * offset) / length));
          }
          return id;
        },
        signal,
      );
    },
    async approveFile(value: Approval<ControlledDocumentApproval>, signal: AbortSignal) {
      const issue = sourceProblem(value) || categoryProblem(value.organization);
      if (issue) throw new ControlledProblem(issue);
      return write('approve', value, signal, (id) => {
        return approveControlledDocument({
          headers: writeHeaders(id),
          body: { ...request, ...value },
          signal,
        });
      });
    },
    async approveForm(value: Approval<ControlledFormApproval>, signal: AbortSignal) {
      const issue = categoryProblem(value.organization);
      if (issue) throw new ControlledProblem(issue);
      return write('approve', value, signal, (id) =>
        approveDynamicForm({ headers: writeHeaders(id), body: { ...request, ...value }, signal }),
      );
    },
    withdraw(value: Input<ControlledWithdrawal>, signal: AbortSignal) {
      const withdraw = forms ? withdrawDynamicForm : withdrawControlledDocument;
      return write('withdraw', value, signal, (id) =>
        withdraw({ headers: writeHeaders(id), body: { ...request, ...value }, signal }),
      );
    },
    pin(value: Input<ControlledPin>, signal: AbortSignal) {
      const pin = forms ? issueDynamicForm : pinControlledDocument;
      return write('link', value, signal, (id) =>
        pin({ headers: writeHeaders(id), body: { ...request, ...value }, signal }),
      );
    },
    respond(value: Input<ControlledSubmission>, signal: AbortSignal) {
      return write('respond', value, signal, (id) =>
        recordDynamicForm({ headers: writeHeaders(id), body: { ...request, ...value }, signal }),
      );
    },
  };
}
export type ControlledClient = ReturnType<typeof controlledClient>;
export type Original = Awaited<ReturnType<ControlledClient['original']>>;

function exactRecord(detail: ControlledDetail): WorkSelection {
  if (detail.link) return { link_id: detail.link.link_id, version: detail.entry?.version };
  return { code: detail.publication.code, revision: detail.publication.revision };
}

// Resolve "latest" only once per selection. Reading that exact revision or
// response again also returns the publication and response heads as of now.
export function selectedRecord(client: Pick<ControlledClient, 'read'>, selection: WorkSelection) {
  let exact = selection;
  let publication: string | undefined;
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const detail = await client.read(exact, signal);
    signal.throwIfAborted();
    const identity = JSON.stringify([
      detail.publication.code,
      detail.publication.revision,
      detail.definition.file?.sha256,
    ]);
    if (publication && publication !== identity) throw new ControlledProblem(invalid);
    exact = exactRecord(detail);
    publication = identity;
    return detail;
  };
}

// The server can send the same JSON fields in a different order. Array order,
// including the order of form checks, is part of the approval.
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left))
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameValue(value, right[index]))
    );
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
  );
}

// A new pin elsewhere or a new calendar day can change the catalog card.
// Neither changes the exact original, its approval, or this work assignment.
export function sameControlledRecord(left: ControlledDetail, right: ControlledDetail) {
  return (
    left.contract === right.contract &&
    sameValue(left.context, right.context) &&
    sameValue(left.publication, right.publication) &&
    sameValue(left.definition, right.definition) &&
    sameValue(left.link, right.link)
  );
}

export async function verifyOutput(
  client: Pick<ControlledClient, 'read'>,
  detail: ControlledDetail,
  signal: AbortSignal,
  changed: () => void,
) {
  signal.throwIfAborted();
  const fresh = await client.read(exactRecord(detail), signal);
  signal.throwIfAborted();
  if (!sameControlledRecord(fresh, detail) || !sameValue(fresh.entry, detail.entry)) {
    changed();
    throw new ControlledProblem('The record changed. Check the revision before continuing.');
  }
  return fresh;
}
