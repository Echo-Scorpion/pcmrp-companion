import { useHandheld } from '../handheld/language';
import { useEffect, useRef, useState } from 'react';
import { Camera, Check, RefreshCw, Send } from 'lucide-react';
import type {
  LeanPhoto,
  SkillsItem,
  SkillsResult,
  StationLesson,
} from '../service/generated/types.gen';
import { SignaturePad } from '../service/SignaturePad';
import { photoData } from '../service/leanPhoto';
import { answerFor, blank, type Evidence } from './progress';
import { Reading, type DeskAccess } from './Reading';
import { StationProblem, type Answer } from './requests';

type Pending = { request: Answer; command: string };
type Props = DeskAccess & {
  lesson: StationLesson;
  item: SkillsItem;
  result: SkillsResult;
  saved: (outcome: string, signal: AbortSignal) => Promise<void>;
  freeze: (busy: boolean) => void;
};

function Attachment({
  trainee,
  value,
  onChange,
  onBusy,
}: {
  trainee: boolean;
  value?: LeanPhoto;
  onChange: (photo?: LeanPhoto) => void;
  onBusy: (working: boolean) => void;
}) {
  const { t, notice: localNotice } = useHandheld();
  const [problem, warn] = useState('');
  const current = useRef(0);
  useEffect(
    () => () => {
      current.current++;
    },
    [],
  );
  async function choose(file: File) {
    const id = ++current.current;
    onBusy(true);
    warn('');
    try {
      const photo = await photoData(file, false);
      if (id === current.current)
        onChange({ ...photo, alt: trainee ? 'Trainee photo' : 'Completed training activity' });
    } catch {
      if (id === current.current) warn('Choose a clear PNG or JPEG photo up to 10 MB.');
    } finally {
      if (id === current.current) onBusy(false);
    }
  }
  return (
    <div className="evidence">
      {trainee && (
        <p className="helper">
          {t(
            'Only include yourself. Skills supervisors can review this photo with your attempt. If you prefer not to share a photo, ask your trainer for another option.',
          )}
        </p>
      )}
      <label className="scan">
        <Camera />
        {value
          ? t('Change photo')
          : trainee
            ? t('Take or choose a photo of yourself')
            : t('Take or choose a photo of your work')}
        <input
          type="file"
          accept="image/png,image/jpeg"
          capture={trainee ? 'user' : 'environment'}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void choose(f);
          }}
        />
      </label>
      {value && (
        <>
          <img src={'data:' + value.mime + ';base64,' + value.data} alt={t('Your evidence')} />
          <button type="button" onClick={() => onChange()}>
            {t('Remove photo')}
          </button>
        </>
      )}
      {problem && (
        <div className="alert" role="alert">
          {localNotice(problem)}
        </div>
      )}
    </div>
  );
}

