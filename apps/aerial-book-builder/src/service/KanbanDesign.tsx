import { SharedTagField } from './sharedTags/SharedTagField';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { RestrictedTags } from './sharedTags/RestrictedTags';
import { ImagePlus, RotateCcw } from 'lucide-react';
import { LeanImage, LeanLoading, LeanPager } from './LeanShared';
import { useLeanData } from './leanHooks';
import type { LeanOwner } from './leanClient';
import {
  kanban,
  type Card,
  type KanbanColor,
  type KanbanHeadings,
  type KanbanSupplier,
  type KanbanTarget,
  type KanbanTemplate,
} from './kanbanClient';
import { colors, headings } from './kanbanCards';
import { captionKeys, captions, changeCaption } from './kanbanLabels';
import { KanbanBarcodeFields } from './KanbanBarcodeFields';
import { KanbanAppearanceFields } from './KanbanAppearanceFields';
import { EmailTemplates } from './kanbanMail/EmailTemplates';
import { toList, enteredRecipients } from './kanbanMail/presets';

export function HeadingFields({
  value,
  change,
  defaults,
}: {
  value: KanbanHeadings;
  change: (value: KanbanHeadings) => void;
  defaults?: KanbanHeadings;
}) {
  const t = useUiText();
  const names = {
    trigger: 'Trigger label',
    refill: 'Refill label',
    source: 'Source label',
    purchase: 'Purchase label',
  } as const;
  return (
    <>
      <div className="lean-fields">
        {(Object.keys(names) as (keyof typeof names)[]).map((key) => (
          <label key={key}>
            {t(names[key])}
            <input
              required
              maxLength={24}
              value={value[key]}
              onChange={(e) => change({ ...value, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <details className="kb-fold">
        <summary>
          {t('Label')} · {t('Part number')}, {t('Description')}, {t('Price')}, {t('Write-on')}
        </summary>
        <div className="lean-fields">
          {captionKeys.map((field) => (
            <label key={field}>
              {t('Label')} · {t(captions[field])}
              <input
                maxLength={24}
                value={value[field] ?? ''}
                onChange={(event) => change(changeCaption(value, field, event.target.value))}
              />
            </label>
          ))}
        </div>
      </details>
      <div className="lean-actions">
        {defaults && (
          <button type="button" onClick={() => change(defaults)}>
            {t('Use site labels')}
          </button>
        )}
        <button type="button" onClick={() => change(headings)}>
          <RotateCcw size={14} />
          {t('Restore original labels')}
        </button>
      </div>
    </>
  );
}

export function ColorInput({
  value,
  change,
}: {
  value: KanbanColor;
  change: (value: KanbanColor) => void;
}) {
  const t = useUiText();
  return (
    <label>
      {t('Band color')}
      <select value={value} onChange={(e) => change(e.target.value as KanbanColor)}>
        {Object.entries(colors).map(([id, name]) => (
          <option key={id} value={id}>
            {t(name)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TemplateInput({
  value,
  change,
}: {
  value: KanbanTemplate;
  change: (value: KanbanTemplate) => void;
}) {
  const t = useUiText();
  return (
    <label>
      {t('Card template')}
      <select value={value} onChange={(e) => change(e.target.value as KanbanTemplate)}>
        <option value="standard">{t('Standard')}</option>
        <option value="write_on">{t('Write-on · add a log line')}</option>
      </select>
    </label>
  );
}

export function TargetInput({
  value,
  change,
  allowSupplier,
}: {
  value: KanbanTarget;
  change: (value: KanbanTarget) => void;
  allowSupplier: boolean;
}) {
  const t = useUiText();
  return (
    <label>
      {t('Pull card QR')}
      <select value={value} onChange={(e) => change(e.target.value as KanbanTarget)}>
        <option value="refill">{t('Refill this bin')}</option>
        <option value="procedure">{t('View approved SOP')}</option>
        <option value="procedure2">{t('View second SOP')}</option>
        {(allowSupplier || value === 'supplier') && (
          <option value="supplier">{t('Open supplier details')}</option>
        )}
        {(allowSupplier || value === 'supplier2') && (
          <option value="supplier2">{t('Second email')}</option>
        )}
      </select>
    </label>
  );
}

export function DesignFields({
  card,
  update,
  defaults,
  buyer,
  restrictedTags,
}: {
  card: Card;
  update: (value: Partial<Card>) => void;
  defaults: KanbanHeadings;
  buyer: boolean;
  restrictedTags?: string[];
}) {
  const t = useUiText();
  const design = card.design ?? {};
  function set(changes: Card['design']) {
    update({ design: { ...design, ...changes } });
  }
  return (
    <section className="lean-panel lean-stack">
      <h3>{t('Design the card')}</h3>
      <div className="lean-fields">
        <TemplateInput
          value={design.template ?? 'standard'}
          change={(template) => set({ template })}
        />
        <ColorInput value={design.color ?? 'auto'} change={(color) => set({ color })} />
        <TargetInput
          value={design.qr_target ?? 'refill'}
          change={(qr_target) => set({ qr_target })}
          allowSupplier={buyer && card.source_kind === 'buy'}
        />
        <SharedTagField
          label={t('Tags (comma separated)')}
          value={design.tags?.join(',') ?? ''}
          maxLength={240}
          placeholder={t('Assembly, Clips')}
          change={(value) => set({ tags: value.split(',') })}
        />
        <RestrictedTags
          values={design.tags ?? []}
          choices={restrictedTags}
          change={(tags) => set({ tags })}
        />
        <label>
          {t('Supplier item (optional)')}
          <input
            maxLength={36}
            value={design.item_code ?? ''}
            placeholder="C-24"
            onChange={(e) => set({ item_code: e.target.value || null })}
          />
        </label>
        <KanbanBarcodeFields
          design={design}
          change={set}
          t={t}
          legacyLabel={t('Code 39 barcode (optional)')}
        />
        <KanbanAppearanceFields design={design} change={set} t={t} />
      </div>
      <small>
        {t(
          'The first tag is used for grouping. Bin labels use the refill code by default. The barcode is for a part scanner.',
        )}
      </small>
      <details className="kb-fold">
        <summary>{t('Change printed field labels')}</summary>
        <HeadingFields
          value={design.headings ?? defaults}
          defaults={defaults}
          change={(value) => set({ headings: value })}
        />
      </details>
    </section>
  );
}

export function SupplierFields({
  value,
  change,
}: {
  value?: KanbanSupplier | null;
  change: (value: KanbanSupplier | null) => void;
}) {
  const t = useUiText();
  const terms = value ?? {};
  function set(changes: KanbanSupplier) {
    change({ ...terms, ...changes });
  }
  return (
    <div className="lean-stack tight">
      <small>
        {t(
          'Only Kanban supervisors with Purchasing access can see these details. You can copy an inquiry. Companion never sends it.',
        )}
      </small>
      <div className="lean-fields">
        <label className="lean-span">
          {t('Supplier email')}
          <input
            inputMode="email"
            dir="ltr"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={toList(terms, ',')}
            maxLength={1300}
            placeholder="orders@example.com"
            onChange={(e) => set(enteredRecipients(e.target.value))}
          />
        </label>
        <small className="lean-span">
          {t('Use up to 8 different addresses in each list, separated by commas.')}
        </small>
        {(['cc', 'bcc'] as const).map((field) => (
          <label key={field}>
            {field.toUpperCase()} {t('(comma separated)')}
            <input
              value={terms[field]?.join(',') ?? ''}
              maxLength={1300}
              onChange={(e) => set({ [field]: e.target.value.split(',') })}
            />
          </label>
        ))}
        {[0, 1].map((index) => (
          <label key={index} className="lean-span">
            {index === 0 ? t('Supplier link') : t('Second link')}
            <input
              type="url"
              value={terms.links?.[index] ?? ''}
              maxLength={512}
              placeholder="https://example.com/parts/C-24"
              onChange={(e) => {
                const links = [terms.links?.[0] ?? '', terms.links?.[1] ?? ''];
                links[index] = e.target.value;
                set({ links });
              }}
            />
          </label>
        ))}
        <label>
          {t('Quoted price')}
          <input
            inputMode="decimal"
            maxLength={13}
            value={terms.price ?? ''}
            onChange={(e) => set({ price: e.target.value || null })}
          />
        </label>
        <label>
          {t('Freight')}
          <input
            inputMode="decimal"
            maxLength={13}
            value={terms.carriage ?? ''}
            onChange={(e) => set({ carriage: e.target.value || null })}
          />
        </label>
        <label>
          {t('Currency')}
          <input
            value={terms.currency ?? (terms.price || terms.carriage ? 'USD' : '')}
            maxLength={3}
            placeholder="USD"
            onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
          />
        </label>
      </div>
      <EmailTemplates value={terms} change={set} t={t} />
      <small>
        {t(
          'Price and freight appear on pull cards printed by a buyer. Contact details stay off the paper.',
        )}
      </small>
      {value && (
        <div>
          <button type="button" onClick={() => change(null)}>
            {t('Clear supplier details')}
          </button>
        </div>
      )}
    </div>
  );
}

export function SavedPhotos({
  owner,
  choose,
}: {
  owner: LeanOwner;
  choose: (photo: NonNullable<Card['photo']>) => void;
}) {
  const t = useUiText();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const page = useLeanData(
    owner,
    kanban.cards,
    { show: 'active', search: search.trim(), offset },
    expanded,
  );
  const items = page.data?.items.filter((row) => row.card.photo);
  return (
    <details
      className="kb-fold"
      open={expanded}
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>
        <ImagePlus size={14} /> {t('Reuse a saved photo')}
      </summary>
      <label>
        {t('Search cards for a photo')}
        <input
          type="search"
          value={search}
          maxLength={80}
          placeholder={t('Part, ID or description')}
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      {!page.data ? (
        <LeanLoading {...page} />
      ) : (
        <>
          <div className="kb-photos">
            {items?.map(
              ({ card }) =>
                card.photo && (
                  <button
                    type="button"
                    key={card.card_id}
                    onClick={() => {
                      if (card.photo) choose(card.photo);
                      setExpanded(false);
                    }}
                  >
                    <LeanImage photo={card.photo} />
                    <span>
                      {card.part_number}
                      <small>{card.card_id}</small>
                    </span>
                  </button>
                ),
            )}
          </div>
          {!items?.length && (
            <p>{t('No photos on this page of active cards. Try another part or upload a file.')}</p>
          )}
          <LeanPager offset={offset} next={page.data.next_offset} size={20} onPage={setOffset} />
        </>
      )}
    </details>
  );
}
