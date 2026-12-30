import { useUiText } from './interfaceLanguage';
import { LinkPauseNotice } from './procedureAccess/LinkPause';
import { RecoveryHelp } from './guides/PageHelp';
import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Flag, Printer } from 'lucide-react';
import type { ProcedureRecord, ProcedureResponse } from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask, type ProcedureLink } from './leanHooks';
import { LeanLoading, LeanProblem } from './LeanShared';
import { displayedProcedure, operationFields, operationText } from './procedureWork';
import {
  changeRun,
  hasRunEntries,
  operationHeld,
  receiveRun,
  resumeRun,
  sameOperation,
  startRun,
} from './procedureRun';
import { instructionLabels } from './instructionLabels';
import { IllustratedStep } from './ProcedureSheet';
import { SopOutput } from './SopOutput';
import { LinkedStep } from './linkedSteps/LinkedStep';
import { SopObservation } from './SopObservations';
import { observations } from './sopFiles';
import { plannedTime, timeLabel } from './sopAuthor';
import { progressOf } from './sopProgress';
import { standalone } from './procedureFeedback/code';
import { RevisionFeedback } from './procedureFeedback/MyFeedback';
import { FeedbackCode } from './procedureFeedback/FeedbackCode';
import { acceptsFeedback, feedbackOff } from './procedureFeedback/policy';

type Props = {
  owner: LeanOwner;
  detail: ProcedureResponse;
  language: string;
  link: ProcedureLink;
  reviewOnly?: boolean;
};

