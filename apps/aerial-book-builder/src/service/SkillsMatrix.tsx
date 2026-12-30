import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import { RecoveryHelp } from './guides/PageHelp';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import { BookOpen, Monitor, Moon, Plus, RefreshCw, Save, Sun } from 'lucide-react';
import type { Assessment, SkillCoverage, SkillTarget, SkillsQuery } from './generated/types.gen';
import { latestTraining, lean, type LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask, type LeanPageProps, type ProcedureLink } from './leanHooks';
import { leanCode, leanIdHint } from './leanValues';
import {
  LeanGate,
  LeanHeading,
  LeanLoading,
  LeanPager,
  LeanPhotoInput,
  LeanProblem,
} from './LeanShared';
import { SkillGrid, TrainingEvidence, type LevelDisplay } from './SkillGrid';
import { CertificateInput } from './skillsEvidence/FileControls';
import { ManagedOriginal } from './skillsMaterials/ManagedOriginal';
import { uploadCertificate, type Selection } from './skillsEvidence/certificate';
import { PhoneWitness } from './skillsEvidence/PhoneWitness';
import { signRecord } from './skillsEvidence/witness';
import { SignTogether } from './skillsEvidence/Witnesses';
import { blankPair, signingProblem } from './skillsEvidence/witnessRules';
import {
  type AssessmentDraft,
  assessmentProblem,
  checkedSkills,
  datedAssessment,
  skillLevels,
  skillReasons,
  targetProblem,
} from './skillCoverage';
import { SkillsNav, SkillsTraining, type SkillsRoute } from './SkillsTraining';
import { readSkillReview, type CourseReview, type SkillReview } from './skillsClient';
import { StationDisplay } from './skillsBoard/StationDisplay';
import type { BoardFilter } from './skillsBoard/coverage';
import './skills.css';

const Procedures = lazy(() => import('./Procedures'));
const BulkCertificates = lazy(() => import('./skillsEvidence/BulkCertificates'));
type Props = LeanPageProps & {
  lessonCode?: string;
  courseReview?: CourseReview;
  skillReview?: SkillReview;
  employeeId?: string;
  station?: string;
  shift?: string;
  procedureId?: string;
  onOpenProcedure?: (link: ProcedureLink) => void;
};
type BoardProps = Props & { owner: LeanOwner };
type Page = (
  | { mode: 'list' }
  | { mode: 'certificates' }
  | { mode: 'review'; linked: SkillReview }
  | { mode: 'target'; row?: SkillCoverage; seed?: SkillTarget }
  | { mode: 'file'; row: SkillCoverage }
  | { mode: 'procedure'; row?: SkillCoverage; link: ProcedureLink }
) & { returnTo?: SkillsRoute };

function Level({
  value,
  target = false,
  change,
}: {
  value: number;
  target?: boolean;
  change: (value: number) => void;
}) {
  const t = useUiText();
  return (
    <label>
      {target ? t('Target level') : t('Assessed level')}
      <select value={value} onChange={(e) => change(Number(e.target.value))}>
        {skillLevels.map(
          (name, n) =>
            (!target || n > 0) && (
              <option key={name} value={n}>
                {n} · {t(name)}
              </option>
            ),
        )}
      </select>
    </label>
  );
}

function useLatestTraining(owner: LeanOwner, row?: SkillCoverage) {
  const view = useLeanData(
    owner,
    latestTraining,
    {
      employee_id: row?.target.employee_id ?? '',
      skill_id: row?.target.skill_id ?? '',
      offset: 0,
    },
    !!row,
  );
  const latest = view.data?.events[0];
  const stale = !!(
    row &&
    view.data &&
    (!latest ||
      latest.version !== row.version ||
      latest.target.employee_id !== row.target.employee_id ||
      latest.target.skill_id !== row.target.skill_id)
  );
  return { ...view, stale, blocked: !!row && (!view.data || stale) };
}

