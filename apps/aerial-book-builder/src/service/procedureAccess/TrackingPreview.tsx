import type { SopTrackingReview } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { cadence, formatDate } from '../tasks/taskDisplay';
import { readerLabels } from './rules';

export function TrackingPreview({ plan }: { plan: SopTrackingReview }) {
  const t = useUiText();
  const labels = readerLabels(plan.workers);
  const s = {
    through: null,
    repeat: 'once' as const,
    every: 1,
    zone: 'America/Chicago',
    remind_minutes: 30,
    ...plan.schedule,
  };
  return (
    <section className="task-schedule-note lean-stack tight">
      <h4>{t('Proposed checks')}</h4>
      <p>{t('The final approval creates these checks in Track tasks.')}</p>
      <strong>
        {cadence(s, t)} · {formatDate(s.first_on)}
        {s.through && ' – ' + formatDate(s.through)} · {s.due_time} · {s.zone}
      </strong>
      <span>
        {t('Show “Due soon” on this board')} ·{' '}
        {s.remind_minutes === 0
          ? t('At the deadline')
          : t('{minutes} minutes before').replace('{minutes}', String(s.remind_minutes))}
      </span>
      {s.zone !== 'UTC' && (
        <small>{t('A skipped hour moves forward. A repeated hour uses the first time.')}</small>
      )}
      <ul>
        {plan.workers.map(({ sid }) => (
          <li key={sid}>
            <bdi>{labels.get(sid)}</bdi> · {plan.checks_per_worker}{' '}
            {plan.checks_per_worker === 1 ? t('check') : t('checks')}
          </li>
        ))}
      </ul>
      {plan.instruction && <p dir="auto">{plan.instruction}</p>}
    </section>
  );
}
