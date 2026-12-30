import { useHandheld } from '../handheld/language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Circle, Clock3, LockKeyhole, PlayCircle } from 'lucide-react';
import type { StationLesson } from '../service/generated/types.gen';
import { guardRefresh, learningPlan, submissionResult } from './progress';
import { Exercise } from './Exercise';
import type { DeskAccess } from './Reading';
import { StationProblem } from './requests';

type Props = DeskAccess & { initial: StationLesson; complete: () => void };
const difference =
  'Your trainer changed this lesson. Scan your slip again to see the latest version.';

export function Lesson({ initial, station, keys, leave, complete }: Props) {
  const { t } = useHandheld();
  const [lesson, set] = useState(initial);
  const [focus, select] = useState(() => learningPlan(initial).open[0]?.skill_id);
  const [message, say] = useState<{
    skill: string;
    state: string;
    score?: number;
    total: number;
  }>();
  const [frozen, block] = useState(false);
  const reserved = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const chosen = useRef<HTMLElement>(null);
  const lock = useCallback((value: boolean) => {
    reserved.current = value;
    block(value);
  }, []);
  const plan = learningPlan(lesson);
  const item = plan.open.find((i) => i.skill_id === focus);
  const { course, assignment } = lesson;
  const outcome = item ? plan.results.get(item.skill_id) : null;
  useEffect(() => {
    if (frozen) return;
    const action = new AbortController();
    const signal = action.signal;
    let waiting = false;
    const tick = window.setInterval(async () => {
      if (waiting || signal.aborted || reserved.current) return;
      waiting = true;
      try {
        const fresh = await station.lesson(keys, signal);
        if (!signal.aborted && !reserved.current && !guardRefresh(lesson, fresh)) leave(difference);
      } catch (reason) {
        if (!signal.aborted && !reserved.current)
          leave(
            reason instanceof StationProblem
              ? reason.message
              : 'The station lost its connection. Scan your slip again.',
          );
      } finally {
        waiting = false;
      }
    }, 30_000);
    return () => {
      action.abort();
      window.clearInterval(tick);
    };
  }, [station, keys, lesson, leave, frozen]);
  useEffect(() => {
    if (message) alert.current?.focus();
  }, [message]);
  async function saved(result: string, signal: AbortSignal) {
    if (!item) return;
    if (submissionResult(lesson, item.skill_id, result) === 'finished') {
      complete();
      return;
    }
    try {
      const fresh = await station.lesson(keys, signal);
      if (signal.aborted) return;
      if (
        fresh.assignment.code !== assignment.code ||
        fresh.assignment.employee_id !== assignment.employee_id ||
        fresh.assignment.course_id !== assignment.course_id ||
        fresh.assignment.revision !== assignment.revision ||
        BigInt(fresh.assignment.version) !== BigInt(assignment.version) + 1n
      ) {
        leave('Your answer was saved. Scan again to see the latest results.');
        return;
      }
      const next = learningPlan(fresh);
      const after = next.results.get(item.skill_id);
      const state = after?.state ?? 'open';
      say({
        skill: item.skill,
        state,
        score: course.show_failures !== false ? (after?.score ?? undefined) : undefined,
        total: item.questions?.length ?? 0,
      });
      set(fresh);
      select(
        next.open.find((x) => x.skill_id === item.skill_id)?.skill_id ?? next.open[0]?.skill_id,
      );
    } catch {
      if (!signal.aborted) leave('Your answer was saved. Scan your slip again to see the result.');
    }
  }
  return (
    <div className="study">
      <aside className="course">
        <div className="eyebrow">{t('Your course')}</div>
        <h1>{course.title}</h1>
        {course.description && <p className="copy">{course.description}</p>}
        <div className="row">
          <b>
            {plan.done} {t('of')} {plan.total} {t('complete')}
          </b>
          {assignment.due_on && (
            <span>
              {t('Due')} {assignment.due_on}
            </span>
          )}
        </div>
        <progress max={plan.total} value={plan.done}>
          {plan.done} {t('of')} {plan.total}
        </progress>
        <nav aria-label={t('Course activities')}>
          {course.sections.map((section, index) => (
            <section key={index}>
              <h3>{section.title}</h3>
              {section.items.map((current) => {
                const id = current.skill_id;
                const blocked = lesson.blocked[id];
                const status = plan.results.get(id)?.state ?? 'open';
                const active = plan.open.includes(current);
                const Icon =
                  status === 'done'
                    ? CheckCircle2
                    : status === 'waiting'
                      ? Clock3
                      : !active
                        ? LockKeyhole
                        : item === current
                          ? PlayCircle
                          : Circle;
                return (
                  <div key={id}>
                    <button
                      type="button"
                      disabled={!active || frozen}
                      aria-current={item === current ? 'step' : undefined}
                      onClick={() => {
                        select(id);
                        say(undefined);
                        chosen.current?.scrollIntoView({ block: 'start' });
                      }}
                    >
                      <Icon />
                      <span>
                        {current.skill}
                        <small>
                          {(blocked ===
                          'A linked instruction changed. Ask your supervisor to review this procedure before continuing.'
                            ? t(blocked)
                            : blocked) ??
                            (status === 'done'
                              ? t('Completed')
                              : status === 'waiting'
                                ? t('With trainer')
                                : !active
                                  ? t('Ask your trainer')
                                  : t('Ready'))}
                        </small>
                      </span>
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
        </nav>
      </aside>
      <main ref={chosen} id="activity">
        {message && (
          <div className="coach" ref={alert} role="status" tabIndex={-1}>
            {message.skill} ·{' '}
            {message.state === 'done' ? (
              t('Completed.')
            ) : message.state === 'waiting' ? (
              t('Sent to your trainer.')
            ) : message.state === 'locked' ? (
              t('Ask your trainer to review this activity.')
            ) : (
              <>
                {message.score != null && (
                  <>
                    {t('You got')} {message.score} {t('of')} {message.total} {t('correct.')}{' '}
                  </>
                )}
                {t('Read the instructions and try again.')}
              </>
            )}
          </div>
        )}
        {item && outcome ? (
          <Exercise
            key={item.skill_id + '-' + assignment.version}
            {...{ item, lesson, station, keys, leave, saved }}
            result={outcome}
            freeze={lock}
          />
        ) : (
          <article className="card">
            <h2>{t('All available activities are in')}</h2>
            <p>
              {t(
                'Your trainer can help with any remaining items. Sign out before handing over this device.',
              )}
            </p>
            <button
              className="primary"
              onClick={() => leave('Signed out. The station is ready for another person.')}
            >
              {t('Finish and sign out')}
            </button>
          </article>
        )}
      </main>
    </div>
  );
}
