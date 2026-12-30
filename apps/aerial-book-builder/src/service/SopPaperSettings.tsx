import { useUiText } from './interfaceLanguage';
import type { ProcedureContent, SopPaper } from './generated/types.gen';
import { SopCoverEditor } from './SopCover';
import type { ReadWord } from './procedureImport/source';
import { BrandSettings, CardSettings, PageSettings } from './procedurePaper/PrintSettings';

export function SopPaperSettings({
  paper,
  draft,
  reading,
  readWord,
  change,
}: {
  paper?: SopPaper | null;
  draft?: ProcedureContent;
  reading?: (busy: boolean) => void;
  readWord?: ReadWord;
  change: (next: SopPaper) => void;
}) {
  const t = useUiText();
  const update = (patch: Partial<SopPaper>) => change({ ...paper, ...patch });
  return (
    <div className="lean-stack tight">
      <div className="lean-fields">
        <label>
          {t('Letter paper')}
          <select
            value={paper?.orientation ?? 'portrait'}
            onChange={(e) => update({ orientation: e.target.value as SopPaper['orientation'] })}
          >
            <option value="portrait">{t('Portrait')}</option>
            <option value="landscape">{t('Landscape')}</option>
          </select>
        </label>
        <label>
          {t('Steps per page, up to')}
          <select
            value={paper?.steps_per_page ?? 4}
            onChange={(e) =>
              update({ steps_per_page: Number(e.target.value) as SopPaper['steps_per_page'] })
            }
          >
            {[1, 2, 4, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Header and border')}
          <select
            value={paper?.colour ?? 'navy'}
            onChange={(e) => update({ colour: e.target.value as SopPaper['colour'] })}
          >
            <option value="navy">{t('Navy')}</option>
            <option value="teal">{t('Teal')}</option>
            <option value="graphite">{t('Graphite')}</option>
            <option value="burgundy">{t('Burgundy')}</option>
          </select>
        </label>
        <label>
          {t('Watermark (optional)')}
          <input
            maxLength={96}
            placeholder={t('Training copy')}
            value={paper?.watermark ?? ''}
            onChange={(e) => update({ watermark: e.target.value || null })}
          />
        </label>
      </div>
      <div className="lean-actions">
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!paper?.cover}
            onChange={(e) => update({ cover: e.target.checked })}
          />{' '}
          {t('Add cover sheet')}
        </label>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!paper?.full_images}
            onChange={(e) => update({ full_images: e.target.checked })}
          />{' '}
          {t('Larger photos')}
        </label>
      </div>
      {paper?.full_images && (
        <small>
          {t('Show one full-width photo at a time on paper')}
          {draft && ' ' + t('and in desktop instructions and checks')}.
          {draft &&
            ' ' +
              t(
                'Approved photos also fill the available space in posted guides and training on phones.',
              )}
        </small>
      )}
      <PageSettings paper={paper} update={update} />
      {draft && reading && <BrandSettings paper={paper} update={update} reading={reading} />}
      {draft && <CardSettings paper={paper} update={update} />}
      {draft && (paper?.cover || paper?.cover_notes) && (
        <SopCoverEditor
          draft={draft}
          readWord={readWord}
          change={(cover_notes) => update({ cover_notes })}
        />
      )}
      {!draft && paper?.cover && (
        <small>
          {t(
            'Each copy uses the cover notes approved for that revision. Edit the procedure to change its notes.',
          )}
        </small>
      )}
      <small>
        {t(
          'Long instructions and large photos can take extra pages. Videos print as descriptions with the procedure code.',
        )}
      </small>
    </div>
  );
}
