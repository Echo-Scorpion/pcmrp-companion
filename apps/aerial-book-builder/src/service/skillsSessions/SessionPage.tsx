import { useState } from 'react';
import type { SkillsGroup, SkillsSession, SkillsSessions } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { useLeanData } from '../leanHooks';
import { LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { training, type SkillsProfile } from '../skillsClient';
import { canContinue } from '../skillsGroupTools';
import { SkillsObservation } from '../SkillsObservation';
import type { TrainingProps } from '../SkillsTraining';
import { SessionEditor } from './SessionEditor';
import { SessionEvidence, Source } from './SessionEvidence';
import { observations, remaining, sessionDetail } from './sessionPlan';
import '../skillsMatrices/matrices.css';

type Context = TrainingProps & {
  group: SkillsGroup;
  session: SkillsSession;
  people: SkillsProfile[];
  data: SkillsSessions;
};

function SessionWork({
  session,
  group,
  people,
  data,
  observe,
}: Context & { observe: (skill: string) => void }) {
  const t = useUiText();
  const change = session.change;
  const prior = (change?.group.version ?? session.group.version) !== group.version;
  const members = change?.members ?? session.group.members;
  const labels = new Map(people.map((p) => [p.employee_id, p.employee]));
  return (
    <section className="lean-panel lean-stack">
      <div className="lean-line">
        <h3>
          {t('Session work')} · {session.planned_on}
        </h3>
        {change && (
          <strong>
            {t('Session version')} {change.version}
          </strong>
        )}
      </div>
      <div>
        <strong>
          {t('Current attendees')} · {members.length}
        </strong>
        <p>{members.map((id) => (labels.has(id) ? labels.get(id) + ' · ' + id : id)).join(', ')}</p>
      </div>
      <small>
        {t(
          'Each person needs a separate observation. These counts show recorded work, not current qualifications.',
        )}
      </small>
      {prior && !group.archived && (
        <p className="lean-caution">
          {t(
            'The group changed. Confirm the current attendees and activities in Edit session before recording more results.',
          )}
        </p>
      )}
      {change ? (
        change.subjects.map((item) => {
          const open = remaining(session, item);
          const available = observations(session, group, item, data.targets);
          return (
            <div key={item.skill_id} className="lean-line">
              <div>
                <strong>
                  {item.skill} · {item.skill_id}
                </strong>{' '}
                <Source item={item} />
                <p>
                  {members.length - open.length} {t('of')} {members.length} {t('recorded')}
                </p>
                {!!open.length && !available && !prior && !group.archived && (
                  <small>
                    {t(
                      'Check targets and current material, then review this activity in Edit session.',
                    )}
                  </small>
                )}
              </div>
              {available && (
                <button type="button" onClick={() => observe(item.skill_id)}>
                  {t('Observe')} {item.skill_id}
                </button>
              )}
            </div>
          );
        })
      ) : (
        <div className="lean-line">
          <strong>
            {session.skill_id} · {session.observation_count} {t('of')}{' '}
            {session.group.members.length} {t('recorded')}
          </strong>
          {canContinue(group, session) && session.observation_count! < members.length && (
            <button type="button" onClick={() => observe(session.skill_id!)}>
              {t('Continue observations')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Audit({
  session,
  group,
  data,
  owner,
  go,
  history,
  proofs,
  page,
  proofPage,
}: Context & {
  history: number;
  proofs: number;
  page: (n: number) => void;
  proofPage: (n: number) => void;
}) {
  const t = useUiText();
  return (
    <>
      <section className="lean-panel lean-stack">
        <h3>
          {t('Results from all versions')} · {session.observation_count}
        </h3>
        {session.observations.map((row) => {
          const key = row.skill_id ?? session.skill_id!;
          const earlier = !session.checked?.some(
            (m) =>
              m.employee_id === row.employee_id && m.skill_id === key && m.version === row.version,
          );
          return (
            <div key={[row.employee_id, key, row.version].join('/')}>
              {earlier && <strong className="lean-caution">{t('Earlier evidence')}</strong>}
              <SessionEvidence item={row} owner={owner} go={go} skillId={key} />
            </div>
          );
        })}
        <LeanPager
          size={25}
          next={session.next_observation ?? null}
          offset={proofs}
          onPage={proofPage}
        />
      </section>
      <section className="lean-panel lean-stack">
        <h3>{t('Session changes')}</h3>
        <div>
          <strong>
            {group.name} {t('· Group revision')} {session.group.version} {t('· Original roster')}{' '}
            {session.group.members.join(', ')}
          </strong>
          <p>
            {t('Original activity')} · {session.skill_id}
          </p>
        </div>
        {data.history?.map((item) => (
          <div key={item.version}>
            <strong>
              {t('Session version')} {item.version} {t('· Group revision')} {item.group.version}{' '}
              {t('· Recorded by')} {item.recorded_by_name ?? item.recorded_by} ·{' '}
              {new Date(item.recorded_at).toLocaleString()}
            </strong>
            <p>{item.reason}</p>
            <p>
              {t('Attendees')} · {item.members.join(', ')}
            </p>
            {item.subjects.map((s) => (
              <div key={s.skill_id}>
                {s.skill} · {s.skill_id} <Source item={s} />
              </div>
            ))}
          </div>
        ))}
        <LeanPager size={10} next={data.next_offset} offset={history} onPage={page} />
      </section>
    </>
  );
}

export function SessionPage({
  owner,
  go,
  groupId,
  sessionId,
}: TrainingProps & { groupId: string; sessionId: string }) {
  const t = useUiText();
  const [history, page] = useState(0);
  const [proofs, proofPage] = useState(0);
  const [editing, edit] = useState(false);
  const [skill, observe] = useState('');
  const [notice, announce] = useState('');
  const view = useLeanData(
    owner,
    training.sessions,
    { group_id: groupId, session_id: sessionId, offset: history, observation_offset: proofs },
    owner.supervise,
  );
  const roster = useLeanData(owner, training.roster, {}, owner.supervise);
  if (!owner.supervise) return null;
  const back = (
    <button type="button" onClick={() => go({ view: 'groups', groupId })}>
      {t('Back to group')}
    </button>
  );
  if (!view.data || !roster.data)
    return (
      <>
        <div>{back}</div>
        <LeanLoading {...(!view.data ? view : roster)} />
      </>
    );
  const detail = sessionDetail(view.data, groupId, sessionId);
  if (!detail)
    return (
      <>
        <div>{back}</div>
        <LeanProblem
          message={t('The session could not be verified. Return to the group and refresh.')}
        />
      </>
    );
  const { group, session } = detail;
  const people = roster.data.people;
  const context = { owner, go, people, session, group, data: view.data };
  function refresh(message = '') {
    page(0);
    proofPage(0);
    announce(message);
    roster.reload();
    view.reload();
  }
  if (editing && !group.archived)
    return (
      <SessionEditor
        {...context}
        finish={(saved) => {
          edit(false);
          if (saved) refresh(t('Session updated'));
        }}
      />
    );
  const item = session.change?.subjects.find((s) => s.skill_id === skill);
  const active = item
    ? observations(session, group, item, view.data.targets)
    : skill === session.skill_id &&
        canContinue(group, session) &&
        session.checked!.length < group.members.length
      ? {
          group,
          session: {
            id: sessionId,
            date: session.planned_on,
            skill,
            recorded: session.checked!.map((m) => m.employee_id),
          },
          targets: view.data.targets,
        }
      : null;
  const status = notice ? (
    <p role="status" className="lean-confirm">
      {notice}
    </p>
  ) : null;
  if (active)
    return (
      <>
        {status}
        <SkillsObservation
          key={skill}
          {...active}
          owner={owner}
          go={go}
          people={people}
          cancel={() => observe('')}
          onRecorded={refresh}
        />
      </>
    );
  return (
    <>
      <div className="lean-line">
        <h3>
          {t('Recorded session')} · {group.name}
        </h3>
        <div className="lean-actions">
          {back}
          <button type="button" onClick={() => refresh()}>
            {t('Refresh')}
          </button>
          {!group.archived && (
            <button type="button" className="lean-primary" onClick={() => edit(true)}>
              {t('Edit session')}
            </button>
          )}
        </div>
      </div>
      {status}
      <SessionWork
        {...context}
        observe={(id) => {
          announce('');
          observe(id);
        }}
      />
      <Audit {...context} history={history} proofs={proofs} page={page} proofPage={proofPage} />
    </>
  );
}
