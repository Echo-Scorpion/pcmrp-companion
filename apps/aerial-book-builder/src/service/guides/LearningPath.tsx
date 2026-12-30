import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { guideLabel } from './guideLabel';
import { Check, ChevronDown, GraduationCap } from 'lucide-react';
import type { GuidePath } from './guideVisibility';
import type { Guide } from './guide';

type Props = {
  paths: readonly GuidePath[];
  path: GuidePath;
  onChange: (path: GuidePath) => void;
  completed: Set<string>;
  review: Set<string>;
  onOpen: (guide: Guide) => void;
};

export function LearningPath({ paths, path, onChange, completed, review, onOpen }: Props) {
  const t = useUiText();
  const { lessons } = path;
  const remaining = lessons.filter((guide) => !completed.has(guide.id));
  const done = lessons.length - remaining.length;
  const next = remaining.find((g) => review.has(g.id)) ?? remaining[0] ?? lessons[0];
  return (
    <section className="guide-course" aria-label={t('Learning path')}>
      <div className="guide-course-head">
        <GraduationCap size={23} aria-hidden />
        <label className="guide-choice">
          <select
            aria-label={t('Learning path')}
            value={path.title}
            onChange={(event) => {
              const selected = paths.find((item) => item.title === event.target.value);
              if (selected) onChange(selected);
            }}
          >
            {paths.map((item) => (
              <option key={item.title} value={item.title}>
                {guideLabel(t, item.title)}
              </option>
            ))}
          </select>
          <ChevronDown size={17} aria-hidden />
        </label>
        <span>
          {formatUi(t('{count} of {total} complete'), { count: done, total: lessons.length })}
        </span>
      </div>
      <progress
        value={done}
        max={lessons.length}
        aria-label={formatUi(t('{title} progress'), { title: guideLabel(t, path.title) })}
      />
      <div className="guide-course-intro">
        <div>
          <h3>{remaining.length ? next.title : t('You finished this path')}</h3>
          <p>{remaining.length ? next.summary : t('Review a lesson or choose another path.')}</p>
        </div>
        <button type="button" className="guide-primary" onClick={() => onOpen(next)}>
          {t(
            review.has(next.id)
              ? 'Review change'
              : done === 0
                ? 'Start here'
                : remaining.length
                  ? 'Continue'
                  : 'Review lessons',
          )}
        </button>
      </div>
      <details key={path.title}>
        <summary>{formatUi(t('See all {count} lessons'), { count: lessons.length })}</summary>
        <ol>
          {lessons.map((guide) => (
            <li key={guide.id}>
              <button type="button" className="guide-link" onClick={() => onOpen(guide)}>
                {guide.title}
                {review.has(guide.id) && (
                  <small className="guide-revised">{t('Review update')}</small>
                )}
                {completed.has(guide.id) && <Check aria-label={t('Completed')} size={19} />}
              </button>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
