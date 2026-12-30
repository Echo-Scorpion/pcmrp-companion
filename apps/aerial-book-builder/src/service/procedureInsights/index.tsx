import { useUiText } from '../interfaceLanguage';
import { useId, useState } from 'react';
import { timeLabel } from '../sopAuthor';
import { elapsed } from '../sopActivity';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import type { LeanOwner } from '../leanClient';
import type { SopInsightRecord } from '../generated/types.gen';
import { useLeanDraft } from '../leanDrafts';
import { useLeanData } from '../leanHooks';
import { leanCode, leanDateTime, leanId, leanIdHint } from '../leanValues';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { RecordRow } from '../ProcedureReview';
import { SopColorButton } from '../SopColors';
import TaskView from '../tasks/TaskView';
import { authorized, readEvidence, readLinkedTask, readReport } from './service';
import { isRecord, type Entry, type Scope } from './report';
import { ReportResults, type DashboardView } from './ReportResults';
import './report.css';

type Props = {
  owner: LeanOwner;
  back: () => void;
  open: (id: string, revision: string) => void;
};
const initial: DashboardView = { by: 'station', search: '', sid: '' };

function LinkedCheck({
  row,
  owner,
  close,
}: {
  row: SopInsightRecord;
  owner: LeanOwner;
  close: (message?: string) => void;
}) {
  const t = useUiText();
  const check = useLeanData(owner, readLinkedTask, row);
  if (!check.data) return <LeanLoading error={check.error} reload={check.reload} />;
  return (
    <>
      <p className="lean-note">
        {t('Find')} {row.record_id}{' '}
        {t('in Task history for this attempt’s results and any attached photo.')}
        {check.data.next_offset !== null &&
          ' ' + t('Choose Next in Task history to see earlier attempts.')}
      </p>
      <TaskView owner={owner} detail={check.data} saved={close} />
    </>
  );
}

function Evidence({
  owner,
  row,
  open,
  close,
}: Omit<Props, 'back'> & {
  row: Entry;
  close: (message?: string) => void;
}) {
  const t = useUiText();
  const detail = useLeanData(owner, readEvidence, row);
  const [linked, showLinked] = useState(false);
  const run =
    detail.data && 'entry' in detail.data && detail.data.entry.action === 'run'
      ? detail.data
      : undefined;
  const duration = run ? elapsed(run.entry) : null;
  return (
    <>
      <LeanHeading title={isRecord(row) ? t('Activity record') : t('Scheduled check')}>
        <button type="button" onClick={() => close()}>
          <ArrowLeft size={16} /> {t('Back to results')}
        </button>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack">
        {!detail.data ? (
          <LeanLoading error={detail.error} reload={detail.reload} />
        ) : 'entry' in detail.data ? (
          <>
            <div>
              <h3>{row.title}</h3>
              <small>
                {row.procedure_id} · {row.station}
                {row.task_id && ' · ' + row.task_id + ' ' + t('due') + ' ' + row.due_on}
              </small>
            </div>
            {run && isRecord(row) && (
              <dl className="audit-proof">
                <div>
                  <dt>{t('Complied')}</dt>
                  <dd>{row.failed.length || row.stopped ? t('No') : t('Yes')}</dd>
                </div>
                <div>
                  <dt>{t('Passed steps')}</dt>
                  <dd>
                    {run.entry.answers
                      .filter((a) => !row.failed.includes(a.step))
                      .map((a) => a.step)
                      .join(', ') || '—'}
                  </dd>
                </div>
                <div>
                  <dt>{t('Failed steps')}</dt>
                  <dd>{row.failed.join(', ') || '—'}</dd>
                </div>
                <div>
                  <dt>{t('Planned time')}</dt>
                  <dd>{run.planned ? timeLabel(run.planned) : '—'}</dd>
                </div>
                <div>
                  <dt>{t('Actual time')}</dt>
                  <dd>{duration === null ? '—' : timeLabel(duration)}</dd>
                </div>
              </dl>
            )}
            {isRecord(row) && row.task_id && (
              <div className="lean-actions">
                <button
                  type="button"
                  onClick={() => {
                    if (linked) detail.reload();
                    showLinked(!linked);
                  }}
                >
                  {linked ? t('Back to signed record') : t('Open linked check and photos')}
                </button>
              </div>
            )}
            {linked && isRecord(row) ? (
              <LinkedCheck owner={owner} row={row} close={close} />
            ) : (
              <RecordRow
                owner={owner}
                id={row.procedure_id}
                entry={detail.data.entry}
                open={(revision) => open(row.procedure_id, revision)}
                refresh={() => close(t('Activity updated. The results below are refreshed.'))}
              />
            )}
          </>
        ) : (
          <>
            <div className="lean-actions">
              <button type="button" onClick={() => open(row.procedure_id, row.revision)}>
                {t('Open original instruction')}
              </button>
            </div>
            <TaskView owner={owner} detail={detail.data.detail} saved={close} />
          </>
        )}
      </div>
    </>
  );
}

