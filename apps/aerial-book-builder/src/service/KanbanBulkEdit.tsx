import { SharedTagField } from './sharedTags/SharedTagField';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Save } from 'lucide-react';
import type { LeanReceipt, LeanVersion } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import { LeanHeading, LeanLoading, LeanProblem } from './LeanShared';
import {
  kanban,
  sentForReview,
  type KanbanPatch,
  type KanbanSupplier,
  type ReleasedCard,
  type KanbanAccess,
} from './kanbanClient';
import { cardProblem, normalizedSupplier, patchCard, splitNames } from './kanbanCards';
import { loadSelection, protectedCard, verifyReviewedCards } from './kanbanBatch';
import { purchaseUnitNeeded } from './kanbanLabels';
import { cardDifferences } from './kanbanFields';
import { KanbanBatchReceipt } from './KanbanBatchReceipt';
import { RestrictedTags } from './sharedTags/RestrictedTags';
import { ColorInput, TemplateInput, TargetInput, SupplierFields } from './KanbanDesign';
import { KanbanCompare } from './KanbanCompare';
import { leanLabel } from './leanValues';

type Props = {
  owner: LeanOwner;
  close: () => void;
  selection: LeanVersion[];
  saved: (id: string | undefined, message: string, review?: boolean) => void;
};
type Draft = {
  patch: KanbanPatch;
  note: string;
  supplier?: KanbanSupplier | null;
  terms: 'keep' | 'replace' | 'clear';
};
const fields = {
  area: 'Destination area',
  bin: 'First bin',
  second_bin: 'Second bin',
  source: 'Source',
  trigger: 'Trigger quantity',
  refill: 'Refill quantity',
  order_quantity: 'Purchase quantity',
  order_unit: 'Purchase unit',
} as const;
const quantities = ['trigger', 'refill', 'order_quantity'];

