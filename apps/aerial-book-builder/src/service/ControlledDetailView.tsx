import { RecoveryHelp } from './guides/PageHelp';
import { useRef, useState, type FormEvent } from 'react';
import {
  Columns2,
  FilePlus2,
  Folder,
  History,
  Link2,
  RotateCcw,
  ShieldOff,
  Tag,
} from 'lucide-react';
import { cleanScope, documentKinds, reference, scopeProblem } from './controlledModel';
import {
  Attribution,
  PublicationStatus,
  ReadInstructions,
  RevisionNotice,
  ScopeInputs,
} from './ControlledFacts';
import { wordMime } from './procedureManuals/manual';
import { ControlledOutput } from './ControlledOutput';
import { ControlledCompare, VerifiedPreview } from './ControlledCompare';
import { FormLayout } from './ControlledAnswers';
import { ControlledDialog } from './ControlledDialog';
import type { LibraryDetail, LibraryQuery } from './controlledLibrary';
import { ControlledResponses, type ResponseEdits } from './ControlledResponses';
import { useControlledLoad, useControlledTask } from './useControlledTask';
import type { ControlledRights } from './ControlledAccess';
import { selectedRecord, verifyOutput, type WorkSelection } from './controlledClient';
import type { ControlledReceipt, ControlledScope } from './generated/types.gen';

type DetailProps = ControlledRights & {
  target?: ControlledScope;
  selection: WorkSelection;
  history: (code: string) => void;
  follow: (selection: WorkSelection) => void;
  revise: (detail: LibraryDetail, restore?: boolean, startWordEdit?: boolean) => void;
  usage?: (code: string, revision: string) => void;
  organize?: (filter: Pick<LibraryQuery, 'folder' | 'tag'>) => void;
  dirty?: boolean;
  saved: (receipt: ControlledReceipt, notice: string, scope?: ControlledScope) => void;
  setDirty?: (dirty: boolean) => void;
};
type Action = { kind: 'link' | 'withdraw'; scope?: ControlledScope; text: string };
type ActionProps = DetailProps & {
  detail: LibraryDetail;
  action: Action;
  update: (action: Action) => void;
  close: () => void;
};