function TargetEditor({
  props,
  row,
  seed,
  back,
  done,
}: {
  props: BoardProps;
  row?: SkillCoverage;
  seed?: SkillTarget;
  back: () => void;
  done: (message: string) => void;
}) {
  const t = useUiText();
  const latest = useLatestTraining(props.owner, row);
  const initial = row?.target ?? seed;
  const [target, setTarget, discard, restored] = useLeanDraft<SkillTarget>(
    ['target', initial?.employee_id, initial?.skill_id, row?.version],
    initial ?? {
      employee_id: props.employeeId ?? '',
      employee: '',
      skill_id: '',
      skill: '',
      station: props.station ?? '',
      shift: props.shift ?? '',
      level: 3,
      procedure_id: props.procedureId ?? null,
    },
  );
  const task = useLeanTask();
  const [error, setError] = useState('');
  function change(fields: Partial<SkillTarget>) {
    setError('');
    setTarget((current) => ({ ...current, ...fields }));
  }
  function save() {
    if (latest.blocked) return;
    const value = {
      ...target,
      employee_id: leanCode(target.employee_id),
      skill_id: leanCode(target.skill_id),
      procedure_id: target.procedure_id ? leanCode(target.procedure_id) : null,
    };
    const problem = targetProblem(value, latest.data?.today, row?.target.planned_on, t);
    if (problem) {
      setError(problem);
      return;
    }
    void task.run(
      (signal) =>
        lean.target(
          props.owner,
          {
            target: value,
            expected_version: row?.version ?? '0',
            ...(row?.target.planned_on && !value.planned_on && !value.archived
              ? { clear_plan: true }
              : {}),
          },
          signal,
          discard,
        ),
      () => {
        discard();
        done(
          (target.archived ? t('Target archived') : t('Target saved')) +
            ' · ' +
            target.employee +
            ' · ' +
            target.skill,
        );
      },
    );
  }
  return (
    <>
      <LeanHeading title={row ? t('Edit skill target') : t('New skill target')} back={back} />
      <form
        className="lean-body lean-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {restored && (
          <p className="lean-note" role="status">
            {t('Unsaved target restored. Cancel discards these changes.')}
          </p>
        )}
        {row && !latest.data ? (
          <LeanLoading {...latest} />
        ) : (
          latest.stale && (
            <LeanProblem
              message={t(
                'This training record changed. Return to the matrix and reopen the employee.',
              )}
            />
          )
        )}
        <fieldset className="lean-panel lean-stack" disabled={task.busy}>
          <h3>{t('Employee and assignment')}</h3>
          <p className="lean-muted">
            {t(
              'Use the existing employee and skill codes consistently. This record grants no sign-in privileges and never releases work.',
            )}
          </p>
          <div className="lean-fields">
            <label>
              {t('Employee ID')}
              <input
                disabled={!!initial}
                required
                maxLength={31}
                title={t(leanIdHint)}
                value={target.employee_id}
                onChange={(e) => change({ employee_id: e.target.value.toUpperCase() })}
              />
            </label>
            <label>
              {t('Employee name')}
              <input
                required
                maxLength={96}
                value={target.employee}
                onChange={(e) => change({ employee: e.target.value })}
              />
            </label>
            <label>
              {t('Station')}
              <input
                required
                maxLength={96}
                value={target.station}
                onChange={(e) => change({ station: e.target.value })}
              />
            </label>
            <label>
              {t('Shift')}
              <input
                required
                maxLength={96}
                value={target.shift}
                onChange={(e) => change({ shift: e.target.value })}
              />
            </label>
          </div>
          <h3>{t('Required skill')}</h3>
          <div className="lean-fields">
            <label>
              {t('Skill ID')}
              <input
                disabled={!!initial}
                required
                maxLength={31}
                title={t(leanIdHint)}
                value={target.skill_id}
                onChange={(e) => change({ skill_id: e.target.value.toUpperCase() })}
              />
            </label>
            <label>
              {t('Skill name')}
              <input
                required
                maxLength={96}
                value={target.skill}
                onChange={(e) => change({ skill: e.target.value })}
              />
            </label>
            <Level target value={target.level} change={(level) => change({ level })} />
            <label>
              {t('Target date (optional)')}
              <input
                type="date"
                min="1900-01-01"
                value={target.due_on ?? ''}
                onChange={(e) => change({ due_on: e.target.value || null })}
              />
            </label>
            {row?.planned_on && !row.target.planned_on ? (
              <p>
                {t('Course session planned for')} {row.planned_on}
                {t('. Manage this date in Assignments.')}
              </p>
            ) : (
              <label>
                {t('Individual training date (optional)')}
                <input
                  type="date"
                  disabled={!!target.archived}
                  min={initial?.planned_on === target.planned_on ? undefined : latest.data?.today}
                  max={target.due_on || undefined}
                  value={target.planned_on ?? ''}
                  onChange={(e) => change({ planned_on: e.target.value || null })}
                />
              </label>
            )}
            {target.manual ? (
              <p>
                {target.manual.code} · {t('Rev')} {target.manual.revision}.{' '}
                {t('Change this document in Courses → Training items.')}
              </p>
            ) : (
              (props.owner.procedures || target.procedure_id) && (
                <label>
                  {t('Approved SOP ID (optional)')}
                  <input
                    maxLength={31}
                    value={target.procedure_id ?? ''}
                    onChange={(e) => change({ procedure_id: e.target.value.toUpperCase() || null })}
                  />
                </label>
              )
            )}
          </div>
          {row?.target.planned_on && (!target.planned_on || target.archived) ? (
            <p className="lean-caution">
              {t('Saving clears the individual training date of')} {row.target.planned_on}
              {t('. It stays in history.')}
            </p>
          ) : !row?.planned_on || row.target.planned_on ? (
            <small>
              {t(
                'Use the individual date for a booked practical session or renewal. The target date is the deadline. Only a recorded result can change the achieved level.',
              )}
            </small>
          ) : null}
          {row && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={!!target.archived}
                onChange={(e) => change({ archived: e.target.checked })}
              />
              {t('Archive target and retain assessment history')}
            </label>
          )}
          <LeanProblem message={error || task.error} />
          <div className="lean-actions">
            <button type="submit" className="lean-primary" disabled={latest.blocked}>
              <Save size={16} />
              {t('Save target')}
            </button>
            <button
              type="button"
              onClick={() => {
                discard();
                back();
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </fieldset>
      </form>
    </>
  );
}

