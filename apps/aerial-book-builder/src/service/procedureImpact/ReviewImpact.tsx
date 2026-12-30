import { formatUi } from '../interfaceLanguage/issue';
import { useUiText, type UiKey } from '../interfaceLanguage';
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ArrowRight, ClipboardCheck, RefreshCw, X } from 'lucide-react';
import { CompanyNavigation, type CompanyTarget } from '../companyLinks';
import type { ProcedureSummary, SopImpact } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { formatDate, formatTime } from '../tasks/taskDisplay';
import {
  areaOrder,
  areas,
  currentPage,
  followup,
  offsetFields,
  taskState,
  type Area,
  type Offsets,
} from './impact';
import './impact.css';

const caption: Record<Area, UiKey> = {
  parents:
    'Review these instructions before changing a linked step. Each one keeps the revision it was written for.',
  copies:
    'Check the location of every tracked copy. A copy marked Issued may still be waiting to go up. Ordinary printouts do not appear here.',
  tasks:
    'These checks still point to earlier steps. Open the exact date before deciding whether to complete it or reschedule.',
  training:
    'Each row is one active skill target. An employee can have more than one. Check the current record before assigning retraining.',
  courses:
    'These assignments still have an unfinished lesson on an earlier revision. Review replacements in Skills. Finished attempts stay in history.',
};
const empty: Record<Area, UiKey> = {
  parents: 'No current instruction or latest draft links to an earlier revision.',
  copies: 'No active tracked copies refer to an earlier revision.',
  tasks: 'No unfinished checks on earlier revisions are visible to you.',
  training: 'No active skill targets are linked to this instruction.',
  courses: 'No assigned learner has an open lesson on an earlier revision.',
};
type Open = (to: CompanyTarget) => void;

function Action({
  title,
  state,
  children,
  to,
  go,
  text,
  urgent,
}: {
  title: string;
  state: string;
  children: ReactNode;
  to: CompanyTarget;
  go: Open;
  text: string;
  urgent?: boolean;
}) {
  const navigation = useContext(CompanyNavigation);
  const details = useId();
  return (
    <li>
      <div>
        <strong>{title}</strong>
        <div id={details}>{children}</div>
        <span data-urgent={urgent}>{state}</span>
      </div>
      {navigation?.enabled.includes(to.page) && (
        <button
          type="button"
          onClick={() => go(to)}
          aria-label={text + ' · ' + title}
          aria-describedby={details}
        >
          {text} <ArrowRight size={15} aria-hidden />
        </button>
      )}
    </li>
  );
}