function Batch({
  owner,
  selection,
  close,
  complete,
  rows,
  access,
}: Props & {
  rows: ReleasedCard[];
  access: KanbanAccess;
  complete: (receipt: LeanReceipt) => void;
}) {
  const t = useUiText();
  const [draft, change, discard, restored] = useLeanDraft<Draft>(
    ['kanban-bulk', JSON.stringify(selection)],
    { patch: {}, note: '', terms: 'keep' },
  );
  const { patch, note } = draft;
  const task = useLeanTask();
  const [confirm, setConfirm] = useState(false);
  function update(value: Partial<Draft>) {
    change({ ...draft, ...value });
    task.clearError();
    setConfirm(false);
  }
  function set(value: KanbanPatch) {
    update({ patch: { ...patch, ...value } });
  }
  const allBuy = rows.every((row) => (patch.source_kind ?? row.card.source_kind) === 'buy');
  const switching =
    patch.source_kind && rows.some((row) => row.card.source_kind !== patch.source_kind);
  const units = new Set(rows.map((row) => row.card.stock_unit.toUpperCase()));
  const policy = access.policy;
  const changes: KanbanPatch = {};
  if (patch.clear_description) changes.clear_description = true;
  else if (patch.description?.trim()) changes.description = patch.description.trim();
  if (switching) changes.source_kind = patch.source_kind;
  for (const name of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = patch[name]?.trim();
    if (value) changes[name] = value;
  }
  if (patch.clear_second_bin) {
    delete changes.second_bin;
    changes.clear_second_bin = true;
  }
  if (patch.lead_days != null) changes.lead_days = patch.lead_days;
  if (patch.color) changes.color = patch.color;
  if (patch.template) changes.template = patch.template;
  if (patch.qr_target) changes.qr_target = patch.qr_target;
  if (patch.tags) changes.tags = splitNames(patch.tags.join(','));
  if (patch.headings) changes.headings = policy?.headings;
  if (draft.terms === 'replace') changes.supplier = normalizedSupplier(draft.supplier);
  if (draft.terms === 'clear') changes.clear_supplier = true;
  const preview = rows.map(({ card, version }) => ({
    before: card,
    version,
    after: patchCard(card, changes),
  }));
  const errors = preview.flatMap(({ after }) => {
    const issue = cardProblem(after);
    return issue ? [after.card_id + ' · ' + t(issue)] : [];
  });
  const edited = preview
    .filter(({ before, after }) => cardDifferences(before, after).fields.length > 0)
    .map(({ before, version }) => ({ key: before.card_id, version }));
  const protectedRow = rows.find((row) => protectedCard(row, owner));
  const issue = protectedRow
    ? protectedRow.card.card_id +
      (' ' +
        t(
          'has an open refill, a pending change or protected supplier details. Resolve it or select other cards.',
        ))
    : switching && !changes.source
      ? t('Enter the new supplier, work center or source location when changing card type.')
      : draft.terms === 'replace' && !changes.supplier
        ? t('Enter the replacement supplier details.')
        : purchaseUnitNeeded(rows, changes)
          ? t('Enter both the positive purchase quantity and the purchase unit on a Buy card.')
          : errors[0] ||
            (Object.keys(changes).length > 0 && !edited.length
              ? t('No card fields would change.')
              : '');
  const waiting = policy?.approval_required;
  const ready = typeof waiting === 'boolean' && edited.length > 0 && !issue && leanLabel(note);
  return (
    <form
      className="lean-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || !confirm) return;
        if (!owner.supervise || !owner.valid()) {
          owner.lost();
          return;
        }
        void task.run(
          async (signal) => {
            setConfirm(false);
            await verifyReviewedCards(owner, edited, access, signal);
            return kanban.bulk(
              owner,
              {
                cards: edited,
                patch: changes,
                note: note.trim(),
                expected_policy: access.revision,
                expected_review: waiting,
              },
              signal,
              discard,
            );
          },
          (receipt) => {
            discard();
            complete(receipt);
          },
        );
      }}
    >
      {restored && (
        <p className="lean-note" role="status">
          {t('Unsaved changes restored. Check each card below.')}
        </p>
      )}
      <fieldset className="lean-stack" disabled={task.busy || !!protectedRow}>
        <section className="lean-panel lean-stack">
          <h3>
            {t('Apply the same changes to')} {rows.length}{' '}
            {rows.length === 1 ? t('card') : t('cards')}
          </h3>
          <p>
            {t(
              'Leave fields empty to keep each card’s value. Check every proposed change below before you save.',
            )}
          </p>
          <div className="lean-fields">
            <label>
              {t('Description')}
              <input
                maxLength={96}
                placeholder={t('Keep current')}
                disabled={!!patch.clear_description}
                value={patch.description ?? ''}
                onChange={(e) => set({ description: e.target.value })}
              />
            </label>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={!!patch.clear_description}
                onChange={(e) => set({ clear_description: e.target.checked ? true : undefined })}
              />
              {t('Clear descriptions')}
            </label>
            <label>
              {t('Card type')}
              <select
                value={patch.source_kind ?? ''}
                onChange={(e) => {
                  const source_kind = (e.target.value || undefined) as KanbanPatch['source_kind'];
                  const buying = rows.every(
                    (row) => (source_kind ?? row.card.source_kind) === 'buy',
                  );
                  update({
                    patch: {
                      ...patch,
                      source_kind,
                      ...(!buying && {
                        order_quantity: undefined,
                        order_unit: undefined,
                        qr_target:
                          patch.qr_target === 'supplier' || patch.qr_target === 'supplier2'
                            ? undefined
                            : patch.qr_target,
                      }),
                    },
                    ...(!buying && { supplier: undefined, terms: 'keep' as const }),
                  });
                }}
              >
                <option value="">{t('Keep each type')}</option>
                <option value="buy">{t('Buy')}</option>
                <option value="make">{t('Make')}</option>
                <option value="move">{t('Move')}</option>
              </select>
            </label>
            {(Object.keys(fields) as (keyof typeof fields)[]).map((key) => {
              if (key.startsWith('order_') && !allBuy) return null;
              const count = key === 'refill' || key === 'trigger';
              return (
                <label key={key}>
                  {fields[key]}
                  {count && units.size === 1 ? ' · ' + rows[0].card.stock_unit : ''}
                  <input
                    value={patch[key] ?? ''}
                    maxLength={key === 'order_unit' ? 12 : quantities.includes(key) ? 13 : 96}
                    placeholder={t('Keep current')}
                    inputMode={quantities.includes(key) ? 'decimal' : 'text'}
                    disabled={
                      (count && units.size !== 1) ||
                      (key === 'second_bin' && !!patch.clear_second_bin)
                    }
                    onChange={(e) => set({ [key]: e.target.value })}
                  />
                </label>
              );
            })}
            <label className="lean-check">
              <input
                type="checkbox"
                checked={!!patch.clear_second_bin}
                onChange={(e) =>
                  set({
                    clear_second_bin: e.target.checked ? true : undefined,
                    second_bin: undefined,
                  })
                }
              />
              {t('Clear')} · {t('Second bin')}
            </label>
            <label>
              {t('Lead days')}
              <input
                type="number"
                min={0}
                max={3650}
                value={patch.lead_days ?? ''}
                placeholder={t('Keep current')}
                onChange={(e) =>
                  set({ lead_days: e.target.value === '' ? undefined : Number(e.target.value) })
                }
              />
            </label>
          </div>
          {switching && (
            <p role="status" className="lean-caution">
              {t(
                'Enter a source for the new card type. Cards leaving Buy lose purchase quantities, purchase units, supplier details and supplier item codes. Supplier QR codes revert to Refill.',
              )}
            </p>
          )}
          {units.size > 1 && (
            <small>
              {t('Select cards with the same stock unit to change quantities together.')}
            </small>
          )}
          {allBuy && (
            <small>
              {t(
                'Changing a supplier clears the previous supplier item, contacts, links and prices. A supplier QR falls back to Refill unless you provide new contact details.',
              )}
            </small>
          )}
          {allBuy && owner.purchasing && (
            <>
              <label>
                {t('Supplier contacts and prices')}
                <select
                  value={draft.terms}
                  onChange={(e) => update({ terms: e.target.value as Draft['terms'] })}
                >
                  <option value="keep">{t('Keep for unchanged suppliers')}</option>
                  <option value="replace">{t('Replace all details')}</option>
                  <option value="clear">{t('Remove all details')}</option>
                </select>
              </label>
              {draft.terms === 'replace' && (
                <SupplierFields
                  value={draft.supplier}
                  change={(supplier) => update({ supplier })}
                />
              )}
            </>
          )}
        </section>
        <section className="lean-panel lean-stack">
          <h3>{t('Update the design')}</h3>
          <div className="kb-switch-grid">
            <div>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!patch.tags}
                  onChange={(e) => set({ tags: e.target.checked ? [] : undefined })}
                />
                {t('Replace tags')}
              </label>
              {patch.tags && (
                <SharedTagField
                  label={t('Tags (empty clears all)')}
                  maxLength={240}
                  value={patch.tags.join(',')}
                  change={(value) => set({ tags: value.split(',') })}
                />
              )}
              {patch.tags && (
                <RestrictedTags
                  choices={access.restricted_tags}
                  values={patch.tags}
                  change={(tags) => set({ tags })}
                />
              )}
            </div>
            <div>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!patch.color}
                  onChange={(e) => set({ color: e.target.checked ? 'auto' : undefined })}
                />
                {t('Change color')}
              </label>
              {patch.color && <ColorInput value={patch.color} change={(color) => set({ color })} />}
            </div>
            <div>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!patch.template}
                  onChange={(e) => set({ template: e.target.checked ? 'standard' : undefined })}
                />
                {t('Change template')}
              </label>
              {patch.template && (
                <TemplateInput value={patch.template} change={(template) => set({ template })} />
              )}
            </div>
            <div>
              <label className="lean-check">
                <input
                  type="checkbox"
                  checked={!!patch.qr_target}
                  onChange={(e) => set({ qr_target: e.target.checked ? 'refill' : undefined })}
                />
                {t('Change QR action')}
              </label>
              {patch.qr_target && (
                <TargetInput
                  value={patch.qr_target}
                  change={(qr_target) => set({ qr_target })}
                  allowSupplier={allBuy && owner.purchasing}
                />
              )}
            </div>
          </div>
          <label className="lean-check">
            <input
              type="checkbox"
              checked={!!patch.headings}
              onChange={(e) => set({ headings: e.target.checked ? policy?.headings : undefined })}
            />
            {t('Use current site labels')}
          </label>
          <small>{policy && Object.values(policy.headings).join(' · ')}</small>
        </section>
        <label>
          {t('Change note')}
          <input
            value={note}
            maxLength={96}
            required
            onChange={(e) => update({ note: e.target.value })}
            placeholder={t('Why are these cards changing?')}
          />
        </label>
        <h3>{t('Check each proposed version')}</h3>
        {edited.length < rows.length && (
          <small>{t('Unchanged cards keep their current versions.')}</small>
        )}
        <div className="kb-batch">
          {preview.map(({ before, after, version }) => (
            <section className="lean-panel lean-stack tight" key={before.card_id}>
              <h4>
                {before.card_id} · V{version} · {before.part_number}
              </h4>
              <small>
                {before.area} · {before.bin}
                {before.second_bin && ' + ' + before.second_bin}
              </small>
              <KanbanCompare before={before} after={after} changesOnly />
            </section>
          ))}
        </div>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={confirm}
            disabled={!ready}
            onChange={(e) => setConfirm(e.target.checked)}
          />
          {t('I checked all')} {rows.length}
          {' · '}
          {edited.length} {t('cards with changes will need new labels after release.')}
        </label>
      </fieldset>
      <LeanProblem message={issue || task.error} />
      <div className="lean-actions">
        <button className="lean-primary" type="submit" disabled={task.busy || !ready || !confirm}>
          <Save size={15} />
          {waiting ? t('Send for review') : t('Save selected versions')}
        </button>
        <button
          type="button"
          onClick={() => {
            discard();
            close();
          }}
          disabled={task.busy}
        >
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

