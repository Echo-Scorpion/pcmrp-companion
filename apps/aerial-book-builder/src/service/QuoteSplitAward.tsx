import { useEffect, useId, useRef, useState } from 'react';
import Big from 'big.js';
import type { QuoteLine } from './generated/types.gen';
import { useUiText } from './interfaceLanguage';
import { LookupDialog } from './LookupDialog';
import { saveOrder, type BuyerIdentity } from './purchaseClient';
import { money } from './purchaseProjection';
import { bidKey, splitBids, splitPreview, type Share, type SplitBid } from './quoteSplit';
import { specText } from './quoteReview';
import { charge } from './quoteTerms';
import { supplierKey } from './quoteGroups';
import type { useQuoteAward } from './useQuoteAward';
import './quoteSplit.css';

type Preview = ReturnType<typeof splitPreview>['first'];

export function SplitChoice({
  part,
  award,
  start,
}: {
  part: string;
  award: ReturnType<typeof useQuoteAward>;
  start: (selection: { part: string; choices: SplitBid[] }) => void;
}) {
  const t = useUiText();
  const hint = useId();
  if (!award.canAward) return null;
  const choices = splitBids(award.comparisons.get(part)!.bids);
  if (new Set(choices.map((bid) => supplierKey(bid.supplier))).size < 2) return null;
  const selected = award.selected.some((item) => item.part_number === part);
  return (
    <div className="quote-split-choice">
      <button
        type="button"
        className="settings-button"
        aria-label={t('Split award for {part}').replace('{part}', () => part)}
        aria-describedby={selected ? hint : undefined}
        disabled={award.draftLocked || selected}
        onClick={() => start({ part, choices })}
      >
        {t('Split between suppliers')}
      </button>
      {selected && <small id={hint}>{t('Uncheck the supplier for this part to split it.')}</small>}
    </div>
  );
}

function Shipment({
  index,
  share,
  choices,
  other,
  preview,
  change,
}: {
  index: number;
  share: Share;
  choices: SplitBid[];
  other: Share;
  preview: Preview;
  change: (s: Share) => void;
}) {
  const { bid, quantity, freight } = share;
  const { reply, line, label } = bid;
  const qtyHint = useId();
  const freightHint = useId();
  const badQuantity = !!quantity && !preview;
  const cost = charge(freight);
  const freightIssue =
    cost === null
      ? 'Use a freight amount of zero or more, with up to 11 digits and two decimal places.'
      : cost === undefined && preview
        ? 'Enter the agreed freight for this shipment. Use 0 for free delivery.'
        : '';
  return (
    <fieldset>
      <legend>Shipment {index}</legend>
      <label>
        Supplier {index}
        <select
          value={bidKey(bid)}
          onChange={(e) =>
            change({
              bid: choices.find((b) => bidKey(b) === e.target.value)!,
              quantity: '',
              freight: '',
            })
          }
        >
          {choices.map((b) => (
            <option
              key={bidKey(b)}
              value={bidKey(b)}
              disabled={supplierKey(b.supplier) === supplierKey(other.bid.supplier)}
            >
              {b.label} · RFQ {b.requestId} · Reply {b.reply.revision}
            </option>
          ))}
        </select>
      </label>
      <p>
        {money(reply.price, reply.currency)} per{' '}
        {reply.price_basis === 'unit'
          ? line.stock_unit
          : `pack of ${reply.units_per_pack} ${line.stock_unit}`}
        {reply.minimum_units &&
          ` · Minimum ${reply.minimum_units} ${reply.price_basis === 'pack' ? 'packs' : line.stock_unit}`}
      </p>
      {reply.supplier_id.startsWith('manual:') && <p>Manual supplier · draft only</p>}
      <div className="quote-fields">
        <label>
          Allocate ({line.stock_unit})
          <input
            aria-label={`Stock allocated to ${label}`}
            required
            aria-invalid={badQuantity}
            aria-describedby={badQuantity ? qtyHint : undefined}
            inputMode="decimal"
            maxLength={19}
            value={quantity}
            onChange={(e) => change({ ...share, quantity: e.target.value })}
          />
        </label>
        <label>
          Freight ({reply.currency})
          <input
            aria-label={`Shipment freight for ${label}`}
            required
            aria-invalid={!!freightIssue}
            aria-describedby={freightIssue ? freightHint : undefined}
            inputMode="decimal"
            maxLength={14}
            value={freight}
            onChange={(e) => change({ ...share, freight: e.target.value })}
          />
        </label>
      </div>
      {badQuantity && (
        <p className="quote-warning" id={qtyHint}>
          Enter a positive stock quantity with up to six decimal places. Check the pack size.
        </p>
      )}
      {freightIssue && (
        <p className="quote-warning" id={freightHint}>
          {freightIssue}
        </p>
      )}
      {preview && (
        <dl>
          <dt>Purchase</dt>
          <dd>
            {preview.units} {reply.price_basis === 'pack' ? 'pack(s)' : line.stock_unit}
          </dd>
          <dt>Stock</dt>
          <dd>
            {preview.stock} {line.stock_unit}
            {preview.excess !== '0' && ` · ${preview.excess} extra`}
          </dd>
          <dt>Merchandise</dt>
          <dd>{money(preview.amount, reply.currency)}</dd>
          <dt>Discount / tax</dt>
          <dd>
            {reply.discount_percent == null ? 'Unknown' : reply.discount_percent + '%'} /{' '}
            {reply.tax_percent == null ? 'Unknown' : reply.tax_percent + '%'}
          </dd>
          <dt>Setup</dt>
          <dd>{reply.lot_charge != null ? money(reply.lot_charge, reply.currency) : 'Unknown'}</dd>
          <dt>Delivered</dt>
          <dd>
            <strong>
              {preview.delivered != null
                ? money(preview.delivered, reply.currency)
                : 'Check charges'}
            </strong>
          </dd>
        </dl>
      )}
    </fieldset>
  );
}

