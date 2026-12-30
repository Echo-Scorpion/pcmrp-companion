import { useUiText } from '../interfaceLanguage';
import ExcelExport from '../ExcelExport';
import { UiFailure } from '../interfaceLanguage/issue';
import { dashboardWorkbook } from './dashboardWorkbook';
import { useContext, useEffect, useEffectEvent, useState } from 'react';
import { Archive, Copy, Pencil, Plus, RefreshCw } from 'lucide-react';
import type { SkillsMatrices, SkillsMatrixEdition } from '../generated/types.gen';
import { draftKey, LeanDraftContext, useLeanDraft } from '../leanDrafts';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { leanDateTime } from '../leanValues';
import { training } from '../skillsClient';
import type { Destination, TrainingProps } from '../SkillsTraining';
import { CoverageGrid, type RecordActions } from './CoverageGrid';
import { MatrixAppointments } from './MatrixAppointments';
import { MatrixEditor } from './MatrixEditor';
import { MatrixDashboard } from './MatrixDashboard';
import { TrainingAnalytics } from './TrainingAnalytics';
import { MatrixOutput } from './MatrixLabel';
import { MatrixScan } from './MatrixScan';
import { retireMatrix } from './matrixDraft';
import './matrices.css';

type Props = TrainingProps & RecordActions & { route: Destination<'matrices'> };

function OwnerDashboard({ owner, go }: TrainingProps) {
  const t = useUiText();
  // A saved library search (even an archived-only search) must not hide a training reminder.
  const [offset, page] = useState(0);
  const view = useLeanData(owner, training.matrices, { dashboard: true, owned_only: true, offset });
  const source = view.data;
  const alsoMine = source?.dashboard?.every(
    (row) =>
      !row.archived &&
      (row.supervisor_sid === owner.context.actor_sid ||
        row.second_supervisor_sid === owner.context.actor_sid),
  );
  return (
    <>
      <div className="lean-line">
        <h3>{t('Review training')}</h3>
        <button type="button" onClick={() => go({ view: 'matrices' })}>
          {t('All matrices')}
        </button>
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh list')}
        </button>
      </div>
      {!source ? (
        <LeanLoading {...view} />
      ) : !alsoMine ? (
        <LeanProblem
          message={t('Coverage is incomplete. Refresh the list or narrow the matrix search.')}
        />
      ) : (
        <>
          {source.items.length ? (
            <MatrixDashboard data={source} open={(id) => go({ view: 'matrices', id })} />
          ) : (
            <p>{t('No matrices match this page.')}</p>
          )}
          <LeanPager offset={offset} size={12} next={source.next_offset} onPage={page} />
        </>
      )}
    </>
  );
}

