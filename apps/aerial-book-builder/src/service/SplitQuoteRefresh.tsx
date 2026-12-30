import { useEffect, useState } from 'react';
import type { PurchaseDocument } from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import { problemText } from './purchaseBoard';
import type { BuyerIdentity } from './purchaseClient';
import { displayDate, money, type EditableLine } from './purchaseProjection';
import { reviewSplitReply, type ReviewedSplitReply } from './quoteRefresh';
import { specText } from './quoteReview';
import { readQuote } from './supplierQuoteClient';

type Apply = (review: ReviewedSplitReply) => void;

export function SplitReplyReview({
  review,
  current,
  terms,
  apply,
}: {
  review: ReviewedSplitReply;
  current: EditableLine;
  terms: string;
  apply: Apply;
}) {
  const { line, freight, amount, delivered } = review;
  const { offer, purchase_unit: unit } = line;
  const cost = (value: string) => money(value, offer.currency);
  const spec = specText(offer.specification);
  return (
    <>
      <div className="po-pair">
        <div>
          <h3>Draft · Reply {current.offer.revision}</h3>
          <p>
            {cost(current.offer.price)} per {unit}
          </p>
          <p>{terms || 'No payment terms'}</p>
        </div>
        <div>
          <h3>Latest · Reply {offer.revision}</h3>
          <p>
            {cost(offer.price)} per {unit}
          </p>
          <p>{offer.payment_terms || 'No payment terms quoted'}</p>
          {!offer.payment_terms && (
            <small>
              {review.terms ? 'Keep draft terms · ' + review.terms : 'Enter terms before approval.'}
            </small>
          )}
        </div>
      </div>
      <div>
        <p>
          {offer.reference || 'No supplier reference'}
          {spec && ' · ' + spec}
        </p>
        <p>
          {offer.lead_days == null ? 'Lead time unknown' : offer.lead_days + ' days lead time'}
          {offer.arrival_date && ' · Arrival ' + displayDate(offer.arrival_date)}
          {offer.valid_until
            ? ' · Valid through ' + displayDate(offer.valid_until)
            : ' · No expiry given'}
        </p>
        <p>
          {offer.discount_percent == null
            ? 'Discount unknown'
            : offer.discount_percent + '% discount'}
          {offer.tax_percent == null ? ' · Tax unknown' : ' · ' + offer.tax_percent + '% tax'}
          {offer.lot_charge == null ? ' · Setup unknown' : ' · Setup ' + cost(offer.lot_charge)}
          {offer.minimum_units && ' · Minimum ' + offer.minimum_units + ' ' + unit}
        </p>
      </div>
      <div>
        <h3>
          {line.purchase_quantity} {unit} · Merchandise {cost(amount)}
        </h3>
        {offer.price_basis === 'pack' && (
          <p>
            {line.units_per_purchase} {line.stock_unit} per pack · {line.split_award?.stock_share}{' '}
            {line.stock_unit} allocated
          </p>
        )}
        <p>
          This shipment keeps freight of {cost(freight)}.
          {offer.freight != null && ' The full RFQ lists ' + cost(offer.freight) + '.'}
        </p>
        <strong>
          {delivered == null ? 'Delivered total unknown' : 'Delivered ' + cost(delivered)}
        </strong>
      </div>
      <div className="po-row">
        <small>Only this draft changes. Save it after review.</small>
        <button className="workspace-primary" type="button" onClick={() => apply(review)}>
          Use reply {offer.revision}
        </button>
      </div>
    </>
  );
}

export function SplitQuoteRefresh({
  buyer,
  document,
  line,
  terms,
  freight,
  apply,
  close,
}: {
  buyer: BuyerIdentity;
  document: PurchaseDocument;
  line: EditableLine;
  terms: string;
  freight: string | null | undefined;
  apply: Apply;
  close: () => void;
}) {
  const [result, setResult] = useState<ReturnType<typeof reviewSplitReply>>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readQuote(buyer, line.request_id, signal)
      .then((request) => {
        if (!signal.aborted) setResult(reviewSplitReply(document, line, terms, freight, request));
      })
      .catch((error) => {
        if (!signal.aborted) setResult({ problem: problemText(error) });
      });
    return () => controller.abort();
  }, [buyer, document, line, terms, freight]);
  return (
    <LookupDialog title="Review split award reply" closeLabel="Close reply review" onClose={close}>
      <div className="po-modal">
        <p>
          <strong>{document.supplier_name}</strong> · RFQ {line.request_id} · Part{' '}
          {line.part_number}
        </p>
        {!result ? (
          <p role="status">Checking the latest supplier reply…</p>
        ) : 'problem' in result ? (
          <p role="status">{result.problem}</p>
        ) : (
          <SplitReplyReview review={result} current={line} terms={terms} apply={apply} />
        )}
      </div>
    </LookupDialog>
  );
}