function Rows({ area, data, go }: { area: Area; data: SopImpact; go: Open }) {
  const t = useUiText();
  switch (area) {
    case 'parents':
      return data.parents.map((row) => (
        <Action
          key={row.procedure_id + '/' + row.revision}
          title={row.procedure_id + ' · ' + row.title}
          state={
            t('Links to') +
            ' ' +
            data.procedure_id +
            ' ' +
            t('· Rev') +
            ' ' +
            row.references.join(', ')
          }
          go={go}
          text={t('Open instruction')}
          to={{ page: 'procedures', procedureId: row.procedure_id, revision: row.revision }}
        >
          {row.station} {t('· Rev')} {row.revision} · {t(row.status)}
        </Action>
      ));
    case 'copies':
      return data.copies.map((row) => (
        <Action
          key={row.copy_id}
          title={row.location}
          state={
            row.status === 'placed' ? t('Posted at station') : t('Issued · Placement unconfirmed')
          }
          go={go}
          text={t('Find copy')}
          to={{ page: 'procedures', copyId: row.copy_id }}
        >
          {row.procedure_id} {t('· Rev')} {row.revision} · {row.language.toUpperCase()} ·{' '}
          {row.copy_id}
        </Action>
      ));
    case 'tasks':
      return data.tasks.map((row) => (
        <Action
          key={row.task_id + '/' + row.due_on}
          title={row.worker + ' · ' + row.station}
          state={taskState(row, t)}
          urgent={row.missed || row.held || row.recheck}
          go={go}
          text={t('Open check')}
          to={{ page: 'procedures', task: { task_id: row.task_id, due_on: row.due_on } }}
        >
          {[
            t('Rev') + ' ' + row.revision,
            formatDate(row.due_on),
            formatTime(row.due_at, row.zone),
            row.job,
            row.operation_id ? t('Op') + ' ' + row.operation_id : null,
            row.operation,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Action>
      ));
    case 'training':
      return data.training?.map((row) => (
        <Action
          key={row.target.employee_id + '/' + row.target.skill_id}
          title={row.target.employee + ' · ' + row.target.skill}
          state={t(followup(data, row))}
          urgent={row.gaps.includes('reverify')}
          go={go}
          text={t('Find employee')}
          to={{
            page: 'skills',
            skillReview: {
              employee_id: row.target.employee_id,
              skill_id: row.target.skill_id,
              procedure_id: data.procedure_id,
              version: row.version,
            },
          }}
        >
          {[
            row.target.employee_id,
            row.target.skill_id,
            row.target.station,
            row.target.shift,
            t('Target level') + ' ' + row.target.level,
            row.assessed_revision && t('Checked on rev') + ' ' + row.assessed_revision,
            row.planned_on && formatUi(t('Planned {date}'), { date: formatDate(row.planned_on) }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Action>
      ));
    case 'courses':
      return data.courses?.map((row) => (
        <Action
          key={row.code}
          title={row.employee + ' · ' + row.title}
          state={row.due_on ? t('Due') + ' ' + formatDate(row.due_on) : t('No due date')}
          go={go}
          text={t('Review assignment')}
          to={{
            page: 'skills',
            courseReview: {
              employee_id: row.employee_id,
              course_id: row.course_id,
              revision: row.revision,
              code: row.code,
            },
          }}
        >
          {row.employee_id} · {row.course_id} {t('· Course rev')} {row.revision} · TR/{row.code}
        </Action>
      ));
  }
}

function ImpactDialog({
  owner,
  selected,
  close,
}: {
  owner: LeanOwner;
  selected: ProcedureSummary;
  close: () => void;
}) {
  const t = useUiText();
  const nav = useContext(CompanyNavigation);
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<Area>();
  const [offsets, setOffsets] = useState<Offsets>({});
  const [visible, setVisible] = useState(!document.hidden);
  const view = useLeanData(
    owner,
    lean.sopImpact,
    {
      procedure_id: selected.procedure_id,
      revision: selected.revision,
      ...offsets,
    },
    visible,
  );
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const check = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      node.close();
    };
  }, []);
  const reload = useRef(view.reload);
  useLayoutEffect(() => {
    reload.current = view.reload;
  });
  useEffect(() => {
    if (!visible || !view.data) return;
    const timer = setTimeout(() => reload.current(), 60_000);
    return () => clearTimeout(timer);
  }, [visible, view.data]);
  const go: Open = (target) => {
    if (!nav || !owner.valid()) return;
    close();
    nav.open(target);
  };
  const data = view.data;
  const expected =
    data &&
    data.procedure_id === selected.procedure_id &&
    data.revision === selected.revision &&
    data.status === selected.status &&
    data.requires_reverification === selected.requires_reverification;
  const choices = data ? areaOrder(data) : [];
  const active = section && choices.includes(section) ? section : choices[0];
  const more = data?.more.includes(active);
  const offset = offsets[offsetFields[active]] ?? 0;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="impact-title"
      className="sop-impact"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <div>
          <small>
            {selected.procedure_id} {t('· Revision')} {selected.revision} · {t(selected.status)}
          </small>
          <h2 id="impact-title">{t('Who needs to know?')}</h2>
        </div>
        <button type="button" onClick={view.reload} disabled={!data && !view.error}>
          <RefreshCw size={15} aria-hidden /> {t('Refresh')}
        </button>
        <button type="button" aria-label={t('Close follow-up')} onClick={close}>
          <X size={18} aria-hidden />
        </button>
      </header>
      {!data ? (
        <p role={view.error ? 'alert' : 'status'}>
          {view.error ?? t('Finding earlier revisions and assigned work…')}
        </p>
      ) : !expected ? (
        <p role="alert">
          {t('The instruction changed during review. Close this panel and reopen the instruction.')}
        </p>
      ) : (
        <>
          <p className="sop-impact-effect">
            <strong>
              {data.status === 'approved'
                ? t('Approved revision')
                : data.current
                  ? t('If approved, this replaces revision') + ' ' + data.current
                  : t('First approval')}
            </strong>
            {data.requires_reverification
              ? t('· This revision requires a new check of earlier training.')
              : t('· This revision adds no new training requirement.')}{' '}
            {t('The original checks, posted sheets and course records stay where they are.')}
          </p>
          <div role="group" aria-label={t('Follow-up lists')} className="sop-impact-nav">
            {choices.map((key) => {
              const first = offsets[offsetFields[key]] ?? 0;
              const size = data[key]?.length ?? 0;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active === key}
                  onClick={() => setSection(key)}
                >
                  {t(areas[key])}{' '}
                  <b>
                    {!size && first ? '…' : size + first + (data.more.includes(key) ? '+' : '')}
                  </b>
                </button>
              );
            })}
          </div>
          <section
            aria-label={t(areas[active])}
            className="sop-impact-body"
            key={active + '/' + offset}
          >
            <p>{t(caption[active])}</p>
            {data[active]?.length ? (
              <ul>
                <Rows data={data} area={active} go={go} />
              </ul>
            ) : (
              <p role="status">
                {offset
                  ? t('This page has changed. Go back to see earlier results.')
                  : t(empty[active])}
              </p>
            )}
          </section>
          {(offset > 0 || more) && (
            <div className="sop-impact-foot">
              <button
                type="button"
                disabled={!offset}
                onClick={() =>
                  setOffsets({ ...offsets, [offsetFields[active]]: Math.max(0, offset - 20) })
                }
              >
                {t('Previous')}
              </button>
              <span>{currentPage(active, offsets, data[active]?.length ?? 0, t)}</span>
              <button
                type="button"
                disabled={!more}
                onClick={() => setOffsets({ ...offsets, [offsetFields[active]]: offset + 20 })}
              >
                {t('More')} {t(areas[active]).toLowerCase()}
              </button>
            </div>
          )}
          <footer>
            {t('Checked')} {new Date(data.now).toLocaleTimeString()}{' '}
            {t('· Only records you can access are shown.')}
            {data.training === null && ' ' + t('Ask a Skills supervisor to check training.')}
          </footer>
        </>
      )}
    </dialog>
  );
}

export function Impact({ owner, selected }: { owner: LeanOwner; selected: ProcedureSummary }) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <div className="lean-actions">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ClipboardCheck size={16} aria-hidden />
        {t('Check who is affected')}
      </button>
      {open && <ImpactDialog owner={owner} selected={selected} close={() => setOpen(false)} />}
    </div>
  );
}