function Library({ owner, go }: TrainingProps) {
  const t = useUiText();
  const [query, change] = useLeanDraft(['matrices-list'], {
    search: '',
    archived: false,
    offset: 0,
  });
  const [dashboard, show] = useState(false);
  const [analytics, inspect] = useState(false);
  const coverage = dashboard && !query.archived;
  const view = useLeanData(
    owner,
    training.matrices,
    {
      ...query,
      ...(coverage ? { dashboard: true } : {}),
    },
    !analytics,
  );
  if (analytics) return <TrainingAnalytics owner={owner} go={go} close={() => inspect(false)} />;
  return (
    <>
      <div className="lean-line">
        <p>
          {t(
            'Save the people and skills you check together. Open a matrix to see current results.',
          )}
        </p>
        <button type="button" onClick={() => inspect(true)}>
          {t('Training analytics')}
        </button>
        {!query.archived && (
          <button type="button" aria-pressed={dashboard} onClick={() => show(!dashboard)}>
            {dashboard ? t('Saved matrices') : t('Training dashboard')}
          </button>
        )}
        <button
          type="button"
          className="lean-primary"
          onClick={() => go({ view: 'matrices', edit: 'new' })}
        >
          <Plus size={16} />
          {t('New matrix')}
        </button>
      </div>
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find a matrix by name or code')}
          <input
            type="search"
            maxLength={96}
            value={query.search}
            onChange={(e) => change({ ...query, search: e.target.value, offset: 0 })}
          />
        </label>
        <label>
          {t('Show matrices')}
          <select
            value={query.archived ? 'archived' : 'active'}
            onChange={(e) =>
              change({ ...query, archived: e.target.value === 'archived', offset: 0 })
            }
          >
            <option value="active">{t('Active')}</option>
            <option value="archived">{t('Archived')}</option>
          </select>
        </label>
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh list')}
        </button>
        <MatrixScan open={(id) => go({ view: 'matrices', id })} />
      </div>
      {!view.data ? (
        <LeanLoading {...view} />
      ) : (
        <>
          {!!view.data.items.length && coverage && owner.supervise && (
            <div className="lean-line">
              <p>
                {t(
                  'Export all matching matrices and staffing gaps by skill. For individual records, use Coverage & history.',
                )}
              </p>
              <ExcelExport
                source={view.data}
                title={t('Export the full training dashboard')}
                scope={t('All matching active matrices')}
                workbook={async (signal) => {
                  const active = () => {
                    signal.throwIfAborted();
                    if (!owner.valid() || !owner.supervise || !view.data)
                      throw new UiFailure(
                        'The dashboard changed or is incomplete. Refresh the matrix list and try again.',
                      );
                    return view.data;
                  };
                  const book = await dashboardWorkbook(
                    active(),
                    query,
                    async (offset) => {
                      active();
                      return training.matrices(
                        owner,
                        { search: query.search, archived: false, dashboard: true, offset },
                        signal,
                      );
                    },
                    signal,
                  );
                  active();
                  return book;
                }}
              />
            </div>
          )}
          {view.data.items.length && coverage ? (
            <MatrixDashboard data={view.data} open={(id) => go({ view: 'matrices', id })} />
          ) : view.data.items.length ? (
            <div className="lean-scroll">
              <table className="lean-table sm-library" aria-label={t('Saved matrices')}>
                <thead>
                  <tr>
                    <th>{t('Matrix')}</th>
                    <th>{t('Supervisor')}</th>
                    <th>{t('People')}</th>
                    <th>{t('Skills')}</th>
                    <th>{t('Last saved')}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.data.items.map((item) => (
                    <tr key={item.matrix_id}>
                      <th scope="row">
                        <button
                          className="lean-link"
                          type="button"
                          onClick={() => go({ view: 'matrices', id: item.matrix_id })}
                        >
                          {item.name}
                        </button>
                        <small>
                          {item.matrix_id} {t('· Version')} {item.version}
                        </small>
                      </th>
                      <td>
                        {item.supervisor_name ?? t('Name unavailable')}
                        {!item.supervisor_active && <small>{t('Reassignment needed')}</small>}
                        {item.second_supervisor_active != null && (
                          <small>
                            {item.second_supervisor_name ?? t('Name unavailable')}
                            {!item.second_supervisor_active && ' · ' + t('Reassignment needed')}
                          </small>
                        )}
                      </td>
                      <td>{item.people_count}</td>
                      <td>{item.skill_count}</td>
                      <td>{leanDateTime(item.recorded_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="lean-panel">
              {query.archived || query.search || query.offset
                ? t('No matrices match this page.')
                : t(
                    'Choose New matrix to set up your first team. Start with a few people and one skill. You can add more later.',
                  )}
            </p>
          )}
          <LeanPager
            offset={query.offset}
            size={12}
            next={view.data.next_offset}
            onPage={(offset) => change({ ...query, offset })}
          />
        </>
      )}
    </>
  );
}

function Definition({
  data,
  edition,
  history,
}: {
  data: SkillsMatrices;
  edition: SkillsMatrixEdition;
  history: boolean;
}) {
  const t = useUiText();
  const { definition: matrix } = edition;
  const people = new Map(data.people.map((p) => [p.employee_id, p.employee]));
  return (
    <details className="lean-panel sm-guide" open={history}>
      <summary>
        {history ? t('Saved people, skills and levels') : t('Level guide and version details')}
      </summary>
      <div className="lean-stack tight">
        <p>
          {t('Saved')} {leanDateTime(edition.recorded_at)} {t('by')}{' '}
          {edition.recorded_by_name ?? t('a Skills supervisor')} · {edition.matrix_id}
        </p>
        {matrix.copied_from && (
          <p>
            {t('Copied from')} {matrix.copied_from.matrix_id} {t('· Version')}{' '}
            {matrix.copied_from.version}
          </p>
        )}
        <p>
          {t('Default display ·')}{' '}
          {matrix.display === 'quadrants'
            ? t('Quarter circles')
            : matrix.display === 'percent'
              ? t('Percent of level 4')
              : t('Numbers')}
          {' · '}
          {t('Manual signatures')} {matrix.require_signatures ? t('required') : t('optional')}
        </p>
        {history && (
          <>
            <p>
              {t('Selected people ·')}{' '}
              {matrix.employees
                .map((id) =>
                  people.has(id) ? people.get(id) + ' (' + id + ')' : id + ' (unavailable)',
                )
                .join(', ')}
            </p>
            <p>
              {t('Required skills ·')}{' '}
              {matrix.skills
                .map(
                  (s) =>
                    s.skill +
                    ' (' +
                    s.skill_id +
                    ') · Level ' +
                    s.level +
                    ' · Minimum ' +
                    (s.minimum ?? matrix.employees.length),
                )
                .join(', ')}
            </p>
          </>
        )}
        {matrix.levels.map((text, i) => (
          <p key={i}>
            <b>
              {t('Level')} {i + 1}
            </b>{' '}
            · {text}
          </p>
        ))}
      </div>
    </details>
  );
}

function MatrixView({
  owner,
  go,
  route,
  initial,
  ...actions
}: Props & { initial: SkillsMatrices }) {
  const t = useUiText();
  const [data, update] = useState(initial);
  const [confirm, ask] = useState(false);
  const task = useLeanTask();
  const book = useContext(LeanDraftContext);
  const selected = data.selected;
  const active =
    !!selected && !selected.definition.archived && selected.version === selected.latest_version;
  function refresh() {
    if (!route.id || task.busy || confirm) return;
    void task.run(
      (signal) => training.matrices(owner, { matrix_id: route.id, version: route.version }, signal),
      update,
    );
  }
  const refreshDue = useEffectEvent(refresh);
  useEffect(() => {
    if (!active || route.version || task.busy || task.error || confirm) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') refreshDue();
    }, 60_000);
    const resume = () => {
      if (document.visibilityState === 'visible') refreshDue();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [active, route.version, task.busy, task.error, confirm, data]);
  if (
    !selected ||
    selected.matrix_id !== route.id ||
    selected.definition.matrix_id !== route.id ||
    (route.version && selected.version !== route.version)
  )
    return (
      <LeanProblem
        message={t('The selected matrix changed. Return to the list and open it again.')}
      />
    );
  const { definition: matrix, version, latest_version: latest } = selected;
  const current = version === latest;
  function visit(version?: string) {
    go({ view: 'matrices', id: route.id, version });
  }
  function edit(action: 'edit' | 'copy') {
    go({ view: 'matrices', id: route.id, edit: action, version });
  }
  const draft =
    book &&
    ['edit', 'copy'].some((mode) =>
      book.values.has(draftKey(book.scope, ['skills-matrix', mode, matrix.matrix_id])),
    );
  function archive(source: SkillsMatrixEdition) {
    if (!confirm || !active || task.busy || draft) return;
    void task.run(
      (signal) => training.matrix(owner, retireMatrix(source), signal),
      () => {
        go({
          view: 'matrices',
          id: source.matrix_id,
          notice: 'Matrix archived. Training records are unchanged.',
        });
      },
    );
  }
  return (
    <>
      <section className="lean-stack tight">
        <div className="lean-line">
          <h3>
            {matrix.name}
            {matrix.archived ? ' ' + t('· Archived') : ''}
          </h3>
          <div className="lean-actions">
            {active && (
              <button type="button" disabled={task.busy || confirm} onClick={refresh}>
                <RefreshCw size={16} />
                {t('Refresh coverage')}
              </button>
            )}
            {active && (
              <button type="button" disabled={task.busy || confirm} onClick={() => edit('edit')}>
                <Pencil size={16} />
                {t('Edit matrix')}
              </button>
            )}
            {current && (
              <button type="button" disabled={task.busy || confirm} onClick={() => edit('copy')}>
                <Copy size={16} />
                {t('Copy matrix')}
              </button>
            )}
            {current && matrix.archived && (
              <button type="button" disabled={task.busy || confirm} onClick={() => edit('edit')}>
                {t('Restore matrix')}
              </button>
            )}
            {active && !task.error && (
              <button
                type="button"
                disabled={task.busy || confirm}
                onClick={() =>
                  go({
                    view: 'assign',
                    matrix: {
                      matrix_id: matrix.matrix_id,
                      version,
                      name: matrix.name,
                      employees: matrix.employees,
                    },
                  })
                }
              >
                {t('Assign a course to this matrix')}
              </button>
            )}
          </div>
        </div>
        {matrix.description && <p className="skills-evidence">{matrix.description}</p>}
        <div className="lean-line">
          <p>
            {t('Supervisor ·')} {selected.supervisor_name ?? t('Name unavailable')} ·{' '}
            {matrix.second_supervisor_sid && (
              <>
                {t('Second supervisor ·')}{' '}
                {selected.second_supervisor_name ?? t('Name unavailable')} ·{' '}
              </>
            )}
            {matrix.employees.length} {t('people ·')} {matrix.skills.length} {t('skills')}
          </p>
          <div className="lean-actions">
            {version !== '1' && (
              <button
                type="button"
                disabled={task.busy || confirm}
                onClick={() => visit(String(BigInt(version) - 1n))}
              >
                {t('Previous version')}
              </button>
            )}
            <span>
              {t('Version')} {version} {t('of')} {latest}
            </span>
            {!current && BigInt(version) + 1n < BigInt(latest) && (
              <button type="button" onClick={() => visit(String(BigInt(version) + 1n))}>
                {t('Next version')}
              </button>
            )}
            {!current && (
              <button type="button" onClick={() => visit()}>
                {t('Current matrix')}
              </button>
            )}
          </div>
        </div>
        {active && !selected.supervisor_active && (
          <p className="lean-caution" role="alert">
            {t(
              'This supervisor no longer has Skills access. Edit the matrix to choose someone else.',
            )}
          </p>
        )}
        {active && matrix.second_supervisor_sid && !selected.second_supervisor_active && (
          <p className="lean-caution" role="alert">
            {t(
              'The second supervisor no longer has Skills access. Replace or remove them before saving.',
            )}
          </p>
        )}
        {!active && (
          <p className="lean-note">
            {t(
              'This version shows saved selections. Open an active matrix for current results. Training history stays on each personal record.',
            )}
          </p>
        )}
        <Definition data={data} edition={selected} history={!active} />
      </section>
      {task.error && <LeanProblem message={task.error} />}
      {active && !task.error && (
        <>
          <small role="status">
            {task.busy
              ? t('Checking the shared record…')
              : t('Coverage checked') +
                ' ' +
                leanDateTime(data.checked_at) +
                (' ' + t('· Refreshes every minute while visible.'))}
          </small>
          <MatrixAppointments
            key={selected.matrix_id + version}
            owner={owner}
            data={data}
            refresh={refresh}
          />
          <CoverageGrid key={version} owner={owner} data={data} {...actions} />
          <MatrixOutput owner={owner} edition={selected} />
          {draft && (
            <p className="lean-note">
              {t('Finish or discard your unsaved edit or copy before archiving.')}
            </p>
          )}
          <div className="lean-actions">
            <button
              type="button"
              disabled={task.busy || !!draft || confirm}
              onClick={() => ask(true)}
            >
              <Archive size={16} />
              {t('Archive matrix')}
            </button>
          </div>
        </>
      )}
      {confirm && (
        <section className="lean-panel lean-stack tight">
          <h3>
            {t('Archive')} {matrix.name}?
          </h3>
          <p>
            {t('This hides version')} {version}{' '}
            {t(
              'from the active list. All versions, targets and assessments remain available. Restore this matrix to use the same QR code again, or copy it to start a separate one.',
            )}
          </p>
          <div className="lean-actions">
            <button
              type="button"
              disabled={task.busy}
              onClick={() => {
                ask(false);
                task.clearError();
              }}
            >
              {t('Keep active')}
            </button>
            <button
              type="button"
              disabled={task.busy || !!task.error}
              onClick={() => archive(selected)}
            >
              {t('Confirm archive')}
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function Details(props: Props) {
  const t = useUiText();
  const { route, owner, go } = props;
  const view = useLeanData(owner, training.matrices, {
    matrix_id: route.id,
    edit: !!route.edit,
    version: route.edit ? undefined : route.version,
  });
  if (!view.data) return <LeanLoading {...view} />;
  if (route.edit) {
    if ((route.id ?? null) !== (view.data.selected?.matrix_id ?? null))
      return (
        <LeanProblem
          message={t('The selected matrix is unavailable. Return to the list and refresh.')}
        />
      );
    return (
      <MatrixEditor owner={owner} route={route} go={go} data={view.data} reload={view.reload} />
    );
  }
  return <MatrixView {...props} initial={view.data} />;
}

export default function NamedMatrices(props: Props) {
  const t = useUiText();
  if (!props.owner.supervise) return null;
  const { route, go } = props;
  if (route.owned && !route.id && !route.edit) return <OwnerDashboard {...props} />;
  if (!route.id && !route.edit) return <Library {...props} />;
  return (
    <>
      <div>
        <button type="button" className="lean-link" onClick={() => go({ view: 'matrices' })}>
          {t('All matrices')}
        </button>
      </div>
      <Details {...props} />
    </>
  );
}
