import { useUiText, useUiLanguage, type UiKey } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { ArrowRight, ChevronDown, FileText } from 'lucide-react';
import { sections, type GuidePage } from './guide';
import { GuideHome, GuideResults, Glossary, GlossaryEntry } from './GuideShelves';
import type { GuideCatalog, Shelf } from './guideCatalog';
import type { GuideMatch } from './guideSearch';
import type { GuidePath } from './guideVisibility';
import type { searchShelf } from './searchShelf';
import { goals, type Goal } from './handbook';
import { LearningPath } from './LearningPath';
import type { useGuideProgress } from './progress';

const headings: Record<Shelf, [title: UiKey, noun: string, description: UiKey | '']> = {
  home: ['Search results', 'guide', ''],
  all: ['All guides', 'guide', ''],
  manual: [
    'Handbook',
    'example',
    'Follow a job from the first step to the result. The names and numbers are examples.',
  ],
  courses: [
    'Courses',
    'course',
    'Watch a whole job, jump to a chapter or try the written exercise. Each course uses sample data.',
  ],
  glossary: ['Glossary', 'term', 'Look up a shop term, then see it in a worked example.'],
  overviews: ['Overviews', 'overview', 'Get to know a screen before you try a task.'],
  recovery: [
    'Recovery',
    'recovery step',
    'Choose what went wrong. Read the highlighted step before returning to your task.',
  ],
  videos: ['Videos', 'video', 'Full-window examples with captions. Select a video to play it.'],
  complete: [
    'Completed',
    'guide',
    'Your own reading list. Finishing a lesson here gives no work permissions or qualifications.',
  ],
  review: [
    'Review updates',
    'guide',
    'Open a lesson and choose Show changed step to review just the update.',
  ],
};

type Props = {
  catalog: GuideCatalog;
  current: GuidePage;
  shelf: Shelf;
  results: ReturnType<typeof searchShelf>;
  goal: Goal | '';
  onGoal: (goal: Goal | '') => void;
  onSelect: (shelf: Shelf, goal?: Goal) => void;
  path: GuidePath;
  onPath: (path: GuidePath) => void;
  markers: ReturnType<typeof useGuideProgress>;
  open: (guide: GuideMatch) => void;
  onClear: () => void;
  broaden?: () => void;
  onReset: () => void;
  onExample: (query: string) => void;
};