export function KanbanBulkEdit(props: Props) {
  const t = useUiText();
  const { owner, selection, close } = props;
  const [receipt, complete] = useState<LeanReceipt>();
  const view = useLeanData(owner, loadSelection, { selection }, owner.supervise);
  if (!owner.supervise) return <LeanProblem message={t('Reopen Kanban to check your access.')} />;
  if (receipt) {
    const reviewed = sentForReview(receipt);
    const count = receipt.card_results?.length ?? 0;
    const message = reviewed
      ? count + ' ' + t('cards submitted for review.')
      : t('Saved') +
        ' ' +
        count +
        ' ' +
        t('versions. Print the new labels before using the cards.');
    const done = () => props.saved(undefined, message, reviewed);
    return (
      <>
        <LeanHeading title={t('Batch results')} back={done} />
        <section className="lean-body lean-stack">
          <p role="status" className="lean-confirm">
            {message}
          </p>
          <button type="button" className="lean-primary" onClick={done}>
            {t('Done')}
          </button>
          <KanbanBatchReceipt receipt={receipt} />
        </section>
      </>
    );
  }
  return (
    <>
      <LeanHeading title={t('Edit selected cards')} back={close} />
      <section className="lean-body lean-stack">
        {!view.data ? (
          <LeanLoading {...view} />
        ) : (
          <Batch {...props} rows={view.data.items} access={view.data.access} complete={complete} />
        )}
      </section>
    </>
  );
}
