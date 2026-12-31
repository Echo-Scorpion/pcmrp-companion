import { useCallback, useMemo } from 'react';
import { encodeChunk, type Intake } from '../controlledClient';
import { OriginalPreview } from '../ControlledOutput';
import { actorText, documentKinds, reference, scopeText, sourceText } from '../controlledModel';
import type { ControlledPublication, ServiceContext } from '../generated/types.gen';
import { publication } from './draft';
import { type Row } from './queue';

export type OpenRecord = (publication: ControlledPublication) => void;
export type Rendered = (id: string, upload: string, page: number, pageCount: number) => void;

export function Preview({
  context,
  id,
  name,
  intake,
  upload,
  rendered,
}: {
  context: ServiceContext;
  id: string;
  name: string;
  intake: Intake;
  upload: string;
  rendered: Rendered;
}) {
  const encoded = useMemo(() => encodeChunk(intake.bytes), [intake]);
  const onPageRendered = useCallback(
    (page: number, total: number) => {
      rendered(id, upload, page, total);
    },
    [id, upload, rendered],
  );
  return (
    <OriginalPreview
      context={context}
      encoded={encoded}
      blob={intake.blob}
      type={intake.file.media_type}
      title={name}
      onPageRendered={onPageRendered}
    />
  );
}

export function PriorRevision({
  row,
  replace,
  open,
  disabled,
}: {
  row: Row;
  replace: () => void;
  open?: OpenRecord;
  disabled: boolean;
}) {
  const match = row.history?.matching;
  const item = match ?? row.history?.latest;
  if (!item) return null;
  const p = item.publication;
  const count = item.card?.work_count;
  return (
    <section className="cd-warning" aria-label="Existing approval">
      <h3>
        {match ? 'Already filed' : row.replacing ? 'Revising' : 'Number in use'} · {reference(p)}
      </h3>
      <p>
        {p.title} · {p.document_type?.name ?? documentKinds[p.kind]} · {p.status} ·{' '}
        {actorText(p.approved)}
      </p>
      {item.card && <p>{sourceText(item.card)}</p>}
      {scopeText(p.scope) && <p>{scopeText(p.scope)}</p>}
      {match ? (
        <p>
          The same original was filed at revision {p.revision}. It has been excluded from approval.
        </p>
      ) : (
        <p>
          {count ? count + ' work records use this revision. ' : ''}
          {p.status === 'current' &&
            'Approval changes the revision offered for new work. Existing pins stay in place.'}
        </p>
      )}
      {p.withdrawal_reason && <p>Withdrawal reason · {p.withdrawal_reason}</p>}
      {row.replacing && (
        <p>
          Check the inherited type, source, work references and instructions. Changing the number
          restores your entries from before this revision.
        </p>
      )}
      <div className="cd-actions">
        {open && !match && !row.replacing && p.status === 'current' && (
          <button
            type="button"
            className="workspace-button"
            disabled={!row.selected || disabled}
            onClick={replace}
          >
            Use as next revision
          </button>
        )}
        {open && (
          <button type="button" disabled={disabled} className="cd-link" onClick={() => open(p)}>
            Open existing revision
          </button>
        )}
      </div>
    </section>
  );
}

function Fingerprint({ row }: { row: Row }) {
  const file = row.intake!.file;
  return (
    <p className="cd-muted">
      {row.name} · {file.byte_length.toLocaleString()} bytes ·{' '}
      {row.seen?.total === 1 ? '1 page' : row.seen?.total + ' pages'}
      <br />
      SHA-256 <code>{file.sha256}</code>
    </p>
  );
}

export function ReviewList({
  files,
  back,
  busy,
}: {
  files: Row[];
  back: (id: string) => void;
  busy: boolean;
}) {
  return (
    <section className="cd-stack" aria-label="Selected revisions">
      <p>
        Check each version, reason and work reference. Approval files one revision at a time and
        stops at the first problem. Existing pins remain unchanged.
      </p>
      <ol className="cd-batch-results">
        {files.map((row) => {
          const entry = publication(row.draft);
          const org = entry.organization;
          return (
            <li key={row.id}>
              <div className="cd-heading">
                <h3>
                  {entry.code} ·{' '}
                  {row.replacing
                    ? 'Rev ' + row.history?.latest?.publication.label + ' → '
                    : 'New · '}
                  Rev {entry.label} · {entry.title}
                </h3>
                <button
                  type="button"
                  className="cd-link"
                  disabled={busy}
                  onClick={() => back(row.id)}
                >
                  Review file
                </button>
              </div>
              <p>
                {org?.document_type?.name ?? documentKinds[entry.kind]} · {sourceText(entry)}
              </p>
              <p>
                {[
                  org?.folder || 'Unfiled',
                  org?.tags?.join(', '),
                  org?.review_on && 'Review by ' + org.review_on,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p>{scopeText(entry.scope) || 'No work references'}</p>
              {entry.instructions && (
                <p className="cd-preserve">
                  <strong>Instructions</strong> {entry.instructions}
                </p>
              )}
              <p className="cd-preserve">
                <strong>Reason for approval</strong> {entry.reason || 'None provided'}
              </p>
              <Fingerprint row={row} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function Receipts({
  rows,
  open,
  disabled,
}: {
  rows: Row[];
  open?: OpenRecord;
  disabled: boolean;
}) {
  const receipts = rows.filter((row) => row.verified);
  if (!receipts.length) return null;
  return (
    <section className="cd-stack" aria-label="Verified approvals">
      <h3 className="cd-good">{receipts.length} approved and verified</h3>
      <ul className="cd-batch-results">
        {receipts.map((row) => {
          const { publication: p, definition } = row.verified!;
          return (
            <li key={row.id}>
              <div className="cd-heading">
                <strong>
                  {reference(p)} · {p.title}
                </strong>
                {open && (
                  <button
                    type="button"
                    className="cd-link"
                    disabled={disabled}
                    onClick={() => open(p)}
                  >
                    Open {reference(p)}
                  </button>
                )}
              </div>
              <p>
                Saved revision {p.revision} · {actorText(p.approved)}
              </p>
              <p>{sourceText(definition)}</p>
              <p className="cd-preserve">
                <strong>Reason</strong> {p.reason || 'None provided'}
              </p>
              <Fingerprint row={row} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
