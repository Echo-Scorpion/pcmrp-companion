import { useUiText } from '../interfaceLanguage';
import type { IndividualColours as Selection } from './batchDetails';

export default function IndividualColours({
  values,
  change,
}: {
  values: Selection;
  change: (selected: Selection) => void;
}) {
  const t = useUiText();
  return (
    <section className="lean-stack tight">
      <small>{t('Keep the original colors for unselected fields.')}</small>
      <div className="lean-fields">
        {(
          [
            ['header_colour', 'Header background'],
            ['footer_colour', 'Footer background'],
            ['border_colour', 'Page border'],
          ] as const
        ).map(([key, label]) => (
          <div key={key}>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={!!values[key]}
                onChange={(e) =>
                  change({ ...values, [key]: e.target.checked ? '#163273' : undefined })
                }
              />
              {t(label)}
            </label>
            {values[key] && (
              <label>
                <input
                  type="color"
                  aria-label={t(label)}
                  value={values[key]}
                  onChange={(e) => change({ ...values, [key]: e.target.value })}
                />
                {values[key]}
              </label>
            )}
          </div>
        ))}
        {(
          [
            ['header_text', 'Header lettering'],
            ['footer_text', 'Footer lettering'],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {t(label)}
            <select
              value={values[key] ?? ''}
              onChange={(e) => change({ ...values, [key]: e.target.value || undefined })}
            >
              <option value="">{t('Keep each value')}</option>
              <option value="black">{t('Black')}</option>
              <option value="white">{t('White')}</option>
            </select>
          </label>
        ))}
      </div>
      <small>{t('The preview shows the text color used for readability.')}</small>
    </section>
  );
}