export function Exercise(props: Props) {
  const { t, notice: localNotice } = useHandheld();
  const { lesson, item, result, station, keys, saved, leave, freeze } = props;
  const [draft, set] = useState<Evidence>(blank);
  const [pending, hold] = useState<Pending>();
  const [working, busy] = useState(false);
  const [reading, decode] = useState(false);
  const [problem, error] = useState('');
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { course } = lesson;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    return () => active.current?.abort();
  }, []);
  function change(update: Partial<Evidence>) {
    set((v) => ({ ...v, ...update }));
    error('');
  }
  const trainer =
    course.level_write_mode === 'manager_sign_off' ||
    item.check === 'trainer' ||
    item.trainer_check;
  async function submit() {
    if (active.current || reading) return;
    let submission: Pending;
    try {
      submission = pending ?? {
        request: answerFor(lesson, item, draft, keys),
        command: crypto.randomUUID(),
      };
    } catch (reason) {
      error(reason instanceof Error ? reason.message : 'Check this activity and try again.');
      return;
    }
    const action = new AbortController();
    active.current = action;
    const { signal } = action;
    freeze(true);
    busy(true);
    error('');
    let uncertain = false;
    try {
      const response = await station.answer(submission.request, submission.command, signal);
      if (signal.aborted) return;
      await saved(response.outcome, signal);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof StationProblem && reason.locked) {
        leave(reason.message);
        return;
      }
      uncertain = !(reason instanceof StationProblem) || reason.uncertain;
      hold(uncertain ? submission : undefined);
      error(
        reason instanceof StationProblem
          ? reason.message
          : 'Check the saved answer before continuing.',
      );
    } finally {
      active.current = null;
      if (!signal.aborted) {
        busy(false);
        freeze(uncertain);
      }
    }
  }
  return (
    <article className="card activity">
      <h2 tabIndex={-1} ref={heading}>
        {item.skill}
      </h2>
      <p className="copy">{item.material}</p>
      {result.feedback && (
        <p className="coach">
          <strong>{t('Trainer note')}</strong> {result.feedback}
        </p>
      )}
      {trainer && (
        <p className="helper">{t('A trainer will review your work before you receive credit.')}</p>
      )}
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="body" disabled={working || !!pending}>
          <legend className="sr-only">{t('Complete this activity')}</legend>
          {item.procedure_id && (
            <Reading
              station={station}
              keys={keys}
              leave={leave}
              item={item}
              complete={draft.read}
              ack={(read) => change({ read })}
            />
          )}
          {result.corrections?.map((entry) => (
            <p key={entry.question} className="coach">
              <strong>{item.questions?.[entry.question - 1]?.prompt}</strong> {entry.answer}
            </p>
          ))}
          {result.review_required && (
            <label className="check">
              <input
                type="checkbox"
                required
                checked={!!draft.reviewed}
                onChange={(e) => change({ reviewed: e.target.checked, confirmed: false })}
              />
              {t('I reviewed this lesson again.')}
            </label>
          )}
          {!!item.questions?.length && (
            <>
              <div className="row">
                <h3>{t('Knowledge check')}</h3>
                <b>
                  {course.unlimited_retries
                    ? t('Unlimited tries')
                    : result.remaining +
                      ' ' +
                      (result.remaining === 1 ? t('try left') : t('tries left'))}
                </b>
              </div>
              <p className="helper">
                {t('Choose one answer per question. Get all of them right to pass.')}
              </p>
              {item.questions.map((q, n) => (
                <fieldset className="question" key={n}>
                  <legend>
                    {n + 1}. {q.prompt}
                  </legend>
                  {q.choices.map((choice, index) => (
                    <label className="check" key={index}>
                      <input
                        type="radio"
                        required
                        name={'question' + n}
                        checked={draft.answers[n] === index}
                        onChange={() => {
                          const answers = draft.answers.slice();
                          answers[n] = index;
                          change({ answers });
                        }}
                      />
                      {choice}
                    </label>
                  ))}
                </fieldset>
              ))}
            </>
          )}
          <label>
            {t('Note for your trainer (optional)')}
            <textarea
              rows={2}
              maxLength={1200}
              value={draft.note}
              onChange={(e) => change({ note: e.target.value })}
            />
          </label>
          {course.require_photo && (
            <Attachment
              trainee={!!course.trainee_photo}
              value={draft.photo}
              onChange={(photo) => change({ photo, confirmed: false })}
              onBusy={decode}
            />
          )}
          {course.require_signature !== false && (
            <SignaturePad
              t={t}
              station
              value={draft.signature}
              change={(signature) => change({ signature })}
              label={t('Sign with your name')}
            />
          )}
          <label className="check verified">
            <input
              required
              type="checkbox"
              checked={draft.confirmed}
              onChange={(e) => change({ confirmed: e.target.checked })}
            />
            {t('I am')} {lesson.assignment.employee} {t('and I completed this activity.')}
          </label>
        </fieldset>
        {problem && (
          <div role="alert" className="alert">
            {localNotice(problem)}
          </div>
        )}
        <button type="submit" disabled={working || reading} className="primary wide">
          {pending ? <RefreshCw /> : trainer ? <Send /> : <Check />}
          {working
            ? t('Checking…')
            : pending
              ? t('Check my answer')
              : trainer
                ? t('Send to my trainer')
                : item.questions?.length
                  ? t('Check answers')
                  : t('Complete activity')}
        </button>
      </form>
    </article>
  );
}
