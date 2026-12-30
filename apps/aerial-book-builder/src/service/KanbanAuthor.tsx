import { useUiText, type UiKey } from './interfaceLanguage';
import { useId, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import type { LeanOwner } from './leanClient';
import { kanban, sentForReview, type ReleasedCard, type Card as KanbanCard } from './kanbanClient';
import { DesignFields, SupplierFields } from './KanbanDesign';
import { CardImages } from './kanbanPhoto/CardImages';
import ExcelExport from './ExcelExport';
import { importCards, sampleSheet } from './kanbanExcel';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask } from './leanHooks';
import { leanCode, leanId, leanIdHint } from './leanValues';
import { LeanHeading, LeanLoading, LeanProblem } from './LeanShared';
import {
  bulkCards,
  bulkHeaders,
  cardProblem,
  withCardPhotoLabel,
  duplicateCard,
  headings,
  normalizedSupplier,
  splitNames,
  openPull,
  changeCardMethod,
  sourceNames,
  starterCard,
  uppercaseCardKey,
} from './kanbanCards';
import { BinTicket } from './KanbanSheets';
import { stockAmount } from './kanbanProgress';

type Props = {
  owner: LeanOwner;
  close: () => void;
  saved: (id: string | undefined, message: string, review?: boolean) => void;
};

