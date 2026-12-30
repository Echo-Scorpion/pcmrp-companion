import { RecoveryHelp } from './guides/PageHelp';
import { useId, useRef, useState, type FormEvent } from 'react';
import { CheckCheck, ChevronLeft, ChevronRight, Pencil, Save } from 'lucide-react';
import {
  limits,
  packAnswers,
  responseStatus,
  unsafeDocumentText,
  type Responses,
} from './controlledModel';
import { Attribution } from './ControlledFacts';
import { ControlledAnswers, FormLayout, type AnswerFocus } from './ControlledAnswers';
import { ControlledProblem } from './controlledClient';
import { responseProgress } from './controlledLibrary';
import { evidenceWorkbook } from './controlledExcel';
import ExcelExport from './ExcelExport';
import { ResponseComparison } from './ControlledResponseHistory';
import { useControlledTask } from './useControlledTask';
import type { ControlledRights } from './ControlledAccess';
import type { ControlledDetail, ControlledReceipt } from './generated/types.gen';

type Props = ControlledRights & {
  detail: ControlledDetail;
  edits?: ResponseEdits;
  onEdit: (edits?: ResponseEdits) => void;
  onDone: (receipt: ControlledReceipt) => void;
  onVersion: (version: string) => void;
  onChanged?: () => void;
};

// Retain only the operator's edits, independently of the authorized read.
// Never rebase a pending command onto another employee's response version.
export type ResponseEdits = {
  linkId: string;
  version: string;
  correct: boolean;
  values: Responses;
  note: string;
  reason: string;
  signed: boolean;
};

function initialEdits(detail: ControlledDetail, correct: boolean): ResponseEdits {
  return {
    linkId: detail.link!.link_id,
    version: detail.link!.version,
    correct,
    values: Object.fromEntries(
      (detail.entry?.answers ?? [])
        .filter((answer) => typeof answer.value === 'string')
        .map((answer) => [answer.key, answer.value]),
    ),
    note: detail.entry?.note ?? '',
    reason: '',
    signed: false,
  };
}

function DiscardLocalEntries({ onEdit }: Pick<Props, 'onEdit'>) {
  return (
    <button
      type="button"
      className="workspace-button"
      onClick={() => {
        if (
          window.confirm('Discard only your unsaved entries? Saved evidence will stay in history.')
        )
          onEdit();
      }}
    >
      Discard local entries
    </button>
  );
}

