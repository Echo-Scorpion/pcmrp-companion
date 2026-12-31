import { SharedTagField } from '../service/sharedTags/SharedTagField';
import { Film, ListPlus } from 'lucide-react';
import {
  interfaceLocales,
  localeCodes,
  isLocale,
  languageDirection,
} from '../localization/locales';
import type { ProcedureContent, SopReviewers } from '../service/generated/types.gen';
import { useWords } from './labels';
import { useUiText } from '../service/interfaceLanguage';

export type Location = { site: string; folder: string; tags: string };
type Props = {
  draft: ProcedureContent;
  revision?: string;
  view: SopReviewers;
  location: Location;
  change: (fields: Partial<ProcedureContent>) => void;
  place: (values: Location) => void;
  start: (video: boolean) => void;
};

export function Details({ draft, view, location, change, place, start, revision }: Props) {
  const t = useWords();
  const ui = useUiText();
  const { site, folder, tags } = location;
  const blank =
    draft.steps.length === 1 &&
    !draft.steps[0].title &&
    !draft.steps[0].instruction &&
    !draft.steps[0].media?.length;
  return (
    <>
      <h1>{t('details')}</h1>
      {revision && (
        <strong>
          {draft.procedure_id} · {ui('Revision')} {revision}
        </strong>
      )}
      <div className="mobile-panel">
        <label>
          {t('title')}
          <input
            maxLength={96}
            value={draft.title}
            onChange={(e) => change({ title: e.target.value })}
          />
        </label>
        {!revision && (
          <>
            <label>
              {t('reference')}
              <input
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={31}
                aria-describedby="reference-hint"
                value={draft.procedure_id}
                onChange={(e) => change({ procedure_id: e.target.value.toUpperCase() })}
              />
            </label>
            <small id="reference-hint">{t('referenceHint')}</small>
          </>
        )}
        {draft.translations?.map((translation, index) => (
          <label key={translation.language}>
            {t('title')} · {translation.language}
            <input
              lang={translation.language}
              dir="auto"
              maxLength={96}
              value={translation.title}
              onChange={(event) =>
                change({
                  translations: draft.translations?.map((item, n) =>
                    n === index ? { ...item, title: event.target.value } : item,
                  ),
                })
              }
            />
          </label>
        ))}
        <label>
          {t('station')}
          <input
            maxLength={96}
            value={draft.station}
            onChange={(e) => change({ station: e.target.value })}
          />
        </label>
        <label>
          {t('language')}
          <select
            disabled={!!revision}
            value={draft.language}
            onChange={(e) => change({ language: e.target.value })}
          >
            {!isLocale(draft.language) && <option value={draft.language}>{draft.language}</option>}
            {localeCodes.map((code) => (
              <option key={code} value={code} lang={code} dir={languageDirection(code)}>
                {interfaceLocales[code]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mobile-panel">
        {view.sites && (
          <label>
            {t('site')}
            <select
              disabled={!!revision}
              value={site}
              onChange={(e) => place({ ...location, site: e.target.value })}
            >
              <option value="">{t('select')}</option>
              {view.sites.map((name) => (
                <option value={name} key={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t(view.sites ? 'subfolder' : 'folder')}
          <input
            maxLength={96}
            readOnly={!!revision}
            value={folder}
            onChange={(e) => place({ ...location, folder: e.target.value })}
          />
        </label>
        {revision ? (
          <label>
            {t('tags')}
            <input readOnly value={tags} />
          </label>
        ) : (
          <SharedTagField
            label={t('tags')}
            supplied={view.tag_settings}
            restricted={view.restricted_tags}
            maxLength={782}
            value={tags}
            change={(tags) => place({ ...location, tags })}
          />
        )}
        {!!view.restricted_tags?.length && (
          <small>
            {t('restricted')} · {view.restricted_tags.join(', ')}
          </small>
        )}
        <label>
          {t('reason')}
          <textarea
            maxLength={1200}
            rows={2}
            value={draft.revision_note}
            onChange={(e) => change({ revision_note: e.target.value })}
          />
        </label>
        <label>
          {t('signoffs')}
          <select
            value={draft.signoffs}
            disabled={!!revision}
            onChange={(e) => change({ signoffs: e.target.value === '2' ? 2 : 1 })}
          >
            <option value={1}>1</option>
            <option value={2}>2</option>
          </select>
        </label>
      </div>
      <button type="button" className="primary" onClick={() => start(false)}>
        <ListPlus />
        {t(blank ? 'standard' : 'steps')}
      </button>
      {draft.steps.length < 40 && (
        <button type="button" onClick={() => start(true)}>
          <Film />
          {t('video')}
        </button>
      )}
      <small>{t('idle')}</small>
    </>
  );
}
