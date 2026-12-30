import { useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import type { Assessment, SkillsObservedResult } from '../generated/types.gen';
import { Witnesses } from '../skillsEvidence/Witnesses';
import { sessionProof } from './sessionProof';
import { LeanImage, LeanProblem } from '../LeanShared';
import { lean } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import type { TrainingProps } from '../SkillsTraining';
import type { Subject } from './sessionPlan';

function ObservationProof({
  owner,
  item,
  skillId,
}: {
  owner: TrainingProps['owner'];
  item: SkillsObservedResult;
  skillId: string;
}) {
  const t = useUiText();
  const task = useLeanTask();
  const [evidence, show] = useState<Assessment>();
  if (!owner.valid() || !owner.supervise) return null;
  async function load(signal: AbortSignal) {
    const key = { employee_id: item.employee_id, skill_id: skillId, version: item.version };
    const page = await lean.history(owner, key, signal);
    signal.throwIfAborted();
    const current = sessionProof(item, skillId, page.events, page.next_offset);
    if (!current || !owner.valid() || !owner.supervise)
      throw new Error(
        t('The original evidence is unavailable. Refresh the session and check your access.'),
      );
    return current;
  }
  return (
    <div className="lean-stack tight">
      <button
        type="button"
        disabled={task.busy}
        aria-expanded={!!evidence}
        onClick={() => (evidence ? show(undefined) : void task.run(load, show))}
      >
        {evidence
          ? t('Hide evidence')
          : item.has_photo
            ? t('View photo and signatures')
            : t('Check signatures')}
      </button>
      {evidence?.original && <LeanImage photo={evidence.original} />}
      {evidence &&
        (evidence.signatures ? (
          <Witnesses pair={evidence.signatures} />
        ) : (
          <small>{t('No signatures were collected with this observation.')}</small>
        ))}
      <LeanProblem message={task.error} />
    </div>
  );
}

export function Source({ item }: { item: Subject }) {
  const t = useUiText();
  if (item.manual)
    return (
      <small>
        {item.manual.code} · {t('Rev')} {item.manual.revision}
      </small>
    );
  if (item.procedure_id)
    return (
      <small>
        SOP {item.procedure_id} · {t('Rev')} {item.procedure_revision}
      </small>
    );
  return <small>{t('General activity')}</small>;
}

export function SessionEvidence({
  owner,
  go,
  item: r,
  skillId,
}: TrainingProps & { item: SkillsObservedResult; skillId: string }) {
  const t = useUiText();
  return (
    <div className="lean-line">
      <div>
        {r.subject && (
          <p>
            <strong>
              {r.subject.skill} · {skillId}
            </strong>{' '}
            <Source item={r.subject} />
          </p>
        )}
        <strong>
          {r.employee} · {r.employee_id} {t('· Level')} {r.level}
        </strong>
        <small>
          {r.trainer} {t('· Recorded by')} {r.recorded_by_name ?? r.recorded_by} ·{' '}
          {new Date(r.recorded_at).toLocaleString()}
          {r.expires_on && ' · ' + t('Expires') + ' ' + r.expires_on}
        </small>
        <p>{r.evidence}</p>
        {skillId && (
          <ObservationProof
            key={[r.employee_id, skillId, r.version].join('/')}
            owner={owner}
            item={r}
            skillId={skillId}
          />
        )}
      </div>
      <button
        type="button"
        onClick={() =>
          go({
            view: 'report',
            filter: {
              employee_id: r.employee_id,
              skill_id: skillId ?? undefined,
            },
          })
        }
      >
        {t('View history')}
      </button>
    </div>
  );
}
