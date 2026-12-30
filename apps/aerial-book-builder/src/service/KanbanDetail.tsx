import { useUiText } from './interfaceLanguage';
import { RecoveryHelp } from './guides/PageHelp';
import { HistoryActor } from './HistoryActor';
import { useContext, useId, useState } from 'react';
import { BookOpen, Box, CopyPlus, Edit3, History, Printer } from 'lucide-react';
import type { LeanOwner } from './leanClient';
import {
  kanban,
  type CardPage as CardsResponse,
  type ReleasedCard as CardView,
  type KanbanTarget,
  type KanbanAccess,
  type KanbanLineKey,
  type Signal as RefillEvent,
} from './kanbanClient';
import { discardFields, LeanDraftContext, useLeanDraft } from './leanDrafts';
import type { LeanVersion, RefillCommand } from './generated/types.gen';
import { useLeanData, useLeanTask, type ProcedureLink, type RefillLink } from './leanHooks';
import { LeanHeading, LeanImage, LeanLoading, LeanProblem, LeanPager, LeanQr } from './LeanShared';
import { KanbanOrders, LineFacts, SupplierContact } from './KanbanSupply';
import { KanbanPlacement, PlacementBalance, PlacementHistory } from './KanbanPlacement';
import { KanbanQuote } from './KanbanQuote';
import { KanbanInquiry } from './KanbanInquiry';
import { CompanyMailStatus } from './kanbanMail/CompanyReorder';
import { recordedReorder, type Recorded } from './kanbanMail/company';
import type { MailCard } from './kanbanMail/presets';
import { PhotoSource } from './kanbanPhoto/CardImages';
import { placementPreview, refillProgress } from './kanbanProgress';
import { leanDateTime } from './leanValues';
import { BinStatus } from './KanbanBinStatus';
import {
  openPull,
  cardCode,
  codeGrid,
  targetNames,
  verifySelection,
  refillNames,
  sourceNames,
  supplyChange,
  labelStatus,
  printNames,
} from './kanbanCards';

function CardCode({ row, target }: { row: CardView; target: KanbanTarget }) {
  const t = useUiText();
  const grid = codeGrid(row, target);
  if (!grid?.length) return null;
  const key = cardCode(row.card.card_id, row.version, target);
  return (
    <figure className="kb-code">
      <LeanQr grid={grid} label={key} />
      <figcaption>
        {t(targetNames[target])}
        <code>{key}</code>
      </figcaption>
    </figure>
  );
}

type DetailProps = {
  owner: LeanOwner;
  id: string;
  scannedVersion?: string;
  target?: KanbanTarget;
  close: () => void;
  edit: (row: CardView) => void;
  duplicate: (row: CardView) => void;
  history: (row: CardView) => void;
  print: (row: CardView) => void;
  onOpenPart?: (part: string) => void;
  onOpenProcedure: (link: ProcedureLink) => void;
  onSupply?: (link: RefillLink) => void;
  notice?: string;
};

