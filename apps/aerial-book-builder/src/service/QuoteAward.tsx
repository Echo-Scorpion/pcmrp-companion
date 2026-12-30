import Big from 'big.js';
import { ArrowRight, Check, PackagePlus } from 'lucide-react';
import { money, bestBasket } from './purchaseProjection';
import type { QuoteDetail, QuoteReply } from './generated/types.gen';
import type { useQuoteAward } from './useQuoteAward';

export function SupplierTotals({
  request,
  award,
  labels,
}: {
  request: QuoteDetail;
  award: ReturnType<typeof useQuoteAward>;
  labels: Map<string, string>;
}) {
  const hasSelection = !!award.selected.length || !!award.changedParts.length;
  const lowest = bestBasket(request);
  return (
    <section className="quote-form-section">
      <div className="quote-title">
        <h3>Supplier totals{request.comparisons?.length ? ' · RFQ ' + request.request_id : ''}</h3>
        {award.open && (
          <div className="quote-actions">
            {award.canAward && hasSelection && (
              <>
                <span className="quote-selection-count">{award.selected.length} selected</span>
                <button
                  type="button"
                  className="quote-link"
                  disabled={award.locked}
                  onClick={award.clear}
                >
                  Clear selection
                </button>
              </>
            )}
            {award.canAward && award.hasBest && (
              <button
                type="button"
                className="settings-button"
                onClick={award.selectBest}
                disabled={award.locked}
              >
                <Check size={15} />
                {hasSelection ? 'Select lowest for remaining lines' : 'Select lowest totals'}
              </button>
            )}
            <button
              type="button"
              className="quote-link"
              disabled={award.locked}
              onClick={() => award.open?.({ requestId: request.request_id })}
            >
              Related orders <ArrowRight size={14} />
            </button>
          </div>
        )}
      </div>
      {award.editing && award.canAward && (
        <p role="status">
          Save or cancel the open reply before choosing lines or creating a draft PO.
        </p>
      )}
      {award.canAward && !award.editing && (
        <p>
          {hasSelection
            ? 'Each draft includes only the chosen lines for that supplier. The chosen amount is merchandise only. Confirm freight for each shipment.'
            : 'Create a draft from all current prices in a supplier row, or choose individual parts first. Review the draft before submitting it for approval.'}
        </p>
      )}
      {award.changedParts.length > 0 && award.canAward && (
        <p className="quote-actions">
          <span role="status">
            A selected reply changed or expired for {award.changedParts.join(', ')}. Choose a
            current reply for each affected part or clear the selection.
          </span>
          {award.selected.length > 0 && (
            <button
              type="button"
              className="quote-link"
              disabled={award.locked}
              onClick={award.removeChanged}
            >
              Remove changed choices
            </button>
          )}
        </p>
      )}
      <div className="quote-table-wrap">
        <table className="quote-table" aria-label="Quoted totals by supplier and currency">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Parts quoted</th>
              <th>Quoted amount</th>
              <th>Freight &amp; charges</th>
              <th>Full quote delivered total</th>
              {award.canAward && <th>{hasSelection ? 'Selected lines' : 'Purchase order'}</th>}
            </tr>
          </thead>
          <tbody>
            {request.supplier_totals.map((total) => {
              const match = (r: QuoteReply) =>
                r.supplier_id === total.supplier_id && r.currency === total.currency;
              const current = award.available.filter(match);
              const detail = (amount?: string | null) =>
                amount == null ? 'unknown' : money(amount, total.currency);
              const setup = total.lot_charge != null && Big(total.lot_charge).gt(0);

              const lines = hasSelection ? award.selected.filter(match) : current;
              const expired = total.quoted_lines - current.length;
              const supplier = labels.get(total.supplier_id) ?? total.supplier_id;
              const duplicate = request.supplier_totals.some(
                (item) =>
                  item.supplier_id === total.supplier_id && item.currency !== total.currency,
              );
              const totalPrice = lines.reduce(
                (sum, item) => sum.plus(item.quoted_total),
                new Big(0),
              );
              return (
                <tr key={JSON.stringify([total.supplier_id, total.currency])}>
                  <th scope="row">
                    {supplier}
                    {total.supplier_id.startsWith('manual:') && (
                      <small>Manual supplier · draft only</small>
                    )}
                  </th>
                  <td>
                    {total.quoted_lines} of {total.total_lines}
                    {expired > 0 && <small className="quote-expired">{expired} expired</small>}
                  </td>
                  <td>
                    <strong>
                      {total.quoted_total} {total.currency}
                    </strong>
                    {total.quoted_lines < total.total_lines && <small>Partial amount</small>}
                  </td>
                  <td>
                    Freight {detail(total.freight)}
                    <small>
                      Setup {detail(total.lot_charge)} · Tax {detail(total.tax)}
                    </small>
                    {setup && (
                      <small className="quote-expired">Separate setup is for comparison only</small>
                    )}
                  </td>
                  <td>
                    {total.delivered_total != null ? (
                      <>
                        <strong>{detail(total.delivered_total)}</strong>
                        {total === lowest && (
                          <small className="quote-best">Lowest full quote</small>
                        )}
                      </>
                    ) : (
                      <span className="quote-awaiting">
                        {total.quoted_lines < total.total_lines
                          ? 'Partial quote'
                          : 'Check missing charges'}
                      </span>
                    )}
                  </td>
                  {award.canAward && (
                    <td>
                      {lines.length > 0 ? (
                        <>
                          <button
                            type="button"
                            className="settings-button"
                            aria-label={
                              'Create draft PO for ' +
                              supplier +
                              (duplicate ? ' in ' + total.currency : '')
                            }
                            disabled={award.draftLocked}
                            onClick={() => void award.start(lines)}
                          >
                            <PackagePlus size={16} /> Create draft PO
                          </button>
                          {(hasSelection || expired > 0) && (
                            <small>
                              {lines.length} chosen · {money(totalPrice.toFixed(), total.currency)}
                            </small>
                          )}
                        </>
                      ) : (
                        <span className="quote-awaiting">
                          {current.length ? 'No lines selected' : 'Needs current price'}
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {award.error && <p role="alert">{award.error}</p>}
    </section>
  );
}
