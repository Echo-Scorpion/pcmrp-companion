import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { Save } from 'lucide-react';
import type { SkillsMatrices, SkillsMatrixChoice } from '../generated/types.gen';
import { LeanProblem } from '../LeanShared';
import { useLeanDraft } from '../leanDrafts';
import { useLeanTask } from '../leanHooks';
import { skillLevels } from '../skillCoverage';
import { training } from '../skillsClient';
import type { Destination, TrainingProps } from '../SkillsTraining';
import {
  draftChoices,
  matrixDraft,
  matrixProblem,
  sameSkill,
  type MatrixDraft,
} from './matrixDraft';
import { AddProcedures } from './AddProcedures';
import { AddTeam } from './AddTeam';
import { removePerson } from './teamImport';

type Props = TrainingProps & {
  route: Destination<'matrices'>;
  data: SkillsMatrices;
  reload: () => void;
};
type Selection = {
  data: SkillsMatrices;
  value: MatrixDraft;
  change: (update: Partial<MatrixDraft>) => void;
};
const matches = (text: string, fields: string[]) =>
  fields.join(' ').toLowerCase().includes(text.trim().toLowerCase());

function People({
  data,
  value,
  change,
  start,
}: Selection & { start: (mode: 'one' | 'csv') => void }) {
  const t = useUiText();
  const [text, find] = useState('');
  const [selected, only] = useState(false);
  const [count, show] = useState(50);
  const chosen = new Set(value.employees);
  const staged = new Set((value.new_people ?? []).map((p) => p.employee_id));
  const choices = [
    ...(value.new_people ?? []),
    ...data.people.filter((p) => !staged.has(p.employee_id)),
  ];
  const available = new Set(choices.map((person) => person.employee_id));
  const missing = value.employees.filter((id) => !available.has(id));
  const filtered = choices.filter(
    (p) =>
      (!selected || chosen.has(p.employee_id)) &&
      matches(text, [
        p.employee,
        p.employee_id,
        p.station,
        p.shift,
        p.details?.department ?? '',
        p.details?.clock_number ?? '',
        ...(p.details?.tags ?? []),
      ]),
  );
  const shown = filtered.slice(0, count);
  const add = shown.filter((p) => !chosen.has(p.employee_id)).map((p) => p.employee_id);
  const remove = (id: string) => change(removePerson(value, id));
  return (
    <section className="lean-panel lean-stack tight">
      <h3>
        {t('2. Choose people ·')} {chosen.size} {t('of 100')}
      </h3>
      <div className="lean-actions">
        <button type="button" disabled={chosen.size >= 100} onClick={() => start('one')}>
          {t('Add a person')}
        </button>
        <button type="button" disabled={chosen.size >= 100} onClick={() => start('csv')}>
          {t('Import people from CSV')}
        </button>
      </div>
      {staged.size > 0 && (
        <p className="lean-note">
          {t('New records to create on save')} · {staged.size}.{' '}
          {t('Uncheck a new person to discard that entry before saving.')}
        </p>
      )}
      <label>
        {t('Find people by name, ID, station or shift')}
        <input
          type="search"
          value={text}
          onChange={(e) => {
            find(e.target.value);
            show(50);
          }}
        />
      </label>
      <div className="lean-actions">
        <label className="lean-check">
          <input type="checkbox" checked={selected} onChange={(e) => only(e.target.checked)} />
          {t('Selected people only')}
        </label>
        {!!add.length && (
          <button
            type="button"
            disabled={chosen.size + add.length > 100}
            onClick={() => change({ employees: [...value.employees, ...add] })}
          >
            {t('Add')} {add.length} {t('shown')}
          </button>
        )}
      </div>
      {missing.map((id) => (
        <div className="lean-actions lean-caution" key={id}>
          {id} {t('is unavailable.')}{' '}
          <button type="button" onClick={() => remove(id)}>
            {t('Remove')} {id}
          </button>
        </div>
      ))}
      <div className="sm-choices" role="group" aria-label={t('People to include')}>
        {shown.map((p) => (
          <label key={p.employee_id} className="lean-check">
            <input
              type="checkbox"
              checked={chosen.has(p.employee_id)}
              disabled={!chosen.has(p.employee_id) && chosen.size >= 100}
              onChange={(e) =>
                e.target.checked
                  ? change({ employees: [...value.employees, p.employee_id] })
                  : remove(p.employee_id)
              }
            />
            <span>
              {p.employee} · {p.employee_id}
              {staged.has(p.employee_id) && <strong> · {t('New training record')}</strong>}
              <small>
                {p.station} / {p.shift}
                {p.details &&
                  ' · ' +
                    [p.details.department, p.details.clock_number, ...(p.details.tags ?? [])]
                      .filter(Boolean)
                      .join(' · ')}
              </small>
            </span>
          </label>
        ))}
        {!shown.length && (
          <p>
            {choices.length
              ? t('No people match this filter.')
              : t(
                  'Create training records when the matrix is saved. No sign-ins, assignments or levels will be added.',
                )}
          </p>
        )}
        {filtered.length > count && (
          <button type="button" onClick={() => show(count + 50)}>
            {t('Show more people')}
          </button>
        )}
      </div>
    </section>
  );
}

