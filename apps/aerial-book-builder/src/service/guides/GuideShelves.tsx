import { useUiText, type UiKey } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { useRef } from 'react';
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  BookmarkCheck,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  CirclePlay,
  FileText,
  GraduationCap,
  Home,
  LifeBuoy,
  ListVideo,
  NotebookText,
  TextSearch,
  type LucideIcon,
} from 'lucide-react';
import type { GuideCatalog, Shelf } from './guideCatalog';
import { sections, type Guide, type GuidePage } from './guide';
import type { GuideMatch } from './guideSearch';
import { goals, type Goal } from './handbook';
import type { GlossaryWord } from './glossary';
import { courseFor } from './courseReader';
import { mediaUrl } from './mediaUrl';
import { recording, timecode } from './recordings';

type Open = (guide: GuideMatch) => void;
type Markers = {
  complete: Set<string>;
  review: Set<string>;
  positions: Map<string, number>;
};

const shelves: { id: Shelf; label: UiKey; icon: LucideIcon }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'manual', label: 'Handbook', icon: BookOpen },
  { id: 'courses', label: 'Courses', icon: GraduationCap },
  { id: 'glossary', label: 'Glossary', icon: BookMarked },
  { id: 'all', label: 'All guides', icon: TextSearch },
  { id: 'overviews', label: 'Overviews', icon: NotebookText },
  { id: 'videos', label: 'Videos', icon: ListVideo },
  { id: 'recovery', label: 'Recovery', icon: LifeBuoy },
  { id: 'complete', label: 'Completed', icon: BookmarkCheck },
  { id: 'review', label: 'Review updates', icon: CheckCheck },
];

export function GuideShelves({
  shelf,
  onSelect,
  counts,
}: {
  shelf: Shelf;
  onSelect: (shelf: Shelf) => void;
  counts: Partial<Record<Shelf, number>>;
}) {
  const t = useUiText();
  return (
    <nav className="guide-shelves" aria-label={t('Help sections')}>
      {shelves.map(({ id, label, icon: Icon }) => {
        if (id === 'courses' && counts.courses === undefined) return null;
        if (id === 'review' && !counts.review && shelf !== id) return null;
        return (
          <button
            type="button"
            key={id}
            aria-pressed={shelf === id}
            data-divider={id === 'all' || id === 'complete' ? true : undefined}
            onClick={() => onSelect(id)}
          >
            <Icon size={18} aria-hidden />
            {t(label)}
            {counts[id] !== undefined && <small aria-hidden>{counts[id]}</small>}
          </button>
        );
      })}
    </nav>
  );
}

