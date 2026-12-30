import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import type { LeanPhoto, ProcedureResponse, SopLink } from '../generated/types.gen';
import { instructionLabels } from '../instructionLabels';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanLoading, LeanPhotoInput, LeanProblem } from '../LeanShared';
import { IllustratedStep } from '../ProcedureSheet';
import { hasStepEntries, type StepEntries } from '../procedureRun';
import { SopObservation } from '../SopObservations';
import { SopLinked } from '../SopLinked';
import { LinkPauseNotice } from '../procedureAccess/LinkPause';
import { observations } from '../sopFiles';
import { progressOf } from '../sopProgress';
import { displayedProcedure, languageName } from '../procedureWork';
import { taskRun, tasks, type TaskItem } from './taskClient';

type Props = { owner: LeanOwner; item: TaskItem; saved: (notice: string) => void };
type Work = StepEntries & {
  language: string;
  serial: string;
  note: string;
  photo: LeanPhoto | null;
};

function Checks({ owner, item, saved, detail }: Props & { detail: ProcedureResponse }) {
  const t = useUiText();
  const custom = !!detail.content.paper?.cards;
  const [work, setWork, discard, restored] = useLeanDraft<Work>(
    ['task-work', item.task_id, item.due_on, item.event, item.revision],
    {
      language: detail.content.language,
      serial: item.serial ?? '',
      answers: {},
      comments: {},
      proof: {},
      note: '',
      photo: null,
    },
  );
  const [linked, open] = useState<SopLink>();
  const [confirmed, confirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [at, setAt] = useState(0);
  const [all, setAll] = useState(false);
  const [reading, setReading] = useState(false);
  const submit = useLeanTask();
  const { language, serial, photo, note } = work;
  const { title, steps } = displayedProcedure(detail.content, language);
  const { missing, stopped, failed, incomplete } = progressOf(steps, work);
  const hasChecks = steps.some((s) => s.check);
  const needsNote = failed || (!hasChecks && !photo);
  const hasEvidence = !!(note || photo || hasStepEntries(work));
  const earlier = item.revision !== item.current;
  const blocked =
    !!detail.link_review_required ||
    submit.busy ||
    clearing ||
    reading ||
    incomplete ||
    (needsNote && !note.trim()) ||
    (!!photo && !photo.alt.trim()) ||
    !confirmed;
  function patch(change: Partial<Work> | ((old: Work) => Partial<Work>)) {
    confirm(false);
    setClearing(false);
    submit.clearError();
    setWork((w) => ({ ...w, ...(typeof change === 'function' ? change(w) : change) }));
  }
  function record() {
    if (blocked) return;
    const body = {
      ...taskRun(item),
      language,
      serial: serial.trim() || null,
      photo,
      note: note.trim() || null,
      performed: confirmed,
      ...(stopped ? { stopped: true } : {}),
    };
    void submit.run(
      async (signal) => {
        const answers = await observations(owner, steps, work, signal);
        signal.throwIfAborted();
        return tasks.submit(owner, { ...body, answers }, signal, discard);
      },
      (receipt) => {
        discard();
        saved(
          receipt.outcome === 'held'
            ? t(
                'Failed checks saved. Keep {side} and contact the supervisor. The task still needs a passing check.',
              ).replace('{side}', custom ? t('the pending side out') : t('the card red'))
            : t('Checks passed and saved. Turn the card to {side} for this date.').replace(
                '{side}',
                custom ? t('the passed side') : t('green'),
              ),
        );
      },
    );
  }
  if (linked)
    return (
      <SopLinked owner={owner} source={linked} language={language} back={() => open(undefined)} />
    );
  return (
    <fieldset disabled={submit.busy || reading} className="lean-stack task-run">
      {detail.link_review_required && <LinkPauseNotice />}
      {restored && hasEvidence && (
        <p role="status" className="lean-note">
          {t('These results are unfinished. Check the date, job and serial before confirming.')}
        </p>
      )}
      <div className="lean-panel lean-stack">
        <div className="lean-line">
          <h3 lang={language}>
            {title} · {instructionLabels(language).revision} {item.revision}
          </h3>
          <label>
            {t('Language')}
            <select
              value={language}
              disabled={hasEvidence || reading}
              onChange={(e) => patch({ language: e.target.value })}
            >
              {detail.selected.languages.map((code) => (
                <option value={code} key={code}>
                  {languageName(code)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          {t('Serial or batch (optional)')}
          <input
            maxLength={96}
            value={serial}
            readOnly={!!detail.link_review_required || !!item.serial || hasEvidence || reading}
            onChange={(e) => patch({ serial: e.target.value })}
          />
        </label>
        {hasEvidence ? (
          <div className="lean-line">
            {clearing ? (
              <>
                <span role="alert">{t('Remove these unsaved answers, notes and photos?')}</span>
                <button type="button" onClick={() => setClearing(false)}>
                  {t('Keep results')}
                </button>
                <button
                  type="button"
                  disabled={reading}
                  onClick={() => {
                    patch({ answers: {}, proof: {}, comments: {}, note: '', photo: null });
                    setAt(0);
                  }}
                >
                  {t('Remove results')}
                </button>
              </>
            ) : (
              <>
                <small>
                  {t('Clear these results before changing the language or an unassigned serial.')}
                </small>
                <button type="button" disabled={reading} onClick={() => setClearing(true)}>
                  {t('Clear unfinished results')}
                </button>
              </>
            )}
          </div>
        ) : (
          <small>{t('Check the serial and language before entering results.')}</small>
        )}
      </div>
      <div className="lean-actions">
        {!all && (
          <>
            <button type="button" disabled={at === 0} onClick={() => setAt(at - 1)}>
              <ChevronLeft size={15} /> {t('Previous step')}
            </button>
            <label className="sop-index">
              {t('Step')}
              <select value={at} onChange={(e) => setAt(Number(e.target.value))}>
                {steps.map((s, i) => (
                  <option key={i} value={i}>
                    {i + 1} {t('of')} {steps.length} · {s.title}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" disabled={at + 1 === steps.length} onClick={() => setAt(at + 1)}>
              {t('Next step')} <ChevronRight size={15} />
            </button>
          </>
        )}
        <button type="button" aria-pressed={all} onClick={() => setAll(!all)}>
          {all ? t('One step at a time') : t('All steps')}
        </button>
      </div>
      <div className="lean-stack" lang={language}>
        {steps.map(
          (step, index) =>
            (all || index === at) && (
              <div key={index} className="lean-panel lean-stack">
                <IllustratedStep
                  step={step}
                  fullImages={detail.content.paper?.full_images}
                  language={language}
                  index={index}
                  owner={owner}
                  source={{ procedure_id: item.procedure_id, revision: item.revision }}
                  openLink={open}
                  changed={detail.links_changed}
                />
                <SopObservation
                  step={step}
                  language={language}
                  index={index}
                  run={work}
                  update={patch}
                  reading={setReading}
                  disabled={reading || submit.busy || !!detail.link_review_required}
                />
              </div>
            ),
        )}
      </div>
      <fieldset className="lean-panel lean-stack" disabled={!!detail.link_review_required}>
        <h3>{t('Record the check')}</h3>
        {failed && (
          <p className="lean-caution" role="alert">
            {t('Stop and explain what failed. Keep')}{' '}
            {custom ? t('the pending side out') : t('the card red')}{' '}
            {t('until a supervisor resolves the hold and a new check passes.')}
          </p>
        )}
        <label>
          {failed
            ? t('Explain the failed check')
            : needsNote
              ? t('What did you see or do?')
              : t('Observation (optional)')}
          <textarea
            maxLength={1200}
            value={note}
            required={needsNote}
            onChange={(e) => patch({ note: e.target.value })}
            placeholder={t('Example — First clip measured 12.5 mm.')}
          />
        </label>
        <LeanPhotoInput
          original
          photo={photo}
          reading={setReading}
          change={(value) => patch({ photo: value })}
        />
        <small>
          {t(
            'Optional original PNG or JPEG, up to 120 KB and 1,600 pixels per side. Describe what the photo shows.',
          )}
        </small>
        {stopped && (
          <p role="status" className="lean-caution">
            {t('You can stop here. This attempt will show')} {missing.length} {t('uncompleted')}{' '}
            {missing.length === 1 ? t('step') : t('steps')}
            {t('. The task stays open.')}
          </p>
        )}
        {incomplete && (
          <div className="lean-actions">
            <span>
              {missing.length} {t('required')} {missing.length === 1 ? t('result') : t('results')}{' '}
              {t('left.')}
            </span>
            <button
              type="button"
              onClick={() => {
                setAt(missing[0]);
                setAll(false);
              }}
            >
              {t('Show first missing result')}
            </button>
          </div>
        )}
        <label className="lean-check">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={reading || incomplete}
            onChange={(e) => confirm(e.target.checked)}
          />
          {stopped ? t('I stopped after a failed result for') : t('I performed this check for')}{' '}
          {item.due_on} {t('using')} {earlier ? t('the earlier approved') + ' ' : ''}
          {t('revision')} {item.revision}.
        </label>
        <LeanProblem message={submit.error} />
        <div className="lean-actions">
          <button type="button" disabled={blocked} className="lean-primary" onClick={record}>
            <Check size={16} />
            {submit.busy
              ? t('Saving…')
              : failed
                ? t('Record failure and hold')
                : t('Save completed check')}
          </button>
          <small>{t('Work Order progress stays unchanged.')}</small>
        </div>
      </fieldset>
    </fieldset>
  );
}

export default function TaskRun(props: Props) {
  const t = useUiText();
  const { item, owner } = props;
  const view = useLeanData(owner, lean.procedure, {
    procedure_id: item.procedure_id,
    revision: item.revision,
    job: item.job,
    operation: item.operation,
    operation_id: item.operation_id,
  });
  if (!view.data) return <LeanLoading {...view} />;
  const { selected, current, content, held } = view.data;
  if (
    held ||
    selected.status !== 'approved' ||
    selected.procedure_id !== item.procedure_id ||
    content.procedure_id !== item.procedure_id ||
    selected.revision !== item.revision ||
    current?.revision !== item.current
  )
    return (
      <LeanProblem
        message={t('The instruction or hold changed. Refresh the task before recording results.')}
      />
    );
  return <Checks {...props} detail={view.data} />;
}
