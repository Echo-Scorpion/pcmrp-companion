import { useTagSettings } from './useTagSettings';
import { useUiText } from '../interfaceLanguage';
import { tagKey } from './selection';
import './sharedTags.css';

export function SharedTagField({
  label,
  value,
  change,
  limit = 8,
  separator = ',',
  maxLength,
  placeholder,
  removal = false,
  supplied,
  restricted,
}: {
  label: string;
  value: string;
  change: (next: string) => void;
  limit?: number;
  separator?: ',' | '|';
  maxLength?: number;
  placeholder?: string;
  removal?: boolean;
  supplied?: ReturnType<typeof useTagSettings> | null;
  restricted?: string[];
}) {
  const company = useTagSettings();
  const settings = supplied ?? company;
  const t = useUiText();
  const free = !settings || settings.allow_new || removal;
  const names = value
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean);
  const used = new Set(names.map(tagKey));
  const choices = [
    ...new Set([
      ...(settings?.choices ?? []),
      ...(restricted ?? []).filter((item) => !item.includes(separator)),
    ]),
  ].filter((item) => !used.has(tagKey(item)));
  const text = (
    <label>
      {label}
      <input
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
  if (!settings?.choices.length && !restricted?.length && free) return text;
  return (
    <div className="shared-tag-field">
      {free ? (
        text
      ) : (
        <div role="group" aria-label={label}>
          <span>{label.replace(/ \([^()]*\)|, separated by commas$/g, '')}</span>
          <div className="shared-tag-chips">
            {names.map((name, i) => (
              <button
                type="button"
                key={i}
                aria-label={t('Remove tag') + ' ' + name}
                onClick={() => change(names.filter((_, j) => i !== j).join(separator))}
              >
                {name} ×
              </button>
            ))}
          </div>
        </div>
      )}
      <label>
        <span>{t('Add a Settings tag')}</span>
        <select
          aria-label={t('Add a Settings tag')}
          value=""
          disabled={!choices.length || names.length >= limit}
          onChange={(e) => {
            const next = e.target.value;
            if (choices.includes(next) && !used.has(tagKey(next)) && names.length < limit)
              change([...names, next].join(separator));
          }}
        >
          <option value="">
            {choices.length
              ? t('Choose a tag')
              : settings?.choices.length
                ? t('All available tags selected')
                : t('No shared tags yet.')}
          </option>
          {choices.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {!free && (
        <small>{t('Choose tags from Settings. Keep or remove tags already on this record.')}</small>
      )}
    </div>
  );
}
