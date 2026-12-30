import { useUiText } from '../interfaceLanguage';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import ExcelExport from '../ExcelExport';
import { AuditDownload } from './AuditDownload';
import type { SopInsights } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { LeanPager } from '../LeanShared';
import { operationText } from '../procedureWork';
import { formatDate, formatTime } from '../tasks/taskDisplay';
import {
  entryKey,
  groupRows,
  isRecord,
  labels,
  matches,
  oldestFirst,
  outcome,
  person,
  selectRows,
  tally,
  type By,
  type Entry,
  type Metric,
  type Scope,
  type Selection,
} from './report';
import { exportReport, groupTitles, type View } from './workbook';

export type DashboardView = View & { schedule?: boolean; summaryOffset?: number; offset?: number };

type Props = {
  owner: LeanOwner;
  data: SopInsights;
  scope: Scope;
  view: DashboardView;
  change: (next: DashboardView) => void;
  inspect: (entry: Entry) => void;
};
const size = 20;
const work: Metric[] = [
  'runs',
  'successful',
  'failed',
  'critical',
  'holds',
  'resolved',
  'reads',
  'feedback',
  'unanswered',
];
const schedule: Metric[] = [
  'checks',
  'onTime',
  'late',
  'missed',
  'overdue',
  'unstarted',
  'pending',
  'cancelled',
];
const shortcuts: Metric[] = ['holds', 'overdue', 'unanswered', 'critical'];
const urgent = new Set<Metric>(['holds', 'overdue', 'unanswered']);

function pageAt(total: number, start = 0) {
  const offset = Math.min(start, Math.max(0, Math.ceil(total / size) - 1) * size);
  return { size, offset, next: offset + size < total ? offset + size : null };
}

type Results = Pick<Props, 'view' | 'change'> & { rows: Entry[] };

