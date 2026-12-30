import { DocumentInput } from '../controlledMedia/DocumentInput';
import { acceptDocuments, streamed } from '../controlledMedia/formats';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { FilePlus2, X } from 'lucide-react';
import {
  messageFor,
  prepareIntake,
  type ControlledClient,
  type WorkSelection,
} from '../controlledClient';
import { useDocumentTypes } from '../documentFiling/useDocumentTypes';
import { nextDocumentNumber, typeForApproval } from '../documentFiling/filing';
import { useControlledLoad, useControlledTask } from '../useControlledTask';
import { approveFiles, checkFiles, recover, prepareRevision } from './approval';
import { RevisionFields, SharedFields } from './BatchFields';
import {
  Preview,
  PriorRevision,
  Receipts,
  ReviewList,
  type OpenRecord,
  type Rendered,
} from './BatchReview';
import { applyShared, draftFor, publication } from './draft';
import {
  confirmRow,
  editRow,
  fileConflict,
  historyProblem,
  reviewProblem,
  seenPage,
  selected,
  unresolved,
  type Row,
} from './queue';
import './batch.css';

type Props = {
  manuals?: { files: Row[]; continueWith: (rows: Row[]) => void };
  client: ControlledClient;
  editBom: boolean;
  setDirty: (value: boolean) => void;
  setLocked: (value: boolean) => void;
  close: (selection?: WorkSelection) => void;
};

function status(row: Row, rows: Row[]) {
  if (row.invalid || row.error) return 'Needs attention';
  if (row.history?.matching) return 'Already filed';
  if (!row.selected) return 'Excluded';
  if (fileConflict(row, rows)) return 'Check file or number';
  if (historyProblem(row)) return 'Check revision';
  if (row.approval) return 'Confirmed';
  if (row.upload) return 'Ready to review';
  return 'To check';
}

