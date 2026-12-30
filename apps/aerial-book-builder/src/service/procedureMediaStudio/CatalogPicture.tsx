import { useUiText } from '../interfaceLanguage';
import { useEffect, useState } from 'react';
import type { ProcedureContent, SopLink } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { LeanImage, LeanProblem } from '../LeanShared';
import { Attachment } from '../SopMedia';
import type { SopFiles } from '../sopFiles';
import { thumbnailOptions } from './thumbnail';

type Options = Awaited<ReturnType<typeof thumbnailOptions>>;
type Props = {
  draft: ProcedureContent;
  owner: LeanOwner;
  link?: SopLink;
  files: SopFiles;
  change: (sha256?: string) => void;
};

export function CatalogPicture({ draft, owner, link, files, change }: Props) {
  const t = useUiText();
  const { steps, thumbnail_sha256: selected } = draft;
  const [view, set] = useState<{
    steps: typeof steps;
    selected?: string | null;
    options?: Options;
  }>();
  const [preview, show] = useState(false);
  useEffect(() => {
    let current = true;
    void thumbnailOptions(steps, selected, t).then(
      (options) => {
        if (current) set({ steps, selected, options });
      },
      () => {
        if (current) set({ steps, selected });
      },
    );
    return () => {
      current = false;
    };
  }, [steps, selected, t]);
  const current = view?.steps === steps && view.selected === selected;
  useEffect(() => {
    // Drop the pin when its last eligible copy disappears or is relabeled.
    if (current && view?.options?.reverted) change(undefined);
  }, [view, current, change]);
  if (!view) return null;
  if (!view.options)
    return (
      <LeanProblem
        message={t('Could not check the catalog picture. Reopen the draft and try again.')}
      />
    );
  const { choices, active } = view.options;
  if (!active) return null;
  return (
    <div className="lean-panel lean-stack tight">
      <div className="lean-actions studio-cover-picker">
        <label>
          {t('Catalog picture')}
          <select
            disabled={!current}
            value={selected || ''}
            onChange={(event) => change(event.target.value || undefined)}
          >
            <option value="">
              {t('Automatic ·')} {choices[0].label}
            </option>
            {choices.map((choice) => (
              <option key={choice.sha256} value={choice.sha256}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" aria-expanded={preview} onClick={() => show(!preview)}>
          {preview ? t('Hide picture') : t('Preview picture')}
        </button>
      </div>
      <small>
        {t(
          'Pictures view uses the first eligible photo unless you choose one. Videos and bad examples are excluded.',
        )}
      </small>
      {preview && (
        <div className="studio-cover-preview">
          {active.photo ? (
            <LeanImage photo={active.photo} />
          ) : (
            active.media && (
              <Attachment
                key={active.sha256}
                media={active.media}
                owner={owner}
                link={link}
                file={files[active.sha256]}
                zoom={false}
              />
            )
          )}
        </div>
      )}
    </div>
  );
}
