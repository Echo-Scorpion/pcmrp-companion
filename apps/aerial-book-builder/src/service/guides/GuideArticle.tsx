import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type RefObject,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleCheck,
  Lightbulb,
  Search,
  TriangleAlert,
} from 'lucide-react';
import { sections, type Guide } from './guide';
import { courseFor } from './courseReader';
import { lessonWords } from './handbookSearch';
import type { GuideCatalog } from './guideCatalog';
import type { GuideMatch } from './guideSearch';
import { GuideDirections } from './GuideShelves';
import { recording } from './recordings';
import { GuideVideo } from './GuideVideo';

function instruction(text: string) {
  return text
    .split('**')
    .map((part, index) =>
      index % 2 ? <strong key={index}>{part}</strong> : <Fragment key={index}>{part}</Fragment>,
    );
}

type Props = {
  reader: RefObject<HTMLDivElement | null>;
  scroll?: number;
  returnTo?: string;
  guide: GuideMatch;
  catalog: GuideCatalog;
  step?: string;
  jump?: () => void;
  dismiss: () => void;
  watch: boolean;
  next?: Guide;
  complete: boolean;
  review: boolean;
  temporary: boolean;
  toggle: () => void;
  open: (guide: Guide) => void;
  back: () => void;
  previous?: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
  onSearch?: () => void;
  position?: number;
  remember: (id: string, cue: number) => void;
};