function ResponsesEditor({
  client,
  detail,
  onDone,
  edits = initialEdits(detail, false),
  onEdit,
  onChanged,
  blocked,
}: Props & { blocked: boolean }) {
  const { busy, run, error, setError } = useControlledTask();
  const answersRef = useRef<AnswerFocus>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const helpId = useId();
  const { entry, link, definition } = detail;
  const { correct, values, note, reason, signed } = edits;
  const { exceptions, invalid, missing } = responseProgress(definition.fields, values);
  const badNote = unsafeDocumentText(note.trim(), true);
  const badReason = correct && unsafeDocumentText(reason.trim(), true);
  function edit(patch: Partial<Pick<ResponseEdits, 'note' | 'reason' | 'values' | 'signed'>>) {
    setError('');
    onEdit({ ...edits, signed: false, ...patch });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked || !link || edits.linkId !== link.link_id || edits.version !== link.version)
      return;
    const draft = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'draft';
    const answers = packAnswers(definition.fields, values, draft);
    if (invalid.length) {
      answersRef.current?.focus(invalid[0]);
      return setError('Check the answer for ' + invalid[0].label + '.');
    }
    if (!draft && missing.length) {
      answersRef.current?.focus(missing[0]);
      return setError('Complete ' + missing[0].label + ' before signing.');
    }
    if (!draft && !signed) return setError('Confirm your signoff first.');
    if (badNote || badReason) {
      (badNote ? noteRef : reasonRef).current?.focus();
      return setError('Remove paths, links, credentials and tabs before saving.');
    }
    if (correct && !reason.trim()) {
      reasonRef.current?.focus();
      return setError('Enter the reason for this correction.');
    }
    if (!draft && exceptions.length && !note.trim()) {
      noteRef.current?.focus();
      return setError('Describe the exception before signing.');
    }
    void run(async (signal) => {
      const receipt = await client
        .respond(
          {
            link_id: edits.linkId,
            expected_version: edits.version,
            stage: draft ? 'draft' : correct ? 'correct' : 'complete',
            signed: !draft,
            answers,
            note: note.trim(),
            reason: reason.trim(),
          },
          signal,
        )
        .catch((problem) => {
          if (
            problem instanceof ControlledProblem &&
            (problem.code === 'withdrawn_form' || problem.code === 'stale_response')
          )
            onChanged?.();
          throw problem;
        });
      onDone(receipt);
    });
  }
  return (
    <form
      aria-label={blocked ? 'Unsubmitted entries' : correct ? 'Correct form' : 'Record responses'}
      onSubmit={submit}
    >
      {blocked && (
        <p role="alert">
          {detail.publication.withdrawn
            ? 'This revision was withdrawn.'
            : 'The recorded response changed.'}{' '}
          Your local entries below are read-only. Compare them with the saved evidence before
          discarding them.
        </p>
      )}
      <fieldset className="cd-stack" disabled={busy || blocked}>
        <h3>
          {blocked
            ? 'Unsubmitted entries'
            : correct
              ? 'Record a correction'
              : entry
                ? 'Continue the saved draft'
                : 'Record responses'}
        </h3>
        {!blocked && (
          <p className="cd-muted">
            * Required to sign.{' '}
            {correct
              ? 'Review the answers, repeat any signoffs and explain what changed. The earlier response stays in history.'
              : 'Save a draft to continue later. You must repeat signoffs when you reopen it.'}{' '}
            Printing and export use saved answers only.
          </p>
        )}
        <ControlledAnswers
          fields={definition.fields}
          values={values}
          blocked={blocked}
          focusRef={answersRef}
          change={(values) => edit({ values })}
        />
        {!blocked && exceptions.length > 0 && (
          <p className="cd-warning" role="status" id={helpId + '-exceptions'}>
            Check {exceptions.map((field) => field.label).join(', ')}. Tell your supervisor and
            record what happened. Signing records the result and does not release the work.
          </p>
        )}
        <label>
          Notes{exceptions.length ? ' *' : ''}
          <textarea
            ref={noteRef}
            aria-invalid={badNote || undefined}
            aria-describedby={
              badNote
                ? helpId + '-note'
                : !blocked && exceptions.length
                  ? helpId + '-exceptions'
                  : undefined
            }
            rows={3}
            value={note}
            required={Boolean(exceptions.length)}
            maxLength={1000}
            onChange={(event) => edit({ note: event.target.value })}
          />
        </label>
        {badNote && (
          <p className="cd-flag" id={helpId + '-note'}>
            Remove paths, links, credentials and tabs from Notes.
          </p>
        )}
        {correct && (
          <label>
            Reason for correction *
            <textarea
              ref={reasonRef}
              aria-invalid={badReason || undefined}
              aria-describedby={badReason ? helpId + '-reason' : undefined}
              required
              rows={2}
              maxLength={1000}
              value={reason}
              onChange={(event) => edit({ reason: event.target.value })}
            />
          </label>
        )}
        {badReason && (
          <p className="cd-flag" id={helpId + '-reason'}>
            Remove paths, links, credentials and tabs from the correction reason.
          </p>
        )}
        {!blocked && (
          <>
            <label className="cd-check">
              <input
                type="checkbox"
                checked={signed}
                required
                onChange={(event) => edit({ signed: event.target.checked })}
              />
              I confirm these responses for this job, serial and operation under my signed-in
              account.
            </label>
            {error && <p role="alert">{error}</p>}
            <div className="cd-actions">
              {correct ? (
                <button
                  type="button"
                  className="workspace-button"
                  onClick={() => {
                    if (
                      window.confirm(
                        'Discard this correction? The last signed response will stay in history.',
                      )
                    )
                      onEdit();
                  }}
                >
                  Cancel correction
                </button>
              ) : (
                <button type="submit" value="draft" formNoValidate className="workspace-button">
                  <Save size={15} />
                  Save draft
                </button>
              )}
              <button type="submit" value="sign" className="workspace-primary" disabled={!signed}>
                <CheckCheck size={15} />
                {correct ? 'Sign correction' : 'Complete and sign'}
              </button>
              {busy && <p role="status">Saving…</p>}
            </div>
          </>
        )}
      </fieldset>
      {blocked && <DiscardLocalEntries onEdit={onEdit} />}
    </form>
  );
}