export function GuideBrowse({
  catalog,
  current,
  shelf,
  results,
  goal,
  onGoal,
  onSelect,
  path,
  onPath,
  markers,
  open,
  onClear,
  broaden,
  onReset,
  onExample,
}: Props) {
  const t = useUiText();
  const english = useUiLanguage() === 'en';
  const { home, grouped, items, examples, definition, preferExample, count, matches, empty } =
    results;
  const { complete, review, last, positions, temporary } = markers;
  const [title, noun, description] = headings[shelf];
  const progress = { complete, review, positions };
  const noCompletions = shelf === 'complete' && !complete.size;
  const noUpdates = shelf === 'review' && !review.size;
  const handbookHits = examples.length > 0 && (
    <section className="guide-examples" aria-label={t('Handbook results')}>
      <h3>{t('In the handbook')}</h3>
      <GuideResults shelf="manual" items={examples.slice(0, 2)} open={open} {...progress} />
      {examples.length > 2 && (
        <button type="button" className="guide-link" onClick={() => onSelect('manual')}>
          {formatUi(t('See all {count} examples'), { count: examples.length })}{' '}
          <ArrowRight size={16} aria-hidden />
        </button>
      )}
    </section>
  );
  return (
    <>
      {home ? (
        <>
          <div className="guide-prompts">
            {t('Try')}
            <button type="button" onClick={() => onExample('What does BOM mean?')}>
              {t('What does BOM mean?')}
            </button>
            <button type="button" onClick={() => onExample('Find a part')}>
              {t('Find a part')}
            </button>
            <button type="button" onClick={() => onExample('Printer jam')}>
              {t('Printer jam')}
            </button>
            <button type="button" onClick={() => onSelect('recovery')}>
              {t('Fix a problem')}
            </button>
          </div>
          <GuideHome
            catalog={catalog}
            current={current}
            last={last}
            positions={positions}
            open={open}
            onGoal={(role) => onSelect('manual', role)}
          />
          {path && (
            <>
              <h3 className="guide-subhead">{t('Follow a learning path')}</h3>
              <LearningPath
                paths={catalog.paths}
                path={path}
                onChange={onPath}
                completed={complete}
                review={review}
                onOpen={open}
              />
            </>
          )}
          <h3 className="guide-subhead">{t('Browse by page')}</h3>
        </>
      ) : (
        <>
          <div className="guide-section-title">
            <h3>{t(title)}</h3>
            <span aria-live="polite">
              {english
                ? count + ' ' + noun + (count === 1 ? '' : 's')
                : t('Results') + ' · ' + count}
              {!!examples.length && (
                <>
                  {' '}
                  ·{' '}
                  <button type="button" onClick={() => onSelect('manual')}>
                    {english
                      ? examples.length +
                        ' worked ' +
                        (examples.length === 1 ? 'example' : 'examples')
                      : t('Worked examples') + ' · ' + examples.length}
                  </button>
                </>
              )}
              {definition && (english ? ' · 1 definition' : ' · ' + t('Definition') + ' · 1')}
            </span>
          </div>
          {description && <p className="guide-intro">{t(description)}</p>}
          {shelf === 'complete' && temporary && <p>{t('Progress lasts until you close Help.')}</p>}
        </>
      )}
      {shelf === 'manual' && (
        <label className="guide-choice guide-job">
          <select
            aria-label={t('Filter handbook by job')}
            value={goal}
            onChange={(event) => onGoal(event.target.value as Goal | '')}
          >
            <option value="">{t('All jobs and roles')}</option>
            {catalog.jobs.map((key) => (
              <option key={key} value={key}>
                {t(goals[key][0])}
              </option>
            ))}
          </select>
          <ChevronDown size={18} aria-hidden />
        </label>
      )}
      {definition && (
        <dl className="guide-answer">
          <GlossaryEntry word={definition} open={open} />
        </dl>
      )}
      {preferExample && handbookHits}
      {empty ? (
        <div className="guide-empty">
          <h3>
            {t(
              noCompletions
                ? 'No completed guides yet'
                : noUpdates
                  ? 'All updates reviewed'
                  : shelf === 'glossary'
                    ? 'No matching terms'
                    : 'No matching guides',
            )}
          </h3>
          <p>
            {t(
              noCompletions
                ? 'Open a guide and choose Mark complete to keep it here.'
                : noUpdates
                  ? 'Your other completed lessons are unchanged.'
                  : shelf === 'glossary'
                    ? 'Try a short name like PO or type the full term, such as purchase order.'
                    : shelf === 'recovery'
                      ? 'Paste the warning or describe what went wrong in a few words.'
                      : 'Try a short phrase like “find a part” or paste the warning you saw.',
            )}
          </p>
          {broaden && (
            <button type="button" className="guide-primary" onClick={broaden}>
              {t('Search all guides with these words')}
            </button>
          )}
          {!results.unfiltered && !noCompletions && !noUpdates && (
            <button type="button" onClick={onReset}>
              {t('Clear filters')}
            </button>
          )}
          <button type="button" onClick={onClear}>
            {t('Show all guides')}
          </button>
        </div>
      ) : grouped ? (
        [...catalog.pages]
          .sort((a, b) => Number(b === current) - Number(a === current))
          .map((page) => {
            const entries = catalog.guides.filter((guide) => guide.page === page);
            return (
              <details key={page} className="guide-topic" open={page === current}>
                <summary>
                  <FileText size={18} aria-hidden />
                  {t(sections[page])}
                  {page === current && page !== 'basics' && <small>{t('Current page')}</small>}
                  <span>{entries.length}</span>
                  <ChevronDown size={18} aria-hidden />
                </summary>
                <GuideResults items={entries} shelf="home" open={open} {...progress} />
              </details>
            );
          })
      ) : shelf === 'glossary' ? (
        <Glossary words={matches} open={open} />
      ) : shelf === 'manual' && results.unfiltered ? (
        catalog.jobs.map((job) => (
          <section key={job} className="guide-subject">
            <h4>
              {t(goals[job][0])} <span>{t(goals[job][1])}</span>
            </h4>
            <GuideResults
              items={catalog.manual.filter((item) => item.chapter.goal === job)}
              shelf={shelf}
              open={open}
              {...progress}
            />
          </section>
        ))
      ) : (
        items.length > 0 && <GuideResults items={items} shelf={shelf} open={open} {...progress} />
      )}
      {!preferExample && handbookHits}
    </>
  );
}
