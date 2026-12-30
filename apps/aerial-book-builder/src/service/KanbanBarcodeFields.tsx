import type { KanbanDesign } from './kanbanClient';
import { uppercaseCardKey } from './kanbanCards';

type Name = 'Barcode format' | 'Code 39' | 'Code 128' | 'Print barcode on bin labels';

export function KanbanBarcodeFields({
  design,
  change,
  t,
  legacyLabel,
}: {
  design: KanbanDesign;
  change: (fields: KanbanDesign) => void;
  t: (name: Name) => string;
  legacyLabel?: string;
}) {
  const extended = design.code128 != null;
  const value = design.code128 ?? design.barcode ?? '';
  function update(raw: string, use128: boolean) {
    // No truncation or case change when switching formats. The validation
    // message lets the operator decide how to correct an incompatible code.
    change({
      code128: use128 ? raw : undefined,
      barcode: use128 ? null : raw || null,
      barcode_on_bins: raw && design.barcode_on_bins ? true : undefined,
    });
  }
  return (
    <>
      <label>
        {t('Barcode format')}
        <select
          aria-label={t('Barcode format')}
          value={extended ? '128' : '39'}
          onChange={(event) => update(value, event.target.value === '128')}
        >
          <option value="39">{t('Code 39')}</option>
          <option value="128">{t('Code 128')}</option>
        </select>
      </label>
      <label>
        {extended ? t('Code 128') : (legacyLabel ?? t('Code 39'))}
        <input
          placeholder={extended ? 'Clip/a-24' : 'CLIP-24'}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          dir="ltr"
          maxLength={extended ? 20 : 18}
          value={value}
          onChange={(event) =>
            update(extended ? event.target.value : uppercaseCardKey(event.target.value), extended)
          }
        />
      </label>
      <label className="lean-check">
        <input
          type="checkbox"
          disabled={!value}
          checked={!!design.barcode_on_bins}
          onChange={(event) => change({ barcode_on_bins: event.target.checked || undefined })}
        />
        {t('Print barcode on bin labels')}
      </label>
    </>
  );
}
