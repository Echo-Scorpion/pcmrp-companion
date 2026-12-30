import { useId, type ReactNode, type Ref } from 'react';
import { ArrowRight, CheckCircle2, CircleAlert, Clock, LockKeyhole } from 'lucide-react';
import { useUiText } from './interfaceLanguage';
import type { SkillsAssignment } from './skillsClient';
import type { LessonPlan } from './skillsLearner';

type Props = {
  plan: LessonPlan;
  assignment: SkillsAssignment;
  review: boolean;
  openSkill: (skill: string) => void;
  region: Ref<HTMLDivElement>;
  noticeId?: string;
  children: ReactNode;
};

export function SkillsLessonItems({
  plan,
  assignment,
  review,
  openSkill,
  region,
  noticeId,
  children,
}: Props) {
  const t = useUiText();
  const regionId = useId();
  const { selected, sections, next, retryHint } = plan;
  const labels = {
    done: t('Complete'),
    open: review ? t('Assigned') : t('Ready'),
    waiting: t('Trainer check'),
    locked: t('Needs coaching'),
  };
  const closed = assignment.cancelled ? t('Cancelled') : assignment.archived ? t('Archived') : '';
  return (
    <div className="skills-lesson-grid">
      <nav className="lean-panel lean-stack skills-item-nav" aria-label={t('Course items')}>
        {sections.map((section, s) => (
          <div className="lean-stack tight" key={s}>
            <h4>
              {s + 1}. {section.title}
            </h4>
            {section.entries.map(({ item, result, unavailable }) => {
              const complete = result.state === 'done';
              const label = complete
                ? labels.done
                : closed || (unavailable ? t('Check course') : labels[result.state]);
              const Icon = complete
                ? CheckCircle2
                : closed || unavailable
                  ? CircleAlert
                  : result.state === 'locked'
                    ? LockKeyhole
                    : Clock;
              return (
                <button
                  type="button"
                  key={item.skill_id}
                  aria-controls={regionId}
                  aria-pressed={selected.item.skill_id === item.skill_id}
                  onClick={() => openSkill(item.skill_id)}
                >
                  <span>
                    <bdi>{item.skill}</bdi>
                    <small>
                      <Icon size={14} aria-hidden /> {label} {t('· Level')} {item.level}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div
        className="lean-stack"
        id={regionId}
        ref={region}
        role="region"
        tabIndex={-1}
        aria-label={selected.item.skill}
        aria-describedby={noticeId}
      >
        {retryHint && (
          <p className="lean-caution" role="status">
            {t('Read the instructions again before your next try.')}
          </p>
        )}
        {children}
        {next && (
          <div className="lean-actions">
            <button
              type="button"
              className="lean-primary"
              onClick={() => openSkill(next.item.skill_id)}
            >
              {t('Continue course')} · <bdi>{next.item.skill}</bdi>
              <ArrowRight size={16} aria-hidden />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