function Summary({ view, change, rows }: Results) {
  const t = useUiText();
  const columns = view.schedule ? schedule : work;
  const counts = tally(rows);
  const groups = groupRows(rows, view.by, t).filter(
    (group) =>
      group.counts[columns[0]] || (!view.schedule && (group.counts.reads || group.counts.feedback)),
  );
  const page = pageAt(groups.length, view.summaryOffset);
  function drill(selected: Selection) {
    change({ ...view, selected, offset: 0 });
  }
  function cells(total: typeof counts, group?: (typeof groups)[number]) {
    return columns.map((metric) => (
      <td key={metric}>
        {total[metric] ? (
          <button
            type="button"
            className="lean-link"
            data-urgent={urgent.has(metric)}
            aria-label={[group?.name || t('Total'), group?.note, t(labels[metric]), total[metric]]
              .filter(Boolean)
              .join(' · ')}
            onClick={() => drill(group ? { by: view.by, key: group.key, metric } : { metric })}
          >
            {total[metric]}
          </button>
        ) : (
          <span className="lean-muted">0</span>
        )}
      </td>
    ));
  }
  return (
    <>
      <div className="insight-priorities" aria-label={t('Review activity')}>
        {shortcuts.map((metric) => (
          <button
            type="button"
            key={metric}
            disabled={!counts[metric]}
            data-urgent={urgent.has(metric)}
            onClick={() => drill({ metric })}
          >
            <strong>{counts[metric]}</strong>
            <span>{t(labels[metric])}</span>
            {counts[metric] > 0 && <ArrowRight size={16} aria-hidden />}
          </button>
        ))}
      </div>
      <div className="lean-line">
        <div className="lean-actions" role="group" aria-label={t('Compare activity')}>
          <button
            type="button"
            aria-pressed={!view.schedule}
            onClick={() => change({ ...view, schedule: false, summaryOffset: 0 })}
          >
            {t('Runs and feedback')}
          </button>
          <button
            type="button"
            aria-pressed={!!view.schedule}
            onClick={() => change({ ...view, schedule: true, summaryOffset: 0 })}
          >
            {t('Scheduled checks')}
          </button>
        </div>
        <label className="insight-group">
          {t('Group by')}
          <select
            value={view.by}
            onChange={(event) =>
              change({ ...view, by: event.target.value as By, summaryOffset: 0 })
            }
          >
            {Object.entries(groupTitles).map(([key, title]) => (
              <option key={key} value={key}>
                {t(title)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="lean-stack tight">
        <p>
          {view.schedule
            ? t(
                'Missed deadlines include late finishes and checks still overdue. Never started counts only overdue checks.',
              )
            : t(
                'A failed run stays in the count after the hold is resolved. Critical failures count runs with at least one critical step failed.',
              )}
        </p>
        {(view.by === 'account' || view.by === 'operator') && (
          <small>
            {view.schedule
              ? t('Scheduled dates use the assigned account.')
              : view.by === 'operator'
                ? t(
                    'An entered operator is shown with the signer. Other entries use the signed account.',
                  )
                : t('Activity uses the account that signed the record.')}
          </small>
        )}
        {!groups.length ? (
          <p className="lean-note">
            {view.schedule
              ? t('No scheduled dates match. Open Runs and feedback to see the recorded activity.')
              : t('No recorded activity matches. Open Scheduled checks to see the planned dates.')}
          </p>
        ) : (
          <>
            <small>{t('Choose a count to see its evidence. Totals include every page.')}</small>
            <div
              className="lean-scroll insight-totals"
              tabIndex={0}
              role="region"
              aria-label={t('Activity totals')}
            >
              <table className="lean-table">
                <thead>
                  <tr>
                    <th scope="col">{t(groupTitles[view.by])}</th>
                    {columns.map((metric) => (
                      <th scope="col" key={metric}>
                        {t(labels[metric])}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="insight-all">
                    <th scope="row">{t('Total')}</th>
                    {cells(counts)}
                  </tr>
                  {groups.slice(page.offset, page.offset + size).map((group) => (
                    <tr key={group.key}>
                      <th scope="row">
                        {group.name}
                        {group.note && <small>{group.note}</small>}
                      </th>
                      {cells(group.counts, group)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <LeanPager {...page} onPage={(summaryOffset) => change({ ...view, summaryOffset })} />
          </>
        )}
      </div>
    </>
  );
}

function Entries({ view, change, rows, inspect }: Results & Pick<Props, 'inspect'>) {
  const t = useUiText();
  const page = pageAt(rows.length, view.offset);
  return (
    <>
      <div className="lean-scroll">
        <table className="lean-table insight-entries" aria-label={t('Matching evidence')}>
          <thead>
            <tr>
              <th scope="col">{t('Result')}</th>
              <th scope="col">{t('Instruction')}</th>
              <th scope="col">{t('Station and work')}</th>
              <th scope="col">
                {rows[0] && isRecord(rows[0]) ? t('Signed by') : t('Assigned to')}
              </th>
              <th scope="col">{t('Evidence')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(page.offset, page.offset + size).map((row) => (
              <tr key={entryKey(row)}>
                <td>
                  <strong
                    className={
                      matches(row, 'holds') || matches(row, 'overdue') ? 'lean-alert' : undefined
                    }
                  >
                    {outcome(row, t)}
                  </strong>
                  <small>
                    {isRecord(row)
                      ? new Date(row.recorded_at).toISOString().slice(0, 16).replace('T', ' ') +
                        ' UTC'
                      : t('Due') +
                        ' ' +
                        formatDate(row.due_on) +
                        ' · ' +
                        formatTime(row.due_at, row.zone)}
                  </small>
                  {!isRecord(row) && row.failed_count > 0 && (
                    <small>
                      {t('Failed attempts ·')} {row.failed_count}
                    </small>
                  )}
                  {isRecord(row) && row.critical_failed.length > 0 && (
                    <small>
                      {t('Critical steps ·')} {row.critical_failed.join(', ')}
                    </small>
                  )}
                </td>
                <td>
                  {row.title}
                  <small>
                    {row.procedure_id} {t('· Rev')} {row.revision}
                  </small>
                </td>
                <td>
                  {row.station}
                  <small>
                    {[row.job, operationText(row.operation, row.operation_id), row.serial]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </td>
                <td>
                  {person(row).name}
                  {isRecord(row) && row.operator_name && (
                    <small>
                      {t('Operator ·')} {row.operator_name}
                    </small>
                  )}
                  {isRecord(row) && row.assignee && !row.resolved_at && (
                    <small>
                      {t('Follow-up ·')} {row.assignee.name}
                    </small>
                  )}
                </td>
                <td>
                  <button type="button" onClick={() => inspect(row)}>
                    {isRecord(row) ? t('Open record') : t('Open check')}
                  </button>
                  <small>{entryKey(row)}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <LeanPager {...page} onPage={(offset) => change({ ...view, offset })} />
    </>
  );
}

export function ReportResults({ data, scope, owner, view, change, inspect }: Props) {
  const t = useUiText();
  const all = [...data.records, ...data.dates];
  const rows = selectRows(all, view, view.selected);
  const accounts = new Map(all.map(person).map((employee) => [employee.sid, employee.name]));
  const people = Array.from(accounts).sort((a, b) => a[1].localeCompare(b[1]));
  const names = new Map<string, number>();
  for (const [, name] of people) names.set(name, (names.get(name) ?? 0) + 1);
  const selected = view.selected;
  const label = selected?.by ? groupRows(rows, selected.by, t)[0] : undefined;
  const source = JSON.stringify([data.now, scope, view.sid, view.search, view.by, view.selected]);
  return (
    <>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find in these results')}
          <input
            type="search"
            value={view.search}
            maxLength={96}
            placeholder={t('Title, operator, job, serial or ID')}
            onChange={(event) =>
              change({ ...view, search: event.target.value, offset: 0, summaryOffset: 0 })
            }
          />
        </label>
        <label>
          {t('Signed or assigned account')}
          <select
            value={view.sid}
            onChange={(event) =>
              change({ ...view, sid: event.target.value, offset: 0, summaryOffset: 0 })
            }
          >
            <option value="">{t('All accounts')}</option>
            {view.sid && !accounts.has(view.sid) && (
              <option value={view.sid}>{t('No longer in results')}</option>
            )}
            {people.map(([sid, name]) => (
              <option key={sid} value={sid}>
                {name}
                {names.get(name)! > 1 && ' · ' + sid}
              </option>
            ))}
          </select>
        </label>
        <ExcelExport
          key={source}
          source={source}
          disabled={!rows.length}
          scope={
            selected ? t(labels[selected.metric]) : t('All filtered activity and scheduled checks')
          }
          title={
            selected
              ? t('Save every matching entry across all pages')
              : t('Save all filtered activity and scheduled checks')
          }
          workbook={(signal, progress) => exportReport(owner, scope, data, view, signal, progress)}
        />
        <AuditDownload
          key={'csv:' + source}
          owner={owner}
          scope={scope}
          data={data}
          view={view}
          disabled={!rows.length}
        />
      </div>
      <div className="audit-views" role="group" aria-label={t('Activity views')}>
        {(
          [
            [undefined, t('Summary')],
            ['runs', t('Run history')],
            ['failed', t('Failed runs only')],
            ['missed', t('Missed checks')],
          ] as const
        ).map(([metric, name]) => (
          <button
            type="button"
            key={metric ?? 'summary'}
            aria-pressed={metric === selected?.metric && !selected?.by}
            onClick={() =>
              change({
                ...view,
                selected: metric ? { metric } : undefined,
                offset: 0,
                summaryOffset: 0,
              })
            }
          >
            {name}
          </button>
        ))}
      </div>
      {selected && (
        <div className="lean-line">
          <div>
            <h3>
              {[t(labels[selected.metric]), label?.name, label?.note].filter(Boolean).join(' · ')} (
              {rows.length})
            </h3>
            {rows.length > 1 && oldestFirst.has(selected.metric) && (
              <small>{t('Oldest outstanding work first')}</small>
            )}
          </div>
          <button type="button" onClick={() => change({ ...view, selected: undefined, offset: 0 })}>
            <ArrowLeft size={16} /> {t('Back to summary')}
          </button>
        </div>
      )}
      {!rows.length ? (
        <div className="lean-stack tight">
          <p className="lean-note">
            {!all.length
              ? t(
                  'No activity or scheduled dates for this range. Try more days or clear the station and instruction ID.',
                )
              : t('No matching entries. Clear the search or choose another group.')}
          </p>
          {(view.search || view.sid) && (
            <div>
              <button
                type="button"
                onClick={() =>
                  change({ ...view, search: '', sid: '', offset: 0, summaryOffset: 0 })
                }
              >
                {t('Clear search and account')}
              </button>
            </div>
          )}
        </div>
      ) : selected ? (
        <Entries view={view} change={change} rows={rows} inspect={inspect} />
      ) : (
        <Summary view={view} change={change} rows={rows} />
      )}
    </>
  );
}
