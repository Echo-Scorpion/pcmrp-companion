import type { WorkProcedureAccess, WorkProcedureOption } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';

interface Props {
  options: WorkProcedureOption[];
  value?: WorkProcedureAccess;
  change: (value?: WorkProcedureAccess) => void;
  reviewing: boolean;
}

export function ProcedureGrant({ options, value, change, reviewing }: Props) {
  const t = useUiText();
  if (!options.length && !value) return null;
  const site = options.find((o) => o.site === value?.site && o.reviewed === value?.reviewed);
  const pilot = site?.pilot && (
    <p className="text-warning">{t('This also adds the reader to the Procedures pilot.')}</p>
  );
  if (reviewing)
    return !value ? null : (
      <div className="space-y-1">
        <p>
          <strong>{t('Tagged instructions only')}</strong> · <bdi>{value.site}</bdi>
        </p>
        <p className="break-words">
          <bdi>{value.tags.join(' · ')}</bdi>
        </p>
        {pilot}
      </div>
    );
  return (
    <fieldset className="min-w-0 space-y-2">
      <label>
        {t('Procedure access by tag')}
        <select
          className="employee-input"
          value={site?.site ?? ''}
          onChange={(event) => {
            const next = options.find((o) => o.site === event.target.value);
            change(next && { site: next.site, reviewed: next.reviewed, tags: [] });
          }}
        >
          <option value="">{t('No additional procedure access')}</option>
          {options.map((option) => (
            <option key={option.site} value={option.site}>
              {option.site}
            </option>
          ))}
        </select>
      </label>
      {site && value && (
        <>
          <p>{t('Choose at least one tag. Other access rules still apply.')}</p>
          <div className="flex flex-wrap gap-2">
            {site.tags.map((tag) => (
              <label key={tag} className="flex min-w-0 items-center gap-2 rounded border px-2 py-1">
                <input
                  type="checkbox"
                  checked={value.tags.includes(tag)}
                  onChange={(event) =>
                    change({
                      ...value,
                      tags: site.tags.filter((s) =>
                        s === tag ? event.target.checked : value.tags.includes(s),
                      ),
                    })
                  }
                />
                <bdi className="break-words">{tag}</bdi>
              </label>
            ))}
          </div>
          {pilot}
        </>
      )}
    </fieldset>
  );
}