export function GuideHome({
  catalog,
  current,
  last,
  open,
  onGoal,
  positions,
}: {
  catalog: GuideCatalog;
  current: GuidePage;
  last?: string;
  open: Open;
  onGoal: (goal: Goal) => void;
  positions: Map<string, number>;
}) {
  const t = useUiText();
  const previous = last && catalog.byId.get(last);
  const example =
    current === 'inventory'
      ? catalog.chapters.get('handbook-welcome')
      : catalog.manual.find((item) => item.page === current);
  const course = catalog.courses.find((item) => item.page === current);
  const overview = catalog.guides.find((item) => item.page === current && item.kind === 'overview');
  const intro = previous || example || course || overview || catalog.manual[0];
  const cue = intro && positions.get(intro.id);
  const from = cue && recording(intro.id)?.chapters[cue];
  return (
    <>
      {intro && (
        <section className="guide-feature">
          <div className="guide-kicker">
            {t(previous ? 'Pick up where you left off' : 'Start with an example')}
          </div>
          <h3 lang="en" dir="auto">
            {intro.title}
          </h3>
          <p lang="en" dir="auto">
            {intro.summary}
          </p>
          <div>
            <button
              type="button"
              data-guide-result
              className="guide-primary"
              onClick={() => open(intro)}
            >
              {from
                ? formatUi(t('Resume at {time}'), { time: timecode(from.start) })
                : t(previous ? 'Continue reading' : 'Read example')}
              <ArrowRight size={16} aria-hidden />
            </button>
            {overview && overview.id !== intro.id && (
              <button type="button" className="guide-link" onClick={() => open(overview)}>
                <CirclePlay size={18} aria-hidden />{' '}
                {formatUi(t('{page} overview'), { page: t(sections[current]) })}
              </button>
            )}
            {course && course.id !== intro.id && (
              <button type="button" className="guide-link" onClick={() => open(course)}>
                <GraduationCap size={18} aria-hidden /> {course.title}
              </button>
            )}
          </div>
        </section>
      )}
      <section className="guide-goals" aria-label={t('Choose a job')}>
        <h3>{t('What do you need to do?')}</h3>
        <div>
          {catalog.jobs.map((key) => (
            <button key={key} type="button" onClick={() => onGoal(key)}>
              <span>
                {t(goals[key][0])}
                <small>{t(goals[key][1])}</small>
              </span>
              <ChevronRight size={18} aria-hidden />
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

export function GuideResults({
  items,
  shelf,
  open,
  complete,
  review,
  positions,
}: Markers & { items: GuideMatch[]; shelf: Shelf; open: Open }) {
  const t = useUiText();
  const cards = shelf === 'videos' || shelf === 'courses';
  return (
    <ul className={cards ? 'guide-video-list' : 'guide-results'}>
      {items.map((guide) => {
        const clip = !guide.recovery && recording(guide.id);
        const course = courseFor(guide);
        const chapter = course?.chapters.find((item) => item.cue === guide.matchedCue);
        const cue = positions.get(guide.id);
        const resume = clip && cue && clip.chapters[cue];
        const detail = guide.matchedChapter
          ? timecode(guide.matchedChapter.start) +
            ' · ' +
            (chapter?.title ?? guide.matchedChapter.text)
          : (chapter?.title ?? guide.matchedStep ?? guide.summary);
        return (
          <li key={guide.recovery?.key ?? guide.id}>
            <button type="button" data-guide-result onClick={() => open(guide)}>
              {cards && clip && (
                <span className="guide-poster">
                  <img
                    src={mediaUrl('/companion-guides/' + guide.id + '.jpg')}
                    alt=""
                    loading="lazy"
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                  <CirclePlay aria-hidden size={36} />
                </span>
              )}
              <span className="guide-description">
                <strong lang="en" dir="auto">
                  {guide.title}
                </strong>
                {!guide.recovery && review.has(guide.id) && (
                  <small className="guide-revised">{t('Review update')}</small>
                )}
                <span>
                  {guide.recovery && shelf !== 'recovery' && t('Recovery') + ' · '}
                  {(shelf !== 'home' || guide.recovery) && t(sections[guide.page]) + ' · '}
                  <bdi lang="en">{detail}</bdi>
                </span>
                {course && (
                  <small className="guide-course-info">
                    {formatUi(t('{count} chapters'), { count: course.chapters.length })}
                    {resume && !guide.matchedChapter
                      ? ' · ' + formatUi(t('Resume at {time}'), { time: timecode(resume.start) })
                      : ''}
                  </small>
                )}
              </span>
              {clip && (
                <small className="guide-duration">
                  <CirclePlay size={16} aria-label={t('Video')} /> {timecode(clip.duration)}
                </small>
              )}
              {!guide.recovery && complete.has(guide.id) && (
                <CircleCheck size={18} className="guide-done" aria-label={t('Completed')} />
              )}
              {!cards && <ChevronRight size={18} aria-hidden />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function GlossaryEntry({ word, open }: { word: GlossaryWord; open: Open }) {
  return (
    <div className="guide-definition">
      <dt>
        {word.name} <span>{word.also}</span>
      </dt>
      <dd>
        <p>{word.meaning}</p>
        <p className="guide-sample">{word.example}</p>
        <button
          type="button"
          data-guide-result
          className="guide-link"
          onClick={() => open(word.chapters[0])}
        >
          <FileText size={16} aria-hidden /> {word.chapters[0].title}
        </button>
      </dd>
    </div>
  );
}

export function Glossary({ words, open }: { words: GlossaryWord[]; open: Open }) {
  const t = useUiText();
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const letters = [...new Set(words.map((word) => word.name[0]))];
  return (
    <section className="guide-glossary" aria-label={t('Shop terms')}>
      {words.length > 10 && (
        <nav aria-label={t('Jump to a letter')}>
          {letters.map((letter) => (
            <button
              type="button"
              key={letter}
              onClick={() => {
                const target = headings.current.get(letter);
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'start' });
              }}
            >
              {letter}
            </button>
          ))}
        </nav>
      )}
      {letters.map((letter) => (
        <section key={letter}>
          <h4
            tabIndex={-1}
            ref={(node) => {
              if (node) headings.current.set(letter, node);
              else headings.current.delete(letter);
            }}
          >
            {letter}
          </h4>
          <dl>
            {words
              .filter(({ name }) => name[0] === letter)
              .map((word) => (
                <GlossaryEntry key={word.name} word={word} open={open} />
              ))}
          </dl>
        </section>
      ))}
    </section>
  );
}

export function GuideDirections({ items, open }: { items: Guide[]; open: Open }) {
  return (
    <div className="guide-related">
      {items.map((item) => (
        <button
          type="button"
          key={item.id}
          className="guide-link"
          data-guide-destination={item.id}
          onClick={() => open(item)}
        >
          {item.title} <ArrowRight size={16} aria-hidden />
        </button>
      ))}
    </div>
  );
}
