import { useUiText, type UiKey } from '../interfaceLanguage';
import { printColours } from '../instructionPaper';
import { kinds, toggleKind, type Kind, type SopFilters } from './criteria';

const types = {
  advanced: 'Advanced',
  tracked: 'Tracked',
  checklist: 'Checks',
  video: 'Videos',
  critical: 'Critical steps',
  translated: 'Translations',
  photo: 'With a picture',
  manual: 'Whole manual',
} as const satisfies Record<Kind, UiKey>;
const sorts = {
  id: 'Procedure ID',
  id_desc: 'Procedure ID, descending',
  title: 'Title',
  title_desc: 'Title, descending',
  recent: 'Last changed',
  oldest: 'Oldest change first',
  due: 'Review date',
  due_desc: 'Latest review date first',
} as const satisfies Record<NonNullable<SopFilters['sort']>, UiKey>;
const presets = Object.keys(printColours) as (keyof typeof printColours)[];

export type FinderProps = {
  filters: SopFilters;
  change: (next: SopFilters) => void;
  supervise: boolean;
};

export function Filters({ filters, change, supervise }: FinderProps) {
  const t = useUiText();
  const update = (next: SopFilters) => change({ ...filters, ...next });
  const current = kinds(filters);
  const color = filters.header_colour?.toLowerCase() || '';
  const custom = color && !presets.some((name) => printColours[name] === color);
  return (
    <div className="sop-criteria">
      <div className="sop-criteria-row">
        <label>
          {t('Sort by')}
          <select
            value={filters.sort ?? 'id'}
            onChange={(e) => update({ sort: e.target.value as SopFilters['sort'] })}
          >
            {Object.entries(sorts).map(([key, label]) => (
              <option value={key} key={key}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Folder scope')}
          <select
            value={filters.folder_scope ?? 'exact'}
            onChange={(e) => {
              const scope = e.target.value as SopFilters['folder_scope'];
              update({ folder_scope: scope, folder: scope === 'unfiled' ? '' : filters.folder });
            }}
          >
            <option value="exact">{t('Exact folder')}</option>
            <option value="tree">{t('Include subfolders')}</option>
            <option value="unfiled">{t('Unfiled')}</option>
          </select>
        </label>
        <label>
          {t('Folder')}
          <input
            maxLength={96}
            placeholder={t('Exact folder name')}
            disabled={filters.folder_scope === 'unfiled'}
            value={filters.folder ?? ''}
            onChange={(e) => update({ folder: e.target.value })}
          />
        </label>
        <label>
          {t('Tag')}
          <input
            maxLength={96}
            placeholder={t('Exact tag')}
            value={filters.tag ?? ''}
            onChange={(e) => update({ tag: e.target.value })}
          />
        </label>
        <label>
          {t('Station')}
          <input
            maxLength={96}
            value={filters.station ?? ''}
            onChange={(e) => update({ station: e.target.value })}
          />
        </label>
        {supervise &&
          (['created_by', 'written_by', 'owned_by'] as const).map((field) => (
            <label key={field}>
              {field === 'created_by'
                ? t('Created by')
                : field === 'owned_by'
                  ? t('Accountable owner')
                  : t('Revision writer')}
              <input
                placeholder={t('Name or part of a name')}
                maxLength={96}
                value={filters[field] ?? ''}
                onChange={(e) => update({ [field]: e.target.value })}
              />
            </label>
          ))}
      </div>
      <fieldset>
        <legend>{t('Procedure types')}</legend>
        <div className="sop-criteria-choice">
          {(Object.keys(types) as Kind[]).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={current.includes(key)}
                onChange={() => change(toggleKind(filters, key))}
              />
              {t(types[key])}
            </label>
          ))}
        </div>
        <small>
          {t(
            'Match every selected type. Advanced includes extra fields, formatted steps or multiple images. Tracked includes a visible task or run on that revision.',
          )}
        </small>
      </fieldset>
      <div className="sop-criteria-row">
        <label>
          {t('Filter dates by')}
          <select
            value={filters.date_field ?? 'changed'}
            onChange={(e) => update({ date_field: e.target.value as SopFilters['date_field'] })}
          >
            <option value="changed">{t('Last change (UTC)')}</option>
            <option value="review">{t('Review date')}</option>
          </select>
        </label>
        {(['date_from', 'date_to'] as const).map((key) => (
          <label key={key}>
            {key === 'date_from' ? t('Start date') : t('End date')}
            <input
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              value={filters[key] ?? ''}
              onChange={(e) => update({ [key]: e.target.value })}
            />
          </label>
        ))}
        <label>
          {t('Header color')}
          <select value={color} onChange={(e) => update({ header_colour: e.target.value })}>
            <option value="">{t('Any header')}</option>
            {presets.map((name) => (
              <option value={printColours[name]} key={name}>
                {t(name)}
              </option>
            ))}
            {custom && <option value={color}>{color}</option>}
          </select>
        </label>
        <div className="sop-criteria-color">
          <label>
            {t('Exact header color')}
            <input
              placeholder="#143955"
              maxLength={7}
              value={filters.header_colour ?? ''}
              onChange={(e) => update({ header_colour: e.target.value })}
            />
          </label>
          <input
            aria-label={t('Choose a header color')}
            type="color"
            value={/^#[0-9a-f]{6}$/.test(color) ? color : printColours.navy}
            onChange={(e) => update({ header_colour: e.target.value })}
          />
        </div>
      </div>
      <div className="sop-criteria-choice">
        <label>
          <input
            type="checkbox"
            checked={!!filters.steps_only}
            onChange={(e) => update({ steps_only: e.target.checked })}
          />
          {t('Search steps only')}
        </label>
        <small>
          {t('Use & between terms. Step search includes translations, warnings and captions.')}
        </small>
        <button type="button" onClick={() => change({})}>
          {t('Reset filters')}
        </button>
      </div>
    </div>
  );
}
