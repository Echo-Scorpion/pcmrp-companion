import type { KanbanDesign } from './kanbanClient';
import { localeCodes, interfaceLocales, isLocale } from '../localization/locales';
import { headerInk } from './kanbanAppearance';

type Name =
  | 'Print language'
  | 'Custom field 1'
  | 'Custom field 2'
  | 'Custom header color'
  | 'Header color'
  | 'Header text color'
  | 'Automatic'
  | 'Black'
  | 'White'
  | 'Choose a six-digit header color and readable black or white text.';
export function KanbanAppearanceFields({
  design,
  change,
  t,
}: {
  design: KanbanDesign;
  change: (fields: KanbanDesign) => void;
  t: (name: Name) => string;
}) {
  const { header_color, header_text_color } = design;
  const auto = headerInk(header_color);
  return (
    <>
      {(['custom_field_1', 'custom_field_2'] as const).map((key) => (
        <label key={key}>
          {key === 'custom_field_1' ? t('Custom field 1') : t('Custom field 2')}
          <input
            value={design[key] ?? ''}
            maxLength={25}
            onChange={(e) => change({ [key]: e.target.value || undefined })}
          />
        </label>
      ))}
      <label>
        {t('Print language')}
        <select
          value={design.print_language ?? 'en'}
          onChange={(e) => {
            if (isLocale(e.target.value)) change({ print_language: e.target.value });
          }}
        >
          {localeCodes.map((code) => (
            <option key={code} lang={code} value={code}>
              {interfaceLocales[code]}
            </option>
          ))}
        </select>
      </label>
      <label className="lean-check">
        <input
          type="checkbox"
          checked={header_color != null}
          onChange={(e) =>
            change({
              header_color: e.target.checked ? '#CDEFBC' : undefined,
              header_text_color: undefined,
            })
          }
        />
        {t('Custom header color')}
      </label>
      {header_color != null && (
        <>
          <label>
            {t('Header color')}
            <input
              type="color"
              value={auto ? header_color : '#CDEFBC'}
              onChange={(e) => change({ header_color: e.target.value.toUpperCase() })}
            />
          </label>
          <label>
            {t('Header color')} · #
            <input
              value={header_color}
              maxLength={7}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              onChange={(e) => change({ header_color: e.target.value.toUpperCase() })}
            />
          </label>
          <label>
            {t('Header text color')}
            <select
              value={header_text_color ?? 'auto'}
              onChange={(e) => {
                const color = e.target.value;
                change({
                  header_text_color: color === 'black' || color === 'white' ? color : undefined,
                });
              }}
            >
              <option value="auto">
                {t('Automatic')}
                {auto ? ' · ' + (auto === 'black' ? t('Black') : t('White')) : ''}
              </option>
              <option value="black">{t('Black')}</option>
              <option value="white">{t('White')}</option>
            </select>
          </label>
          {!headerInk(header_color, header_text_color) && (
            <small role="alert">
              {t('Choose a six-digit header color and readable black or white text.')}
            </small>
          )}
        </>
      )}
    </>
  );
}
