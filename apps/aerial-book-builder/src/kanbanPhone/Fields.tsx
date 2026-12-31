import { SharedTagField } from '../service/sharedTags/SharedTagField';
import { useRef, type HTMLAttributes, type Ref } from 'react';
import { Camera, ImagePlus } from 'lucide-react';
import {
  changeCardMethod,
  colors,
  headings,
  sourceNames,
  targetNames,
  uppercaseCardKey,
} from '../service/kanbanCards';
import type { Card, KanbanSupplier, KanbanDesign } from '../service/kanbanClient';
import { captions, captionKeys, changeCaption } from '../service/kanbanLabels';
import type { PhoneView } from './requests';
import { useWords, type Label } from './labels';
import { KanbanBarcodeFields } from '../service/KanbanBarcodeFields';
import { KanbanAppearanceFields } from '../service/KanbanAppearanceFields';
import { EmailTemplates } from '../service/kanbanMail/EmailTemplates';
import { toList, enteredRecipients } from '../service/kanbanMail/presets';
import { stockAmount } from '../service/kanbanProgress';
import { leanCode } from '../service/leanValues';

type TextProps = {
  name: Label;
  value?: string | null;
  change: (value: string) => void;
  mode?: HTMLAttributes<HTMLInputElement>['inputMode'];
  max?: number;
  required?: boolean;
  invalid?: boolean;
  example?: string;
  entry?: Ref<HTMLInputElement>;
};
export function Text({
  name,
  value,
  change,
  mode,
  max = 96,
  required,
  invalid,
  example,
  entry,
}: TextProps) {
  const { t } = useWords();
  return (
    <label>
      {t(name)}
      <input
        required={required}
        ref={entry}
        aria-invalid={invalid}
        placeholder={example}
        inputMode={mode}
        maxLength={max}
        value={value ?? ''}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}
export function PickImage({
  scan = false,
  take = false,
  read,
}: {
  scan?: boolean;
  take?: boolean;
  read: (file: File) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const { t } = useWords();
  const label = t(scan ? 'Scan bin label' : take ? 'Take photo' : 'Choose photo');
  return (
    <>
      <button type="button" onClick={() => ref.current?.click()}>
        {take || scan ? <Camera aria-hidden /> : <ImagePlus aria-hidden />}
        {label}
      </button>
      <input
        hidden
        type="file"
        accept="image/jpeg,image/png"
        capture={take || scan ? 'environment' : undefined}
        aria-label={label}
        ref={ref}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) read(file);
        }}
      />
    </>
  );
}

function Supplier({
  value = {},
  change,
}: {
  value?: KanbanSupplier;
  change: (terms: KanbanSupplier) => void;
}) {
  const { t } = useWords();
  function patch(fields: KanbanSupplier) {
    change({ ...value, ...fields });
  }
  return (
    <details>
      <summary>{t('Supplier details')}</summary>
      <div className="kp-group">
        <small>
          {t(
            'Only a buyer can edit these details. No message or order is sent. Separate recipients with commas.',
          )}
        </small>
        <Text
          name="Email"
          value={toList(value, ',')}
          mode="email"
          max={1300}
          change={(email) => patch(enteredRecipients(email))}
        />
        {(['cc', 'bcc'] as const).map((key) => (
          <Text
            key={key}
            name={key === 'cc' ? 'CC' : 'BCC'}
            mode="email"
            max={1300}
            value={value[key]?.join(',')}
            change={(text) => patch({ [key]: text.split(',') })}
          />
        ))}
        <EmailTemplates t={t} phone value={value} change={patch} />
        {[0, 1].map((index) => (
          <Text
            key={index}
            name={index ? 'Second link' : 'Supplier link'}
            mode="url"
            max={512}
            value={value.links?.[index]}
            change={(url) => {
              const links = [value.links?.[0] ?? '', value.links?.[1] ?? ''];
              links[index] = url;
              patch({ links });
            }}
          />
        ))}
        <div className="kp-pair">
          <Text
            name="Quoted price"
            mode="decimal"
            max={13}
            value={value.price}
            change={(price) => patch({ price: price || null })}
          />
          <Text
            name="Freight"
            mode="decimal"
            max={13}
            value={value.carriage}
            change={(carriage) => patch({ carriage: carriage || null })}
          />
        </div>
        <Text
          name="Currency"
          value={value.currency ?? (value.price || value.carriage ? 'USD' : '')}
          max={3}
          change={(currency) => patch({ currency: currency.toUpperCase() })}
        />
      </div>
    </details>
  );
}

