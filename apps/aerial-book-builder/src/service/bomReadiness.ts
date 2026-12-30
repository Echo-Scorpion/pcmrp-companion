import type {
  BomBuildDate,
  BomComponentTrace,
  ReadBomBuildDate,
  TraceBomComponents,
} from './generated/types.gen';

export type ReadinessQuery = ReadBomBuildDate | TraceBomComponents;
export type ReadinessResult = BomBuildDate | BomComponentTrace;
export type RootPlacement = { part_number: string; line_id: string };

const expectedStep = {
  preliminary: 'submit',
  submitted: 'review',
  approved: 'release',
  capture: 'capture',
  changed: 'check',
};

function mismatch(): never {
  throw new Error('This result does not match the current BOM. Reopen the BOM and check again.');
}

// Context and action are verified at the shared signed workspace boundary. Check
// the request identity and occurrence evidence before displaying a proposed route.
export function confirmReadiness(
  query: ReadinessQuery,
  result: ReadinessResult,
  roots: RootPlacement[] = [],
) {
  if (
    result.parent_part_number !== query.parent_part_number ||
    result.source_revision !== query.source_revision
  )
    mismatch();
  if (query.action === 'build_date') {
    if (result.action !== 'build_date' || result.as_of !== query.as_of) mismatch();
    const { captured, approval, pending, effective } = result;
    if (
      (captured && (captured.status !== 'source' || captured.revision !== 0)) ||
      (approval && approval.status !== 'approved' && approval.status !== 'verified') ||
      (pending && !['preliminary', 'submitted', 'retired'].includes(pending.status)) ||
      (effective === 'captured' && !captured) ||
      (effective === 'approval' &&
        (!approval ||
          approval.serial_scope ||
          approval.source_changed ||
          !approval.effective_date ||
          approval.effective_date > query.as_of))
    )
      mismatch();
    return;
  }
  if (
    result.action !== 'component_blockers' ||
    result.expected_revision !== query.expected_revision ||
    result.source_fingerprint !== query.source_fingerprint ||
    typeof result.complete !== 'boolean'
  )
    mismatch();
  const paths = new Set<string>();
  for (const row of result.rows) {
    if (!row.paths.length || (row.request.kind === 'part' && !row.request.proposal_id)) mismatch();
    const waitingOnBom =
      row.request.kind === 'bom' &&
      ((row.next_step === 'finish' && row.stage === 'preliminary') ||
        (row.next_step === 'dependencies' && row.stage !== 'capture' && row.stage !== 'changed'));
    if (!waitingOnBom && expectedStep[row.stage] !== row.next_step) mismatch();
    for (const { line_ids, positions, numbers } of row.paths) {
      const first = roots[positions[0] - 1];
      const id = JSON.stringify(line_ids);
      if (
        !first ||
        numbers.length !== positions.length + 1 ||
        positions.length !== line_ids.length ||
        numbers[0] !== query.parent_part_number ||
        numbers.at(-1) !== row.part_number ||
        numbers[1] !== first.part_number ||
        line_ids[0] !== first.line_id ||
        positions.some((n) => !Number.isInteger(n) || n < 1) ||
        paths.has(id)
      )
        mismatch();
      paths.add(id);
    }
  }
}
