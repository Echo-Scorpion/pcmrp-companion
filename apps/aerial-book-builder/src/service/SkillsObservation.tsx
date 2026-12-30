import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import type {
  LeanPhoto,
  SkillCoverage,
  SkillsGroup,
  SkillsObservation as ObservationRecord,
} from './generated/types.gen';
import { LeanPhotoInput, LeanProblem } from './LeanShared';
import { useLeanTask } from './leanHooks';
import { ManagedOriginal } from './skillsMaterials/ManagedOriginal';
import { skillLevels, skillReasons } from './skillCoverage';
import { training, type SkillsProfile } from './skillsClient';
import type { TrainingProps } from './SkillsTraining';
import { PhoneWitness } from './skillsEvidence/PhoneWitness';
import { signRecord } from './skillsEvidence/witness';
import { SignTogether } from './skillsEvidence/Witnesses';
import { blankPair, signingProblem } from './skillsEvidence/witnessRules';
import { Portrait } from './skillsEvidence/FileControls';
import { matchesPerson, profileDetails } from './skillsSessions/roster';

export type ObservationSession = {
  id: string;
  skill: string;
  date: string;
  recorded: string[];
  version?: string;
};

type ObservationProps = TrainingProps & {
  group: SkillsGroup;
  session: ObservationSession;
  people: SkillsProfile[];
  targets: SkillCoverage[];
  onRecorded?: (message: string) => void;
  cancel: () => void;
};

