import { useUiText } from '../interfaceLanguage';
import { formatUi } from '../interfaceLanguage/issue';
import type { SopPaper } from '../generated/types.gen';
import { cardFace, pageColours, customColours, type Ink } from '../instructionPaper';
import { LeanPhotoInput } from '../LeanShared';
import './settings.css';

type Props = {
  paper?: SopPaper | null;
  update: (values: Partial<SopPaper>) => void;
};

function Swatch({
  name,
  value,
  change,
}: {
  name: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <label>
      {name}
      <input type="color" value={value} onChange={(e) => change(e.target.value)} />
    </label>
  );
}

export function PageSettings({ paper, update }: Props) {
  const t = useUiText();
  const colors = pageColours(paper);
  const enabled = customColours(paper);
  return (
    <div className="lean-stack tight">
      <label className="lean-check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) =>
            update(
              e.target.checked
                ? { header_colour: colors.header }
                : {
                    header_colour: undefined,
                    footer_colour: undefined,
                    border_colour: undefined,
                    header_text: undefined,
                    footer_text: undefined,
                  },
            )
          }
        />
        {t('Custom PDF colors')}
      </label>
      {enabled && (
        <div className="instruction-swatches">
          {(['Header', 'Footer'] as const).map((name) => {
            const header = name === 'Header';
            const background = header ? colors.header : colors.footer;
            const text = header ? colors.headerText : colors.footerText;
            const requested = header ? paper?.header_text : paper?.footer_text;
            return (
              <div key={name}>
                <Swatch
                  name={header ? t('Header background') : t('Footer background')}
                  value={background}
                  change={(value) =>
                    update(header ? { header_colour: value } : { footer_colour: value })
                  }
                />
                <label>
                  {header ? t('Header text') : t('Footer text')}
                  <select
                    value={requested ?? ''}
                    onChange={(e) => {
                      const next = (e.target.value || null) as Ink | null;
                      update(header ? { header_text: next } : { footer_text: next });
                    }}
                  >
                    <option value="">{t('Automatic')}</option>
                    <option value="black">{t('Black')}</option>
                    <option value="white">{t('White')}</option>
                  </select>
                </label>
                <b style={{ backgroundColor: background, color: text, borderColor: colors.border }}>
                  {t(name)}
                </b>
                {requested && text !== requested && (
                  <small role="status">
                    {formatUi(
                      t('Using {color} for readability. Change the background to use {choice}.'),
                      { color: t(text), choice: t(requested) },
                    )}
                  </small>
                )}
              </div>
            );
          })}
          <Swatch
            name={t('Border color')}
            value={colors.border}
            change={(border_colour) => update({ border_colour })}
          />
        </div>
      )}
    </div>
  );
}

export function BrandSettings({
  paper,
  update,
  reading,
}: Props & { reading: (busy: boolean) => void }) {
  const t = useUiText();
  const brand = paper?.brand;
  return (
    <div className="lean-stack tight">
      <label className="lean-check">
        <input
          type="checkbox"
          checked={!brand}
          onChange={(e) => update({ brand: e.target.checked ? null : {} })}
        />
        {t('Use the UTEM badge')}
      </label>
      {brand && (
        <>
          <small>
            {t('Leave both fields empty to omit the mark. Logos must be PNG or JPEG up to 120 KB.')}
          </small>
          <label>
            {t('Company name (optional)')}
            <input
              maxLength={48}
              value={brand.name ?? ''}
              onChange={(e) => update({ brand: { ...brand, name: e.target.value || null } })}
            />
          </label>
          <LeanPhotoInput
            original
            reading={reading}
            photo={brand.logo}
            labels={{
              checkPhoto: t('Company logo (optional)'),
              caption: t('Logo description'),
              remove: t('Remove logo'),
            }}
            change={(logo) => update({ brand: { ...brand, logo } })}
          />
        </>
      )}
    </div>
  );
}

export function CardSettings({ paper, update }: Props) {
  const t = useUiText();
  const cards = paper?.cards;
  return (
    <div className="lean-stack tight">
      <label className="lean-check">
        <input
          type="checkbox"
          checked={!!cards}
          onChange={(e) => update({ cards: e.target.checked ? {} : null })}
        />
        {t('Customize two-sided QR cards')}
      </label>
      {cards && (
        <>
          <small>
            {t(
              'Station and task cards use the same approved labels. Scanning opens the work. Only a saved result records a pass.',
            )}
          </small>
          <div className="instruction-swatches">
            {[false, true].map((passed) => {
              const name = passed ? 'Passed' : 'Pending';
              const face = cardFace(cards, passed);
              const requested = passed ? cards.passed_text : cards.pending_text;
              return (
                <div key={name}>
                  <Swatch
                    name={passed ? t('Passed background') : t('Pending background')}
                    value={face.background}
                    change={(value) =>
                      update({
                        cards: passed
                          ? { ...cards, passed_colour: value }
                          : { ...cards, pending_colour: value },
                      })
                    }
                  />
                  <Swatch
                    name={passed ? t('Passed text color') : t('Pending text color')}
                    value={requested ?? face.text}
                    change={(value) =>
                      update({
                        cards: passed
                          ? { ...cards, passed_text: value }
                          : { ...cards, pending_text: value },
                      })
                    }
                  />
                  <label>
                    {passed ? t('Passed label') : t('Pending label')}
                    <input
                      maxLength={16}
                      placeholder={passed ? 'DONE' : 'TO DO'}
                      value={(passed ? cards.passed_label : cards.pending_label) ?? ''}
                      onChange={(e) => {
                        const value = e.target.value || null;
                        update({
                          cards: passed
                            ? { ...cards, passed_label: value }
                            : { ...cards, pending_label: value },
                        });
                      }}
                    />
                  </label>
                  <b
                    style={{
                      backgroundColor: face.background,
                      color: face.text,
                      borderColor: face.background,
                    }}
                  >
                    {face.label} · {face.cue}
                  </b>
                  {requested && face.text !== requested && (
                    <small role="status">
                      {formatUi(t('Using {color} for readability. Pick a stronger contrast.'), {
                        color: face.text === '#000000' ? t('black') : t('white'),
                      })}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
          <label>
            {t('Pending or failed side message (optional)')}
            <input
              maxLength={96}
              value={cards.pending_note ?? ''}
              placeholder={t('Who should the operator contact?')}
              onChange={(e) =>
                update({ cards: { ...cards, pending_note: e.target.value || null } })
              }
            />
          </label>
          <label className="lean-check">
            <input
              type="checkbox"
              checked={!!cards.passed_first}
              onChange={(e) => update({ cards: { ...cards, passed_first: e.target.checked } })}
            />
            {t('Print the passed side first')}
          </label>
        </>
      )}
    </div>
  );
}