function LinkEditor({
  client,
  editBom,
  detail,
  target,
  close,
  saved,
  action,
  update,
  usage,
}: ActionProps) {
  const { busy, error, run, setError } = useControlledTask();
  const { code, revision, scope: limits } = detail.publication;
  const forms = client.system === 'forms';
  const locked = { ...cleanScope(target ?? {}), ...cleanScope(limits) };
  const { scope = locked, text: note } = action;
  const different = Object.entries(cleanScope(target ?? {})).some(
    ([key, value]) => locked[key as keyof ControlledScope] !== value,
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    const work = cleanScope(scope);
    if (different) return;
    const issue =
      scopeProblem(work, true, forms) ||
      (work.occurrence && !editBom
        ? 'BOM editing permission is required for a specific occurrence.'
        : '');
    if (issue) return setError(issue);
    void run(async (signal) => {
      const receipt = await client.pin({ code, revision, scope: work, note }, signal);
      saved(
        receipt,
        forms ? 'Form issued to this operation.' : 'Revision pinned to this work.',
        work,
      );
    });
  }
  return (
    <form
      aria-label={forms ? 'Issue to work' : 'Pin to work'}
      className="cd-surface"
      onSubmit={submit}
    >
      <fieldset className="cd-stack" disabled={busy}>
        <h3>
          {forms ? 'Issue' : 'Pin'} {reference(detail.publication)}
        </h3>
        <p className="cd-muted">
          {forms
            ? 'Each issue keeps its own responses. Enter the job, serial and operation.'
            : 'Enter at least a part, job or serial.'}{' '}
          Copy the operation number and name exactly, for example 1 · Finish. Later approvals keep
          this reference intact.
        </p>
        {different && (
          <div role="alert">
            This revision does not apply to the selected work.{' '}
            <RecoveryHelp topic={forms ? 'trouble-forms' : 'trouble-documents'} />
          </div>
        )}
        <ScopeInputs
          scope={scope}
          locked={locked}
          change={(scope) => update({ ...action, scope })}
          issue
          forms={forms}
        />
        <label>
          Work instructions for this issue
          <textarea
            value={note}
            rows={2}
            maxLength={1000}
            onChange={(event) => update({ ...action, text: event.target.value })}
          />
        </label>
        <p className="cd-muted">
          Check the exact references before saving. This leaves the job and BOM unchanged.
        </p>
        {error && (
          <div role="alert">
            {error}
            {usage && (
              <button
                className="workspace-button"
                type="button"
                onClick={() => usage(code, revision)}
              >
                See existing work
              </button>
            )}
          </div>
        )}
        <div className="cd-actions">
          <button type="submit" className="workspace-primary" disabled={different}>
            {forms ? 'Confirm issue' : 'Confirm pin'}
          </button>
          <button type="button" className="workspace-button" onClick={close}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function WithdrawEditor({ client, close, detail, saved, action, update }: ActionProps) {
  const { busy, error, run } = useControlledTask();
  const { code, revision } = detail.publication;
  const reason = action.text;
  return (
    <form
      aria-label="Withdraw revision"
      className="cd-surface"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async (signal) => {
          saved(
            await client.withdraw({ code, revision, reason }, signal),
            'Revision withdrawn. The original and its history are retained.',
          );
        });
      }}
    >
      <fieldset disabled={busy} className="cd-stack">
        <h3>Withdraw {reference(detail.publication)}</h3>
        <p>
          {detail.publication.revision === detail.publication.latest_revision
            ? 'No earlier revision becomes current.'
            : 'Revision ' + detail.publication.latest_label + ' stays unchanged.'}{' '}
          All work using revision {detail.publication.label} will be flagged for review.
          {client.system === 'forms' && ' Open forms cannot be completed on this revision.'}
        </p>
        {detail.card && (
          <p>
            <strong>
              {detail.card.work_count}{' '}
              {detail.card.work_count === 1 ? 'work record' : 'work records'}
            </strong>{' '}
            linked to this revision at the last check.
          </p>
        )}
        <label>
          Withdrawal reason *
          <textarea
            required
            maxLength={1000}
            value={reason}
            onChange={(event) => update({ ...action, text: event.target.value })}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="cd-actions">
          <button type="submit" className="workspace-primary" disabled={!reason.trim()}>
            Confirm withdrawal
          </button>
          <button type="button" className="workspace-button" onClick={close}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function Replacement(props: DetailProps & { detail: LibraryDetail; close: () => void }) {
  const { client, detail, close } = props;
  const { publication: p, link } = detail;
  const [action, update] = useState<Action>({ kind: 'link', text: '' });
  const {
    data: latest,
    error,
    retry,
  } = useControlledLoad(async (signal) => {
    const fresh = await verifyOutput(client, detail, signal, () => {});
    return client.read(
      { code: fresh.publication.code, revision: fresh.publication.latest_revision },
      signal,
    );
  });
  function cancel() {
    if (action.text.trim() && !window.confirm('Discard these new instructions?')) return;
    close();
  }
  const forms = client.system === 'forms';
  return (
    <ControlledDialog title={'Review replacement · ' + p.code} close={cancel} wide>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" className="workspace-button" onClick={retry}>
            Check again
          </button>
        </p>
      ) : !latest ? (
        <p role="status">Checking latest revision…</p>
      ) : latest.publication.status !== 'current' ? (
        <p className="cd-warning">
          Revision {latest.publication.label} is unavailable for new work. Check revision history
          before continuing.
        </p>
      ) : (
        <>
          <h3>
            {reference(latest.publication)} · {latest.publication.title}
          </h3>
          <p>
            Review the new revision. This creates a separate {forms ? 'blank form' : 'pin'} for the
            same work. Revision {p.label} and its history will stay in place.
          </p>
          <p className="cd-preserve">
            <strong>Reason for approval</strong> · {latest.publication.reason || 'None provided'}
          </p>
          <p className="cd-preserve">{latest.definition.instructions}</p>
          {forms ? (
            <FormLayout fields={latest.definition.fields} />
          ) : (
            <VerifiedPreview client={client} detail={latest} onChanged={retry} />
          )}
          <LinkEditor
            {...props}
            detail={latest}
            target={{ ...cleanScope(props.target ?? {}), ...cleanScope(link!.scope) }}
            action={action}
            update={(next) => {
              update(next);
              props.setDirty?.(true);
            }}
            close={cancel}
          />
        </>
      )}
    </ControlledDialog>
  );
}