function Witness({
  owner,
  person,
  row,
  group,
  session,
  done,
  cancel,
}: {
  owner: TrainingProps['owner'];
  person: SkillsProfile;
  row: SkillCoverage;
  group: SkillsGroup;
  session: ObservationSession;
  done: () => void;
  cancel: () => void;
}) {
  const t = useUiText();
  const [level, rate] = useState('');
  const [note, describe] = useState('');
  const [signature, sign] = useState('');
  const [expires, renew] = useState('');
  const [photo, attach] = useState<LeanPhoto | null>(null);
  const [reading, read] = useState(false);
  const [observed, confirm] = useState(false);
  const [pair, collect] = useState(blankPair);
  const [optional, request] = useState(false);
  const signed = row.require_signatures || optional;
  const problem = signed ? signingProblem(pair, t) : null;
  function correct() {
    confirm(false);
    collect(blankPair());
  }
  const task = useLeanTask();
  const record: ObservationRecord = {
    expected_context: owner.context,
    group: { group_id: group.group_id, version: group.version },
    session_id: session.id,
    ...(session.version ? { session_version: session.version } : {}),
    employee_id: person.employee_id,
    employee_version: person.version,
    skill_id: session.skill,
    expected_version: row.version,
    observed: true,
    assessment: {
      assessed_on: session.date,
      kind: 'observed',
      level: Number(level),
      trainer: signature.trim(),
      evidence: note.trim(),
      original: photo,
      expires_on: expires || null,
      procedure_id: row.target.procedure_id,
      procedure_revision: row.current_revision,
      ...(row.target.manual ? { manual: row.target.manual } : {}),
    },
  };
  function submit(signal: AbortSignal, phone?: string) {
    return training.observe(owner, signRecord(record, signed ? pair : undefined, phone), signal);
  }
  const verification = (
    <>
      {t('I observed')} {person.employee} {t('perform this task on')} {session.date}.
    </>
  );
  const ready =
    observed && !problem && !reading && level !== '' && !!note.trim() && !!signature.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        void task.run(submit, done);
      }}
    >
      <fieldset className="lean-stack" disabled={task.busy}>
        <h4>
          {person.employee} · {person.employee_id}
        </h4>
        <small>
          {person.station} / {person.shift}
          {person.details && ' · ' + profileDetails(person, t('Clock'))}
        </small>
        {person.has_photo && (
          <Portrait
            key={person.employee_id + '/' + person.version}
            employee={person.employee_id}
            version={person.version}
            name={person.employee}
            owner={owner}
          />
        )}
        <p>
          {t('Target')} {row.target.level} {t('· Last result')} {row.level ?? t('None')} ·{' '}
          {skillReasons(row, t).join(', ')}
        </p>
        {row.target.planned_on && (
          <p>
            {t('Recording this result closes the individual session planned for')}{' '}
            {row.target.planned_on}.
          </p>
        )}
        {row.target.manual && <ManagedOriginal owner={owner} manual={row.target.manual} />}
        {row.target.procedure_id && (
          <p>
            {t('Procedure')} {row.target.procedure_id} {t('· Revision')} {row.current_revision}
          </p>
        )}
        <div className="lean-fields">
          <label>
            {t('Observed level')}
            <select
              required
              value={level}
              onChange={(e) => {
                correct();
                rate(e.target.value);
              }}
            >
              <option value="">{t('Choose a result')}</option>
              {skillLevels.map((label, i) => (
                <option key={label} value={i}>
                  {i} · {t(label)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Expires on (optional)')}
            <input
              type="date"
              min={session.date}
              value={expires}
              onChange={(e) => {
                correct();
                renew(e.target.value);
              }}
            />
          </label>
          <label>
            {t('Assessor name')}
            <input
              maxLength={96}
              required
              value={signature}
              onChange={(e) => {
                correct();
                sign(e.target.value);
              }}
            />
          </label>
        </div>
        {row.level !== null && level !== '' && Number(level) < row.level && (
          <p className="lean-caution">
            {t(
              'This result will lower the current level. The earlier assessment stays in history.',
            )}
          </p>
        )}
        <label>
          {t('What did {employee} demonstrate?').replace('{employee}', () => person.employee)}
          <textarea
            required
            maxLength={1200}
            value={note}
            placeholder={t('Describe the work and result for this person.')}
            onChange={(e) => {
              correct();
              describe(e.target.value);
            }}
          />
        </label>
        <LeanPhotoInput
          original
          reading={read}
          photo={photo}
          change={(next) => {
            correct();
            attach(next);
          }}
        />
        {row.require_signatures ? (
          <strong>{t('Both signatures are required by an active matrix.')}</strong>
        ) : (
          <label className="lean-check">
            <input
              type="checkbox"
              checked={optional}
              onChange={(e) => {
                correct();
                request(e.target.checked);
              }}
            />
            {t('Collect trainer and operator signatures')}
          </label>
        )}
        <PhoneWitness
          owner={owner}
          record={record}
          employee={person.employee}
          skill={row.target.skill}
          disabled={reading || task.busy}
          problem={
            level === ''
              ? t('Choose a result')
              : !note.trim() || !signature.trim()
                ? t('Check required fields, quantities, dates and image sizes.')
                : expires && expires < session.date
                  ? t('The expiry cannot be earlier than the assessment.')
                  : null
          }
          verification={verification}
          submit={submit}
          saved={done}
        />
        {signed && (
          <SignTogether
            value={pair}
            employee={person.employee}
            change={(next) => {
              confirm(false);
              collect(next);
            }}
          />
        )}
        {observed && problem && <LeanProblem message={problem} />}
        <label className="lean-check">
          <input type="checkbox" checked={observed} onChange={(e) => confirm(e.target.checked)} />
          {verification}
        </label>
        <div className="lean-actions">
          <button type="submit" className="lean-primary" disabled={!ready}>
            {t('Record result for')} {person.employee}
          </button>
          <button type="button" onClick={cancel}>
            {t('Discard entry')}
          </button>
        </div>
        <LeanProblem message={task.error} />
      </fieldset>
    </form>
  );
}

export function SkillsObservation({
  owner,
  go,
  onRecorded,
  group,
  people,
  targets,
  session,
  cancel,
}: ObservationProps) {
  const t = useUiText();
  const [selected, choose] = useState('');
  const [filter, search] = useState('');
  const profiles = new Map(
    people.filter((p) => !p.archived && p.version !== '0').map((p) => [p.employee_id, p]),
  );
  const person = group.members.includes(selected) ? profiles.get(selected) : undefined;
  const visible = group.members.filter((id) => {
    const profile = profiles.get(id);
    return profile
      ? matchesPerson(profile, filter)
      : id.toLowerCase().includes(filter.trim().toLowerCase());
  });
  const rows = targets.filter((t) => t.target.skill_id === session.skill);
  const row = rows.find((t) => t.target.employee_id === selected);
  return (
    <section className="lean-panel lean-stack">
      <div className="lean-line">
        <h3>
          {t('Observe')} {rows[0]?.target.skill ?? session.skill} · {session.date}
        </h3>
        {!selected && (
          <button type="button" onClick={cancel}>
            {t('Close session view')}
          </button>
        )}
      </div>
      <p>
        {session.recorded.length} {t('of')} {group.members.length}{' '}
        {t(
          'recorded. Save each result separately. Complete any assigned course for this skill first.',
        )}
      </p>
      {person && row ? (
        <Witness
          owner={owner}
          person={person}
          row={row}
          session={session}
          group={group}
          cancel={() => choose('')}
          done={() => {
            const notice = t('Recorded') + ' ' + person.employee + ' · ' + session.skill + '.';
            if (onRecorded) return onRecorded(notice);
            go({
              view: 'groups',
              groupId: group.group_id,
              sessionId: session.id,
              notice,
            });
          }}
        />
      ) : (
        <>
          <label>
            {t('Search for an attendee')}
            <input
              type="search"
              placeholder={t('Also clock number, department or tag')}
              value={filter}
              onChange={(event) => search(event.target.value)}
            />
          </label>
          <div className="skills-choices">
            {visible.map((id) => {
              const profile = profiles.get(id);
              const target = rows.find((t) => t.target.employee_id === id);
              const reason = session.recorded.includes(id)
                ? t('Recorded')
                : !profile || profile.archived
                  ? t('Unavailable')
                  : !target
                    ? t('Set a target first')
                    : target.gaps.includes('name_conflict')
                      ? t('Check skill name')
                      : target.target.manual && target.gaps.includes('unavailable')
                        ? t(
                            'The linked document is unavailable. Check Documents access and the current version in Training items.',
                          )
                        : target.target.procedure_id && !target.current_revision
                          ? t('Check procedure access')
                          : '';
              return (
                <div className="lean-stack tight" key={id}>
                  <button type="button" disabled={!!reason} onClick={() => choose(id)}>
                    {profile && profile.employee + ' · '}
                    {id} · {reason || t('Record observation')}
                  </button>
                  {profile && (
                    <small>
                      {profile.station} / {profile.shift}
                      {profile.details && ' · ' + profileDetails(profile, t('Clock'))}
                    </small>
                  )}
                </div>
              );
            })}
            {!visible.length && <p>{t('No people match this filter.')}</p>}
          </div>
        </>
      )}
    </section>
  );
}