export function ControlledBatch({ client, editBom, setDirty, setLocked, close, manuals }: Props) {
  const types = useDocumentTypes();
  const { data: library } = useControlledLoad((signal) =>
    client.list({ view: 'catalog', include_summary: true }, signal),
  );
  const filing = { client, library: library?.summary };
  const [rows, setRows] = useState<Row[]>(manuals?.files ?? []);
  const [active, setActive] = useState('');
  const [review, setReview] = useState(false);
  const [progress, setProgress] = useState('');
  const { busy, run, setError, error, cancel } = useControlledTask();
  const [transferring, setTransferring] = useState(false);
  const media = library?.summary?.media_uploads;
  const header = useRef<HTMLHeadingElement>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const currentFiles = rows.filter((row) => !row.receipt && !row.pending);
  const row = currentFiles.find((r) => r.id === active) ?? currentFiles[0];
  const waiting = rows.find(unresolved);
  const locked = busy || !!waiting;
  const chosen = rows.filter(selected);
  const confirmed = chosen.filter((item) => item.approval).length;
  const conflict = chosen.find((item) => fileConflict(item, rows));
  const ready = chosen.length > 0 && !conflict && confirmed === chosen.length;
  const hasChanges =
    !!waiting || currentFiles.some((item) => item.intake && !item.history?.matching);
  const open: OpenRecord = ({ code, revision }) => close({ code, revision });

  useLayoutEffect(() => {
    setDirty(hasChanges || busy);
    setLocked(locked);
  }, [setDirty, hasChanges, busy, setLocked, locked]);
  useLayoutEffect(() => {
    header.current?.focus();
  }, [review]);

  function update(item: Row) {
    setRows((old) =>
      old.map((value) => {
        if (value.id !== item.id) return value;
        // A page can finish drawing while the history check is in flight.
        return value.upload && value.upload === item.upload && value.seen
          ? { ...item, seen: value.seen }
          : item;
      }),
    );
  }
  const rendered = useCallback<Rendered>((id, upload, page, total) => {
    setRows((old) =>
      old.map((value) => (value.id === id ? seenPage(value, upload, page, total) : value)),
    );
  }, []);

  function choose(id: string) {
    setActive(id);
    setReview(false);
    requestAnimationFrame(() => focus.current?.focus());
  }

  function add(files: File[]) {
    if (!files.length || locked) return;
    if (files.length + rows.length > 8) {
      setError('Choose up to eight files in total. Remove a file or start a new group.');
      return;
    }
    setTransferring(true);
    setProgress('Reading selected files…');
    void run(async (signal) => {
      const drafts = files.map((file) => draftFor(file.name));
      const used = [...rows.map((row) => row.draft.code), ...drafts.map((draft) => draft.code)];
      let start = library?.summary?.next_code;
      if (!library && drafts.some((draft) => !draft.code)) {
        const current = await client.list({ view: 'catalog', include_summary: true }, signal);
        start = current.summary?.next_code;
      }
      for (const [i, file] of files.entries()) {
        signal.throwIfAborted();
        const draft = drafts[i];
        if (!draft.code) {
          draft.code = nextDocumentNumber(start, used) ?? '';
          used.push(draft.code);
        }
        const choice = types.find((item) => item.id === draft.kind);
        if (choice) draft.documentType = typeForApproval(choice);
        const item: Row = {
          id: crypto.randomUUID(),
          name: file.name,
          selected: true,
          draft,
        };
        try {
          item.intake = await prepareIntake(file, signal, (percent) =>
            setProgress('Checking ' + file.name + ' · ' + percent + '%'),
          );
          if (streamed(item.intake.file) && !media) {
            item.intake = undefined;
            item.selected = false;
            item.invalid = 'Update the Documents service and storage to use this file.';
          }
        } catch (problem) {
          item.selected = false;
          item.invalid = messageFor(problem);
        }
        signal.throwIfAborted();
        setRows((previous) => [...previous, item]);
      }
    });
  }

  function check() {
    setTransferring(true);
    setProgress('Checking revision history…');
    void run((signal) =>
      checkFiles(client, rows, signal, update, (item, percent) =>
        setProgress('Checking ' + item.name + ' · ' + percent + '%'),
      ),
    );
  }

  function submit() {
    if (locked || !ready || !review) return;
    setReview(false);
    setTransferring(false);
    setProgress('Rechecking the selection…');
    void run((signal) =>
      approveFiles(client, rows, editBom, signal, (item) => {
        if (item.pending) setProgress('Approving ' + item.name + '…');
        if (item.receipt) setProgress('Verifying ' + item.name + '…');
        update(item);
      }),
    );
  }

  function retry(item: Row) {
    setTransferring(false);
    setProgress('Checking ' + item.name + '…');
    void run((signal) => recover(client, item, signal, update));
  }

  const next = chosen.find((item) => item.id !== row?.id && !item.approval);
  const issue =
    row &&
    (row.error ||
      (row.selected && fileConflict(row, rows)) ||
      reviewProblem(row, editBom) ||
      (!library?.summary?.allow_blank_reason &&
        !row.draft.reason.trim() &&
        'This service requires a reason for approval.'));
  const controls = (
    <div className="cd-actions">
      <button
        type="button"
        className="workspace-button"
        disabled={locked || !chosen.length || !!conflict}
        onClick={check}
      >
        Check files
      </button>
      <button
        type="button"
        className="workspace-primary"
        disabled={locked || !ready}
        onClick={() => setReview(true)}
      >
        Review selected
      </button>
    </div>
  );

  return (
    <section className="cd-stack cd-batch" aria-label="Add several documents">
      <div className="cd-heading">
        <h2 tabIndex={-1} ref={header}>
          {review
            ? 'Review selected revisions'
            : manuals
              ? 'Check manual originals'
              : 'Add several documents'}
        </h2>
        <button type="button" disabled={busy} className="workspace-button" onClick={() => close()}>
          {waiting ? 'Leave and check history later' : manuals ? 'Leave import' : 'Back to library'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && (
        <p role="status">
          {progress}{' '}
          {transferring && (
            <button type="button" className="workspace-button" onClick={cancel}>
              Cancel transfer
            </button>
          )}
        </p>
      )}
      {waiting && !busy && (
        <section className="cd-warning cd-stack" aria-label="Approval interrupted">
          <h3>
            {waiting.name} · {waiting.approval?.code} · Rev {waiting.approval?.label}
          </h3>
          <p>
            {waiting.receipt
              ? 'A receipt arrived for revision ' +
                waiting.receipt.revision +
                '. Verify the saved file before continuing. This only reads the saved revision.'
              : 'The approval may already be saved. Retry this exact request before continuing. Other files will wait.'}
          </p>
          <p>
            Leaving clears local files. Check the document number in the library or select the same
            originals again to find earlier approvals.
          </p>
          <div>
            <button type="button" className="workspace-button" onClick={() => retry(waiting)}>
              {waiting.receipt ? 'Verify saved revision' : 'Retry this approval'}
            </button>
          </div>
        </section>
      )}
      {review ? (
        <>
          <ReviewList files={chosen} back={choose} busy={locked} />
          <div className="cd-heading">
            <button
              type="button"
              className="workspace-button"
              disabled={locked}
              onClick={() => setReview(false)}
            >
              Back to files
            </button>
            <button
              type="button"
              className="workspace-primary"
              disabled={locked || !ready}
              onClick={submit}
            >
              Approve {chosen.length} {chosen.length === 1 ? 'revision' : 'revisions'}
            </button>
          </div>
        </>
      ) : (
        <>
          {!manuals && !waiting && rows.length < 8 && (
            <div className="cd-heading">
              <DocumentInput
                label={
                  <span className="cd-actions">
                    <FilePlus2 size={17} />
                    Choose files
                  </span>
                }
                multiple
                accept={media ? acceptDocuments : 'application/pdf,image/jpeg,image/png,.docx'}
                disabled={locked}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = '';
                  add(files);
                }}
              />
              <p className="cd-muted">
                {media
                  ? 'Up to eight videos, Excel files (.xlsx), text files, PDFs, images or DOCX manuals. Videos transfer in parts. DOCX manuals can be up to 8 MiB. Other files can be up to 32 MiB each. '
                  : 'Up to eight PDFs, PNGs, JPEGs or DOCX manuals for SOPs · 8 MiB each. '}
                Word text previews allow up to 300 paragraphs of 4,096 characters each without
                fields, macros or external links. Choose PDF for pictures or page layout.
              </p>
            </div>
          )}
          {!manuals && !rows.length && (
            <p className="cd-subtle">
              Select originals you have permission to keep. A filename like DW-26-B.pdf suggests
              document DW-26 and revision B. You can change every suggestion before approval.
            </p>
          )}
          {row && !waiting && (
            <>
              {!manuals && (
                <SharedFields
                  filing={filing}
                  count={chosen.length}
                  disabled={locked}
                  apply={(fields) => {
                    setError('');
                    setRows(
                      rows.map((r) =>
                        selected(r)
                          ? editRow(
                              r,
                              applyShared(
                                r.draft,
                                r.replacing ? { ...fields, kind: undefined } : fields,
                              ),
                            )
                          : r,
                      ),
                    );
                  }}
                />
              )}
              <div className="cd-heading">
                <p role="status">
                  {chosen.length} selected · {confirmed} confirmed
                </p>
                {controls}
              </div>
              <p className="cd-muted">
                Choose Check files to upload private copies for validation and preview. Unused
                uploads expire after 24 hours. Approval is a separate step.
              </p>
              {conflict && (
                <p role="alert">
                  {conflict.name} · {fileConflict(conflict, rows)}
                </p>
              )}
              <div className="cd-batch-grid">
                <ul className="cd-batch-list" aria-label="Files to review">
                  {currentFiles.map((file) => (
                    <li key={file.id}>
                      <input
                        type="checkbox"
                        aria-label={'Include ' + file.name}
                        checked={file.selected}
                        disabled={locked || !!file.invalid || !!file.history?.matching}
                        onChange={(event) => {
                          setError('');
                          update({ ...file, selected: event.target.checked, approval: undefined });
                        }}
                      />
                      <button
                        type="button"
                        className="cd-item"
                        aria-pressed={file.id === row.id}
                        onClick={() => choose(file.id)}
                      >
                        <strong>{file.name}</strong>
                        <span className="cd-item-meta">
                          {publication(file.draft).code || 'No number'} · Rev{' '}
                          {publication(file.draft).label}
                        </span>
                        <span className={file.approval ? 'cd-good' : 'cd-item-meta'}>
                          {status(file, rows)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="cd-batch-remove"
                        aria-label={'Remove ' + file.name}
                        disabled={locked}
                        onClick={() => {
                          setError('');
                          setRows(rows.filter((item) => item.id !== file.id));
                        }}
                      >
                        <X size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
                <section className="cd-stack" aria-label="File details" key={row.id}>
                  <h3 tabIndex={-1} ref={focus}>
                    {row.name}
                  </h3>
                  {row.invalid ? (
                    <p role="alert">{row.invalid}</p>
                  ) : (
                    <>
                      <PriorRevision
                        row={row}
                        open={manuals ? undefined : open}
                        disabled={locked}
                        replace={() => {
                          setProgress('Reading the current approval…');
                          void run(async (signal) => {
                            const revised = await prepareRevision(client, row, signal, types);
                            if (!signal.aborted) update(revised);
                          });
                        }}
                      />
                      <div className="cd-batch-file">
                        <fieldset disabled={locked || !!manuals}>
                          <RevisionFields
                            filing={filing}
                            draft={row.draft}
                            replacing={!!row.replacing}
                            change={(values) => {
                              setError('');
                              update(editRow(row, values));
                            }}
                          />
                        </fieldset>
                        {row.upload && row.intake && (
                          <div className="cd-stack">
                            <Preview
                              context={client.context}
                              key={row.upload}
                              id={row.id}
                              name={row.name}
                              intake={row.intake}
                              upload={row.upload}
                              rendered={rendered}
                            />
                            {row.seen && (
                              <p role="status">
                                {row.seen.pages.length} of {row.seen.total} pages displayed
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                      {!row.selected ? (
                        <p className="cd-muted">
                          Excluded from approval. Select the file to include it.
                        </p>
                      ) : (
                        <>
                          {issue && (
                            <p className="cd-subtle" role="status">
                              {issue}
                            </p>
                          )}
                          <label className="cd-check">
                            <input
                              type="checkbox"
                              disabled={locked || !!issue}
                              checked={!!row.approval}
                              onChange={(event) =>
                                update(
                                  event.target.checked
                                    ? confirmRow(row, editBom)
                                    : { ...row, approval: undefined },
                                )
                              }
                            />
                            I reviewed {publication(row.draft).code || row.name} revision{' '}
                            {publication(row.draft).label} and am authorized to retain and approve
                            this original for use.
                          </label>
                        </>
                      )}
                    </>
                  )}
                  <div className="cd-actions">
                    {next && (
                      <button
                        type="button"
                        className="workspace-button"
                        disabled={locked}
                        onClick={() => choose(next.id)}
                      >
                        Next file
                      </button>
                    )}
                    {ready && (
                      <button
                        type="button"
                        className="workspace-primary"
                        disabled={locked}
                        onClick={() => setReview(true)}
                      >
                        Review {chosen.length} {chosen.length === 1 ? 'file' : 'files'}
                      </button>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
          <Receipts rows={rows} open={manuals ? undefined : open} disabled={locked} />
          {manuals && !chosen.length && !waiting && (
            <div className="cd-actions">
              <button
                type="button"
                className="workspace-primary"
                disabled={busy}
                onClick={() => manuals.continueWith(rows)}
              >
                Review procedure drafts
              </button>
              <small>
                Only verified originals and exact matches to a current approval continue. Excluded
                rows stay out of this group.
              </small>
            </div>
          )}
        </>
      )}
    </section>
  );
}