function AssessmentForm({
  owner,
  row,
  today,
  blocked,
  done,
}: {
  owner: LeanOwner;
  row: SkillCoverage;
  today: string;
  blocked: boolean;
  done: (notice: string) => void;
}) {
  const t = useUiText();
  const { target } = row;
  const [draft, setDraft, discard, restored] = useLeanDraft<
    AssessmentDraft & { attachment?: Selection }
  >(
    [
      'assessment',
      target.employee_id,
      target.skill_id,
      row.version,
      target.procedure_id,
      row.current_revision,
    ],
    {
      kind: 'observed',
      level: row.level ?? 0,
      evidence: '',
      procedure_id: target.procedure_id ?? null,
      procedure_revision: row.current_revision,
      ...(target.manual ? { manual: target.manual } : {}),
    },
  );
  const { attachment, ...assessment } = draft;
  const evidence = datedAssessment(assessment, today);
  const [progress, report] = useState('');
  const [collect, request] = useState(false);
  const [pair, sign] = useState(blankPair);
  const signed = row.require_signatures || collect;
  const [confirmed, setConfirmed] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const task = useLeanTask();
  function change(fields: Partial<Assessment> & { attachment?: Selection }) {
    setConfirmed(false);
    sign(blankPair());
    setError('');
    setDraft((current) => ({
      ...current,
      ...fields,
      ...(fields.kind && fields.kind !== 'certificate' ? { attachment: undefined } : {}),
    }));
  }
  const verification = (
    <>
      {t('I verified this evidence')}
      {target.manual &&
        ' · ' + target.manual.code + ' · ' + t('Rev') + ' ' + target.manual.revision}
      {target.procedure_id
        ? ' ' +
          t('against') +
          ' ' +
          target.procedure_id +
          ' ' +
          t('revision') +
          ' ' +
          row.current_revision
        : ''}
      .
    </>
  );
  const key = {
    employee_id: target.employee_id,
    skill_id: target.skill_id,
    expected_version: row.version,
  };
  const record = {
    ...key,
    expected_context: owner.context,
    ...(attachment ? { upload_id: attachment.upload_id } : {}),
    assessment: {
      ...evidence,
      ...(attachment ? { certificate: attachment.file } : {}),
    },
  };
  async function submit(
    signal: AbortSignal,
    phone?: string,
    show: (text: string) => void = report,
  ) {
    if (attachment) await uploadCertificate(owner, key, attachment, signal, show, t);
    show(t('Recording assessment…'));
    return lean.assess(
      owner,
      signRecord(record, signed ? pair : undefined, phone),
      signal,
      discard,
    );
  }
  function saved() {
    discard();
    done(
      t('Assessment saved ·') +
        ' ' +
        target.employee +
        ' · ' +
        target.skill +
        ' ' +
        t('· Level') +
        ' ' +
        evidence.level,
    );
  }
  function save() {
    if (blocked) return;
    const problem =
      assessmentProblem(row, evidence, today, t) || (signed && signingProblem(pair, t));
    if (problem) {
      setError(problem);
      return;
    }
    if (!confirmed) return;
    void task.run(submit, saved);
  }
  if (target.archived)
    return (
      <p className="lean-note">{t('This target is archived. Edit the target to reactivate it.')}</p>
    );
  if (row.gaps.includes('name_conflict'))
    return (
      <p className="lean-caution" role="alert">
        {t(
          'This skill ID has different names across active targets. Check the original evidence. Correct the name in Edit target, or archive an incorrect assignment and use a distinct ID. Evidence for a differently named skill stays in Training history.',
        )}
      </p>
    );
  if (target.manual && (!owner.documents || row.gaps.includes('unavailable')))
    return (
      <p className="lean-caution">
        {t(
          'The linked document is unavailable. Check Documents access and the current version in Training items.',
        )}
      </p>
    );
  if (target.procedure_id && !row.current_revision)
    return (
      <p className="lean-caution">
        {t(
          'The linked procedure is unavailable. Verify access and the current approved revision before assessing this skill.',
        )}
      </p>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <fieldset className="lean-panel lean-stack" disabled={blocked || task.busy || reading}>
        <h3>{t('New assessment')}</h3>
        {target.planned_on && (
          <p className="lean-note">
            {t('Recording this result closes the individual session planned for')}{' '}
            {target.planned_on}
            {t('. Set a new date in Edit target if more training is needed.')}
          </p>
        )}
        {restored && (
          <p className="lean-note" role="status">
            {t(
              'Unsaved assessment restored. Verify the evidence and instruction again before recording.',
            )}
          </p>
        )}
        <div className="lean-fields">
          <Level value={evidence.level} change={(level) => change({ level })} />
          <label>
            {t('Evidence type')}
            <select
              value={evidence.kind}
              onChange={(e) => change({ kind: e.target.value as Assessment['kind'] })}
            >
              <option value="observed">{t('Observed work')}</option>
              <option value="certificate">{t('External certificate')}</option>
              <option value="course">{t('Training course')}</option>
            </select>
          </label>
          <label>
            {t('Assessed on')}
            <input
              required
              type="date"
              min={row.reverify_on ?? '1900-01-01'}
              max={today}
              value={evidence.assessed_on}
              onChange={(e) => change({ assessed_on: e.target.value })}
            />
          </label>
          <label>
            {t('Expires on (optional)')}
            <input
              type="date"
              min={evidence.assessed_on}
              value={evidence.expires_on ?? ''}
              onChange={(e) => change({ expires_on: e.target.value || null })}
            />
          </label>
        </div>
        {row.reverify_on && (
          <p className="lean-muted">
            {t('Revision')} {row.reverify_since} {t('requires an assessment performed on or after')}{' '}
            {row.reverify_on}.
          </p>
        )}
        <label>
          {t('Trainer or provider (optional)')}
          <input
            maxLength={96}
            value={evidence.trainer ?? ''}
            onChange={(e) => change({ trainer: e.target.value || null })}
          />
        </label>
        <label>
          {t('Training evidence')}
          <textarea
            required
            rows={3}
            maxLength={1200}
            value={evidence.evidence}
            placeholder={t('Observed task, outcomes or certificate number')}
            onChange={(e) => change({ evidence: e.target.value })}
          />
        </label>
        {evidence.kind === 'certificate' && (
          <CertificateInput
            selected={attachment}
            reading={setReading}
            change={(attachment) => change({ attachment })}
          />
        )}
        <LeanPhotoInput
          reading={setReading}
          original
          photo={evidence.original}
          change={(original) => change({ original })}
        />
        <small>
          {t(
            'Optional PNG or JPEG up to 120 KB and 1,600 pixels per side. Original bytes, assessment and assessor are retained.',
          )}
        </small>
        {row.require_signatures ? (
          <strong>{t('Both signatures are required by an active matrix.')}</strong>
        ) : (
          <label className="lean-check">
            <input
              type="checkbox"
              checked={collect}
              onChange={(e) => {
                request(e.target.checked);
                sign(blankPair());
                setConfirmed(false);
                setError('');
              }}
            />
            {t('Collect trainer and operator signatures')}
          </label>
        )}
        <PhoneWitness
          owner={owner}
          record={record}
          employee={target.employee}
          skill={target.skill}
          disabled={blocked || task.busy || reading}
          problem={assessmentProblem(row, evidence, today, t)}
          verification={verification}
          submit={submit}
          saved={saved}
        />
        {signed && (
          <SignTogether
            employee={target.employee}
            value={pair}
            change={(next) => {
              sign(next);
              setConfirmed(false);
              setError('');
            }}
          />
        )}
        <label className="lean-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {verification}
        </label>
        <LeanProblem message={error || task.error} />
        <div className="lean-actions">
          {task.busy && <small role="status">{progress}</small>}
          <button type="submit" disabled={!confirmed} className="lean-primary">
            {t('Record assessment')}
          </button>
        </div>
      </fieldset>
      {restored && (
        <button
          type="button"
          disabled={task.busy || reading}
          onClick={() => {
            discard();
            done(t('Unsaved assessment discarded.'));
          }}
        >
          {t('Discard draft')}
        </button>
      )}
    </form>
  );
}