function Dashboard({ owner, back, open }: Props) {
  const t = useUiText();
  const [scope, apply] = useLeanDraft<Scope>(['sop-insights-range'], {});
  const [edit, change] = useState<Scope>();
  const [view, show] = useState(initial);
  const [chosen, inspect] = useState<Entry>();
  const [notice, announce] = useState('');
  const report = useLeanData(owner, readReport, scope);
  const id = useId();
  const data = report.data;
  const values = edit ?? {
    ...scope,
    start_date: scope.start_date ?? data?.start_date,
    end_date: scope.end_date ?? data?.end_date,
  };
  const from = values.start_date ?? '';
  const to = values.end_date ?? '';
  const instruction = leanCode(values.procedure_id ?? '');
  const invalid =
    instruction && !leanId.test(instruction)
      ? leanIdHint
      : !from !== !to || from > to
        ? t('Choose both dates, starting with the earlier day.')
        : '';
  function run(next: Scope) {
    change(undefined);
    show({ ...initial, by: view.by });
    announce('');
    apply(next);
    report.reload();
  }
  if (chosen)
    return (
      <Evidence
        owner={owner}
        row={chosen}
        open={open}
        close={(message) => {
          inspect(undefined);
          announce(message ?? '');
          report.reload();
        }}
      />
    );
  const options = data ? [...data.records, ...data.dates] : [];
  const stations = Array.from(new Set(options.map((row) => row.station))).sort();
  const instructions = new Map(options.map((row) => [row.procedure_id, row.title]));
  return (
    <>
      <LeanHeading
        title={t('Activity dashboard')}
        back={back}
        help={t(
          'Start with open holds or overdue checks. Choose any count to find the signed activity or scheduled date behind it. A resolved hold still counts as a failed run.',
        )}
      >
        <button
          type="button"
          onClick={() => {
            announce('');
            report.reload();
          }}
          disabled={!!edit}
        >
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack sop-insights">
        <form
          className="lean-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid)
              run({
                ...(data?.audit_ready ? { paged: true } : {}),
                start_date: from || undefined,
                end_date: to || undefined,
                station: values.station?.trim() || undefined,
                procedure_id: instruction || undefined,
              });
          }}
        >
          <label>
            {t('First day')}
            <input
              type="date"
              min="2000-01-01"
              max="2199-12-31"
              value={from}
              onChange={(event) => change({ ...values, start_date: event.target.value })}
            />
          </label>
          <label>
            {t('Last day')}
            <input
              type="date"
              min="2000-01-01"
              max="2199-12-31"
              value={to}
              onChange={(event) => change({ ...values, end_date: event.target.value })}
            />
          </label>
          <label>
            {t('Station')}
            <input
              list={id + '-stations'}
              value={values.station ?? ''}
              placeholder={t('All stations')}
              maxLength={96}
              onChange={(event) => change({ ...values, station: event.target.value })}
            />
          </label>
          <datalist id={id + '-stations'}>
            {stations.map((station) => (
              <option key={station} value={station} />
            ))}
          </datalist>
          <label>
            {t('Instruction ID')}
            <input
              list={id + '-instructions'}
              maxLength={31}
              value={values.procedure_id ?? ''}
              placeholder={t('All instructions')}
              onChange={(event) => change({ ...values, procedure_id: event.target.value })}
            />
          </label>
          <datalist id={id + '-instructions'}>
            {Array.from(instructions, ([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </datalist>
          <button type="submit" className="lean-primary" disabled={!!invalid}>
            {t('Apply filters')}
          </button>
          <button
            type="button"
            onClick={() => run({})}
            title={t('Reset all filters and show the last 30 days')}
          >
            {t('Last 30 days')}
          </button>
          <button
            type="button"
            disabled={!!instruction && !leanId.test(instruction)}
            onClick={() =>
              run({
                full_history: true,
                station: values.station?.trim() || undefined,
                procedure_id: instruction || undefined,
              })
            }
          >
            {t('Entire history')}
          </button>
        </form>
        <LeanProblem message={invalid} />
        {edit ? (
          <div className="lean-actions">
            {t('Apply filters to update the report.')}
            <button type="button" onClick={() => change(undefined)}>
              {t('Undo changes')}
            </button>
          </div>
        ) : !data ? (
          <LeanLoading error={report.error} reload={report.reload} />
        ) : (
          <>
            {notice && (
              <p role="status" className="lean-confirm">
                {notice}
              </p>
            )}
            <small>
              {t('Activity uses UTC. Each scheduled check uses its station’s due date. Updated')}{' '}
              {leanDateTime(data.now)} {t('local time.')}
            </small>
            <ReportResults
              owner={owner}
              scope={scope}
              data={data}
              view={view}
              change={show}
              inspect={inspect}
            />
          </>
        )}
      </div>
    </>
  );
}

export default function ProcedureInsights(props: Props) {
  const t = useUiText();
  return authorized(props.owner) ? (
    <Dashboard {...props} />
  ) : (
    <div className="lean-body lean-stack">
      <LeanProblem message={t('Reopen Procedures with supervisor access.')} />
      <div>
        <button type="button" onClick={props.back}>
          {t('Back to Procedures')}
        </button>
      </div>
    </div>
  );
}
