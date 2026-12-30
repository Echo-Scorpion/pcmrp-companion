import { useId, useRef, useState } from 'react';
import Big from 'big.js';
import { ArrowRight, PackagePlus, Save, Trash2 } from 'lucide-react';
import { charge } from './quoteTerms';
import { specText } from './quoteReview';
import { manualSupplier, sellerProblem } from './purchaseValidation';
import { nativeOrderProblem } from './purchasePosting';
import { RecoveryHelp } from './guides/PageHelp';
import { OrderCharges, SupplierItem } from './PurchaseEvidence';
import { CatalogPrice } from './CatalogPrice';
import { RecommendationLink } from './RecommendationLink';
import { OrderQuotePicker } from './OrderQuotePicker';
import { SplitQuoteRefresh } from './SplitQuoteRefresh';
import type { OrderPanelProps } from './purchaseBoard';
import {
  currentReply,
  money,
  orderInput,
  prices,
  unitPrice,
  type EditableLine,
} from './purchaseProjection';
import type { DraftInput } from './purchaseClient';

export function PurchaseDraft({
  active,
  buyer,
  record,
  pending,
  edit,
  dirty,
  problem: serviceProblem,
  onDirty,
  resetProblem,
}: OrderPanelProps) {
  const { order } = record;
  const initial = order.document;
  const split = initial.lines[0]?.split_award;
  const [blanket, setBlanket] = useState(!!initial.blanket);
  const release = !!initial.release_of;
  const freightLocked = initial.change === 'amend_po' && order.receipts.length > 0;
  const issuedFreight = order.issued_document ? order.issued_document.freight : initial.freight;
  const [header, setHeader] = useState({
    terms: initial.terms ?? '',
    ship_to: initial.ship_to ?? '',
    delivery_date: initial.delivery_date ?? '',
    reference: initial.reference ?? '',
    related_document: initial.related_document ?? '',
    freight_override: freightLocked ? (issuedFreight ?? '') : (initial.freight_override ?? ''),
    notes: initial.notes ?? '',
  });
  const [lines, setLines] = useState<EditableLine[]>(initial.lines);
  const [adding, setAdding] = useState(false);
  const [checkingReply, setCheckingReply] = useState(false);
  const draftFields = useRef<HTMLFieldSetElement>(null);
  const alertId = useId();
  type HeaderField = keyof typeof header;
  const [problem, setIssue] = useState<{ message: string; field?: HeaderField }>();
  function setProblem(message: string, field?: HeaderField) {
    setIssue(message ? { message, field } : undefined);
    if (field) draftFields.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
  }
  function feedback(field: HeaderField, invalid = false) {
    return {
      name: field,
      'aria-invalid': invalid || problem?.field === field,
      'aria-describedby': problem?.field === field ? alertId : undefined,
    };
  }
  function changeHeader(field: keyof typeof header, value: string) {
    if (field === 'delivery_date') {
      setLines((old) =>
        old.map((item) =>
          !item.expected_date || item.expected_date === header.delivery_date
            ? { ...item, expected_date: value || null }
            : item,
        ),
      );
    }
    setHeader((old) => ({ ...old, [field]: value }));
    onDirty(true);
    setProblem('');
  }
  function amend(index: number, patch: Partial<EditableLine>) {
    setLines((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    onDirty(true);
    setProblem('');
  }
  function choose(line: EditableLine) {
    const index = lines.findIndex((item) => item.part_number === line.part_number);
    if (index < 0)
      setLines((old) => [...old, { ...line, expected_date: header.delivery_date || null }]);
    else {
      const prior = lines[index];
      const sameUnits =
        prior.stock_unit === line.stock_unit &&
        prior.offer.price_basis === line.offer.price_basis &&
        Big(prior.units_per_purchase).eq(line.units_per_purchase);
      amend(index, {
        ...line,
        catalog: line.catalog,
        expected_date: prior.expected_date,
        requested_quantity:
          initial.replacement_for?.part_number === line.part_number
            ? initial.replacement_for.stock_quantity
            : line.requested_quantity,
        purchase_quantity: sameUnits ? prior.purchase_quantity : line.purchase_quantity,
        purchase_unit: sameUnits ? prior.purchase_unit : line.purchase_unit,
      });
    }
    onDirty(true);
    setProblem('');
  }
  const eligibility = sellerProblem(initial.supplier_id, lines);
  const operation = initial.change ?? 'issue_po';
  const reviewableSplit =
    !!split &&
    order.status === 'draft' &&
    !order.po_number &&
    !order.issued_revision &&
    operation === 'issue_po';
  const refreshed = reviewableSplit && lines[0].offer.revision !== initial.lines[0].offer.revision;
  const postingProblem =
    !blanket &&
    !manualSupplier(initial.supplier_id) &&
    record.delivery.operations.includes(operation)
      ? nativeOrderProblem({ ...initial, ...header, lines }, operation)
      : null;
  const refreshable =
    !dirty &&
    !release &&
    !manualSupplier(initial.supplier_id) &&
    (!!eligibility || !!serviceProblem);
  const preview = lines.map((line) => prices(line, line.purchase_quantity));
  const total = preview.every(Boolean)
    ? preview.reduce((sum, line) => sum.plus(line!.amount), new Big(0))
    : null;
  const expired = !release && lines.some((item) => !currentReply(item.offer));
  const setup = lines.some((item) => Big(item.offer.lot_charge ?? '0').gt(0));
  const freight = charge(header.freight_override);
  const different =
    lines.length !== initial.lines.length ||
    lines.some(
      (item) =>
        !initial.lines.some(
          (prev) =>
            prev.part_number === item.part_number &&
            prev.request_id === item.request_id &&
            prev.offer.revision === item.offer.revision &&
            prev.purchase_quantity === item.purchase_quantity,
        ),
    );
  const needsFreight =
    freight === undefined &&
    (different
      ? lines.some((item) => Big(item.offer.freight ?? '0').gt(0))
      : initial.freight_review);
  const lockedReview = freightLocked && needsFreight;
  function save(submit: boolean) {
    if (pending || (submit && (eligibility || postingProblem || lockedReview))) return;
    if (submit && blanket && (!header.related_document.trim() || !header.delivery_date)) {
      setProblem(
        'Add the contract reference and last release date.',
        header.related_document.trim() ? 'delivery_date' : 'related_document',
      );
      return;
    }
    if (freight === null || (split && freight === undefined)) {
      setProblem(
        'Confirm freight as a nonnegative amount with up to two decimal places.',
        'freight_override',
      );
      return;
    }
    if (submit && (setup || needsFreight)) {
      setProblem(
        setup
          ? 'Request a revised quote with the setup charge included in the unit price.'
          : 'Confirm freight for this shipment before submitting.',
        setup ? undefined : 'freight_override',
      );
      return;
    }
    if (!total || !lines.length) {
      setProblem('Check the order quantity for each line. Use whole packs.');
      draftFields.current
        ?.querySelector<HTMLInputElement>('input.po-count[aria-invalid="true"]')
        ?.focus();
      return;
    }
    if (expired) {
      setProblem('Use a current quote for each expired price.');
      return;
    }
    if (submit && !header.terms.trim()) {
      setProblem('Enter the agreed payment terms before submitting.', 'terms');
      return;
    }
    if (submit && !header.ship_to.trim()) {
      setProblem('Enter the delivery location in Ship to.', 'ship_to');
      return;
    }
    if (submit && !header.delivery_date && lines.some((line) => !line.expected_date)) {
      setProblem(
        'Enter a requested delivery date for the order or a date for each line.',
        'delivery_date',
      );
      return;
    }
    if (!dirty && submit) {
      void edit({ action: 'submit' });
      return;
    }
    try {
      const draft: DraftInput = {
        order_id: order.order_id,
        expected_revision: order.revision,
        supplier_id: initial.supplier_id,
        blanket,
        ...header,
        related_document: header.related_document.trim() || null,
        freight_override: freight,
        delivery_date: header.delivery_date || null,
        lines: lines.map(orderInput),
      };
      setProblem('');
      void edit({ draft, submit });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Check the order details.');
    }
  }
  return (
    <>
      <fieldset className="po-draft" disabled={pending} ref={draftFields}>
        {split && (
          <div className="po-callout">
            <p>
              Split award · This supplier covers {split.stock_share} {initial.lines[0].stock_unit}{' '}
              of the original {initial.lines[0].requested_quantity}. The order quantity includes
              whole packs and minimums. Review this shipment separately.
            </p>
            {reviewableSplit && (
              <div className="po-row">
                <span role="status">
                  RFQ {lines[0].request_id} · Reply {lines[0].offer.revision}
                  {refreshed && ' · Save to update this draft'}
                </span>
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => setCheckingReply(true)}
                >
                  Check latest reply
                </button>
              </div>
            )}
          </div>
        )}
        {!split && !initial.copy_of && !order.po_number && (
          <label className="po-check">
            <input
              type="checkbox"
              checked={blanket}
              onChange={(e) => {
                setBlanket(e.target.checked);
                onDirty(true);
                setProblem('');
              }}
            />
            Blanket agreement
          </label>
        )}
        {blanket && (
          <p className="po-callout">
            Set the total contract quantities. Released quantities become supply only when each
            approved PO reaches pc/MRP.
          </p>
        )}
        {release && (
          <p className="po-callout">
            Against {initial.related_document} · Prices and units are locked to the approved
            agreement.
          </p>
        )}
        <div className="po-fields">
          <label>
            Payment terms
            <input
              maxLength={256}
              disabled={release}
              readOnly={refreshed && !!lines[0].offer.payment_terms}
              value={header.terms}
              {...feedback('terms', postingProblem?.field === 'terms')}
              placeholder="e.g. Net 30"
              onChange={(e) => changeHeader('terms', e.target.value)}
            />
          </label>
          <label className="po-span">
            Ship to
            <input
              maxLength={256}
              value={header.ship_to}
              {...feedback('ship_to', postingProblem?.field === 'ship_to')}
              placeholder="Delivery location"
              onChange={(e) => changeHeader('ship_to', e.target.value)}
            />
          </label>
          <label>
            {blanket ? 'Release through' : 'Requested delivery'}
            <input
              type="date"
              {...feedback('delivery_date')}
              value={header.delivery_date}
              onChange={(e) => changeHeader('delivery_date', e.target.value)}
            />
          </label>
          <label>
            Reference
            <input
              maxLength={256}
              value={header.reference}
              aria-invalid={postingProblem?.field === 'reference'}
              onChange={(e) => changeHeader('reference', e.target.value)}
            />
          </label>
          <label>
            {blanket ? 'Contract reference' : 'Related SO or contract'}
            <input
              disabled={release}
              maxLength={21}
              value={header.related_document}
              {...feedback('related_document', postingProblem?.field === 'related_document')}
              onChange={(e) => changeHeader('related_document', e.target.value)}
            />
          </label>
          <div>
            <label>
              Confirmed freight ({initial.currency})
              <input
                maxLength={14}
                inputMode="decimal"
                value={header.freight_override}
                readOnly={freightLocked}
                {...feedback('freight_override', freight === null)}
                placeholder={
                  initial.freight && !different ? 'Quoted ' + initial.freight : 'Not supplied'
                }
                onChange={(e) => changeHeader('freight_override', e.target.value)}
              />
              {freightLocked && (
                <small>Already received. Review extra freight on the next receipt.</small>
              )}
            </label>
            {freightLocked && <RecoveryHelp topic="po-freight" />}
          </div>
          <label className="po-span">
            Supplier instructions
            <input
              maxLength={256}
              value={header.notes}
              aria-invalid={postingProblem?.field === 'notes'}
              onChange={(e) => changeHeader('notes', e.target.value)}
            />
          </label>
        </div>
        {postingProblem && (
          <p className="po-callout" role="alert">
            {postingProblem.message} You can still save this draft.
            {postingProblem.field === 'purchase_quantity' && <RecoveryHelp topic="po-quantity" />}
            {postingProblem.field === 'price' && <RecoveryHelp topic="po-price" />}
          </p>
        )}
        <div className="po-row">
          <h3>
            {lines.length} order {lines.length === 1 ? 'line' : 'lines'}
          </h3>
          {!release && !split && (
            <button type="button" className="settings-button" onClick={() => setAdding(true)}>
              <PackagePlus size={16} /> Add quoted parts
            </button>
          )}
        </div>
        <div className="po-wrap">
          <table className="po-grid" aria-label="Draft purchase order lines">
            <thead>
              <tr>
                <th>Part</th>
                <th>{blanket ? 'Limit' : 'Order quantity'}</th>
                <th>Stock quantity</th>
                <th>Quoted price</th>
                <th>{blanket ? 'Release through' : 'Expected'}</th>
                <th>Amount</th>
                <th aria-label="Remove"></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const previewRow = preview[i];
                const fixed =
                  initial.replacement_for?.part_number === line.part_number ||
                  order.receipts.some((item) =>
                    initial.lines.some(
                      (old) => old.line_id === item.line_id && old.part_number === line.part_number,
                    ),
                  );
                const extra =
                  previewRow && !release && !blanket
                    ? Big(previewRow.stock).minus(
                        line.split_award?.stock_share ?? line.requested_quantity,
                      )
                    : null;
                return (
                  <tr key={line.part_number}>
                    <th scope="row">
                      <strong>{line.part_number}</strong>
                      <small>{line.description}</small>
                      <SupplierItem catalog={line.catalog} />
                      <small>
                        RFQ {line.request_id} · Reply {line.offer.revision}
                        {line.offer.reference ? ' · ' + line.offer.reference : ''}
                      </small>
                      {line.offer.specification && (
                        <small>Specification {specText(line.offer.specification)}</small>
                      )}
                      {line.offer.payment_terms && line.offer.payment_terms !== header.terms && (
                        <small>Quoted terms {line.offer.payment_terms}</small>
                      )}
                      <RecommendationLink
                        part={line.part_number}
                        snapshot={line.recommendation}
                        locked={dirty || pending}
                        active={active}
                      />
                    </th>
                    <td>
                      <div className="po-inline">
                        <input
                          className="po-count"
                          inputMode="decimal"
                          maxLength={19}
                          aria-label={'Order quantity for ' + line.part_number}
                          aria-invalid={
                            !previewRow ||
                            (postingProblem?.field === 'purchase_quantity' &&
                              postingProblem.part === line.part_number)
                          }
                          value={line.purchase_quantity}
                          readOnly={!!line.split_award}
                          onChange={(e) => amend(i, { purchase_quantity: e.target.value })}
                        />
                        {line.offer.price_basis === 'pack' && !fixed && !release ? (
                          <input
                            className="po-unit"
                            aria-label={'Pack unit for ' + line.part_number}
                            maxLength={32}
                            readOnly={refreshed}
                            value={line.purchase_unit}
                            onChange={(e) => amend(i, { purchase_unit: e.target.value })}
                          />
                        ) : (
                          line.purchase_unit
                        )}
                      </div>
                      {line.offer.price_basis === 'pack' && (
                        <small>
                          × {line.units_per_purchase} {line.stock_unit}
                        </small>
                      )}
                      {line.offer.minimum_units && (
                        <small>
                          Minimum {line.offer.minimum_units} {line.purchase_unit}
                        </small>
                      )}
                      {!previewRow && (
                        <small className="po-caution">
                          {line.offer.price_basis === 'pack'
                            ? 'Whole packs only'
                            : 'Check quantity'}
                        </small>
                      )}
                    </td>
                    <td>
                      <strong>
                        {previewRow?.stock ?? '—'} {line.stock_unit}
                      </strong>
                      <small>
                        {line.split_award
                          ? 'Allocated ' + line.split_award.stock_share
                          : (release || blanket ? 'RFQ ' : 'Requested ') + line.requested_quantity}
                      </small>
                      {extra && !extra.eq(0) && (
                        <small className="po-caution">
                          {extra.gt(0) ? '+' : ''}
                          {extra.toFixed()} {line.stock_unit}
                        </small>
                      )}
                    </td>
                    <td>
                      {money(line.offer.price, initial.currency)}
                      <small>
                        {unitPrice(line.offer)} / {line.stock_unit}
                      </small>
                      <CatalogPrice
                        catalog={line.catalog}
                        stockUnit={line.stock_unit}
                        agreement={release}
                        changed={
                          !initial.lines.some(
                            (saved) =>
                              saved.part_number === line.part_number &&
                              saved.request_id === line.request_id &&
                              saved.offer.revision === line.offer.revision &&
                              saved.purchase_quantity === line.purchase_quantity &&
                              saved.purchase_unit === line.purchase_unit,
                          )
                        }
                      />
                      {line.offer.discount_percent != null &&
                        Big(line.offer.discount_percent).gt(0) && (
                          <small>{line.offer.discount_percent}% off</small>
                        )}
                      {line.offer.tax_percent != null && Big(line.offer.tax_percent).gt(0) && (
                        <small>{line.offer.tax_percent}% tax</small>
                      )}
                      {line.offer.freight != null && Big(line.offer.freight).gt(0) && (
                        <small>RFQ freight {money(line.offer.freight, initial.currency)}</small>
                      )}
                      {!release && !currentReply(line.offer) && (
                        <small className="po-caution">Expired</small>
                      )}
                    </td>
                    <td>
                      <input
                        type="date"
                        disabled={blanket}
                        aria-label={'Expected delivery for ' + line.part_number}
                        value={line.expected_date ?? ''}
                        onChange={(e) => amend(i, { expected_date: e.target.value || null })}
                      />
                    </td>
                    <td className="po-numeric">
                      <strong>
                        {previewRow ? money(previewRow.amount, initial.currency) : '—'}
                      </strong>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="po-icon"
                        title={fixed ? 'A return or receiver links to this line' : 'Remove line'}
                        aria-label={'Remove ' + line.part_number}
                        disabled={fixed || lines.length === 1}
                        onClick={() => {
                          setLines((rows) => rows.filter((_, n) => n !== i));
                          onDirty(true);
                          setProblem('');
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!dirty && <OrderCharges doc={initial} />}
        {setup && (
          <p className="po-callout">
            The quote includes a separate setup charge. Save the draft or obtain an updated unit
            price before approval.
          </p>
        )}
        {eligibility && (
          <p className="po-callout" role="status">
            {eligibility}
          </p>
        )}
        {needsFreight && (
          <p className="po-callout" role="status">
            {lockedReview
              ? 'Freight is locked after receiving. Choose a reply with freight left blank under Add quoted parts.'
              : 'This shipment differs from the quote. Confirm freight above, including zero if waived.'}
          </p>
        )}
        {problem && (
          <p role="alert" id={alertId} className="po-alert">
            {problem.message}
          </p>
        )}
        <div className="po-row po-control">
          <div>
            <small>{dirty ? 'Unsaved changes' : 'Saved draft'} · Merchandise</small>
            <strong>{total ? money(total.toFixed(), initial.currency) : '—'}</strong>
          </div>
          <div className="po-actions">
            <button
              className="settings-button"
              type="button"
              disabled={!dirty && !refreshable}
              onClick={() => save(false)}
            >
              <Save size={15} /> {refreshable ? 'Refresh supplier details' : 'Save draft'}
            </button>
            <button
              className="workspace-primary"
              type="button"
              disabled={!!eligibility || !!postingProblem || lockedReview}
              onClick={() => save(true)}
            >
              Submit for approval <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </fieldset>
      {active && reviewableSplit && checkingReply && (
        <SplitQuoteRefresh
          buyer={buyer}
          document={initial}
          line={lines[0]}
          terms={header.terms}
          freight={freight}
          close={() => setCheckingReply(false)}
          apply={(review) => {
            amend(0, review.line);
            setHeader((old) => ({ ...old, terms: review.terms }));
            resetProblem();
            setCheckingReply(false);
          }}
        />
      )}
      {adding && (
        <OrderQuotePicker
          active={active}
          buyer={buyer}
          document={initial}
          lines={lines}
          preserveBlankFreight={freightLocked && freight === undefined}
          choose={choose}
          close={() => setAdding(false)}
        />
      )}
    </>
  );
}
