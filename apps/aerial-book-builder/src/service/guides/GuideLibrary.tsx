import { useUiText, useUiLanguage } from '../interfaceLanguage';
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import { BookOpen, ChevronDown, Search, X } from 'lucide-react';
import type { SystemId } from '../companySystems';
import { UserAccessContext } from '../userAccess';
import { SessionWorkContext } from '../sessionWork';
import { allowedShortcut, type Shortcut } from '../workspaceShortcuts';
import { sections, type GuidePage } from './guide';
import type { GuideMode } from './guideMode';
import type { HelpRequest } from './recovery';
import { catalogFor, type Shelf } from './guideCatalog';
import type { GuideMatch } from './guideSearch';
import { courseFor } from './courseReader';
import type { Goal } from './handbook';
import { GuideArticle } from './GuideArticle';
import { GuideShelves } from './GuideShelves';
import { GuideBrowse } from './GuideBrowse';
import { useGuideProgress } from './progress';
import { searchShelf } from './searchShelf';
import { guideKey } from './guideKeys';
import './guides.css';

type Props = {
  current: GuidePage;
  systems: readonly SystemId[];
  profile?: string;
  request: HelpRequest;
  dismiss: () => void;
  workspaceMode: GuideMode;
  onShortcut?: (target: Shortcut) => void;
};

type Visit = {
  guide: GuideMatch;
  step?: string;
  watch?: boolean;
  scroll?: number;
  returnTo?: string;
};
const noWork = () => () => {};