function Requirements({ data, value, change, browse }: Selection & { browse?: () => void }) {
  const t = useUiText();
  const [text, find] = useState('');
  const [selected, only] = useState(false);
  const [count, show] = useState(50);
  const chosen = new Map(value.skills.map((item) => [item.skill_id, item]));
  const choices = draftChoices(data, value);
  const available = new Map(choices.map((item) => [item.skill_id, item]));
  const missing = value.skills.filter((item) => !sameSkill(item, available.get(item.skill_id)));
  const filtered = choices.filter(
    (item) =>
      (!selected || chosen.has(item.skill_id)) && matches(text, [item.skill, item.skill_id]),
  );
  const remove = (id: string) =>
    change({ skills: value.skills.filter((item) => item.skill_id !== id) });
  function adjust(skill: SkillsMatrixChoice, level: number) {
    const pinned = data.selected?.definition.skills.find(
      (s) => s.skill_id === skill.skill_id,
    )?.procedure_id;
    change({
      skills: chosen.has(skill.skill_id)
        ? value.skills.map((item) => (item.skill_id === skill.skill_id ? { ...item, level } : item))
        : [
            ...value.skills,
            {
              skill_id: skill.skill_id,
              skill: skill.skill,
              level,
              ...(pinned && skill.procedure_id ? { procedure_id: skill.procedure_id } : {}),
            },
          ],
    });
  }
  return (
    <section className="lean-panel lean-stack tight">
      <h3>
        {t('3. Choose skills ·')} {chosen.size} {t('of 30')}
      </h3>
      {browse && (
        <div className="lean-actions">
          <button type="button" disabled={chosen.size >= 30} onClick={browse}>
            {t('Choose procedures by tag')}
          </button>
        </div>
      )}
      <label>
        {t('Find skills by name or ID')}
        <input
          type="search"
          value={text}
          onChange={(e) => {
            find(e.target.value);
            show(50);
          }}
        />
      </label>
      <label className="lean-check">
        <input type="checkbox" checked={selected} onChange={(e) => only(e.target.checked)} />
        {t('Selected skills only')}
      </label>
      {missing.map((item) => (
        <div className="lean-actions lean-caution" key={item.skill_id}>
          {item.skill} ({item.skill_id}
          {t(') changed or is unavailable.')}
          <button type="button" onClick={() => remove(item.skill_id)}>
            {t('Remove')} {item.skill_id}
          </button>
        </div>
      ))}
      <div className="sm-choices" role="group" aria-label={t('Skills to include')}>
        {filtered.slice(0, count).map((item) => {
          const saved = chosen.get(item.skill_id);
          if (saved && !sameSkill(saved, item)) return null;
          return (
            <div className="sm-requirement" key={item.skill_id}>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!saved}
                  disabled={!saved && chosen.size >= 30}
                  onChange={(e) => (e.target.checked ? adjust(item, 3) : remove(item.skill_id))}
                />
                <span>
                  {item.skill}
                  <small>
                    {item.skill_id}
                    {item.procedure_id && ' · ' + t('SOP') + ' ' + item.procedure_id}
                    {'manual' in item && item.manual && ' · ' + item.manual.code}
                  </small>
                </span>
              </label>
              {saved && (
                <label>
                  {t('Minimum people')}
                  <input
                    type="number"
                    min={1}
                    max={value.employees.length || 100}
                    step={1}
                    aria-label={t('Minimum people for') + ' ' + item.skill + ' · ' + item.skill_id}
                    value={saved.minimum ?? ''}
                    placeholder={t('Everyone')}
                    onChange={(e) => {
                      const minimum = e.target.value ? Number(e.target.value) : undefined;
                      change({
                        skills: value.skills.map((s) =>
                          s.skill_id === item.skill_id ? { ...s, minimum } : s,
                        ),
                      });
                    }}
                  />
                </label>
              )}
              {saved && (
                <label>
                  {t('Required level')}
                  <select
                    aria-label={t('Required level for') + ' ' + item.skill + ' · ' + item.skill_id}
                    title={value.levels[saved.level - 1]}
                    value={saved.level}
                    onChange={(e) => adjust(item, Number(e.target.value))}
                  >
                    {value.levels.map((text, index) => {
                      const label = text.trim().replace(/\s+/g, ' ') || t(skillLevels[index + 1]);
                      const characters = Array.from(label);
                      return (
                        <option key={index} value={index + 1} title={text}>
                          {index + 1} ·{' '}
                          {characters.length > 64 ? characters.slice(0, 63).join('') + '…' : label}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
            </div>
          );
        })}
        {!filtered.length && (
          <p>
            {choices.length
              ? t('No skills match this filter.')
              : browse
                ? t(
                    'Choose an approved procedure, set a target or add a course to include a skill.',
                  )
                : t('Set a target or add a course to make a skill available.')}
          </p>
        )}
        {filtered.length > count && (
          <button type="button" onClick={() => show(count + 50)}>
            {t('Show more skills')}
          </button>
        )}
      </div>
      <small>
        {t(
          'Leave Minimum people blank to require everyone. A smaller minimum changes the staffing gap while each person keeps their individual target.',
        )}
      </small>
    </section>
  );
}

export function MatrixEditor({ owner, route, data, reload, go }: Props) {
  const t = useUiText();
  const source = data.selected ?? undefined;
  const copy = route.edit === 'copy';
  const [value, set, discard, restored] = useLeanDraft<MatrixDraft>(
    ['skills-matrix', route.edit, route.id],
    () => matrixDraft(owner.context.actor_sid, source, copy),
  );
  const task = useLeanTask();
  const [browsing, browse] = useState(false);
  const [adding, start] = useLeanDraft<'one' | 'csv' | null>(
    ['matrix-people-mode', value.matrix_id],
    null,
  );
  const stale =
    source &&
    ((!copy && !!source.definition.archived !== !!value.restore) ||
      (value.copied_from?.version ?? value.expected_version) !== source.version ||
      (!restored && route.version !== source.version));
  const problem = matrixProblem(value, data, t);
  const removingSecond = !!(
    !copy &&
    source?.definition.second_supervisor_sid &&
    !value.second_supervisor_sid
  );
  const change = (fields: Partial<MatrixDraft>) => {
    task.clearError();
    set((current) => ({ ...current, ...fields }));
  };
  const selection = { data, value, change };
  if (browsing && owner.procedures)
    return (
      <AddProcedures
        owner={owner}
        choices={data.choices}
        selected={value.skills}
        finish={(items) => {
          if (items.length) change({ skills: [...value.skills, ...items] });
          browse(false);
        }}
      />
    );
  if (adding)
    return (
      <AddTeam
        owner={owner}
        mode={adding}
        people={data.people}
        value={value}
        finish={(patch) => {
          if (patch) change(patch);
          start(null);
        }}
      />
    );
  function leave() {
    discard();
    go({ view: 'matrices', id: route.id });
  }
  function save() {
    if (stale || problem || task.busy) return;
    const command = {
      ...value,
      ...(removingSecond ? { clear_second_supervisor: true } : {}),
      name: value.name.trim(),
      description: value.description?.trim() || null,
    };
    void task.run(
      (signal) => training.matrix(owner, command, signal, discard),
      (receipt) => {
        discard();
        go({
          view: 'matrices',
          id: receipt.reference,
          notice: t('Matrix saved · Version') + ' ' + receipt.revision,
        });
      },
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <fieldset disabled={task.busy} className="lean-stack">
        <div className="lean-line">
          <h3>
            {copy
              ? t('Copy matrix')
              : value.restore
                ? t('Restore matrix')
                : source
                  ? t('Edit matrix')
                  : t('New matrix')}
          </h3>
          <button type="button" onClick={leave}>
            {t('Discard changes')}
          </button>
        </div>
        {restored && (
          <p role="status" className="lean-note">
            {t('Unsaved selections restored. Check them before saving.')}
          </p>
        )}
        {stale && (
          <div className="lean-caution lean-stack tight" role="alert">
            {t(
              'This matrix changed. Your draft cannot replace the newer version. Review your entries below, then return to the current matrix.',
            )}
            <div>
              <button type="button" onClick={leave}>
                {t('Discard draft and view current matrix')}
              </button>
            </div>
          </div>
        )}
        <section className="lean-panel lean-stack">
          <h3>{t('1. Name the team and choose its supervisor')}</h3>
          <p>
            {copy ? t('Start a separate matrix with the same selections.') + ' ' : ''}
            {t(
              'Supervisors share this view. Saving it leaves individual targets, assessments and access unchanged.',
            )}
          </p>
          <div className="lean-fields">
            <label>
              {t('Default display for this matrix and QR')}
              <select
                value={value.display ?? 'numbers'}
                onChange={(e) => change({ display: e.target.value as MatrixDraft['display'] })}
              >
                <option value="numbers">{t('Numbers')}</option>
                <option value="quadrants">{t('Quarter circles')}</option>
                <option value="percent">{t('Percent of level 4')}</option>
              </select>
            </label>
            <label>
              {t('Matrix name')}
              <input
                required
                maxLength={96}
                placeholder={t('Bay 4 · Day shift')}
                value={value.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
            <label>
              {t('Accountable supervisor')}
              <select
                required
                value={value.supervisor_sid}
                onChange={(e) => change({ supervisor_sid: e.target.value })}
              >
                {!data.supervisors.some((s) => s.sid === value.supervisor_sid) && (
                  <option value={value.supervisor_sid}>
                    {t('Choose an available supervisor')}
                  </option>
                )}
                {data.supervisors.map((s) => (
                  <option
                    key={s.sid}
                    value={s.sid}
                    disabled={s.sid === value.second_supervisor_sid}
                  >
                    {s.name}
                    {s.sid === owner.context.actor_sid ? ' ' + t('(you)') : ''}
                    {data.supervisors.some((other) => other.name === s.name && other.sid !== s.sid)
                      ? ' · ' + s.sid
                      : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Second supervisor (optional)')}
              <select
                value={value.second_supervisor_sid ?? ''}
                onChange={(e) => change({ second_supervisor_sid: e.target.value || undefined })}
              >
                <option value="">{t('No second supervisor')}</option>
                {value.second_supervisor_sid &&
                  !data.supervisors.some((s) => s.sid === value.second_supervisor_sid) && (
                    <option value={value.second_supervisor_sid}>
                      {source?.second_supervisor_name ?? t('Name unavailable')} ·{' '}
                      {t('Reassignment needed')}
                    </option>
                  )}
                {data.supervisors
                  .filter((s) => s.sid !== value.supervisor_sid)
                  .map((s) => (
                    <option key={s.sid} value={s.sid}>
                      {s.name}
                      {s.sid === owner.context.actor_sid ? ' ' + t('(you)') : ''}
                      {data.supervisors.some(
                        (other) => other.name === s.name && other.sid !== s.sid,
                      )
                        ? ' · ' + s.sid
                        : ''}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <small>
            {t(
              'Choose one or two current Skills supervisors. Either can manage this matrix’s sharing. A copy starts with you as its only supervisor.',
            )}
          </small>
          {removingSecond && (
            <p className="lean-caution">
              {t(
                'This version will remove the second supervisor. Earlier versions keep the original selection.',
              )}
            </p>
          )}
          <label>
            {t('Purpose (optional)')}
            <textarea
              rows={2}
              maxLength={1200}
              placeholder={t('Who can check the first clip on the morning shift?')}
              value={value.description ?? ''}
              onChange={(e) => change({ description: e.target.value })}
            />
          </label>
        </section>
        <div className="skills-columns">
          <People
            {...selection}
            start={(mode) => {
              change({});
              start(mode);
            }}
          />
          <Requirements
            {...selection}
            browse={
              owner.procedures
                ? () => {
                    change({});
                    browse(true);
                  }
                : undefined
            }
          />
        </div>
        <section className="lean-panel lean-stack tight">
          <h3>{t('4. Describe the four levels')}</h3>
          <p>
            {t(
              'Use examples from this team’s work. Each description explains the shared level in this matrix.',
            )}
          </p>
          <div className="skills-columns">
            {value.levels.map((meaning, index) => (
              <label key={index}>
                {t('Level')} {index + 1} · {t(skillLevels[index + 1])}
                <textarea
                  rows={2}
                  required
                  maxLength={1200}
                  value={meaning}
                  onChange={(e) => {
                    const levels: MatrixDraft['levels'] = [...value.levels];
                    levels[index] = e.target.value;
                    change({ levels });
                  }}
                />
              </label>
            ))}
          </div>
        </section>
        <section className="lean-panel lean-stack tight">
          <label className="lean-check">
            <input
              type="checkbox"
              checked={!!value.require_signatures}
              onChange={(e) => change({ require_signatures: e.target.checked })}
            />
            {t('Require trainer and operator signatures for manual assessments')}
          </label>
          <small>
            {t(
              'Applies to new individual and group observations for these people and skills, including assessments started elsewhere. Courses use their own completion rules. Earlier records stay intact.',
            )}
          </small>
        </section>
        <div className="lean-line">
          <div>
            <strong>
              {value.employees.length} {t('people ×')} {value.skills.length} {t('skills')}
            </strong>
            {!!value.new_people?.length && (
              <p>
                {t('New records to create on save')} · {value.new_people.length}
              </p>
            )}
            <p>
              {problem ?? t('Each selected person will be checked against every selected skill.')}
            </p>
          </div>
          <div className="lean-actions">
            <button type="button" onClick={reload}>
              {t('Refresh choices')}
            </button>
            <button className="lean-primary" type="submit" disabled={!!problem || !!stale}>
              <Save size={16} />
              {value.restore ? t('Confirm restore') : t('Save matrix')}
            </button>
          </div>
        </div>
        <LeanProblem message={task.error} />
      </fieldset>
    </form>
  );
}