function SkillFile({
  owner,
  row,
  back,
  edit,
  done,
  open,
}: {
  owner: LeanOwner;
  row: SkillCoverage;
  back: () => void;
  edit: () => void;
  done: (notice: string) => void;
  open: (link: ProcedureLink) => void;
}) {
  const t = useUiText();
  const { target } = row;
  const [offset, setOffset] = useState(0);
  const latest = useLatestTraining(owner, row);
  const older = useLeanData(
    owner,
    lean.history,
    {
      employee_id: target.employee_id,
      skill_id: target.skill_id,
      offset,
    },
    offset > 0,
  );
  const history = offset ? older : latest;
  const linked = !!(owner.procedures && target.procedure_id && row.current_revision);
  const instruction = useLeanData(
    owner,
    lean.procedure,
    { procedure_id: target.procedure_id ?? '' },
    linked,
  );
  const changed =
    linked &&
    (instruction.data?.current?.procedure_id !== target.procedure_id ||
      instruction.data?.current?.revision !== row.current_revision);
  const blocked = latest.blocked || changed || (!!target.procedure_id && !linked);
  return (
    <>
      <LeanHeading title={target.employee + ' · ' + target.skill} back={back}>
        <button type="button" disabled={latest.blocked} onClick={edit}>
          {t('Edit target')}
        </button>
      </LeanHeading>
      <div className="lean-body lean-stack">
        <section className="lean-panel lean-stack tight">
          <h3>
            {target.employee_id} · {target.station} / {target.shift} · {target.skill_id}
          </h3>
          <p>
            {t('Target')} {target.level} · {t(skillLevels[target.level])}
            {target.due_on ? ' ' + t('· Due') + ' ' + target.due_on : ''}
            {row.planned_on ? ' ' + t('· Planned') + ' ' + row.planned_on : ''}
          </p>
          <p>
            {row.level === null
              ? t('No assessment recorded')
              : t('Achieved') +
                ' ' +
                row.level +
                ' · ' +
                t(skillLevels[row.level]) +
                ' · ' +
                row.assessed_on}
            {row.expires_on && ' ' + t('· Expires') + ' ' + row.expires_on}
          </p>
          <strong className={row.gaps.length ? 'lean-alert' : 'lean-good'}>
            {skillReasons(row, t).join(' · ')}
          </strong>
          {target.manual && !row.gaps.includes('unavailable') && (
            <ManagedOriginal owner={owner} manual={target.manual} />
          )}
          {target.procedure_id && (
            <>
              <p>
                {target.procedure_id} ·{' '}
                {row.current_revision
                  ? (changed ? t('Selected revision') + ' ' : t('Current revision') + ' ') +
                    row.current_revision
                  : t('Revision unavailable')}
                {row.assessed_revision &&
                  ' ' + t('· Last assessment on revision') + ' ' + row.assessed_revision}
              </p>
              {row.gaps.includes('reverify') && (
                <p className="lean-caution">
                  {row.reverify_since
                    ? t('Revision {revision} requires re-verification.').replace(
                        '{revision}',
                        row.reverify_since,
                      )
                    : t('The linked procedure changed.')}{' '}
                  {t('Retain the original assessment and record a new one.')}{' '}
                  <RecoveryHelp topic="trouble-skills" />
                </p>
              )}
              {owner.procedures && row.current_revision && (
                <div className="lean-actions">
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() =>
                      open({ procedureId: target.procedure_id!, revision: row.current_revision! })
                    }
                  >
                    <BookOpen size={16} />
                    {t('Review instruction')}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        {latest.stale && (
          <p className="lean-caution" role="alert">
            {t('This training record changed. Return to the matrix and reopen the employee.')}
          </p>
        )}
        {linked && !instruction.data ? (
          <LeanLoading {...instruction} />
        ) : (
          changed && (
            <LeanProblem
              message={t(
                'The approved instruction changed. Reopen this employee from the matrix and verify against the current revision.',
              )}
            />
          )
        )}
        <div className="skills-columns">
          {latest.data && (
            <AssessmentForm
              key={[target.employee_id, target.skill_id, row.version].join('/')}
              owner={owner}
              row={row}
              today={latest.data.today}
              done={done}
              blocked={blocked}
            />
          )}
          <div className="lean-stack">
            <h3>{t('Training history')}</h3>
            {!history.data ? (
              <LeanLoading {...history} />
            ) : (
              <>
                <TrainingEvidence owner={owner} events={history.data.events} />
                <LeanPager
                  size={20}
                  next={history.data.next_offset}
                  offset={offset}
                  onPage={setOffset}
                />
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function Matrix({
  owner,
  query,
  open,
  openProcedure,
  setOffset,
}: {
  owner: LeanOwner;
  query: Omit<SkillsQuery, 'expected_context'>;
  openProcedure: (link: ProcedureLink) => void;
  open: (row: SkillCoverage) => void;
  setOffset: (n: number) => void;
}) {
  const t = useUiText();
  const view = useLeanData(owner, lean.skills, query);
  const [gaps, setGaps] = useLeanDraft(['gaps'], false);
  const [display, setDisplay] = useLeanDraft<LevelDisplay>(['skills-display'], 'levels');
  if (!view.data) return <LeanLoading {...view} />;
  const { today, next_offset } = view.data;
  const { items } = checkedSkills(view.data.items);
  const ready = items.filter((item) => !item.gaps.length).length;
  const rows = gaps && !query.archived ? items.filter((item) => item.gaps.length) : items;
  return (
    <>
      <div className="lean-line">
        <div className="lean-actions">
          <strong>
            {query.archived
              ? formatUi(t('{count} archived targets'), { count: items.length })
              : formatUi(t('{met} of {count} targets met on this page'), {
                  met: ready,
                  count: items.length,
                })}
          </strong>
          {!query.archived && (
            <label className="lean-check">
              <input type="checkbox" checked={gaps} onChange={(e) => setGaps(e.target.checked)} />
              {t('Show gaps on this page')}
            </label>
          )}
        </div>
        <div className="lean-actions">
          <label className="skills-format">
            {t('Show levels as')}
            <select value={display} onChange={(e) => setDisplay(e.target.value as LevelDisplay)}>
              <option value="levels">{t('Numbers')}</option>
              <option value="circles">{t('Quarter circles')}</option>
              <option value="percent">{t('Percent of level 4')}</option>
            </select>
          </label>
          <button type="button" onClick={view.reload}>
            <RefreshCw size={15} />
            {t('Refresh')}
          </button>
        </div>
      </div>
      {rows.length ? (
        <SkillGrid
          rows={rows}
          all={items}
          owner={owner}
          openProcedure={openProcedure}
          open={open}
          today={today}
          display={display}
        />
      ) : (
        <p className="lean-panel">
          {items.length ? t('No skill gaps on this page.') : t('No targets match these filters.')}
        </p>
      )}
      <LeanPager next={next_offset} offset={query.offset ?? 0} size={100} onPage={setOffset} />
      <p className="lean-muted">
        {t('Achieved / target · A dash means no result in this view. Coverage is advisory as of')}{' '}
        {today}
        {t('. Only supervisors can view employee details.')}
      </p>
    </>
  );
}

function SkillsVisit(props: BoardProps & { sharing: boolean; share: (value: boolean) => void }) {
  const t = useUiText();
  const [light, toggle] = useLeanDraft(['skills-light'], false);
  const [filters, apply] = useLeanDraft<BoardFilter | null>(['station-display'], null);
  const appearance = (
    <button type="button" onClick={() => toggle(!light)}>
      {light ? <Moon size={16} aria-hidden /> : <Sun size={16} aria-hidden />}
      {light ? t('Dark view') : t('Light view')}
    </button>
  );
  return (
    <div className="skills-surface" data-light={light}>
      {props.sharing ? (
        <StationDisplay
          owner={props.owner}
          filters={filters}
          apply={apply}
          appearance={appearance}
          close={() => props.share(false)}
        />
      ) : (
        <SkillsBoard
          {...props}
          appearance={appearance}
          display={(next) => {
            apply(next);
            props.share(true);
          }}
        />
      )}
    </div>
  );
}

function LinkedSkill({
  owner,
  linked,
  back,
  children,
}: {
  owner: LeanOwner;
  linked: SkillReview;
  back: () => void;
  children: (row: SkillCoverage) => ReactNode;
}) {
  const t = useUiText();
  const view = useLeanData(owner, readSkillReview, linked);
  return view.data ? (
    children(view.data)
  ) : (
    <>
      <LeanHeading title={t('Training record')} back={back} />
      <LeanLoading {...view} />
    </>
  );
}

function SkillsBoard(
  props: BoardProps & { appearance: ReactNode; display: (filters: BoardFilter) => void },
) {
  const t = useUiText();
  const { owner } = props;
  const { courseReview, skillReview } = props;
  const initial: SkillsRoute = props.lessonCode
    ? { view: 'lesson', code: props.lessonCode, review: false }
    : courseReview
      ? { view: 'lesson', code: courseReview.code, review: true, expected: courseReview }
      : { view: owner.supervise ? 'matrix' : 'mine' };
  // Returning from Procedures must always open the linked record. Ordinary
  // visits keep their own matrix and queue filters, including unsaved work.
  const [route, setRoute] = useLeanDraft<SkillsRoute>(['skills-route'], initial, (saved) =>
    props.lessonCode || courseReview || skillReview ? initial : saved,
  );
  const first: Page = skillReview ? { mode: 'review', linked: skillReview } : { mode: 'list' };
  const [page, setPage] = useLeanDraft<Page>(['page'], first, (saved) =>
    skillReview ? first : saved,
  );
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useLeanDraft<Omit<SkillsQuery, 'expected_context'>>(['filters'], {
    search: props.employeeId ?? props.procedureId ?? '',
    shift: props.shift,
    station: props.station,
    offset: 0,
  });
  function filter(change: Partial<typeof query>) {
    setQuery({ ...query, ...change, offset: 0 });
  }
  function home(message = '') {
    setNotice(message);
    setPage({ mode: 'list' });
    if (page.returnTo) setRoute({ ...page.returnTo, notice: message });
  }
  function navigate(next: SkillsRoute) {
    setNotice(next.view === 'matrix' ? (next.notice ?? '') : '');
    setRoute(next);
  }
  function openColumn(link: ProcedureLink) {
    if (!owner.supervise || !owner.procedures || !owner.valid()) return;
    if (props.onOpenProcedure) return props.onOpenProcedure(link);
    setPage({ mode: 'procedure', link, returnTo: route });
    setRoute({ view: 'matrix' });
  }
  if (!owner.supervise || route.view !== 'matrix') {
    return (
      <SkillsTraining
        owner={owner}
        route={route}
        openProcedure={openColumn}
        appearance={props.appearance}
        go={navigate}
        openTarget={(row) => {
          setPage({ mode: 'file', row, returnTo: route.view === 'matrices' ? route : undefined });
          setRoute({ view: 'matrix' });
        }}
        createTarget={(seed) => {
          setPage({ mode: 'target', seed, returnTo: route });
          setRoute({ view: 'matrix' });
        }}
      />
    );
  }
  if (page.mode === 'certificates')
    return (
      <Suspense fallback={<p role="status">{t('Loading…')}</p>}>
        <BulkCertificates owner={owner} back={() => home()} />
      </Suspense>
    );
  if (page.mode === 'target')
    return (
      <TargetEditor props={props} row={page.row} seed={page.seed} back={() => home()} done={home} />
    );
  if (page.mode === 'procedure')
    return (
      <Suspense fallback={<p role="status">{t('Opening procedure…')}</p>}>
        <Procedures
          active={props.active}
          session={props.session}
          {...page.link}
          onExit={() =>
            page.row ? setPage({ mode: 'file', row: page.row, returnTo: page.returnTo }) : home()
          }
        />
      </Suspense>
    );
  function file(row: SkillCoverage) {
    return (
      <SkillFile
        owner={owner}
        row={row}
        back={() => home()}
        done={home}
        edit={() => setPage({ mode: 'target', row, returnTo: page.returnTo })}
        open={
          props.onOpenProcedure ??
          ((link) => setPage({ mode: 'procedure', link, row, returnTo: page.returnTo }))
        }
      />
    );
  }
  if (page.mode === 'file') return file(page.row);
  if (page.mode === 'review')
    return (
      <LinkedSkill owner={owner} linked={page.linked} back={() => home()}>
        {file}
      </LinkedSkill>
    );
  return (
    <>
      <LeanHeading
        title={t('Skills')}
        onHelp={props.onHelp}
        help={t(
          'Set an employee’s target for a skill, station and shift. Select a matrix cell to assess the employee, inspect original evidence or review an expiry. Revised procedures can require a new assessment. Training does not grant software access.',
        )}
      >
        {props.appearance}
        <button
          type="button"
          onClick={() =>
            props.display({
              station: query.station?.trim() || undefined,
              shift: query.shift?.trim() || undefined,
            })
          }
        >
          <Monitor size={16} aria-hidden />
          {t('Station display')}
        </button>
        <button type="button" onClick={() => setPage({ mode: 'certificates' })}>
          {t('Upload certificates')}
        </button>
        <button type="button" className="lean-primary" onClick={() => setPage({ mode: 'target' })}>
          <Plus size={16} />
          {t('Set target')}
        </button>
      </LeanHeading>
      <SkillsNav view="matrix" go={navigate} />
      <div className="lean-body lean-stack">
        {notice && (
          <p className="lean-confirm" role="status">
            {notice}
          </p>
        )}
        <div className="lean-toolbar">
          <label className="lean-grow">
            {t('Employee, skill or SOP')}
            <input
              type="search"
              maxLength={96}
              value={query.search ?? ''}
              onChange={(e) => filter({ search: e.target.value })}
            />
          </label>
          <label>
            {t('Station')}
            <input
              type="search"
              maxLength={96}
              placeholder={t('All stations')}
              value={query.station ?? ''}
              onChange={(e) => filter({ station: e.target.value || null })}
            />
          </label>
          <label>
            {t('Shift')}
            <input
              type="search"
              maxLength={96}
              placeholder={t('All shifts')}
              value={query.shift ?? ''}
              onChange={(e) => filter({ shift: e.target.value || null })}
            />
          </label>
          <label>
            {t('Targets')}
            <select
              value={query.archived ? 'archived' : 'active'}
              onChange={(e) => filter({ archived: e.target.value === 'archived' })}
            >
              <option value="active">{t('Active')}</option>
              <option value="archived">{t('Archived')}</option>
            </select>
          </label>
        </div>
        <Matrix
          owner={owner}
          query={query}
          openProcedure={openColumn}
          open={(row) => setPage({ mode: 'file', row })}
          setOffset={(offset) => setQuery({ ...query, offset })}
        />
      </div>
    </>
  );
}

export default function SkillsMatrix(props: Props) {
  const t = useUiText();
  // Access changes clear all authorized drafts. Keep only this privacy flag
  // above the gate so a role change cannot show a personal queue on the wall.
  const [sharing, share] = useState(false);
  return (
    <LeanGate
      {...props}
      system="skills"
      scope={JSON.stringify(
        props.lessonCode
          ? ['lesson', props.lessonCode]
          : props.courseReview
            ? ['course-review', props.courseReview]
            : props.skillReview
              ? ['skill-review', props.skillReview]
              : [props.employeeId, props.station, props.shift, props.procedureId],
      )}
    >
      {(owner) =>
        !owner.supervise && (props.skillReview || props.courseReview) ? (
          <LeanProblem message={t('Ask a Skills supervisor to review this record.')} />
        ) : (
          <SkillsVisit {...props} owner={owner} sharing={sharing} share={share} />
        )
      }
    </LeanGate>
  );
}