export function CardEditor({
  owner,
  close,
  saved,
  row,
  copy,
  proposal,
  partNumber,
}: Props & {
  row?: ReleasedCard;
  copy?: KanbanCard;
  proposal?: { card: KanbanCard; base: string; submission: string };
  partNumber?: string;
}) {
  const t = useUiText();
  const original = row?.card ?? proposal?.card;
  const base = row?.version ?? proposal?.base ?? '0';
  const scope = [original?.card_id, base, partNumber, copy?.card_id, proposal?.submission];
  const [card, setCard, discardCard, restored] = useLeanDraft<KanbanCard>(
    ['edit', ...scope],
    () => original ?? (copy ? duplicateCard(copy) : starterCard(partNumber)),
  );
  const [paired, setPaired, discardPair, pairedRestored] = useLeanDraft(
    ['paired', ...scope],
    !!(card.second_bin || copy?.second_bin),
  );
  const [note, setNote, discardNote] = useLeanDraft(['kanban-note', ...scope], '');
  const [side, setSide] = useState('pull');
  const view = useLeanData(owner, kanban.cards, {
    card_ids: original ? [original.card_id] : [],
    show: 'all',
    summary_only: true,
  });
  const current = view.data?.items.find((item) => item.card.card_id === original?.card_id);
  const access = view.data?.access;
  const policy = access?.policy;
  const defaults = policy?.headings ?? headings;
  function unavailable(item?: ReleasedCard) {
    return (
      (item?.version ?? '0') !== base ||
      (!!item && (openPull(item) || item.pending || (!owner.purchasing && item.has_supplier)))
    );
  }
  const blocked = unavailable(current);
  async function verifyPhoto(signal: AbortSignal) {
    const id = original?.card_id ?? uppercaseCardKey(card.card_id.trim());
    const checked = await kanban.cards(
      owner,
      {
        card_ids: leanId.test(id) ? [id] : [],
        show: 'all',
        summary_only: true,
      },
      signal,
    );
    if (
      !owner.supervise ||
      !owner.valid() ||
      !checked.access?.policy ||
      checked.access.revision !== access?.revision ||
      unavailable(checked.items.find((item) => item.card.card_id === id))
    ) {
      throw new Error(
        t('The card or your access changed. Reopen the card and review the photo again.'),
      );
    }
  }
  const shown: KanbanCard = {
    ...card,
    second_bin: paired ? card.second_bin : null,
    design: {
      ...card.design,
      headings: card.design?.headings ?? (original || copy ? headings : defaults),
    },
    supplier: normalizedSupplier(card.supplier),
  };
  function discard() {
    discardCard();
    discardPair();
    discardNote();
  }
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<UiKey | ''>('');
  const form = useRef<HTMLFormElement>(null);
  const countHint = useId();
  const idHint = useId();
  const invalidId = !!card.card_id && !leanId.test(card.card_id.trim());
  const invalidTrigger = !!card.trigger && !stockAmount.test(card.trigger);
  const invalidRefill =
    !!card.refill && (!stockAmount.test(card.refill) || Number(card.refill) <= 0);
  const task = useLeanTask();
  function update(fields: Partial<KanbanCard>) {
    setCard((current) => ({ ...current, ...fields }));
    setProblem('');
  }
  function publish() {
    if (blocked || !policy || !access) return;
    const value = {
      ...shown,
      design: {
        ...shown.design,
        code128: shown.design?.code128 || undefined,
        tags: splitNames(card.design?.tags?.join(',') ?? ''),
      },
      card_id: uppercaseCardKey(card.card_id.trim()),
      part_number: leanCode(card.part_number),
      ...(card.used_for !== undefined && { used_for: card.used_for?.trim() || null }),
      second_bin: paired ? card.second_bin?.trim() : null,
      bin: card.bin.trim(),
      procedure_id: card.procedure_id ? uppercaseCardKey(card.procedure_id.trim()) : null,
      second_procedure_id: card.second_procedure_id
        ? uppercaseCardKey(card.second_procedure_id.trim())
        : undefined,
    };
    const error =
      (paired && !value.second_bin ? 'Add a second bin.' : cardProblem(value)) ||
      (policy.approval_required && !note.trim() ? 'Explain what the reviewer should check.' : '');
    if (error) {
      setProblem(error);
      const field = form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
      if (field) {
        field.focus();
        field.select();
      }
      return;
    }
    void task.run(
      (signal) =>
        kanban.save(
          owner,
          {
            rows: [{ expected_version: base, card: withCardPhotoLabel(value) }],
            expected_policy: access.revision,
            note: note.trim() || null,
          },
          signal,
          discard,
        ),
      (result) => {
        discard();
        if (sentForReview(result))
          return saved(
            value.card_id,
            'Sent ' +
              value.card_id +
              ' for review. A different supervisor must release it before printing.',
            true,
          );
        saved(
          value.card_id,
          value.retired
            ? t('Card retired. Earlier versions remain on file.')
            : 'Version ' +
                result.revision +
                (' ' + t('saved. Preview and replace the printed labels.')),
        );
      },
    );
  }
  return (
    <>
      <LeanHeading
        title={
          row
            ? t('Revise') + ' ' + card.card_id + ' · V' + row.version
            : proposal
              ? t('Revise proposal ·') + ' ' + card.card_id
              : copy
                ? t('Duplicate') + ' ' + copy.card_id
                : t('New Kanban card')
        }
        back={close}
      />
      <form
        ref={form}
        className="lean-body lean-stack"
        onSubmit={(event) => {
          event.preventDefault();
          publish();
        }}
      >
        {(restored || pairedRestored) && (
          <p className="lean-note" role="status">
            {t('Unsaved card restored. Review it before saving. Cancel discards these changes.')}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : !policy ? (
          <LeanProblem message={t('Reopen Kanban to check your access before editing.')} />
        ) : (
          blocked && (
            <LeanProblem
              message={t(
                'Check the current version, review queue, open refills and Purchasing access before revising this card.',
              )}
            />
          )
        )}
        {(!policy || blocked) && (
          <div className="lean-actions">
            <button type="button" onClick={view.reload}>
              {t('Check again')}
            </button>
            <button
              type="button"
              onClick={() => {
                discard();
                close();
              }}
            >
              {t('Discard changes')}
            </button>
          </div>
        )}
        <fieldset className="kb-author" disabled={task.busy || reading || !policy || !!blocked}>
          <div className="lean-stack">
            <section className="lean-panel lean-stack">
              <h3>{t('Part and destination')}</h3>
              {copy && (
                <small>
                  {t(
                    'Choose a new ID and bin. Check the copied design and supplier. Requests and print history stay on the original.',
                  )}
                </small>
              )}
              <div className="lean-fields">
                <label>
                  {t('Card ID')}
                  <input
                    required
                    disabled={!!original}
                    maxLength={31}
                    aria-label={t('Card ID')}
                    title={t(leanIdHint)}
                    aria-invalid={invalidId}
                    aria-describedby={invalidId ? idHint : undefined}
                    placeholder="BIN-24"
                    value={card.card_id}
                    onChange={(e) => update({ card_id: uppercaseCardKey(e.target.value) })}
                  />
                  {invalidId && (
                    <small className="lean-alert" id={idHint}>
                      {t(leanIdHint)}
                    </small>
                  )}
                </label>
                <label>
                  {t('Part number')}
                  <input
                    required
                    maxLength={48}
                    placeholder="CLIP-24"
                    value={card.part_number}
                    onChange={(e) => update({ part_number: e.target.value.toUpperCase() })}
                  />
                </label>
                <label>
                  {t('Description (optional)')}
                  <input
                    maxLength={96}
                    value={card.description ?? ''}
                    onChange={(e) => update({ description: e.target.value || null })}
                  />
                </label>
                <label>
                  {t('Purpose')}
                  <input
                    maxLength={96}
                    value={card.used_for ?? ''}
                    onChange={(e) => update({ used_for: e.target.value || null })}
                  />
                </label>
                <label>
                  {t('Setup')}
                  <select
                    value={paired ? 'two' : 'single'}
                    onChange={(e) => {
                      const two = e.target.value === 'two';
                      if (!two && side === 'second') setSide('bin');
                      setPaired(two);
                      setProblem('');
                    }}
                  >
                    <option value="single">{t('Single bin')}</option>
                    <option value="two">{t('Two bins · one signal')}</option>
                  </select>
                </label>
                <label>
                  {t('Destination area')}
                  <input
                    required
                    maxLength={96}
                    placeholder={t('Assembly')}
                    value={card.area}
                    onChange={(e) => update({ area: e.target.value })}
                  />
                </label>
                <label>
                  {paired ? t('First bin') : t('Bin')}
                  <input
                    required
                    maxLength={96}
                    placeholder="A1"
                    value={card.bin}
                    onChange={(e) => update({ bin: e.target.value })}
                  />
                </label>
                {paired && (
                  <label>
                    {t('Second bin')}
                    <input
                      required
                      maxLength={96}
                      placeholder="A2"
                      value={card.second_bin ?? ''}
                      aria-invalid={
                        !!card.second_bin && leanCode(card.second_bin) === leanCode(card.bin)
                      }
                      onChange={(e) => update({ second_bin: e.target.value })}
                    />
                  </label>
                )}
              </div>
              <CardImages
                owner={owner}
                reading={setReading}
                photo={card.photo}
                choose={(photo) => update({ photo })}
                verify={verifyPhoto}
              />
            </section>
            <section className="lean-panel lean-stack">
              <h3>{t('When to replenish')}</h3>
              <div className="lean-fields">
                <label>
                  {t('Stock unit')}
                  <input
                    required
                    maxLength={12}
                    value={card.stock_unit}
                    onChange={(e) => update({ stock_unit: e.target.value })}
                  />
                </label>
                <label>
                  {t('When this many remain')}
                  <input
                    required
                    inputMode="decimal"
                    placeholder="20"
                    value={card.trigger}
                    aria-invalid={invalidTrigger}
                    aria-describedby={countHint}
                    onChange={(e) => update({ trigger: e.target.value })}
                  />
                </label>
                <label>
                  {t('Replenish this many')}
                  <input
                    required
                    inputMode="decimal"
                    placeholder="40"
                    value={card.refill}
                    aria-invalid={invalidRefill}
                    aria-describedby={countHint}
                    onChange={(e) => update({ refill: e.target.value })}
                  />
                </label>
                <label>
                  {t('Supply action')}
                  <select
                    value={card.source_kind}
                    onChange={(e) =>
                      update(changeCardMethod(card, e.target.value as KanbanCard['source_kind']))
                    }
                  >
                    {Object.entries(sourceNames).map(([id, name]) => (
                      <option key={id} value={id}>
                        {t(name)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {card.source_kind === 'move'
                    ? t('Source area')
                    : card.source_kind === 'buy'
                      ? t('Supplier')
                      : t('Work center')}
                  <input
                    required
                    maxLength={96}
                    placeholder={
                      card.source_kind === 'buy'
                        ? t('Supplier name')
                        : card.source_kind === 'move'
                          ? t('Stores')
                          : t('Cell 2')
                    }
                    value={card.source}
                    onChange={(e) => update({ source: e.target.value })}
                  />
                </label>
                <label>
                  {t('Lead days (optional)')}
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    value={card.lead_days ?? ''}
                    onChange={(e) =>
                      update({ lead_days: e.target.value === '' ? null : Number(e.target.value) })
                    }
                  />
                </label>
                {card.source_kind === 'buy' && (
                  <>
                    <label>
                      {t('Order quantity (optional)')}
                      <input
                        inputMode="decimal"
                        value={card.order_quantity ?? ''}
                        onChange={(e) => update({ order_quantity: e.target.value || null })}
                      />
                    </label>
                    <label>
                      {t('Purchase unit (optional)')}
                      <input
                        maxLength={12}
                        value={card.order_unit ?? ''}
                        onChange={(e) => update({ order_unit: e.target.value || null })}
                      />
                    </label>
                  </>
                )}
                {(owner.procedures || card.procedure_id) && (
                  <label>
                    {t('Approved SOP ID (optional)')}
                    <input
                      maxLength={31}
                      readOnly={!owner.procedures}
                      value={card.procedure_id ?? ''}
                      onChange={(e) =>
                        update({ procedure_id: uppercaseCardKey(e.target.value) || null })
                      }
                    />
                    {!owner.procedures && (
                      <small>{t('Procedures access is needed to change this link.')}</small>
                    )}
                  </label>
                )}
                {(owner.procedures || card.second_procedure_id) && (
                  <label>
                    {t('Second approved SOP ID (optional)')}
                    <input
                      maxLength={31}
                      readOnly={!owner.procedures}
                      value={card.second_procedure_id ?? ''}
                      onChange={(e) =>
                        update({
                          second_procedure_id: uppercaseCardKey(e.target.value) || undefined,
                        })
                      }
                    />
                  </label>
                )}
              </div>
              <small
                id={countHint}
                aria-live="polite"
                className={invalidTrigger || invalidRefill ? 'lean-alert' : undefined}
              >
                {invalidTrigger ||
                invalidRefill ||
                !card.trigger ||
                !card.refill ||
                !card.stock_unit.trim()
                  ? t(
                      'Use a trigger of zero or more and a positive refill. Use up to three decimal places.',
                    )
                  : card.source_kind === 'buy'
                    ? t(
                        'Use stock units for the trigger and refill. Purchase quantities are printed as entered. Verify the pack conversion before ordering.',
                      )
                    : t('When this many remain') +
                      ' · ' +
                      card.trigger +
                      ' ' +
                      card.stock_unit +
                      ' → ' +
                      t('Replenish this many') +
                      ' · ' +
                      card.refill +
                      ' ' +
                      card.stock_unit}
              </small>
              {base !== '0' && (
                <label className="lean-check">
                  <input
                    type="checkbox"
                    checked={!!card.retired}
                    onChange={(e) => update({ retired: e.target.checked })}
                  />
                  {t('Retire this card and stop accepting refill requests')}
                </label>
              )}
            </section>
            {card.source_kind === 'buy' &&
              (owner.purchasing ? (
                <section className="lean-panel lean-stack">
                  <h3>{t('Supplier details (optional)')}</h3>
                  <SupplierFields
                    value={card.supplier}
                    change={(supplier) => update({ supplier })}
                  />
                  {(original ?? copy)?.supplier &&
                    (original ?? copy)?.source !== card.source &&
                    shown.supplier && (
                      <p role="alert" className="lean-note">
                        {t(
                          'Supplier changed. Check the item, addresses, prices and links before saving.',
                        )}
                      </p>
                    )}
                </section>
              ) : (
                <p className="lean-muted">
                  {t('Purchasing access is needed to add links, contacts or prices.')}
                </p>
              ))}
            <DesignFields
              card={shown}
              update={update}
              defaults={defaults}
              buyer={owner.purchasing}
              restrictedTags={access?.restricted_tags}
            />
          </div>
          <aside className="lean-stack kb-proof">
            <div className="lean-line">
              <h3>{t('Live preview')}</h3>
              <select
                aria-label={t('Preview side')}
                value={side}
                onChange={(e) => setSide(e.target.value)}
              >
                <option value="pull">{t('Pull card')}</option>
                <option value="bin">{paired ? t('First bin') : t('Bin label')}</option>
                {paired && <option value="second">{t('Second bin')}</option>}
                <option value="back">{t('Order log back')}</option>
              </select>
            </div>
            <div className="lean-preview">
              <BinTicket
                card={shown}
                size="standard"
                pencil={shown.design?.template === 'write_on'}
                back={side === 'back'}
                target={side === 'pull' || side === 'back' ? shown.design?.qr_target : 'refill'}
                bin={
                  side === 'bin'
                    ? card.bin || t('Bin')
                    : side === 'second' && paired
                      ? card.second_bin || t('Second bin')
                      : undefined
                }
              />
            </div>
            <p className="lean-muted">
              {policy?.approval_required
                ? t('Another supervisor must approve this change.')
                : t('Saving creates a new version.')}{' '}
              {t('Scan codes are assigned after release. Replace older labels at the bin.')}
            </p>
            <label>
              {t('Change note')}
              {!policy?.approval_required && ' ' + t('(optional)')}
              <input
                maxLength={96}
                required={policy?.approval_required}
                value={note}
                placeholder={t('Why does this bin need a new card?')}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <LeanProblem message={problem ? t(problem) : task.error} />
            {task.error && (
              <div>
                <button
                  type="button"
                  onClick={() => {
                    task.clearError();
                    view.reload();
                  }}
                >
                  {t('Refresh checks and keep edits')}
                </button>
              </div>
            )}
            <div className="lean-actions">
              <button type="submit" className="lean-primary" disabled={!!blocked}>
                <Save size={16} />
                {policy?.approval_required
                  ? t('Send for review')
                  : base !== '0'
                    ? t('Save new version')
                    : t('Save card')}
              </button>
              <button
                type="button"
                onClick={() => {
                  discard();
                  close();
                }}
              >
                {t('Cancel')}
              </button>
            </div>
          </aside>
        </fieldset>
      </form>
    </>
  );
}

export function BulkCards({ owner, close, saved }: Props) {
  const t = useUiText();
  const [batch, change, discard, restored] = useLeanDraft(['import'], { text: '', note: '' });
  const { text, note } = batch;
  const view = useLeanData(owner, kanban.cards, { summary_only: true });
  const access = view.data?.access;
  const policy = access?.policy;
  const reader = useLeanTask();
  const { rows, issues } = bulkCards(text, t);
  const noun = rows.length === 1 ? t('card') : t('cards');
  const task = useLeanTask();
  return (
    <>
      <LeanHeading title={t('Import new cards')} back={close} />
      <section className="lean-body lean-stack">
        {restored && (
          <p className="lean-note" role="status">
            {t('Unsaved rows restored. Cancel discards this batch.')}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : (
          !policy && (
            <LeanProblem message={t('Reopen Kanban to check your access before importing.')} />
          )
        )}
        <div className="lean-line">
          <h3>{t('Choose a file or paste up to 100 rows')}</h3>
          <ExcelExport title={t('Download an example Cards sheet')} workbook={() => sampleSheet} />
        </div>
        <p>
          {t(
            'Use all columns through Source. Keep empty cells, including the second bin on single-bin cards. Use text for IDs such as 007. Start new cards with the site labels and a refill QR. Add photos and contact details on the card.',
          )}
        </p>
        <label>
          {t('Read a Cards sheet (.xlsx, .csv or .tsv)')}
          <input
            type="file"
            accept=".xlsx,.csv,.tsv,.txt"
            disabled={reader.busy || task.busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              void reader.run(
                () => importCards(file),
                (value) => {
                  change((prev) => ({ ...prev, text: value }));
                  task.clearError();
                },
              );
            }}
          />
        </label>
        {reader.busy && <p role="status">{t('Reading the file…')}</p>}
        <LeanProblem message={reader.error} />
        <label>
          {t('Header row')}
          <input
            readOnly
            value={bulkHeaders.join('\t')}
            onFocus={(event) => event.target.select()}
          />
        </label>
        <label>
          {t('Tab-separated rows')}
          <textarea
            aria-label={t('Tab-separated rows')}
            rows={6}
            value={text}
            disabled={task.busy || reader.busy}
            onChange={(e) => {
              change({ ...batch, text: e.target.value });
              reader.clearError();
              task.clearError();
            }}
          />
        </label>
        {text && issues.length > 0 && (
          <div role="alert" className="lean-problem">
            <strong>{t('Fix these rows before saving')}</strong>
            {issues.map((issue) => (
              <p key={issue}>{issue}</p>
            ))}
          </div>
        )}
        {rows.length > 0 && (
          <div className="lean-scroll">
            <table className="lean-table">
              <thead>
                <tr>
                  <th>{t('Card ID')}</th>
                  <th>{t('Part')}</th>
                  <th>{t('Destination')}</th>
                  <th>{t('Trigger')}</th>
                  <th>{t('Refill')}</th>
                  <th>{t('Source')}</th>
                  <th>{t('Order')}</th>
                  <th>{t('SOP')}</th>
                  <th>{t('Design')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ card }) => (
                  <tr key={card.card_id}>
                    <th scope="row">{card.card_id}</th>
                    <td>
                      {card.part_number}
                      <small>{card.description}</small>
                      {card.used_for && (
                        <small>
                          {t('Purpose')} · {card.used_for}
                        </small>
                      )}
                    </td>
                    <td>
                      {card.area} · {[card.bin, card.second_bin].filter(Boolean).join(' + ')}
                    </td>
                    <td>
                      {card.trigger} {card.stock_unit}
                    </td>
                    <td>
                      {card.refill} {card.stock_unit}
                    </td>
                    <td>
                      {t(sourceNames[card.source_kind])} · {card.source}
                      {card.lead_days != null && (
                        <small>
                          {card.lead_days} {t('days')}
                        </small>
                      )}
                    </td>
                    <td>
                      {card.order_quantity} {card.order_unit}
                    </td>
                    <td>
                      {[card.procedure_id, card.second_procedure_id].filter(Boolean).join(' · ')}
                    </td>
                    <td>
                      {card.design?.template === 'write_on' ? t('Write-on') : t('Standard')} ·{' '}
                      {card.design?.color ?? t('auto')}
                      <small>{card.design?.tags?.join(', ')}</small>
                      <small>
                        {[card.design?.item_code, card.design?.code128 ?? card.design?.barcode]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="lean-muted">
          {t('Existing IDs are protected. If any row conflicts, no cards in this batch are saved.')}
        </p>
        <label>
          {t('Change note')}
          {!policy?.approval_required && ' ' + t('(optional)')}
          <input
            disabled={task.busy}
            value={note}
            maxLength={96}
            onChange={(e) => change({ ...batch, note: e.target.value })}
          />
        </label>
        <LeanProblem message={task.error} />
        <div className="lean-actions">
          <button
            type="button"
            className="lean-primary"
            disabled={
              !!issues.length ||
              task.busy ||
              reader.busy ||
              !!reader.error ||
              !policy ||
              (policy.approval_required && !note.trim())
            }
            onClick={() =>
              void task.run(
                (signal) =>
                  kanban.save(
                    owner,
                    { rows, expected_policy: access?.revision, note: note.trim() || null },
                    signal,
                    discard,
                  ),
                (receipt) => {
                  discard();
                  if (sentForReview(receipt))
                    return saved(
                      undefined,
                      t('Sent') +
                        ' ' +
                        rows.length +
                        ' ' +
                        noun +
                        ' ' +
                        t('for independent review.'),
                      true,
                    );
                  saved(
                    undefined,
                    t('Saved') +
                      ' ' +
                      rows.length +
                      ' ' +
                      noun +
                      t('. Open Labels due to preview and print.'),
                  );
                },
              )
            }
          >
            {policy?.approval_required ? t('Submit') : t('Save')} {rows.length}{' '}
            {rows.length === 1 ? t('new card') : t('new cards')}
            {policy?.approval_required && ' ' + t('for review')}
          </button>
          <button
            type="button"
            disabled={task.busy}
            onClick={() => {
              discard();
              close();
            }}
          >
            {t('Cancel')}
          </button>
        </div>
      </section>
    </>
  );
}