export default function GuideLibrary({
  current: requestedPage,
  systems,
  request,
  dismiss,
  profile,
  workspaceMode,
  onShortcut,
}: Props) {
  const t = useUiText();
  const english = useUiLanguage() === 'en';
  const access = useContext(UserAccessContext);
  const work = useContext(SessionWorkContext);
  const unfinished = useSyncExternalStore(
    work?.subscribe ?? noWork,
    () => work?.snapshot().some(({ state }) => state === 'draft' || state === 'pending') ?? false,
    () => true,
  );
  const [catalog] = useState(() => catalogFor(systems, access));
  const { byId, pages, paths } = catalog;
  const current = pages.includes(requestedPage) ? requestedPage : 'basics';
  const recovery =
    request.recovery && byId.has(request.recovery.guide) ? request.recovery : undefined;
  const [query, setQuery] = useState(request.query);
  const [filter, setFilter] = useState<GuidePage | ''>(
    request.pageOnly && current === requestedPage ? current : '',
  );
  const [shelf, setShelf] = useState<Shelf>(
    recovery ? 'recovery' : request.pageOnly ? 'all' : 'home',
  );
  const [goal, setGoal] = useState<Goal | ''>('');
  const [path, setPath] = useState(
    () => paths.find((item) => item.lessons.some((guide) => guide.page === current)) ?? paths[0],
  );
  const [trail, setTrail] = useState<Visit[]>(() =>
    recovery ? [{ guide: byId.get(recovery.guide)!, step: recovery.step }] : [],
  );
  const visit = trail.at(-1);
  const article = visit?.guide;
  const progress = useGuideProgress(profile, workspaceMode, catalog.reading);
  const { complete, review, positions, temporary, toggle, remember } = progress;
  const search = useRef<HTMLInputElement>(null);
  const hints = useId();
  const previous = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const [overForm] = useState(
    () =>
      typeof document !== 'undefined' &&
      !!document.querySelector(
        'dialog[open]:not(.guide-window), [role="dialog"][aria-modal="true"]',
      ),
  );

  function focusSearch() {
    list.current?.scrollTo(0, 0);
    search.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (article) return;
    const last = previous.current;
    if (last?.getClientRects().length) last.focus({ preventScroll: true });
    else {
      focusSearch();
      search.current?.select();
    }
  }, [article]);

  function open(result: GuideMatch) {
    const lesson = byId.get(result.id);
    if (!lesson) return;
    if (!article && document.activeElement instanceof HTMLElement)
      previous.current = document.activeElement;
    const watch =
      !article &&
      (shelf === 'videos' ||
        shelf === 'courses' ||
        (shelf === 'home' && !query && !!positions.get(lesson.id) && !!courseFor(lesson)));
    const guide = result.matchedChapter
      ? { ...lesson, matchedChapter: result.matchedChapter }
      : lesson;
    const earlier = visit
      ? [
          ...trail.slice(0, -1),
          { ...visit, scroll: reader.current?.scrollTop, returnTo: lesson.id, watch: false },
        ]
      : [];
    setTrail([...earlier, { guide, step: result.recovery?.step ?? result.matchedStep, watch }]);
    remember(lesson.id);
  }

  function searchAgain() {
    if (article) {
      previous.current = null;
      setTrail([]);
    } else {
      focusSearch();
      search.current?.select();
    }
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof HTMLElement)) return;
    const source =
      target === search.current
        ? 'query'
        : target.hasAttribute('data-guide-result')
          ? 'result'
          : target.isContentEditable || target.matches('input, textarea, select, video')
            ? 'field'
            : 'other';
    const action = guideKey(event.nativeEvent, source);
    if (!action) return;
    if (action === 'search') {
      event.preventDefault();
      searchAgain();
    } else if (action === 'open') {
      if (!results.first) return;
      event.preventDefault();
      open(results.first);
    } else if (list.current) {
      // Follow the rendered order, skipping collapsed page sections. This
      // includes a definition or worked example above the lesson results.
      const rows = [...list.current.querySelectorAll<HTMLElement>('[data-guide-result]')].filter(
        (row) => row.getClientRects().length,
      );
      if (!rows.length) return;
      event.preventDefault();
      const at = rows.indexOf(target);
      if (action === 'previous' && at === 0) {
        focusSearch();
        return;
      }
      const next =
        action === 'first'
          ? rows[0]
          : action === 'last'
            ? rows.at(-1)
            : rows[at + (action === 'next' ? 1 : -1)];
      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: 'nearest' });
    }
  }

  function select(target: Shelf, role: Goal | '' = '') {
    setShelf(target);
    setGoal(role);
    if (target === 'home' || role) {
      setFilter('');
      setQuery('');
    }
    focusSearch();
  }

  function showAll() {
    setFilter('');
    setQuery('');
    select('all');
  }

  const results = searchShelf(catalog, { shelf, query, current, filter, goal, complete, review });
  const chapter = article && catalog.chapters.get(article.id)?.chapter;
  const sequence = chapter
    ? catalog.manual.filter((item) => item.chapter.goal === chapter.goal)
    : path.lessons;
  const index = sequence.findIndex((item) => item.id === article?.id);
  const destination = article?.page;
  const canLeave = !overForm && !unfinished;
  const jump =
    destination &&
    destination !== 'basics' &&
    destination !== current &&
    profile &&
    onShortcut &&
    canLeave &&
    allowedShortcut({ page: destination }, access)
      ? () => {
          dismiss();
          onShortcut({ page: destination });
        }
      : undefined;

  return (
    <>
      <section className="guide-library" hidden={!!article} onKeyDown={navigate}>
        <header className="guide-head">
          <BookOpen size={25} aria-hidden />
          <h2>{t('Documentation & Tutorials')}</h2>
        </header>
        <div className="guide-panes">
          <GuideShelves
            shelf={shelf}
            onSelect={select}
            counts={{
              courses: catalog.courses.length ? results.courseCount : undefined,
              videos: results.videoCount,
              complete: complete.size,
              review: review.size,
            }}
          />
          <div className="guide-scroll" ref={list}>
            {!english && (
              <p className="guide-content-language">{t('Lesson content is in English.')}</p>
            )}
            <div className="guide-filter">
              <div className="guide-search">
                <Search size={20} aria-hidden />
                <input
                  ref={search}
                  type="search"
                  value={query}
                  maxLength={160}
                  aria-label={t('Search guides')}
                  aria-keyshortcuts="Control+k Meta+k /"
                  aria-describedby={hints}
                  placeholder={t(
                    !english
                      ? 'Search the English lessons'
                      : shelf === 'glossary'
                        ? 'Look up a word or code'
                        : shelf === 'courses'
                          ? 'Find a course or chapter'
                          : 'Ask a question or find a task',
                  )}
                  autoComplete="off"
                  onChange={(event) => {
                    setQuery(event.target.value);
                    list.current?.scrollTo(0, 0);
                  }}
                />
                {query && (
                  <button
                    type="button"
                    aria-label={t('Clear search')}
                    onClick={() => {
                      setQuery('');
                      focusSearch();
                    }}
                  >
                    <X size={18} aria-hidden />
                  </button>
                )}
              </div>
              <label className="guide-choice">
                <select
                  aria-label={t('Filter guides by page')}
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value as GuidePage | '');
                    setGoal('');
                    list.current?.scrollTo(0, 0);
                  }}
                >
                  <option value="">{t('All pages')}</option>
                  {pages.map((page) => (
                    <option key={page} value={page}>
                      {t(sections[page])}
                    </option>
                  ))}
                </select>
                <ChevronDown size={18} aria-hidden />
              </label>
            </div>
            <p id={hints} className="guide-keys">
              <span>
                <kbd>Ctrl K</kbd> {t('Search')}
              </span>
              {!results.empty && (
                <span>
                  <kbd>↓</kbd> {t('Browse')}
                </span>
              )}
              {results.first && (
                <span>
                  <kbd>Enter</kbd> {t('Open first result')}
                </span>
              )}
              <span>
                <kbd>Esc</kbd> {t('Return to task')}
              </span>
            </p>
            <GuideBrowse
              catalog={catalog}
              current={current}
              shelf={shelf}
              results={results}
              goal={goal}
              onGoal={(value) => {
                setGoal(value);
                list.current?.scrollTo(0, 0);
              }}
              onSelect={select}
              path={path}
              onPath={setPath}
              markers={progress}
              open={open}
              onClear={showAll}
              broaden={
                query.trim() && (filter || (shelf !== 'home' && shelf !== 'all'))
                  ? () => {
                      setFilter('');
                      select('all');
                    }
                  : undefined
              }
              onReset={() => {
                setFilter('');
                setGoal('');
                setQuery('');
                focusSearch();
              }}
              onExample={(value) => {
                setQuery(value);
                focusSearch();
              }}
            />
          </div>
        </div>
      </section>
      {article && visit && (
        <GuideArticle
          key={trail.length + '-' + article.id}
          reader={reader}
          scroll={visit.scroll}
          returnTo={visit.returnTo}
          watch={!!visit.watch}
          guide={article}
          catalog={catalog}
          step={visit.step}
          jump={jump}
          dismiss={dismiss}
          next={index >= 0 ? sequence[index + 1] : undefined}
          complete={complete.has(article.id)}
          review={review.has(article.id)}
          temporary={temporary}
          toggle={() => toggle(article.id)}
          position={positions.get(article.id)}
          remember={remember}
          open={open}
          onKeyDown={navigate}
          onSearch={searchAgain}
          back={() => setTrail([])}
          previous={
            trail.length > 1
              ? () => {
                  setTrail(trail.slice(0, -1));
                  remember(trail[trail.length - 2].guide.id);
                }
              : undefined
          }
        />
      )}
    </>
  );
}