export function GuideArticle({
  reader,
  scroll,
  returnTo,
  guide,
  catalog,
  step,
  jump,
  dismiss,
  watch,
  next,
  complete,
  review,
  temporary,
  toggle,
  open,
  back,
  previous,
  onKeyDown,
  onSearch,
  position,
  remember,
}: Props) {
  const t = useUiText();
  const heading = useRef<HTMLHeadingElement>(null);
  const exercise = useRef<HTMLHeadingElement>(null);
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const [selected, setSelected] = useState(step);
  const clip = recording(guide.id);
  const course = courseFor(guide);
  const chapter = catalog.chapters.get(guide.id)?.chapter;
  const courses = course
    ? []
    : catalog.courses.filter(
        (item) => item.page === guide.page || item.related?.includes(chapter?.lesson ?? guide.id),
      );
  const examples = chapter
    ? []
    : catalog.manual
        .filter((item) => item.page === guide.page)
        .sort(
          (a, b) => Number(b.related?.includes(guide.id)) - Number(a.related?.includes(guide.id)),
        )
        .slice(0, 2);
  const words = chapter
    ? catalog.words.filter((word) => chapter.words.includes(word.name))
    : lessonWords(catalog.words, guide);
  const related = (guide.related ?? [])
    .filter((id) => next?.id !== id && !courses.some((course) => course.id === id))
    .map((id) => catalog.byId.get(id))
    .filter((item) => item !== undefined);

  function focusStep(label: string) {
    const target = headings.current.get(label);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }

  useEffect(() => {
    if (scroll !== undefined && reader.current) {
      reader.current.scrollTo(0, scroll);
      const origin = Array.from(
        reader.current.querySelectorAll<HTMLButtonElement>('button[data-guide-destination]'),
      ).find((button) => button.dataset.guideDestination === returnTo);
      const target = origin ?? heading.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    } else if (watch && clip)
      return; // The open player owns keyboard focus.
    else if (step) focusStep(step);
    else heading.current?.focus({ preventScroll: true });
  }, [step, reader, scroll, returnTo, watch, clip]);

  function selectStep(label: string) {
    setSelected(label);
    focusStep(label);
  }

  return (
    <article className="guide-reader" onKeyDown={onKeyDown}>
      <header className="guide-head">
        <button type="button" onClick={back}>
          <ArrowLeft size={17} aria-hidden /> {t('Back to guides')}
        </button>
        {previous && (
          <button type="button" onClick={previous}>
            {t('Previous article')}
          </button>
        )}
        {onSearch && (
          <button
            type="button"
            onClick={onSearch}
            title={t('Search guides') + ' (Ctrl+K)'}
            aria-label={t('Search guides')}
            aria-keyshortcuts="Control+k Meta+k /"
          >
            <Search size={17} aria-hidden /> <span>{t('Search')}</span>
          </button>
        )}
        <span>{t(sections[guide.page])}</span>
        <button type="button" className="guide-return" onClick={dismiss}>
          {t('Return to task')}
        </button>
      </header>
      <div className="guide-scroll" ref={reader} tabIndex={-1}>
        <div className="guide-story">
          <div className="guide-kicker">
            {t(
              chapter
                ? 'Handbook'
                : course
                  ? 'Course'
                  : guide.kind === 'overview'
                    ? 'Overview'
                    : 'Quick guide',
            )}
            {' · '}
            {t(sections[guide.page])}
          </div>
          <h2 dir="auto" lang="en" ref={heading} tabIndex={-1}>
            {guide.title}
          </h2>
          <p dir="auto" lang="en" className="guide-deck">
            {guide.summary}
          </p>
          <div className="guide-reader-actions">
            <label className="guide-choice">
              <select
                aria-label={t('Jump to a written step')}
                value=""
                onChange={(event) => selectStep(event.target.value)}
              >
                <option value="" disabled>
                  {t('Jump to a written step')}
                </option>
                {guide.steps.map(([title], index) => (
                  <option key={title} value={title}>
                    {index + 1}. {title}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} aria-hidden />
            </label>
            {course && (
              <button
                type="button"
                className="guide-link"
                onClick={() => {
                  exercise.current?.focus({ preventScroll: true });
                  exercise.current?.scrollIntoView({ block: 'center' });
                }}
              >
                {t('Try the exercise')} <ChevronDown size={16} aria-hidden />
              </button>
            )}
            {jump && (
              <button type="button" className="guide-link" onClick={jump}>
                {formatUi(t('Open {page}'), { page: t(sections[guide.page]) })}{' '}
                <ArrowUpRight size={17} aria-hidden />
              </button>
            )}
          </div>
          {review && guide.revision && (
            <aside className="guide-update">
              <strong>{t('Changed since you finished this lesson')}</strong>
              <p>{guide.revision.note}</p>
              <button
                type="button"
                className="guide-link"
                onClick={() => selectStep(guide.revision!.step)}
              >
                {t('Show changed step')} <ArrowRight size={16} aria-hidden />
              </button>
            </aside>
          )}
          {chapter && (
            <section className="guide-example">
              <h3>{t('Worked example')}</h3>
              <p>{instruction(chapter.example)}</p>
            </section>
          )}
          {words.length > 0 && (
            <details className="guide-words">
              <summary>{t(chapter ? 'Words in this example' : 'Words in this lesson')}</summary>
              <dl>
                {words.map(({ name, also, meaning }) => (
                  <div key={name}>
                    <dt>
                      {name} <span>{also}</span>
                    </dt>
                    <dd>{meaning}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </div>
        {clip && (
          <GuideVideo
            clip={clip}
            guide={guide}
            autoStart={watch}
            match={guide.matchedChapter}
            position={position}
            remember={remember}
          />
        )}
        <div className="guide-story">
          {guide.warning && (
            <aside className="guide-caution">
              <TriangleAlert size={21} aria-hidden />
              <p>{instruction(guide.warning)}</p>
            </aside>
          )}
          <ol className="guide-steps" lang="en" dir="ltr">
            {guide.steps.map(([action, text]) => (
              <li key={action} aria-current={selected === action ? 'step' : undefined}>
                <h3
                  tabIndex={-1}
                  ref={(node) => {
                    if (node) headings.current.set(action, node);
                    else headings.current.delete(action);
                  }}
                >
                  {action}
                </h3>
                <p>{instruction(text)}</p>
              </li>
            ))}
          </ol>
          <div className="guide-outcome">
            <CircleCheck size={22} aria-hidden />
            <div>
              {chapter && <h3>{t('Check your result')}</h3>}
              <p>{instruction(guide.outcome)}</p>
            </div>
          </div>
          {chapter ? (
            <aside className="guide-caution">
              <TriangleAlert size={21} aria-hidden />
              <div>
                <h3>{chapter.fix[0]}</h3>
                <p>{instruction(chapter.fix[1])}</p>
              </div>
            </aside>
          ) : (
            guide.tip && (
              <div className="guide-tip">
                <Lightbulb size={21} aria-hidden />
                <p>{instruction(guide.tip)}</p>
              </div>
            )
          )}
          {course && (
            <section className="guide-example">
              <h3 ref={exercise} tabIndex={-1}>
                {t('Try it yourself')}
              </h3>
              <p>{instruction(course.practice)}</p>
              <details>
                <summary>{t('Check your answer')}</summary>
                <p>{instruction(course.check)}</p>
              </details>
            </section>
          )}
          <div className="guide-completion">
            <button
              type="button"
              className={complete ? 'guide-checked' : 'guide-primary'}
              onClick={toggle}
              aria-pressed={complete}
            >
              <Check aria-hidden size={17} />{' '}
              {t(complete ? 'Completed' : review ? 'Mark reviewed' : 'Mark complete')}
            </button>
            <small>
              {t(
                temporary
                  ? 'Progress lasts until you close Help.'
                  : 'Progress is personal to your sign-in on this computer.',
              )}{' '}
              {t('Marks are for your own reference.')}
            </small>
          </div>
          {next && (
            <button
              type="button"
              className="guide-next"
              data-guide-destination={next.id}
              onClick={() => open(next)}
            >
              <span>{t(chapter ? 'Next example' : 'Next lesson')}</span> {next.title}{' '}
              <ArrowRight aria-hidden size={18} />
            </button>
          )}
          {examples.length > 0 && (
            <section>
              <h3>{t('Worked examples')}</h3>
              <GuideDirections items={examples} open={open} />
            </section>
          )}
          {courses.length > 0 && (
            <section>
              <h3>{t('Courses for this task')}</h3>
              <GuideDirections items={courses} open={open} />
            </section>
          )}
          {related.length > 0 && (
            <section>
              <h3>{t(chapter ? 'Quick guides for this job' : 'Related guides')}</h3>
              <GuideDirections items={related} open={open} />
            </section>
          )}
        </div>
      </div>
    </article>
  );
}
