import type {
  BomDifference,
  EngineeringBomDisplayLine,
  ReviewQueueDetail,
} from './generated/types.gen';
import { RoutingComparison } from './BomRoutingReview';
import { sameCommentSlots } from './nativeBomComments';
import { sourceKind } from './engineeringBomLines';

type Side = 'before' | 'after';
const names = {
  part_number: 'Part number',
  quantity: 'Quantity',
  item_number: 'Item number',
  reference: 'Instructions',
  effective_from: 'Effective from',
  effective_to: 'Effective through',
  position: 'Position',
} as const;
function value(row: BomDifference, side: Side, field: keyof typeof names) {
  const line = row[side];
  if (!line) return '—';
  if (field === 'position')
    return String((row[side === 'before' ? 'before_index' : 'after_index'] ?? 0) + 1);
  if (field === 'quantity') return [line.quantity, line.unit].filter((v) => v !== '').join(' ');
  return line[field] || '—';
}
function component(line: EngineeringBomDisplayLine | null) {
  if (!line) return '—';
  return (
    <>
      <strong>{line.part_number}</strong> · {line.quantity} {line.unit}
      {line.item_number && <small>Item {line.item_number}</small>}
      {line.reference && <small>{line.reference}</small>}
      {line.effective_from && <small>Effective from {line.effective_from}</small>}
      {line.effective_to && <small>Effective through {line.effective_to}</small>}
    </>
  );
}
export function BomProposalComparison({ detail }: { detail: ReviewQueueDetail }) {
  const { comparison: c } = detail;
  const kindChanged =
    !!detail.before_part_kind &&
    !!detail.after_part_kind &&
    detail.before_part_kind !== detail.after_part_kind;
  const categoryChanged =
    detail.before_part_type != null &&
    detail.after_part_type != null &&
    detail.before_part_type !== detail.after_part_type;
  const noteChanged = c.before_comment !== c.after_comment,
    descChanged = detail.before_description !== detail.after_description;
  const routingChanged =
    !!c.before_routing && !!c.after_routing && !sameCommentSlots(c.before_routing, c.after_routing);
  return (
    <section className="brq-diff" aria-label="Proposed BOM differences">
      <h3>Changes from {detail.baseline_label}</h3>
      {c.rows.length > 0 && (
        <div className="brq-table-scroll">
          <table>
            <caption className="sr-only">Component changes</caption>
            <thead>
              <tr>
                <th>Component</th>
                <th>Change</th>
                <th>Before</th>
                <th>Proposed</th>
              </tr>
            </thead>
            <tbody>
              {c.rows.flatMap((row) => {
                const line = row.after ?? row.before;
                const title = (
                  <>
                    <strong>{line?.part_number}</strong>
                    <small>
                      {line?.description !== line?.part_number ? line?.description : ''}
                    </small>
                  </>
                );
                if (row.change === 'added' || row.change === 'removed')
                  return (
                    <tr key={row.line_id}>
                      <th scope="row">{title}</th>
                      <td>{row.change === 'added' ? 'Added' : 'Removed'}</td>
                      <td>{component(row.before)}</td>
                      <td>{component(row.after)}</td>
                    </tr>
                  );
                return row.fields.map((field) => {
                  const key = field as keyof typeof names;
                  return (
                    <tr key={row.line_id + field}>
                      <th scope="row">{title}</th>
                      <td>{names[key] ?? field}</td>
                      <td>{value(row, 'before', key)}</td>
                      <td>{value(row, 'after', key)}</td>
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
        </div>
      )}
      {kindChanged && (
        <p role="note">
          Releasing this BOM changes the inventory class to Assembly. Material planning can then
          include its components.
        </p>
      )}
      {(noteChanged ||
        descChanged ||
        kindChanged ||
        categoryChanged ||
        detail.new_assembly_unit) && (
        <table className="brq-text-diff">
          <caption className="sr-only">Assembly text changes</caption>
          <thead>
            <tr>
              <th>Field</th>
              <th>Before</th>
              <th>Proposed</th>
            </tr>
          </thead>
          <tbody>
            {kindChanged && (
              <tr>
                <th scope="row">pc/MRP class</th>
                <td>{sourceKind(detail.before_part_kind ?? '')}</td>
                <td>{sourceKind(detail.after_part_kind ?? '')}</td>
              </tr>
            )}
            {categoryChanged && (
              <tr>
                <th scope="row">Part type</th>
                <td>{detail.before_part_type || 'Automatic'}</td>
                <td>{detail.after_part_type || 'Automatic'}</td>
              </tr>
            )}
            {detail.new_assembly_unit && (
              <>
                <tr>
                  <th scope="row">Stock unit</th>
                  <td>—</td>
                  <td>{detail.new_assembly_unit}</td>
                </tr>
                <tr>
                  <th scope="row">Part type</th>
                  <td>—</td>
                  <td>{detail.new_assembly_part_type || 'Automatic'}</td>
                </tr>
              </>
            )}
            {descChanged && (
              <tr>
                <th scope="row">Assembly description</th>
                <td>{detail.before_description || '—'}</td>
                <td>{detail.after_description || '—'}</td>
              </tr>
            )}
            {noteChanged && (
              <tr>
                <th scope="row">Revision note</th>
                <td>{c.before_comment || '—'}</td>
                <td>{c.after_comment || '—'}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {routingChanged && c.before_routing && c.after_routing && (
        <RoutingComparison before={c.before_routing} after={c.after_routing} />
      )}
      {!c.rows.length &&
        !noteChanged &&
        !descChanged &&
        !kindChanged &&
        !categoryChanged &&
        !detail.new_assembly_unit &&
        !routingChanged && <p>No component, description or comment differences.</p>}
    </section>
  );
}
