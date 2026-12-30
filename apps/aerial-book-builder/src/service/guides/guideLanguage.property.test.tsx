import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { localeCodes } from '../../localization/locales';
import { UiLanguageContext, uiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import { GuideShelves } from './GuideShelves';
import { GuideVideo } from './GuideVideo';
import { HelpLauncher } from './HelpLauncher';
import { LearningPath } from './LearningPath';
import { PageHelp, RecoveryHelp } from './PageHelp';
import { GuideModeContext } from './guideMode';
import { guides, paths } from './library';
import { recording } from './recordings';

const noop = () => {};
const lesson = guides.find((guide) => guide.course && recording(guide.id))!;
const clip = recording(lesson.id)!;
const options = paths.map(({ title }) => ({ title, lessons: [lesson] }));
const path = { title: 'Inventory · Book Builder', lessons: [lesson] };

function unescapeText(value: string) {
  return value
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

it.each(localeCodes)(
  'keeps the Help actions, progress and chapter controls usable in %s',
  (code) => {
    const t = uiText(code);
    const html = unescapeText(
      renderToStaticMarkup(
        <UiLanguageContext.Provider value={code}>
          <GuideModeContext.Provider value="practice">
            <HelpLauncher placement="sidebar" />
            <PageHelp title="Inventory" />
            <RecoveryHelp topic="book-print" />
            <GuideShelves shelf="home" counts={{ videos: 14 }} onSelect={noop} />
            <LearningPath
              paths={[path, ...options]}
              path={path}
              onChange={noop}
              completed={new Set()}
              review={new Set()}
              onOpen={noop}
            />
            <GuideVideo clip={clip} guide={lesson} autoStart={false} position={1} remember={noop} />
          </GuideModeContext.Provider>
        </UiLanguageContext.Provider>,
      ),
    );
    expect(html).toContain('aria-keyshortcuts="F1"');
    expect(html).toContain(lesson.title);
    expect(html).toContain('value="' + path.title + '"');
    expect(html).toContain(t('Inventory') + ' · ' + t('Book Builder'));
    const messages = [
      'Documentation & Tutorials',
      'Help sections',
      'Handbook',
      'Help with a paused print',
      'Learning path',
      'Watch tutorial',
      'Course chapters',
      'Read video steps',
      'Find a video step',
      'Example data · No sound',
    ] as const;
    for (const key of messages) {
      const label = t(key);
      expect(label.trim().length, key).toBeGreaterThan(0);
      expect(html, key).toContain(label);
    }
    if (code !== 'en') expect(t('Watch tutorial')).not.toBe('Watch tutorial');
    expect(html).toContain(formatUi(t('Help for {page}'), { page: t('Inventory') }));
    expect(html).toContain(formatUi(t('{count} of {total} complete'), { count: 0, total: 1 }));
    expect(html).not.toMatch(/\{(?:time|count|number|total|page|title)\}/);
    expect(clip.id).toBe(lesson.id);
  },
);
