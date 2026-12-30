import { formatUi } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import type { LeanOwner } from '../leanClient';
import { LeanPrint } from '../LeanShared';
import { CardSize, QrFaces, type CutSize } from '../procedurePaper/QrFaces';
import { operationText } from '../procedureWork';
import type { TaskDetail } from './taskClient';
import { mayPrintCard, verifyTaskCard } from './taskCardPrint';
import { cadence, dueLabel, formatDate, taskCode } from './taskDisplay';

type CardProps = { detail: TaskDetail; series: boolean; size: CutSize };

function Faces({ detail, series, size }: CardProps) {
  const { item, cards } = detail;
  const time = series
    ? cadence(item.schedule) + ' · ' + item.schedule.due_time + ' ' + item.schedule.zone
    : dueLabel(item);
  return (
    <QrFaces
      size={size}
      cards={cards}
      code={taskCode(item, series)}
      grid={series ? detail.series_grid : detail.grid}
      footer={(passed) =>
        passed ? (
          <>
            {cards
              ? 'Show this side only after a saved pass.'
              : 'Show green only after a saved pass.'}
            <br />
            {series
              ? cards
                ? 'Turn back to pending before the next check.'
                : 'Turn back to red before the next check.'
              : 'Return this card after this check.'}
          </>
        ) : (
          <>
            Open Track tasks. Check the date and employee.
            <br />
            {cards ? 'Keep this side out' : 'Keep red'} for missed work or a failed check. Ask a
            supervisor for help.
          </>
        )
      }
    >
      <h3>{item.title}</h3>
      <p>
        <b>{item.station}</b> · {series ? 'Usual worker' : 'Assigned to'}{' '}
        {(series ? item.original_worker : item.worker).name}
      </p>
      <p className="task-card-time">{time}</p>
      {series && item.schedule.through && (
        <p>
          {formatDate(item.schedule.first_on)} – {formatDate(item.schedule.through)}
        </p>
      )}
      <p>
        {item.procedure_id} · Revision {item.revision}
      </p>
      <p>
        {item.job} · {operationText(item.operation, item.operation_id)}
        {item.serial && ' · Serial ' + item.serial}
      </p>
      {item.instruction && (
        <p>
          <b>{item.instruction}</b>
        </p>
      )}
    </QrFaces>
  );
}

export default function TaskCards({
  detail,
  owner,
  close,
}: {
  detail: TaskDetail;
  owner: LeanOwner;
  close: () => void;
}) {
  const t = useUiText();
  const { item } = detail;
  const repeats = item.schedule.repeat !== 'once';
  const [series, setSeries] = useState(repeats);
  const [size, setSize] = useState<CutSize>('large');
  if (!mayPrintCard(owner, detail)) return null;
  const faces = <Faces detail={detail} series={series} size={size} />;
  return (
    <div className="lean-stack">
      <div className="lean-line">
        <h3>{t('Two-sided Kamishibai card')}</h3>
        <button type="button" onClick={close}>
          {t('Back to task')}
        </button>
      </div>
      <div className="lean-toolbar">
        {repeats && (
          <label>
            {t('Card for')}
            <select
              value={series ? 'series' : 'date'}
              onChange={(e) => setSeries(e.target.value === 'series')}
            >
              <option value="series">{t('Every check in this series')}</option>
              <option value="date">
                {t('Only')} {item.due_on}
              </option>
            </select>
          </label>
        )}
        <CardSize size={size} change={setSize} />
        <LeanPrint owner={owner} verify={(signal) => verifyTaskCard(owner, detail, series, signal)}>
          {faces}
        </LeanPrint>
      </div>
      <p className="lean-note">
        {t(
          'Print on Letter at 100% with color, both sides and flip on the long edge. Cut around the border.',
        )}{' '}
        {formatUi(t('Start with {face} facing out.'), {
          face: detail.cards ? t('the pending side') : t('red'),
        })}{' '}
        {t('A scan only finds work. Check the live assignment before each use.')}
      </p>
      <div className="lean-preview">{faces}</div>
    </div>
  );
}