type Props = {
  view: PhoneView;
  card: Card;
  update: (fields: Partial<Card>) => void;
  picture: (file: File) => void;
};
export function Fields({ view, card, update, picture }: Props) {
  const { t } = useWords();
  const design = card.design ?? {};
  const buyer = card.source_kind === 'buy';
  const labels = design.headings ?? (view.card ? headings : view.headings);
  const change = (fields: KanbanDesign) => update({ design: { ...design, ...fields } });
  const newPhoto = card.photo?.data !== view.card?.photo?.data;
  return (
    <>
      <section>
        <h2>{t('Part and location')}</h2>
        <label>
          {t('Template')}
          <select
            value={design.template ?? 'standard'}
            onChange={(e) => change({ template: e.target.value as KanbanDesign['template'] })}
          >
            <option value="standard">{t('Standard')}</option>
            <option value="write_on">{t('Write-on')}</option>
          </select>
        </label>
        <Text
          name="Part number"
          value={card.part_number}
          max={48}
          required
          change={(part_number) => update({ part_number })}
        />
        <Text
          name="Description"
          value={card.description}
          change={(description) => update({ description })}
        />
        <Text name="Purpose" value={card.used_for} change={(used_for) => update({ used_for })} />
        <Text name="Area" required value={card.area} change={(area) => update({ area })} />
        <div className="kp-pair">
          <Text
            name="Bin"
            required
            example="A1"
            value={card.bin}
            change={(bin) => update({ bin })}
          />
          <Text
            name="Second bin"
            value={card.second_bin}
            example="A2"
            invalid={!!card.second_bin && leanCode(card.bin) === leanCode(card.second_bin)}
            change={(second_bin) => update({ second_bin })}
          />
        </div>
      </section>
      <section>
        <h2>{t('Photo')}</h2>
        <small>
          {t('Use a clear photo of this part. Public image search is available on the desktop.')}
        </small>
        <div className="kp-pair">
          <PickImage take read={picture} />
          <PickImage read={picture} />
        </div>
        {card.photo && (
          <>
            <img
              src={'data:' + card.photo.mime + ';base64,' + card.photo.data}
              alt={card.photo.alt || t('Photo')}
            />
            {newPhoto ? (
              <Text
                name="Photo description"
                value={card.photo.alt}
                change={(alt) => update({ photo: { ...card.photo!, alt } })}
              />
            ) : (
              <p>{card.photo.alt}</p>
            )}
            <button type="button" onClick={() => update({ photo: null })}>
              {t('Remove photo')}
            </button>
          </>
        )}
      </section>
      <section>
        <h2>{t('Replenishment')}</h2>
        <label>
          {t('Method')}
          <select
            value={card.source_kind}
            onChange={(e) => update(changeCardMethod(card, e.target.value as Card['source_kind']))}
          >
            {Object.entries(sourceNames).map(([id, name]) => (
              <option key={id} value={id}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
        {!buyer && (view.card?.source_kind === 'buy' || card.supplier || card.order_quantity) && (
          <p className="kp-caution">
            {t(
              'Switching from Buy removes purchase quantities, supplier terms and supplier QR actions. Check the changes before saving.',
            )}
          </p>
        )}
        <Text
          name={buyer ? 'Supplier' : 'Source'}
          required
          value={card.source}
          change={(source) => update({ source })}
        />
        <div className="kp-pair">
          <Text
            name="Stock unit"
            max={12}
            required
            value={card.stock_unit}
            change={(stock_unit) => update({ stock_unit })}
          />
          <Text
            name="Lead days"
            mode="numeric"
            max={4}
            value={card.lead_days?.toString()}
            change={(days) => {
              if (/^\d*$/.test(days)) update({ lead_days: days ? Number(days) : null });
            }}
          />
          <Text
            name="Order when this many remain"
            example="20"
            invalid={!!card.trigger && !stockAmount.test(card.trigger)}
            mode="decimal"
            required
            max={13}
            value={card.trigger}
            change={(trigger) => update({ trigger })}
          />
          <Text
            name="Replenish this many"
            example="40"
            invalid={!!card.refill && (!stockAmount.test(card.refill) || Number(card.refill) <= 0)}
            mode="decimal"
            required
            max={13}
            value={card.refill}
            change={(refill) => update({ refill })}
          />
        </div>
        {buyer && (
          <>
            <div className="kp-pair">
              <Text
                name="Purchase quantity"
                mode="decimal"
                max={13}
                value={card.order_quantity}
                change={(order_quantity) => update({ order_quantity })}
              />
              <Text
                name="Purchase unit"
                max={12}
                value={card.order_unit}
                change={(order_unit) => update({ order_unit })}
              />
            </div>
            {view.purchasing && (
              <Supplier
                value={card.supplier ?? undefined}
                change={(supplier) => update({ supplier })}
              />
            )}
          </>
        )}
      </section>
      <section>
        <h2>{t('Card details')}</h2>
        <label>
          {t('Band color')}
          <select
            value={design.color ?? 'auto'}
            onChange={(e) => change({ color: e.target.value as KanbanDesign['color'] })}
          >
            {Object.entries(colors).map(([id, name]) => (
              <option key={id} value={id}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
        {view.procedures && (
          <>
            <Text
              name="SOP"
              max={31}
              value={card.procedure_id}
              change={(procedure_id) =>
                update({ procedure_id: uppercaseCardKey(procedure_id) || null })
              }
            />
            <Text
              name="Second SOP"
              max={31}
              value={card.second_procedure_id}
              change={(second_procedure_id) =>
                update({ second_procedure_id: uppercaseCardKey(second_procedure_id) || undefined })
              }
            />
          </>
        )}
        <label>
          {t('Pull QR')}
          <select
            value={
              !buyer && (design.qr_target === 'supplier' || design.qr_target === 'supplier2')
                ? 'refill'
                : (design.qr_target ?? 'refill')
            }
            onChange={(e) => change({ qr_target: e.target.value as KanbanDesign['qr_target'] })}
          >
            {Object.entries(targetNames)
              .filter(
                ([id]) =>
                  id === 'refill' ||
                  (id === 'supplier' || id === 'supplier2'
                    ? buyer && view.purchasing
                    : view.procedures || view.card?.design?.qr_target === id),
              )
              .map(([id, name]) => (
                <option key={id} value={id}>
                  {t(name)}
                </option>
              ))}
          </select>
        </label>
        {(buyer || design.item_code) && (
          <Text
            name="Supplier item"
            max={36}
            value={design.item_code}
            change={(item_code) => change({ item_code: item_code || null })}
          />
        )}
        <KanbanBarcodeFields design={design} change={change} t={t} />
        <KanbanAppearanceFields design={design} change={change} t={t} />
        <SharedTagField
          label={t('Tags')}
          supplied={view.tag_settings}
          restricted={view.restricted_tags}
          maxLength={240}
          value={design.tags?.join(',') ?? ''}
          change={(value) => change({ tags: value.split(',') })}
        />
        {view.tag_settings?.allow_new !== false && <small>{t('Separate tags with commas.')}</small>}
        {!!view.restricted_tags.length && (
          <small>
            {t('Restricted tags')} · {view.restricted_tags.join(', ')}
          </small>
        )}
        <details>
          <summary>{t('Printed labels')}</summary>
          <div className="kp-group">
            {(
              [
                ['trigger', 'Trigger label'],
                ['refill', 'Refill label'],
                ['source', 'Source label'],
                ['purchase', 'Purchase label'],
              ] as const
            ).map(([key, name]) => (
              <Text
                key={key}
                name={name}
                max={24}
                value={labels[key]}
                change={(text) => change({ headings: { ...labels, [key]: text } })}
              />
            ))}
            {captionKeys.map((field) => (
              <label key={field}>
                {t('Printed labels')} · {t(captions[field])}
                <input
                  maxLength={24}
                  autoComplete="off"
                  value={labels[field] ?? ''}
                  onChange={(event) =>
                    change({ headings: changeCaption(labels, field, event.target.value) })
                  }
                />
              </label>
            ))}
          </div>
        </details>
      </section>
    </>
  );
}