export function ControlledDetailView(props: DetailProps) {
  const { client, selection, history, follow, supervisor, revise, saved, usage, organize } = props;
  const { data: detail, error, retry } = useControlledLoad(selectedRecord(client, selection));
  const [action, setAction] = useState<Action>();
  const [edits, setEdits] = useState<ResponseEdits>();
  const [compare, setCompare] = useState(false);
  const [replacement, setReplacement] = useState(false);
  const answers = useRef<HTMLDivElement>(null);
  if (error)
    return (
      <div role="alert">
        {error}
        <button type="button" className="workspace-button" onClick={retry}>
          Recheck record
        </button>
      </div>
    );
  if (!detail) return <p role="status">Checking access and revision…</p>;
  const { publication: p, link, card } = detail;
  const organization = detail.definition.organization;
  const forms = client.system === 'forms';
  const current = p.status === 'current';
  const close = () => {
    setAction(undefined);
    props.setDirty?.(false);
  };
  const controls = { ...props, detail, close, update: setAction };
  return (
    <article className="cd-stack" aria-label={reference(p)}>
      <div className="cd-heading">
        <div>
          <p className="cd-kicker">
            {p.document_type?.name ?? documentKinds[p.kind]} · {reference(p)}
          </p>
          <h2>{p.title}</h2>
        </div>
        <PublicationStatus publication={p} />
      </div>
      <RevisionNotice detail={detail} />
      {card?.review_due && (
        <p className="cd-warning">
          Review due since {organization?.review_on}. Ask a supervisor to check the instructions.
          The approval stays in effect until replaced or withdrawn.
        </p>
      )}
      {(organization?.folder || organization?.tags?.length || organization?.review_on) && (
        <div className="cd-actions cd-organization">
          {organization.folder && (
            <button
              type="button"
              className="workspace-button"
              onClick={() => organize?.({ folder: organization.folder })}
            >
              <Folder size={15} />
              {organization.folder}
            </button>
          )}
          {organization.tags?.map((tag) => (
            <button
              key={tag}
              type="button"
              className="workspace-button"
              onClick={() => organize?.({ tag })}
            >
              <Tag size={14} />
              {tag}
            </button>
          ))}
          {organization.review_on && (
            <span className="cd-muted">Review date · {organization.review_on}</span>
          )}
        </div>
      )}
      <div className="cd-actions">
        {forms && link && (!p.withdrawn || detail.entry) && (
          <button
            type="button"
            className="workspace-primary"
            onClick={() => {
              answers.current?.focus({ preventScroll: true });
              answers.current?.scrollIntoView({ block: 'start' });
            }}
          >
            {edits
              ? 'Return to answers'
              : !detail.entry
                ? 'Start checks'
                : !p.withdrawn &&
                    detail.entry.stage === 'draft' &&
                    detail.entry.version === link.version
                  ? 'Continue draft'
                  : 'View saved answers'}
          </button>
        )}
        {supervisor && current && !link && !action && (
          <button
            type="button"
            className="workspace-primary"
            onClick={() => setAction({ kind: 'link', text: '' })}
          >
            <Link2 size={15} />
            {forms ? 'Issue form' : 'Pin revision'}
          </button>
        )}
        <button type="button" className="workspace-button" onClick={() => history(p.code)}>
          <History size={15} />
          Revision history
        </button>
        {p.latest_revision !== '1' && (
          <button type="button" className="workspace-button" onClick={() => setCompare(true)}>
            <Columns2 size={15} />
            Compare revisions
          </button>
        )}
        {!link && usage && card && (
          <button
            type="button"
            className="workspace-button"
            onClick={() => usage(p.code, p.revision)}
          >
            {props.target && Object.keys(cleanScope(props.target)).length
              ? 'Check this revision on the selected work'
              : 'Work using this revision · ' + card.work_count}
          </button>
        )}
        {(link || p.latest_revision !== p.revision) && (
          <button
            type="button"
            className="workspace-button"
            onClick={() => follow({ code: p.code })}
          >
            Latest revision
          </button>
        )}
        {supervisor && link && p.revision !== p.latest_revision && !edits && !props.dirty && (
          <button type="button" className="workspace-button" onClick={() => setReplacement(true)}>
            Review rev {p.latest_label} for this work
          </button>
        )}
        {supervisor && !link && !action && (
          <>
            {current && detail.definition.file?.media_type === wordMime && (
              <button
                type="button"
                className="workspace-primary"
                onClick={() => revise(detail, false, true)}
              >
                <FilePlus2 size={15} />
                Edit Word manual
              </button>
            )}
            {(current || !forms) && (
              <button type="button" className="workspace-button" onClick={() => revise(detail)}>
                <FilePlus2 size={15} />
                {current ? 'New revision' : 'Revise with another file'}
              </button>
            )}
            {!current && (
              <button
                type="button"
                className="workspace-button"
                onClick={() => revise(detail, true)}
              >
                <RotateCcw size={15} />
                Restore as new revision
              </button>
            )}
            {!p.withdrawn && (
              <button
                type="button"
                className="workspace-button"
                onClick={() => setAction({ kind: 'withdraw', text: '' })}
              >
                <ShieldOff size={15} />
                Withdraw
              </button>
            )}
          </>
        )}
      </div>
      {compare && (
        <ControlledCompare
          client={client}
          detail={detail}
          onChanged={retry}
          close={() => setCompare(false)}
        />
      )}
      {replacement && supervisor && link && p.revision !== p.latest_revision && (
        <Replacement
          {...props}
          detail={detail}
          close={() => {
            setReplacement(false);
            props.setDirty?.(false);
          }}
        />
      )}
      {action &&
        supervisor &&
        !link &&
        ((action.kind === 'link' ? !current : !!p.withdrawn) ? (
          <div role="alert">
            This action is no longer available for the selected revision.
            <button type="button" className="workspace-button" onClick={close}>
              Dismiss
            </button>
          </div>
        ) : action.kind === 'link' ? (
          <LinkEditor {...controls} action={action} />
        ) : (
          <WithdrawEditor {...controls} action={action} />
        ))}
      <ReadInstructions detail={detail} />
      <div className="cd-subtle">
        <p>
          Approved by <Attribution actor={p.approved} />
        </p>
        {p.reason && <p className="cd-preserve">{p.reason}</p>}
      </div>
      <ControlledOutput detail={detail} client={client} onChanged={retry} />
      {forms && (
        <div ref={answers} tabIndex={-1} className="cd-evidence">
          <ControlledResponses
            {...props}
            detail={detail}
            edits={edits}
            onChanged={retry}
            onEdit={(next) => {
              setEdits(next);
              props.setDirty?.(Boolean(next));
            }}
            onDone={(receipt) =>
              saved(receipt, 'Response saved. Version ' + receipt.version + ' is retained.')
            }
            onVersion={(version) => follow({ link_id: link!.link_id, version })}
          />
        </div>
      )}
    </article>
  );
}