export function KanbanDetail(props: DetailProps) {
  const t = useUiText();
  const { owner, id, close, scannedVersion } = props;
  const [offset, setOffset] = useState(0);
  const view = useLeanData(owner, kanban.cards, {
    card_ids: [id],
    show: 'all',
    ...(offset ? { history_offset: offset } : {}),
  });
  const [message, setMessage] = useState(props.notice);
  const row = view.data?.items.find((item) => item.card.card_id === id);
  const outdated = !!(row && scannedVersion && scannedVersion !== row.version);
  const restricted = !!row?.has_supplier && !owner.purchasing;
  return (
    <>
      <LeanHeading title={t('Card') + ' ' + id} back={close}>
        <button type="button" onClick={view.reload}>
          {t('Refresh')}
        </button>
        {row && owner.supervise && (
          <>
            {view.data?.access && (
              <button type="button" onClick={() => props.history(row)}>
                <History size={16} />
                {t('Version history')}
              </button>
            )}
            <button
              type="button"
              disabled={restricted || outdated}
              onClick={() => props.duplicate(row)}
            >
              <CopyPlus size={16} />
              {t('Duplicate')}
            </button>
            <button
              type="button"
              disabled={openPull(row) || outdated || restricted || row.pending}
              onClick={() => props.edit(row)}
            >
              <Edit3 size={16} />
              {t('Revise card')}
            </button>
          </>
        )}
        {row && !row.card.retired && (
          <button type="button" onClick={() => props.print(row)}>
            <Printer size={16} />
            {t('Preview labels')}
          </button>
        )}
      </LeanHeading>
      <div className="lean-body lean-stack">
        {message && (
          <p role="status" className="lean-confirm">
            {message}
          </p>
        )}
        {!view.data ? (
          <LeanLoading {...view} />
        ) : !row ? (
          <p role="alert">{t('Card ID not found. Check the label and scan again.')}</p>
        ) : (
          <>
            {outdated && (
              <p className="lean-caution" role="alert">
                {t('Scanned version')} {scannedVersion} {t('has been replaced by version')}{' '}
                {row.version}
                {t(
                  '. Replace this label before requesting another refill. The current card is shown below.',
                )}
              </p>
            )}
            {row.card.retired && (
              <p className="lean-caution">
                {t('Retired · Remove the printed labels from the bins.')}
              </p>
            )}
            {row.pending && (
              <p className="lean-note">
                {t(
                  'A new version is waiting for review. This version stays in use until approval.',
                )}
              </p>
            )}
            {restricted && owner.supervise && (
              <p className="lean-note">
                {t('Ask a Kanban supervisor with Purchasing access to change the supplier card.')}
              </p>
            )}
            {owner.supervise && openPull(row) && (
              <p className="lean-muted">
                {t('Finish or cancel the open refill before revising the card.')}
              </p>
            )}
            <RefillPanel
              {...props}
              row={row}
              outdated={outdated}
              access={view.data.access}
              reorder={recordedReorder(row, view.data.history)}
              changed={(notice) => {
                setMessage(notice);
                setOffset(0);
                view.reload();
              }}
            />
            {view.data.history.length > 0 && (
              <RefillHistory data={view.data} offset={offset} setOffset={setOffset} />
            )}
          </>
        )}
      </div>
    </>
  );
}