function share(bid: SplitBid): Share {
  return { bid, quantity: '', freight: '' };
}

export function QuoteSplitAward({
  line,
  choices,
  authority,
  award,
  close,
}: {
  line: QuoteLine;
  choices: SplitBid[];
  authority: BuyerIdentity;
  award: ReturnType<typeof useQuoteAward>;
  close: () => void;
}) {
  const current = splitBids(award.comparisons.get(line.part_number)!.bids);
  const [first, setFirst] = useState(() => share(choices[0]));
  const [second, setSecond] = useState(() =>
    share(choices.find((bid) => supplierKey(bid.supplier) !== supplierKey(choices[0].supplier))!),
  );
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<string[]>();
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const result = splitPreview(line, first, second);
  const stale = [first, second].some((s) => !current.some((b) => bidKey(b) === bidKey(s.bid)));
  async function save() {
    if (!result.input || stale || task.current || saved) return;
    const action = new AbortController();
    task.current = action;
    setPending(true);
    setError('');
    try {
      const response = await saveOrder(authority, result.input, action.signal);
      if (!action.signal.aborted && response.split_order_id)
        setSaved([response.order.order_id, response.split_order_id]);
    } catch (e) {
      if (!action.signal.aborted)
        setError(e instanceof Error ? e.message : 'Reopen the request to check these drafts.');
    } finally {
      if (!action.signal.aborted) {
        task.current = null;
        setPending(false);
      }
    }
  }
  return (
    <LookupDialog
      title={`Split award · ${line.part_number}`}
      closeLabel="Close split award"
      onClose={() => {
        if (!pending) close();
      }}
    >
      <div className="quote-split">
        {saved ? (
          <>
            <h3 role="status">Both drafts saved</h3>
            <p>Review and submit each draft separately. No purchase order was issued.</p>
            <div className="quote-actions">
              {saved.map((id, i) => (
                <button
                  type="button"
                  key={id}
                  onClick={() => {
                    close();
                    award.open?.({ orderId: id });
                  }}
                >
                  Open draft {id} · {[first, second][i].bid.label}
                </button>
              ))}
              <button type="button" onClick={close}>
                Done
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p>
              <strong>
                {line.quantity} {line.stock_unit} requested
              </strong>{' '}
              · {line.description} {specText(line.specification)}
            </p>
            <p>
              Divide the requested stock before pack rounding. Enter freight once for each shipment.
              Use zero only when agreed.
            </p>
            <fieldset className="quote-split-pair" disabled={pending}>
              <Shipment
                index={1}
                share={first}
                other={second}
                choices={choices}
                preview={result.first}
                change={setFirst}
              />
              <Shipment
                index={2}
                share={second}
                other={first}
                choices={choices}
                preview={result.second}
                change={setSecond}
              />
            </fieldset>
            <p role="status">
              {result.remainder === '0'
                ? result.first && result.second
                  ? 'Full quantity allocated'
                  : 'Allocate a positive quantity to each supplier'
                : Big(result.remainder).gt(0)
                  ? `${result.remainder} ${line.stock_unit} uncovered`
                  : `${Big(result.remainder).abs().toFixed()} ${line.stock_unit} over the request`}
              {' · '}Pack surplus does not cover the other supplier’s share.
            </p>
            {(!result.matches || stale) && (
              <p role="alert">
                Check both specification references and current replies before splitting this line.
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="quote-actions">
              <button
                type="submit"
                className="workspace-primary"
                disabled={pending || !result.input || stale}
              >
                {pending ? 'Saving drafts…' : 'Create two draft POs'}
              </button>
              <button type="button" disabled={pending} onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </LookupDialog>
  );
}
