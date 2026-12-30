import type { QuoteFollowUp, QuoteLine } from './generated/types.gen';
import type { SupplierGroup } from './quoteGroups';
import { recipients, reviewed, validSpec } from './quoteReview';
import { quoteSupplierLabel } from './supplierQuoteSeed';
import './quoteReview.css';

export function QuoteRequestReview({
  lines,
  groups,
  followUp,
  setFollowUp,
  changeLine,
}: {
  lines: QuoteLine[];
  groups: SupplierGroup[];
  followUp: QuoteFollowUp;
  setFollowUp: (value: QuoteFollowUp) => void;
  changeLine: (index: number, patch: Partial<QuoteLine>) => void;
}) {
  return (
    <details className="quote-form-section quote-review">
      <summary>Response date, specifications and build needs</summary>
      <div className="quote-fields">
        <label>
          Response due
          <input
            type="date"
            value={followUp.response_due}
            onChange={(e) => setFollowUp({ ...followUp, response_due: e.target.value })}
          />
        </label>
        <label>
          Follow-up owner
          <input
            maxLength={80}
            value={followUp.owner}
            onChange={(e) => setFollowUp({ ...followUp, owner: e.target.value })}
          />
        </label>
      </div>
      <p>
        Each supplier sees the response date and approved references for their parts. The follow-up
        owner and build dates stay internal.
      </p>
      {lines.map((line, index) => {
        const { part_number: part, needs = [] } = line;
        const spec = line.specification ?? { document: '', revision: '' };
        const vendors = recipients(groups, line);
        function editSpec(key: 'document' | 'revision', value: string) {
          const next = { ...spec, [key]: value };
          changeLine(index, {
            specification: next.document || next.revision ? next : undefined,
            reviewed_for: undefined,
          });
        }
        return (
          <fieldset className="quote-review-part" key={part}>
            <legend>
              {part} · {line.quantity} {line.stock_unit}
            </legend>
            <div className="quote-fields">
              <label>
                Document number
                <input
                  aria-label={`Document number for ${part}`}
                  maxLength={80}
                  value={spec.document}
                  onChange={(e) => editSpec('document', e.target.value)}
                />
              </label>
              <label>
                Approved revision
                <input
                  aria-label={`Approved revision for ${part}`}
                  maxLength={32}
                  value={spec.revision}
                  onChange={(e) => editSpec('revision', e.target.value)}
                />
              </label>
            </div>
            {line.specification && (
              <label className="quote-review-confirm">
                <input
                  type="checkbox"
                  checked={reviewed(line, vendors)}
                  disabled={!vendors.length || !validSpec(spec)}
                  onChange={(e) =>
                    changeLine(index, {
                      reviewed_for: e.target.checked
                        ? vendors.map((s) => s.supplier_id)
                        : undefined,
                    })
                  }
                />
                {vendors.length
                  ? `I reviewed this reference for ${vendors.map((s) => quoteSupplierLabel(s, vendors)).join(', ')}`
                  : 'Select recipients to review this reference.'}
              </label>
            )}
            {needs.map((need, n) => {
              function editNeed(key: 'quantity' | 'need_by', value: string) {
                changeLine(index, {
                  needs: needs.map((item, i) => (i === n ? { ...item, [key]: value } : item)),
                });
              }
              return (
                <div key={n} className="quote-dated-need">
                  <label>
                    Need by
                    <input
                      type="date"
                      aria-label={`Need by for ${part}, build ${n + 1}`}
                      value={need.need_by}
                      onChange={(e) => editNeed('need_by', e.target.value)}
                    />
                  </label>
                  <label>
                    Stock needed ({line.stock_unit})
                    <input
                      inputMode="decimal"
                      aria-label={`Stock needed for ${part}, build ${n + 1}`}
                      value={need.quantity}
                      onChange={(e) => editNeed('quantity', e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="quote-link"
                    aria-label={`Remove build ${n + 1} for ${part}`}
                    onClick={() => changeLine(index, { needs: needs.filter((_, i) => i !== n) })}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
            {needs.length < 20 && (
              <button
                type="button"
                className="quote-link"
                aria-label={`Add build date for ${part}`}
                onClick={() =>
                  changeLine(index, { needs: [...needs, { need_by: '', quantity: '' }] })
                }
              >
                Add build date
              </button>
            )}
          </fieldset>
        );
      })}
    </details>
  );
}