export default function ProcedureUse({ owner, detail, language, link, reviewOnly }: Props) {
  const t = useUiText();
  const { content, selected, current } = detail;
  const identity = [content.procedure_id, selected.revision, language];
  const [at, setAt] = useLeanDraft(['step', ...identity], 0);
  const [all, setAll] = useLeanDraft(
    ['all-steps', ...identity],
    selected.status !== 'approved' || !!reviewOnly,
  );
  const [preview, setPreview] = useState(false);
  const [reading, setReading] = useState(false);
  const [feedbackReceipt, setFeedbackReceipt] = useState('');
  const labels = instructionLabels(language);
  const source = { procedure_id: content.procedure_id, revision: selected.revision };
  const initial = startRun(
    {
      procedureId: content.procedure_id,
      revision: selected.revision,
      job: link.job ?? '',
      operation: link.operation ?? content.operation ?? '',
      operationId: link.operationId,
      serial: link.serial ?? '',
      operatorName: '',
      quantity: '1',
    },
    detail.held,
  );
  const [run, setRun, , restored, replace] = useLeanDraft(['run', ...identity], initial, (value) =>
    resumeRun(value, initial),
  );
  const { scope, note, notes, confirmed, notice } = run;
  const { job, operation, serial, operatorName = '', quantity = '1' } = scope;
  const entered = hasRunEntries(run);
  const work = {
    job: job.trim(),
    operation: link.operation ?? operation.trim(),
    operationId: scope.operationId,
    serial: serial.trim(),
  };
  const feedbackStep = all ? 0 : at + 1;
  const feedback = notes[feedbackStep] ?? '';
  const task = useLeanTask();
  const approved = selected.status === 'approved' && !!current && !reviewOnly;
  // Recheck a manually entered job on return. Its holds may differ from the station link.
  const [manual] = useState(() =>
    restored && job.trim() && operation.trim() && !sameOperation(scope, initial.scope)
      ? scope
      : null,
  );
  const checking = !!manual && approved && sameOperation(scope, manual);
  const fresh = useLeanData(
    owner,
    lean.procedure,
    { ...source, ...operationFields(manual ?? {}) },
    checking,
  );
  const stale = checking && fresh.data?.current?.revision !== current?.revision;
  const accepts =
    acceptsFeedback(detail) && (!checking || (!!fresh.data && acceptsFeedback(fresh.data)));
  const hold = operationHeld(run) || !!(checking && fresh.data?.held);
  const paused = !!detail.link_review_required || !!(checking && fresh.data?.link_review_required);
  const { steps } = displayedProcedure(content, language);
  const earlier = !!current && current.revision !== selected.revision;
  const { missing, failed, stopped, incomplete } = progressOf(steps, run);
  const invalidCount = !/^[1-9][0-9]{0,5}$/.test(quantity);
  const planned = plannedTime(steps, invalidCount ? 1 : Number(quantity));
  const needsJob = !job.trim() || !operation.trim();
  const locked = task.busy || needsJob || hold || paused || stale || invalidCount || reading;
  const blocked = locked || incomplete || (failed && !note.trim()) || !confirmed;
  function identify(
    field: 'job' | 'operation' | 'serial' | 'operatorName' | 'quantity',
    value: string,
  ) {
    if (scope[field] === value) return;
    task.clearError();
    setAt(0);
    setRun((previous) => changeRun(previous, { [field]: value }));
  }
  const operator = { operator_name: operatorName.trim() || null, quantity: Number(quantity) };
  function start() {
    if (!current || !approved || locked || run.startId) return;
    const body = {
      ...source,
      ...operator,
      language,
      expected_current: current.revision,
      job: work.job,
      operation: work.operation,
      operation_id: work.operationId,
      serial: work.serial || null,
    };
    void task.run(
      (signal) =>
        lean.sopStart(owner, body, signal, (receipt) =>
          replace({ ...run, startId: receipt.reference }),
        ),
      (receipt) => setRun((previous) => ({ ...previous, startId: receipt.reference, notice: '' })),
    );
  }
  function record(action: ProcedureRecord['action']) {
    if (!current || !approved || stale || (action === 'run' && blocked)) return;
    if (action === 'feedback' && !accepts) return;
    const body = {
      action,
      ...source,
      expected_current: current.revision,
      language,
      ...operationFields(work),
      serial: work.serial || null,
      step: action === 'feedback' && !all ? at + 1 : null,
      note: action === 'feedback' ? feedback.trim() : action === 'run' ? note.trim() || null : null,
    };
    setRun((previous) => ({ ...previous, notice: '' }));
    void task.run(
      async (signal) => {
        const results =
          action === 'run'
            ? {
                ...operator,
                start_id: run.startId,
                stopped,
                answers: await observations(owner, steps, run, signal),
              }
            : { answers: [] };
        return lean.record(owner, { ...body, ...results }, signal, (receipt) =>
          replace(receiveRun(run, scope, action, receipt, feedbackStep, language)),
        );
      },
      (receipt) => {
        setRun((previous) => receiveRun(previous, scope, action, receipt, feedbackStep, language));
        if (action === 'feedback') setFeedbackReceipt(receipt.reference);
      },
    );
  }
  if (preview && detail.reader_print !== false)
    return (
      <SopOutput
        owner={owner}
        items={[source]}
        current={current?.revision}
        language={language}
        work={{ ...link, ...work }}
        close={() => setPreview(false)}
      />
    );
  return (
    <div className="lean-stack" lang={language}>
      {approved && (
        <fieldset disabled={task.busy || reading} className="lean-panel lean-stack sop-job">
          {restored && entered && (
            <p role="status" className="lean-note">
              {labels.restore(selected.revision)}
            </p>
          )}
          {checking && !fresh.data ? (
            <LeanLoading {...fresh} />
          ) : (
            stale && (
              <LeanProblem
                message={t('The instruction changed. Refresh before recording this work.')}
              />
            )
          )}
          <fieldset disabled={entered} className="lean-fields">
            <label>
              {labels.job}
              <input
                maxLength={96}
                readOnly={!!link.job}
                value={job}
                onChange={(e) => identify('job', e.target.value)}
              />
            </label>
            {link.operation ? (
              <div className="lean-stack tight">
                <strong>
                  {scope.operationId === undefined ? labels.operation : labels.released}
                </strong>
                <p>{operationText(operation, scope.operationId)}</p>
              </div>
            ) : (
              <label>
                {labels.operation}
                <input
                  maxLength={256}
                  value={operation}
                  onChange={(e) => identify('operation', e.target.value)}
                />
              </label>
            )}
            <label>
              {labels.serialOptional}
              <input
                maxLength={96}
                readOnly={!!link.serial}
                value={serial}
                onChange={(e) => identify('serial', e.target.value)}
              />
            </label>
            <label>
              {labels.worker}
              <input
                title={labels.userHelp}
                value={operatorName}
                maxLength={96}
                onChange={(e) => identify('operatorName', e.target.value)}
              />
            </label>
            <label>
              {labels.quantity}
              <input
                value={quantity}
                type="number"
                min="1"
                max="999999"
                aria-invalid={invalidCount}
                onChange={(e) => identify('quantity', e.target.value)}
              />
            </label>
          </fieldset>
          <div className="lean-line">
            <small>
              {labels.context} {labels.batch}
              {invalidCount && (
                <strong className="lean-alert" role="alert">
                  {' '}
                  {labels.badCount}
                </strong>
              )}
            </small>
            <div className="lean-actions">
              {planned > 0 && (
                <strong>
                  {labels.planned} · {timeLabel(planned)}
                </strong>
              )}
              {run.startId ? (
                <b role="status">{labels.timing}</b>
              ) : (
                <button
                  type="button"
                  disabled={locked || entered}
                  title={labels.timerHelp}
                  onClick={start}
                >
                  {labels.start}
                </button>
              )}
              {entered && (
                <details>
                  <summary>{labels.change}</summary>
                  <button
                    type="button"
                    onClick={() => {
                      task.clearError();
                      setAt(0);
                      setRun(changeRun(run, {}));
                    }}
                  >
                    {labels.clear}
                  </button>
                </details>
              )}
            </div>
          </div>
          {paused && <LinkPauseNotice />}
          {hold && (
            <p role="alert" className="lean-caution">
              <span lang={language}>{labels.held}</span> <RecoveryHelp topic="trouble-procedures" />
            </p>
          )}
        </fieldset>
      )}
      <div className="lean-line">
        <fieldset className="lean-actions" disabled={reading || task.busy}>
          {!all && (
            <>
              <button type="button" disabled={at === 0} onClick={() => setAt(at - 1)}>
                <ChevronLeft size={16} />
                {labels.previous}
              </button>
              <label className="sop-index">
                {labels.step}
                <select value={at} onChange={(e) => setAt(Number(e.target.value))}>
                  {steps.map((step, index) => (
                    <option key={index} value={index}>
                      {index + 1} / {steps.length} · {step.title}
                      {step.critical ? ' · ' + labels.critical : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={at === steps.length - 1}
                onClick={() => setAt(at + 1)}
              >
                {labels.next}
                <ChevronRight size={16} />
              </button>
            </>
          )}
          <button type="button" aria-pressed={all} onClick={() => setAll(!all)}>
            {all ? labels.one : labels.all}
          </button>
        </fieldset>
        {approved && detail.reader_print !== false && (
          <button
            type="button"
            aria-label={t('Print preview')}
            disabled={reading || task.busy}
            onClick={() => setPreview(true)}
          >
            <Printer size={16} />
            {labels.print}
          </button>
        )}
      </div>
      <div lang={language} className="lean-stack">
        {steps.map(
          (step, index) =>
            (all || index === at) && (
              <div key={index} className="lean-panel lean-stack">
                <IllustratedStep
                  step={step}
                  fullImages={content.paper?.full_images}
                  index={index}
                  language={language}
                  owner={owner}
                  source={source}
                  reference={
                    step.link && (
                      <LinkedStep
                        key={step.link.procedure_id + '/' + step.link.revision}
                        owner={owner}
                        source={step.link}
                        parent={{ source, step: index + 1 }}
                        language={language}
                        changed={detail.links_changed}
                        disabled={reading || task.busy}
                      />
                    )
                  }
                  changed={detail.links_changed}
                />
                {approved && (
                  <SopObservation
                    step={step}
                    index={index}
                    language={language}
                    run={run}
                    update={(modify) =>
                      setRun((old) => ({ ...old, ...modify(old), confirmed: false, notice: '' }))
                    }
                    disabled={locked}
                    reading={setReading}
                  />
                )}
              </div>
            ),
        )}
      </div>
      {approved && (
        <>
          {notice && (
            <p role="status" className={hold ? 'lean-caution' : 'lean-confirm'}>
              {notice}
            </p>
          )}
          <LeanProblem message={task.error} />
          <fieldset disabled={task.busy || reading} className="lean-panel lean-stack">
            <div className="lean-line">
              <h3>
                {labels.recordWork} · {labels.revision} {selected.revision}
              </h3>
              <button type="button" disabled={stale} onClick={() => record('read')}>
                {labels.ack}
              </button>
            </div>
            <label>
              {failed ? labels.failedNote : labels.notes}
              <textarea
                maxLength={1200}
                rows={2}
                disabled={locked}
                value={note}
                onChange={(e) => setRun({ ...run, note: e.target.value, confirmed: false })}
              />
            </label>
            {failed && <p className="lean-caution">{labels.holdNotice}</p>}
            <label className="lean-check">
              <input
                type="checkbox"
                disabled={locked || incomplete}
                checked={confirmed}
                onChange={(e) => setRun({ ...run, confirmed: e.target.checked })}
              />
              {stopped ? (
                labels.stopped
              ) : (
                <>
                  {operatorName.trim() ? labels.witness : labels.sign}{' '}
                  {earlier ? labels.earlierApproved + ' ' : ''}
                  {labels.version} {selected.revision}.
                </>
              )}
            </label>
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                disabled={blocked}
                onClick={() => record('run')}
              >
                <Check size={16} />
                {failed ? labels.stop : labels.save}
              </button>
              <span className="lean-muted">
                {hold || paused
                  ? labels.blocked
                  : needsJob
                    ? labels.identify
                    : incomplete
                      ? missing.length + ' ' + labels.remaining
                      : labels.only}
              </span>
              {incomplete && !needsJob && !hold && !paused && (
                <button
                  type="button"
                  onClick={() => {
                    setAll(false);
                    setAt(missing[0]);
                  }}
                >
                  {labels.missing}
                </button>
              )}
            </div>
          </fieldset>
          {checking && !fresh.data ? null : accepts ? (
            <>
              {standalone(link) && (all || at === steps.length - 1) && (
                <FeedbackCode
                  owner={owner}
                  detail={detail}
                  label={labels.feedback + ' · ' + labels.revision + ' ' + selected.revision}
                />
              )}
              <details className="lean-panel">
                <summary>
                  <Flag size={16} /> {labels.issue}
                </summary>
                <div className="lean-stack">
                  <label>
                    {labels.for} {all ? labels.whole : labels.step + ' ' + (at + 1)} ·{' '}
                    {labels.revision} {selected.revision}
                    <textarea
                      maxLength={1200}
                      value={feedback}
                      disabled={task.busy}
                      onChange={(e) =>
                        setRun({ ...run, notes: { ...notes, [feedbackStep]: e.target.value } })
                      }
                    />
                  </label>
                  <div className="lean-actions">
                    <button
                      type="button"
                      disabled={!feedback.trim() || task.busy || stale || reading}
                      onClick={() => record('feedback')}
                    >
                      {labels.feedback}
                    </button>
                  </div>
                  {standalone(link) && (
                    <RevisionFeedback
                      key={feedbackReceipt}
                      owner={owner}
                      source={source}
                      submitted={feedbackReceipt}
                    />
                  )}
                </div>
              </details>
            </>
          ) : (
            <section className="lean-panel lean-stack tight">
              <p lang={labels.locale}>{feedbackOff(language)}</p>
              {standalone(link) && <RevisionFeedback owner={owner} source={source} />}
            </section>
          )}
        </>
      )}
    </div>
  );
}