export function ControlledResponses(props: Props) {
  const { detail, supervisor, onVersion, edits, onEdit } = props;
  const { link, entry, definition, publication } = detail;
  const [comparing, setComparing] = useState(false);
  if (!link) return <FormLayout fields={definition.fields} />;
  const status = entry && responseStatus(entry, link);
  const current = !status?.historical;
  const finished = entry && entry.stage !== 'draft';
  const canCorrect = current && !!finished && supervisor;
  const editable = current && !finished && !publication.withdrawn;
  const blocked =
    !!edits &&
    (edits.version !== link.version ||
      edits.linkId !== link.link_id ||
      !(edits.correct ? canCorrect : editable));
  const canEnter = editable && !blocked;
  return (
    <section aria-label="Recorded evidence" className="cd-stack">
      {entry && status && (
        <>
          <div className="cd-heading">
            <h3>{status.heading}</h3>
            {finished && <RecoveryHelp topic="trouble-forms" />}
            {link.version !== '1' && (
              <div className="cd-actions">
                <button
                  type="button"
                  className="workspace-button"
                  disabled={entry.version === '1'}
                  onClick={() => onVersion(String(BigInt(entry.version) - 1n))}
                >
                  <ChevronLeft size={14} />
                  Earlier response
                </button>
                <button
                  type="button"
                  className="workspace-button"
                  disabled={current}
                  onClick={() => onVersion(String(BigInt(entry.version) + 1n))}
                >
                  Later response
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
          <p className="cd-muted">
            {finished ? 'Signed' : 'Saved'} by <Attribution actor={entry.recorded} />
          </p>
          <div className="cd-actions">
            {link.version !== '1' && (
              <button className="workspace-button" type="button" onClick={() => setComparing(true)}>
                {current ? 'Compare earlier response' : 'Compare with latest'}
              </button>
            )}
            {supervisor && (
              <ExcelExport
                title="Export all saved responses and answers for this issue"
                source={detail}
                workbook={(signal, progress) =>
                  evidenceWorkbook(props.client, detail, signal, progress)
                }
              />
            )}
            {supervisor && <span className="cd-muted">All saved versions of this issue</span>}
          </div>
          {comparing && (
            <ResponseComparison
              detail={detail}
              client={props.client}
              close={() => setComparing(false)}
              onChanged={props.onChanged}
            />
          )}
          {!current && (
            <p className="cd-warning">
              {status.notice}{' '}
              <button type="button" className="cd-link" onClick={() => onVersion(link.version)}>
                Return to latest evidence
              </button>
            </p>
          )}
          {entry.reason && (
            <p className="cd-preserve">
              <strong>Correction reason</strong> · {entry.reason}
            </p>
          )}
          {!canEnter && (
            <>
              <dl className="cd-results">
                {definition.fields.map((field) => {
                  const answer = entry.answers.find((item) => item.key === field.key)?.value;
                  return (
                    <div key={field.key}>
                      <dt>
                        {field.label}
                        <small>{[field.hint, limits(field)].filter(Boolean).join(' · ')}</small>
                      </dt>
                      <dd className="cd-preserve">
                        {answer === true ? 'Signed' : (answer ?? <em>No answer</em>)}{' '}
                        {answer != null && field.unit}
                        {entry.exceptions.includes(field.key) && (
                          <strong className="cd-flag"> · Exception</strong>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
              {entry.note && (
                <p className="cd-preserve">
                  <strong>Notes</strong> · {entry.note}
                </p>
              )}
            </>
          )}
          {canCorrect && !edits && (
            <div className="cd-actions">
              <button
                type="button"
                className="workspace-button"
                onClick={() => onEdit(initialEdits(detail, true))}
              >
                <Pencil size={15} />
                Correct evidence
              </button>
              <span className="cd-muted">The signed response stays in history.</span>
            </div>
          )}
        </>
      )}
      {edits && edits.linkId !== link.link_id ? (
        <div className="cd-stack">
          <p role="alert">
            Your unsaved entries belong to a different issue. Return to that issue to review them.
          </p>
          <DiscardLocalEntries onEdit={onEdit} />
        </div>
      ) : (
        (canEnter || edits) && <ResponsesEditor {...props} blocked={blocked} />
      )}
    </section>
  );
}
