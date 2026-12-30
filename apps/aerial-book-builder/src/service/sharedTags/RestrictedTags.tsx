import { useUiText } from '../interfaceLanguage';
import { appendRestricted, tagKey as key } from './selection';

export function RestrictedTags({
  values,
  choices,
  change,
}: {
  values: string[];
  choices?: string[];
  change: (values: string[]) => void;
}) {
  const t = useUiText();
  if (!choices?.length) return null;
  const current = new Set(values.map(key).filter(Boolean));
  const options = choices.filter((label) => !label.includes(',') && !current.has(key(label)));
  return (
    <label>
      {t('Add a restricted tag')}
      <select
        aria-label={t('Add a restricted tag')}
        value=""
        disabled={!options.length || current.size >= 8}
        onChange={(event) => {
          const next = appendRestricted(values, event.target.value, choices);
          if (next) change(next);
        }}
      >
        <option value="">
          {current.size >= 8
            ? t('Eight tags selected')
            : options.length
              ? t('Choose a tag')
              : t('All available tags selected')}
        </option>
        {options.map((label) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </select>
      <small>
        {t('Readers must belong to every matching group. Earlier releases stay protected.')}
      </small>
    </label>
  );
}