function RefillHistory({
  data,
  offset,
  setOffset,
}: {
  data: CardsResponse;
  offset: number;
  setOffset: (n: number) => void;
}) {
  const t = useUiText();
  return (
    <details className="lean-panel" open={offset > 0 || undefined}>
      <summary>
        {t('Recent refill activity ·')} {data.history.length}
      </summary>
      <div className="lean-scroll">
        <table className="lean-table">
          <thead>
            <tr>
              <th>{t('When')}</th>
              <th>{t('Card version')}</th>
              <th>{t('Request')}</th>
              <th>{t('State')}</th>
              <th>{t('Bin placement')}</th>
              <th>{t('Notes')}</th>
            </tr>
          </thead>
          <tbody>
            {data.history.map(
              ({ version, refill, recorded_at, recorded_by, recorded_by_name, reorder }) => (
                <tr key={version + '/' + refill.event}>
                  <td>
                    {leanDateTime(recorded_at)}
                    {recorded_by && (
                      <small>
                        {t('By')} <HistoryActor id={recorded_by} name={recorded_by_name} />
                      </small>
                    )}
                  </td>
                  <td>V{version}</td>
                  <td>{refill.request}</td>
                  <td>
                    {refill.supply_updated
                      ? t('Supply details updated')
                      : refill.placed_quantity && refill.state !== 'refilled'
                        ? t('Partly refilled')
                        : t(refillNames[refill.state])}
                  </td>
                  <td>
                    <PlacementHistory refill={refill} />
                  </td>
                  <td>
                    {reorder && <CompanyMailStatus record={reorder} />}
                    {[refill.reference, refill.expected_date, refill.reason]
                      .filter(Boolean)
                      .join(' · ')}
                    {refill.line && (
                      <small>
                        {t('Linked at revision')} {refill.line.revision} ·{' '}
                        {refill.line.open_quantity} {refill.line.stock_unit} {t('open')}
                      </small>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <LeanPager size={20} offset={offset} next={data.next_history ?? null} onPage={setOffset} />
    </details>
  );
}

type SupplyFields = Pick<RefillCommand, 'reference' | 'expected_date'> & { line?: KanbanLineKey };

export function SupplyFollowup({
  owner,
  refill,
  card,
  blocked,
  save,
  kind = 'buy',
}: {
  owner: Pick<LeanOwner, 'supervise' | 'purchasing'>;
  refill: RefillEvent;
  card?: LeanVersion;
  blocked: boolean;
  save: (action: 'reorder' | 'update_supply', fields?: SupplyFields) => void;
  kind?: 'buy' | 'make' | 'move';
}) {
  const t = useUiText();
  const scope = [card?.key, card?.version, refill.request, refill.event];
  const [reference, setReference] = useLeanDraft(
    ['supply-reference', ...scope],
    refill.reference ?? '',
  );
  const [expected, setExpected] = useLeanDraft(
    ['supply-date', ...scope],
    refill.expected_date ?? '',
  );
  const updating = refill.state === 'reordered';
  if (updating && refill.line) return null;
  if (!owner.supervise || (updating ? !owner.purchasing : refill.state !== 'requested'))
    return null;
  const fields = owner.purchasing ? supplyChange(refill, reference, expected) : null;
  return (
    <div className="lean-stack tight">
      {owner.purchasing && (
        <>
          <label>
            {t('Existing supply reference (optional)')}
            <input
              maxLength={96}
              disabled={blocked}
              value={reference}
              placeholder={t('PO and line, job or transfer')}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          <label>
            {t('Expected date (optional)')}
            <input
              type="date"
              disabled={blocked}
              value={expected}
              min="1900-01-01"
              onChange={(e) => setExpected(e.target.value)}
            />
          </label>
          {kind === 'buy' && (
            <small>
              {t(
                'Choose Check open orders to compare the current line with the quantity still needed.',
              )}
            </small>
          )}
          {updating && (
            <small>
              {t(
                'Blank fields keep their recorded values. Changes appear in recent refill activity.',
              )}
            </small>
          )}
        </>
      )}
      <button
        type="button"
        disabled={blocked || (updating && !fields)}
        onClick={() => save(updating ? 'update_supply' : 'reorder', fields ?? undefined)}
      >
        {updating
          ? t('Update supply details')
          : kind === 'buy'
            ? t('Mark reordered')
            : kind === 'make'
              ? t('Mark work arranged')
              : t('Mark move arranged')}
      </button>
    </div>
  );
}

function RefillPanel({
  row,
  reorder,
  owner,
  outdated,
  changed,
  onOpenPart,
  onOpenProcedure,
  onSupply,
  access,
  target,
}: DetailProps & {
  row: CardView;
  reorder?: Recorded;
  outdated: boolean;
  access?: KanbanAccess | null;
  changed: (message: string) => void;
}) {
  const t = useUiText();
  const { card, version, refill } = row;
  const book = useContext(LeanDraftContext);
  const placementKey = [version, refill?.request, refill?.event].join('/');
  const [entry, setEntry, discardPlacement] = useLeanDraft<
    '' | { key: string; amount: string; unit: string }
  >(['kanban-placement', card.card_id], '');
  const placementDraft =
    entry && entry.key === placementKey && entry.unit === card.stock_unit ? entry.amount : '';
  const staleEntry = entry && !placementDraft ? entry : undefined;
  const staleEntryId = useId();
  const setPlacementDraft = (amount: string) =>
    setEntry(amount ? { key: placementKey, amount, unit: card.stock_unit } : '');
  function discard(action: RefillCommand['action']) {
    discardReason();
    if (action === 'refill' || action === 'cancel') discardPlacement();
    if (!refill) return;
    for (const field of ['supply-reference', 'supply-date'])
      discardFields(book, [field, card.card_id, version, refill.request, refill.event]);
  }
  const [reason, setReason, discardReason] = useLeanDraft(
    ['cancel', card.card_id, version, refill?.event],
    '',
  );
  const task = useLeanTask();
  const active = openPull(row);
  const progress = refillProgress(card, refill);
  const [openActions, setOpenActions] = useState(!target || target === 'refill');
  const [mailChoice, chooseMail] = useState<'primary' | 'second'>(
    target === 'supplier2' ? 'second' : 'primary',
  );
  const supplierScan = target === 'supplier' || target === 'supplier2';
  const mailRow: MailCard = { ...row, mailChoice };
  const blocked = !!(
    outdated ||
    card.retired ||
    task.busy ||
    !openActions ||
    (active && !progress)
  );
  const buyer = owner.supervise && owner.purchasing && card.source_kind === 'buy';
  const canRequest = access?.can_request ?? true;
  const canConfirm = access?.can_confirm ?? true;
  const proceed = !outdated && !card.retired;
  const procedureField = target === 'procedure2' ? 'second_procedure_id' : 'procedure_id';
  function openLinkedProcedure(field: 'procedure_id' | 'second_procedure_id') {
    const procedureId = card[field];
    if (!proceed || !procedureId || !owner.procedures || task.busy) return;
    void task.run(
      async (signal) => {
        const latest = await kanban.cards(
          owner,
          { card_ids: [card.card_id], show: 'active', summary_only: true },
          signal,
        );
        const [checked] = verifySelection([{ key: card.card_id, version }], latest.items);
        if (!owner.valid() || !owner.procedures || checked.card[field] !== procedureId)
          throw new Error(t('Reopen Kanban to check your access.'));
      },
      () => onOpenProcedure({ procedureId }),
    );
  }
  const arranged =
    card.source_kind === 'make'
      ? t('Work arranged')
      : card.source_kind === 'move'
        ? t('Move arranged')
        : t('Reordered');
  function act(action: RefillCommand['action'], supply?: SupplyFields, quantity?: string) {
    // An omitted quantity commits the entire current balance. A hidden draft is still an entry.
    if (action === 'refill' && quantity === undefined && entry) return;
    if (
      blocked ||
      (action === 'request' && !canRequest) ||
      (action === 'refill' && (!canConfirm || !active || !progress || !refill))
    )
      return;
    const placement =
      progress && quantity !== undefined ? placementPreview(progress, quantity) : null;
    if (quantity !== undefined && (!placement?.ok || action !== 'refill')) return;
    const write =
      action === 'refill' && refill
        ? kanban.placement(
            refill.request,
            !placement || (placement.ok && placement.remaining === '0'),
          )
        : kanban.refill;
    const command = {
      card_id: card.card_id,
      version,
      expected_event: refill?.event ?? '0',
      action,
      reference: supply?.reference ?? null,
      expected_date: supply?.expected_date ?? null,
      reason: action === 'cancel' ? reason.trim() : null,
      ...(supply?.line ? { line: supply.line } : {}),
      ...(placement?.ok
        ? { placed_quantity: placement.quantity, stock_unit: card.stock_unit }
        : {}),
    };
    void task.run(
      (signal) => write(owner, command, signal, () => discard(action)),
      (receipt) => {
        discard(action);
        if (action === 'update_supply') {
          changed(
            (receipt.outcome === 'existing'
              ? t('Supply details unchanged')
              : t('Supply details updated')) +
              ' · ' +
              receipt.reference,
          );
          return;
        }
        const notice =
          receipt.outcome === 'existing'
            ? t('Already requested')
            : receipt.outcome === 'requested'
              ? t('Refill requested')
              : receipt.outcome === 'reordered'
                ? arranged
                : receipt.outcome === 'partly_refilled'
                  ? t('Placement recorded ·') +
                    ' ' +
                    command.placed_quantity +
                    ' ' +
                    card.stock_unit
                  : receipt.outcome === 'refilled'
                    ? t('Refill confirmed')
                    : t('Request cancelled');
        changed(notice + ' · ' + receipt.reference);
      },
    );
  }
  return (
    <div className="kb-detail">
      <section className="lean-panel lean-stack">
        <div className="lean-line">
          <div className="lean-stack tight">
            <small>
              {t(sourceNames[card.source_kind])} {t('· Version')} {version} ·{' '}
              {card.second_bin ? t('Two bins') : t('Single bin')}
            </small>
            <h2>{card.part_number}</h2>
            {card.description && <p>{card.description}</p>}
            {card.used_for && (
              <p>
                {t('Purpose')} · {card.used_for}
              </p>
            )}
          </div>
          {proceed && <CardCode row={row} target="refill" />}
        </div>
        {card.photo && (
          <div className="kb-photo">
            <LeanImage photo={card.photo} />
            <PhotoSource photo={card.photo} />
          </div>
        )}
        <div className="kb-levels">
          <div>
            {card.design?.headings?.trigger ?? t('When this many remain')}
            <b>
              {card.trigger} {card.stock_unit}
            </b>
          </div>
          <div>
            {card.design?.headings?.refill ?? t('Replenish this many')}
            <b>
              {card.refill} {card.stock_unit}
            </b>
          </div>
        </div>
        <dl className="kb-facts">
          <dt>{t('Destination')}</dt>
          <dd>
            {card.area} · {[card.bin, card.second_bin].filter(Boolean).join(' + ')}
          </dd>
          <dt>
            {card.source_kind === 'move'
              ? t('Source area')
              : card.source_kind === 'make'
                ? t('Work center')
                : t('Supplier')}
          </dt>
          <dd>
            {card.source}
            {card.lead_days != null && ' · ' + card.lead_days + ' ' + t('days')}
          </dd>
          {card.order_unit && (
            <>
              <dt>{t('Purchase')}</dt>
              <dd>
                {card.order_quantity} {card.order_unit}
              </dd>
            </>
          )}
          {card.procedure_id && (
            <>
              <dt>{t('Procedure')}</dt>
              <dd>{card.procedure_id}</dd>
            </>
          )}
          {card.second_procedure_id && (
            <>
              <dt>{t('Second SOP')}</dt>
              <dd>{card.second_procedure_id}</dd>
            </>
          )}
          {card.design?.item_code && (
            <>
              <dt>{t('Supplier item')}</dt>
              <dd>{card.design.item_code}</dd>
            </>
          )}
          {(card.design?.barcode || card.design?.code128) && (
            <>
              <dt>
                {t('Barcode')} · {card.design.code128 ? t('Code 128') : t('Code 39')}
              </dt>
              <dd dir="ltr">{card.design.code128 ?? card.design.barcode}</dd>
            </>
          )}
          {card.design?.tags?.length ? (
            <>
              <dt>{t('Tags')}</dt>
              <dd>{card.design.tags.join(' · ')}</dd>
            </>
          ) : null}
          {buyer && card.supplier?.price && (
            <>
              <dt>{t('Price')}</dt>
              <dd>
                {card.supplier.currency} {card.supplier.price}
              </dd>
            </>
          )}
          {buyer && card.supplier?.carriage && (
            <>
              <dt>{t('Freight')}</dt>
              <dd>
                {card.supplier.currency} {card.supplier.carriage}
              </dd>
            </>
          )}
          <dt>{t('Label')}</dt>
          <dd>
            <span>{card.retired ? t('Retired') : t(printNames[labelStatus(row)])}</span>
            <BinStatus row={row} />
          </dd>
        </dl>
        <div className="lean-actions">
          {onOpenPart && (
            <button type="button" onClick={() => onOpenPart(card.part_number)}>
              {t('View Inventory')}
            </button>
          )}
          {proceed && owner.procedures && card.procedure_id && target !== 'procedure' && (
            <button
              type="button"
              disabled={task.busy}
              onClick={() => openLinkedProcedure('procedure_id')}
            >
              <BookOpen size={16} />
              {t('View procedure')}
            </button>
          )}
          {proceed && owner.procedures && card.second_procedure_id && target !== 'procedure2' && (
            <button
              type="button"
              disabled={task.busy}
              onClick={() => openLinkedProcedure('second_procedure_id')}
            >
              <BookOpen size={16} />
              {t('View second SOP')}
            </button>
          )}
        </div>
        {proceed && (row.procedure_grid || row.second_procedure_grid || row.supplier_grid) && (
          <details>
            <summary>{t('Other scan codes')}</summary>
            <div className="lean-actions">
              <CardCode row={row} target="procedure" />
              <CardCode row={row} target="procedure2" />
              <CardCode row={row} target="supplier" />
              <CardCode row={row} target="supplier2" />
            </div>
            <small>
              {t('Scan or type the full code in Kanban. Each action checks your access.')}
            </small>
          </details>
        )}
      </section>
      <section className="lean-panel lean-stack">
        {proceed && (target === 'procedure' || target === 'procedure2') && (
          <div className="lean-stack tight">
            <h3>{target === 'procedure2' ? t('View second SOP') : t('View SOP')}</h3>
            {owner.procedures && card[procedureField] ? (
              <button
                type="button"
                className="lean-primary"
                disabled={task.busy}
                onClick={() => openLinkedProcedure(procedureField)}
              >
                <BookOpen size={16} />
                {t('View procedure')} {card[procedureField]}
              </button>
            ) : (
              <p role="alert">
                {t(
                  'No approved procedure is available to this account. Ask the station supervisor.',
                )}
              </p>
            )}
          </div>
        )}
        {proceed &&
          supplierScan &&
          (!buyer || !(target === 'supplier2' ? row.second_supplier_grid : row.supplier_grid)) && (
            <p role="alert">
              {t(
                'Supplier details require a linked Buy card and a Kanban supervisor with Purchasing access.',
              )}
            </p>
          )}
        {proceed && buyer && card.supplier?.second_email && (
          <label>
            {t('Email template')}
            <select
              disabled={task.busy}
              value={mailChoice}
              onChange={(event) =>
                chooseMail(event.target.value === 'second' ? 'second' : 'primary')
              }
            >
              <option value="primary">
                {t('Primary email')} · {card.supplier.email}
              </option>
              <option value="second">
                {t('Second email')} · {card.supplier.second_email.email}
              </option>
            </select>
          </label>
        )}
        {proceed && buyer && (mailChoice !== 'second' || card.supplier?.second_email) && (
          <SupplierContact
            key={[card.card_id, version, refill?.event, mailChoice].join('/')}
            owner={owner}
            row={mailRow}
            blocked={task.busy}
            expanded={supplierScan}
          />
        )}
        <h3>
          {card.retired
            ? t('Retired card')
            : refill?.state === 'reordered'
              ? arranged
              : refill
                ? t(refillNames[refill.state])
                : t('Ready for a pull')}
        </h3>
        {refill && (
          <div className="lean-stack tight">
            <p>
              {t('Request')}{' '}
              <b>
                {card.card_id}/{version}/{refill.request}
              </b>{' '}
              · {card.refill} {card.stock_unit}
            </p>
            {row.requested_at && (
              <small>
                {t('Requested')} {leanDateTime(row.requested_at)}
              </small>
            )}
            {row.event_at && (
              <small>
                {t('Updated')} {leanDateTime(row.event_at)}
              </small>
            )}
            {progress && (active || refill.state === 'refilled') && (
              <PlacementBalance progress={progress} />
            )}
            {active && !progress && (
              <p className="lean-caution" role="alert">
                {t(
                  'The refill quantities do not balance. Refresh this card before recording more stock.',
                )}
              </p>
            )}
            {refill.line ? (
              <div className="lean-note">
                <b>
                  {t('Linked order at revision')} {refill.line.revision}
                </b>
                <LineFacts line={refill.line} unit={card.stock_unit} saved />
                {active && (
                  <small>
                    {t(
                      'Choose Check open orders to compare the current line with the quantity still needed.',
                    )}
                  </small>
                )}
              </div>
            ) : (
              <>
                {refill.reference && (
                  <p>
                    {t('Manual reference ·')} {refill.reference}
                  </p>
                )}
                {refill.expected_date && (
                  <p>
                    {t('Expected')} {refill.expected_date}
                  </p>
                )}
              </>
            )}
            {row.late && (
              <p className="lean-caution">
                {t('The expected date passed. Check the existing supply before arranging more.')}
              </p>
            )}
            {refill.reason && (
              <p>
                {t('Reason ·')} {refill.reason}
              </p>
            )}
          </div>
        )}
        {staleEntry && (
          <div id={staleEntryId} role="alert" className="lean-caution">
            {t('The refill changed. Your earlier entry of')} {staleEntry.amount} {staleEntry.unit}{' '}
            {t(
              'stays out of this form. Check recent activity and recount the bin before recording a placement.',
            )}
            <button type="button" onClick={() => setPlacementDraft('')}>
              {t('Discard old entry')}
            </button>
          </div>
        )}
        <p className="lean-note">
          {t(
            'This signal only tracks the refill. Orders, stock movements and planning quantities stay unchanged.',
          )}
        </p>
        {!openActions && proceed && (
          <button type="button" onClick={() => setOpenActions(true)}>
            {t('Show refill actions')}
          </button>
        )}
        {proceed && openActions && buyer && access && active && progress && (
          <KanbanQuote
            key={refill?.event}
            owner={owner}
            row={row}
            task={task}
            blocked={blocked}
            amount={progress.remaining + ' ' + progress.unit}
            placementDraft={placementDraft}
          />
        )}
        {proceed &&
          (openActions || supplierScan) &&
          (mailChoice !== 'second' || card.supplier?.second_email) &&
          buyer &&
          access &&
          active &&
          progress && (
            <KanbanInquiry
              owner={owner}
              row={mailRow}
              task={task}
              placementDraft={placementDraft}
              reorder={reorder}
            />
          )}
        {proceed && openActions && buyer && access && (
          <KanbanOrders
            owner={owner}
            row={row}
            blocked={blocked}
            link={(line) =>
              act(refill?.state === 'reordered' ? 'update_supply' : 'reorder', { line })
            }
          />
        )}
        {proceed &&
          openActions &&
          (!active ? (
            canRequest ? (
              <button
                type="button"
                className="lean-primary"
                disabled={blocked}
                onClick={() => act('request')}
              >
                <Box size={18} />
                {t('Request refill ·')} {card.refill} {card.stock_unit}
              </button>
            ) : (
              <p className="lean-muted">{t('View only. Ask the bin owner to request a refill.')}</p>
            )
          ) : (
            <>
              <p className="lean-muted">
                {t('One open request covers')} {card.second_bin ? t('both bins') : t('this bin')}
                {t('. Confirm only after the items are back in place.')}{' '}
                <RecoveryHelp topic="trouble-kanban" />
              </p>
              {canConfirm && progress ? (
                <KanbanPlacement
                  key={[card.card_id, version, refill?.event].join('/')}
                  progress={progress}
                  blocked={blocked}
                  staleEntryId={staleEntry ? staleEntryId : undefined}
                  draft={[placementDraft, setPlacementDraft]}
                  place={(amount) => act('refill', undefined, amount)}
                />
              ) : (
                !canConfirm && (
                  <small>{t('Ask the bin owner to confirm the refill once stock is back.')}</small>
                )
              )}
              {onSupply && progress && (card.source_kind !== 'buy' || owner.purchasing) && (
                <button
                  type="button"
                  disabled={blocked}
                  onClick={() =>
                    onSupply({
                      cardId: card.card_id,
                      version,
                      partNumber: card.part_number,
                      source: card.source,
                      kind: card.source_kind,
                      quantity: progress.remaining,
                      unit: card.stock_unit,
                      request: refill?.request,
                    })
                  }
                >
                  {t('Review supply')}
                </button>
              )}
              {refill && (
                <SupplyFollowup
                  key={refill.event}
                  owner={owner}
                  card={{ key: card.card_id, version }}
                  refill={refill}
                  blocked={blocked}
                  save={act}
                  kind={card.source_kind}
                />
              )}
              {owner.supervise && (
                <details>
                  <summary>{t('Cancel this request')}</summary>
                  <div className="lean-stack tight">
                    <label>
                      {t('Reason')}
                      <input
                        maxLength={96}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={blocked || !reason.trim()}
                      onClick={() => act('cancel')}
                    >
                      {t('Cancel request')}
                    </button>
                  </div>
                </details>
              )}
            </>
          ))}
        <LeanProblem message={task.error} />
      </section>
    </div>
  );
}
