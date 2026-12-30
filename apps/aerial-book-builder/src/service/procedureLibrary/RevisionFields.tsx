import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import type { ProcedureSummary, SopPaper } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading } from '../LeanShared';
import { RestrictedTags } from '../sharedTags/RestrictedTags';
import { PageSettings } from '../procedurePaper/PrintSettings';
import type { BatchDetails } from './batchDetails';
import IndividualColours from './IndividualColours';

type Props = {
  rows: ProcedureSummary[];
  details?: BatchDetails;
  edit: (values: BatchDetails) => void;
};

export function RevisionFields({ rows, details = {}, edit }: Props) {
  const t = useUiText();
  const [offset, page] = useState(0);
  const { rename, titles, station, orientation, steps_per_page, cover, full_images, palette } =
    details;
  function update(values: BatchDetails) {
    edit({ ...details, ...values });
  }
  return (
    <details className="lean-panel">
      <summary>{t('Titles, station and paper settings')}</summary>
      <div className="lean-stack">
        <p>
          {t(
            'Keep settings you do not want to change. Changes to titles and stations require a training reassessment. Review translated titles separately.',
          )}
        </p>
        <div className="lean-fields">
          <label>
            {t('Procedure titles')}
            <select
              value={rename ? 'replace' : titles ? 'individual' : ''}
              onChange={(event) => {
                page(0);
                update({
                  rename: event.target.value === 'replace' ? { find: '', replace: '' } : undefined,
                  titles: event.target.value === 'individual' ? {} : undefined,
                });
              }}
            >
              <option value="">{t('Keep each title')}</option>
              <option value="replace">{t('Find and replace text')}</option>
              <option value="individual">{t('Edit individual titles')}</option>
            </select>
          </label>
          <label>
            {t('Station')}
            <input
              maxLength={96}
              placeholder={t('Keep each station')}
              value={station ?? ''}
              onChange={(e) => update({ station: e.target.value })}
            />
          </label>
        </div>
        {rename && (
          <>
            <div className="lean-fields">
              <label>
                {t('Find in titles')}
                <input
                  value={rename.find}
                  maxLength={96}
                  onChange={(e) => update({ rename: { ...rename, find: e.target.value } })}
                />
              </label>
              <label>
                {t('Replace with')}
                <input
                  value={rename.replace}
                  maxLength={96}
                  onChange={(e) => update({ rename: { ...rename, replace: e.target.value } })}
                />
              </label>
            </div>
            <small>
              {t('Matches exact text and case. An empty replacement removes the matching words.')}
            </small>
          </>
        )}
        {titles && (
          <>
            <div className="lean-fields">
              {rows.slice(offset, offset + 20).map(({ procedure_id: id, title }) => (
                <label key={id}>
                  {t('Title ·')} {id}
                  <input
                    value={titles[id] ?? title}
                    maxLength={96}
                    onChange={(e) => update({ titles: { ...titles, [id]: e.target.value } })}
                  />
                </label>
              ))}
            </div>
            {rows.length > 20 && (
              <div className="lean-actions">
                <button type="button" disabled={!offset} onClick={() => page(offset - 20)}>
                  {t('Previous titles')}
                </button>
                <span>
                  {offset + 1}–{Math.min(offset + 20, rows.length)} {t('of')} {rows.length}
                </span>
                <button
                  type="button"
                  disabled={offset + 20 >= rows.length}
                  onClick={() => page(offset + 20)}
                >
                  {t('Next titles')}
                </button>
              </div>
            )}
          </>
        )}
        <div className="lean-fields">
          <label>
            {t('Orientation')}
            <select
              value={orientation ?? ''}
              onChange={(e) =>
                update({ orientation: (e.target.value || undefined) as SopPaper['orientation'] })
              }
            >
              <option value="">{t('Keep each orientation')}</option>
              <option value="portrait">{t('Portrait')}</option>
              <option value="landscape">{t('Landscape')}</option>
            </select>
          </label>
          <label>
            {t('Steps per page')}
            <select
              value={steps_per_page ?? ''}
              onChange={(e) =>
                update({
                  steps_per_page: (Number(e.target.value) ||
                    undefined) as SopPaper['steps_per_page'],
                })
              }
            >
              <option value="">{t('Keep each layout')}</option>
              {[1, 2, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Photo size')}
            <select
              value={full_images === undefined ? '' : full_images ? 'full' : 'standard'}
              onChange={(e) =>
                update({ full_images: e.target.value ? e.target.value === 'full' : undefined })
              }
            >
              <option value="">{t('Keep each photo size')}</option>
              <option value="standard">{t('Standard')}</option>
              <option value="full">{t('Full width')}</option>
            </select>
          </label>
          <label>
            {t('Cover sheet')}
            <select
              value={cover === undefined ? '' : cover ? 'on' : 'off'}
              onChange={(e) =>
                update({ cover: e.target.value ? e.target.value === 'on' : undefined })
              }
            >
              <option value="">{t('Keep each cover')}</option>
              <option value="on">{t('Show cover')}</option>
              <option value="off">{t('Remove cover without notes')}</option>
            </select>
          </label>
          <label>
            {t('Header, footer and border')}
            <select
              value={details.colours ? 'individual' : (palette?.colour ?? '')}
              onChange={(e) =>
                update({
                  colours: e.target.value === 'individual' ? {} : undefined,
                  palette:
                    e.target.value && e.target.value !== 'individual'
                      ? { colour: e.target.value as SopPaper['colour'] }
                      : undefined,
                })
              }
            >
              <option value="">{t('Keep each color scheme')}</option>
              <option value="individual">{t('Change individual colors')}</option>
              <option value="navy">{t('Navy')}</option>
              <option value="teal">{t('Teal')}</option>
              <option value="graphite">{t('Graphite')}</option>
              <option value="burgundy">{t('Burgundy')}</option>
            </select>
          </label>
        </div>
        {details.colours && (
          <IndividualColours values={details.colours} change={(colours) => update({ colours })} />
        )}
        {palette && (
          <>
            <small>
              {t(
                'The new scheme replaces custom header, footer, text and border colors. Logos, watermarks and cover notes stay in place.',
              )}
            </small>
            <PageSettings
              paper={palette}
              update={(values) => update({ palette: { ...palette, ...values } })}
            />
          </>
        )}
      </div>
    </details>
  );
}

export function GroupTags({
  owner,
  value,
  edit,
}: {
  owner: LeanOwner;
  value: string;
  edit: (value: string) => void;
}) {
  const t = useUiText();
  const [enabled, show] = useState(false);
  const list = useLeanData(owner, lean.sopReviewers, {}, owner.supervise && enabled);
  if (!enabled)
    return (
      <div>
        <button type="button" onClick={() => show(true)}>
          {t('Choose restricted tags')}
        </button>
      </div>
    );
  if (!list.data) return <LeanLoading {...list} />;
  if (!list.data.restricted_tags?.length)
    return <small>{t('No restricted tags are available.')}</small>;
  return (
    <RestrictedTags
      values={value.split(',')}
      choices={list.data.restricted_tags}
      change={(tags) => edit(tags.join(', '))}
    />
  );
}
