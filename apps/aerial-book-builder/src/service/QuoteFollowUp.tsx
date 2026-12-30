import type { QuoteDetail, QuoteLine } from './generated/types.gen';
import { responseState, specText } from './quoteReview';
import type { ReplyFields } from './quoteTerms';
import './quoteReview.css';

export function QuoteFollowUp({
  request,
  labels,
}: {
  request: QuoteDetail;
  labels: Map<string, string>;
}) {
  const rows = request.suppliers.map((s) => ({
    supplier: s.supplier_id,
    ...responseState(request, s.supplier_id),
  }));
  const outstanding = rows.filter((r) => r.open.length);
  const follow = request.follow_up;
  return (
    <section className="quote-follow-up" aria-label="Supplier follow-up">
      <h3>
        {outstanding.length
          ? `${outstanding.length} supplier${outstanding.length === 1 ? '' : 's'} to follow up`
          : 'Responses complete'}
      </h3>
      {follow && (
        <p>
          Response due {follow.response_due} · Owner {follow.owner}
        </p>
      )}
      <ul>
        {rows.map((row) => (
          <li key={row.supplier}>
            <strong>{labels.get(row.supplier)}</strong>
            {' · '}
            {row.label}
            {row.overdue && <strong className="quote-warning"> · Overdue</strong>}
            <small>
              {row.priced} priced{row.declined ? ` · ${row.declined} declined` : ''}
              {!!row.open.length && ` · Follow up on ${row.open.join(', ')}`}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReplyReference({
  line,
  fields,
  change,
}: {
  line: QuoteLine;
  fields: ReplyFields;
  change: (value: Partial<ReplyFields>) => void;
}) {
  const spec = line.specification;
  return (
    <details className="quote-reference" open={!!spec || !!line.needs?.length}>
      <summary>Arrival and specification</summary>
      {spec && <p>Requested {specText(spec)}. Enter the supplier’s exact reference.</p>}
      <div className="quote-fields">
        <label>
          Estimated arrival
          <input
            type="date"
            aria-label={`Estimated arrival for ${line.part_number}`}
            value={fields.arrival_date}
            onChange={(e) => change({ arrival_date: e.target.value })}
          />
        </label>
        <label>
          Quoted document
          <input
            maxLength={80}
            aria-label={`Quoted document for ${line.part_number}`}
            value={fields.document}
            onChange={(e) => change({ document: e.target.value })}
          />
        </label>
        <label>
          Quoted revision
          <input
            maxLength={32}
            aria-label={`Quoted revision for ${line.part_number}`}
            value={fields.revision}
            onChange={(e) => change({ revision: e.target.value })}
          />
        </label>
      </div>
      {spec &&
        (spec.document !== fields.document.trim() || spec.revision !== fields.revision.trim()) && (
          <p className="quote-warning">
            A missing or different reference blocks comparison and award.
          </p>
        )}
    </details>
  );
}
