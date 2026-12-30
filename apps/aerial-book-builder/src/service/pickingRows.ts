import Big from 'big.js';
import type {
  PickAction,
  PickCommand,
  PickHistory,
  PickProgress,
  PickRow,
  PickSheetResponse,
} from './generated/types.gen';

export const areas = { STORES: 'Stores', AREA2: 'Paint' } as const;
export type PickFilter = { area: PickRow['area'] | 'all'; search: string; outstanding: boolean };
export type PickRoute = { rows: PickRow[]; label: string };

export const rowKey = (row: PickRow) => JSON.stringify([row.job_id, row.line_id, row.area]);

export function filterPicks(sheet: PickSheetResponse, filter: PickFilter): PickRoute {
  const term = filter.search.trim().toUpperCase();
  const rows = sheet.plan.rows.filter(
    (row) =>
      (filter.area === 'all' || filter.area === row.area) &&
      (!filter.outstanding || row.remaining !== '0') &&
      (!term ||
        [row.part_number, row.job_id, row.line_id, row.bin, row.description, ...row.trace].some(
          (text) => text.toUpperCase().includes(term),
        )),
  );
  const label = [
    filter.area === 'all' ? 'All areas' : areas[filter.area],
    filter.outstanding ? 'Still to gather' : 'All lines',
    term && 'Matching “' + filter.search.trim() + '”',
  ]
    .filter(Boolean)
    .join(' · ');
  return { rows, label };
}

export const jobKey = (job: PickProgress) => JSON.stringify([job.job_id]);

export function pickTarget(sheet: PickSheetResponse, route: PickRoute, focus: string) {
  const withLines = new Set(sheet.plan.rows.map((line) => line.job_id));
  const jobsWithoutLines = sheet.plan.jobs.filter((job) => !withLines.has(job.job_id));
  const chosen = jobsWithoutLines.find((job) => jobKey(job) === focus);
  const row = chosen
    ? undefined
    : (route.rows.find((line) => rowKey(line) === focus) ?? route.rows[0]);
  const job =
    chosen ??
    (row
      ? sheet.plan.jobs.find((item) => item.job_id === row.job_id)
      : withLines.size
        ? undefined
        : jobsWithoutLines[0]);
  return { jobsWithoutLines, row, job };
}

export const movementLabels = {
  gather: 'Gather',
  stage: 'Stage',
  issue: 'Issue to WIP',
  put_back: 'Put back',
  return: 'Return from WIP',
  scrap: 'Scrap',
  charge: 'Add charge',
  output: 'Partial receipt',
  final: 'Final receipt',
  reverse: 'Reverse',
} satisfies Record<PickAction['action'], string>;

export type MovementOption = {
  action: PickAction['action'];
  source?: PickHistory;
  limit?: string;
};

export function movementOptions(
  sheet: PickSheetResponse,
  job: PickProgress,
  row?: PickRow,
): MovementOption[] {
  if (!sheet.can_record || !job.released_at) return [];
  const options: MovementOption[] = [];
  const records = sheet.plan.history.filter((e) => e.movement.job_id === job.job_id);
  if (job.remaining_output !== '0') {
    if (row && row.job_id === job.job_id && !row.problem) {
      const from = (previous: PickAction['action'], action: PickAction['action']) => {
        for (const source of records) {
          const m = source.movement;
          if (
            m.action === previous &&
            !source.reversed_by &&
            source.open_quantity !== '0' &&
            m.line_id === row.line_id &&
            m.area === row.area
          ) {
            options.push({ action, source, limit: source.open_quantity });
          }
        }
      };
      from('stage', 'issue');
      from('gather', 'stage');
      if (row.suggested !== '0') options.push({ action: 'gather', limit: row.suggested });
      from('gather', 'put_back');
      from('stage', 'put_back');
      from('issue', 'return');
      if (sheet.can_supervise) from('issue', 'scrap');
    }
    if (!job.problem) {
      // The last quantity step can only be posted as a final receipt.
      if (job.receivable !== '0' && new Big(job.remaining_output).gt('0.000001'))
        options.push({ action: 'output', limit: job.receivable });
      if (sheet.can_supervise) {
        if (job.receivable === job.remaining_output)
          options.push({ action: 'final', limit: job.remaining_output });
        options.push({ action: 'charge' });
      }
    }
  }
  const current = records.find((event) => event.reversible);
  if (sheet.can_supervise && current) options.push({ action: 'reverse', source: current });
  return options;
}

export type PickFields = {
  quantity?: string;
  scan_id?: string;
  lot?: string;
  serial?: string;
  reason?: string;
  area?: PickRow['area'];
  charge_type?: PickAction['charge_type'];
  amount?: string;
  unit_cost?: string;
};
export class PickFieldError extends Error {
  readonly field: keyof PickFields;

  constructor(field: keyof PickFields, message: string) {
    super(message);
    this.field = field;
  }
}

const decimal = (fields: PickFields, field: 'quantity' | 'unit_cost' | 'amount') => {
  const label = { quantity: 'quantity', unit_cost: 'unit cost', amount: 'charge' }[field];
  const cents = field === 'amount';
  const value = fields[field];
  const input = value?.trim() || '';
  if (
    !/^(?:\d{1,12}(?:\.\d{1,6})?|\.\d{1,6})$/.test(input) ||
    !new Big(input).gt(0) ||
    (cents && (input.split('.')[1]?.length ?? 0) > 2)
  )
    throw new PickFieldError(
      field,
      'Enter a positive ' +
        label +
        (cents ? ' in dollars and cents.' : ' with up to six decimal places.'),
    );
  return new Big(input).toFixed();
};
export function makePickCommand(
  sheet: PickSheetResponse,
  job: PickProgress,
  row: PickRow | undefined,
  option: MovementOption,
  fields: PickFields,
): PickCommand {
  const { action, source, limit } = option;
  const move: PickAction = { action };
  if (source) move.reference = source.revision;
  if (limit) {
    move.quantity = decimal(fields, 'quantity');
    const amount = new Big(move.quantity);
    if (amount.gt(limit))
      throw new PickFieldError('quantity', 'Enter a quantity no greater than ' + limit + '.');
    if (action === 'output' && amount.eq(job.remaining_output))
      throw new PickFieldError(
        'quantity',
        'Use Final receipt for all remaining output. A supervisor must record it.',
      );
    if (action === 'final' && !amount.eq(job.remaining_output))
      throw new PickFieldError('quantity', 'Final receipt must cover all remaining output.');
    if ((fields.serial?.trim() || source?.movement.serial) && !amount.eq(1))
      throw new PickFieldError(
        action === 'final' ? 'serial' : 'quantity',
        'Record one unit per serial.',
      );
  }
  if (action === 'gather' && row) {
    move.line_id = row.line_id;
    move.area = row.area;
  }
  if (action === 'output' || action === 'final') move.area = fields.area;
  if (action === 'gather' || action === 'output' || action === 'final') {
    if (fields.lot?.trim()) move.lot = fields.lot.trim();
    if (fields.serial?.trim()) move.serial = fields.serial.trim();
  }
  if (action === 'issue' && sheet.can_supervise && fields.unit_cost?.trim())
    move.unit_cost = decimal(fields, 'unit_cost');
  if (action === 'charge') {
    move.charge_type = fields.charge_type;
    move.amount = decimal(fields, 'amount');
  }
  if (fields.scan_id?.trim()) move.scan_id = fields.scan_id.trim();
  if (fields.reason?.trim()) move.reason = fields.reason.trim();
  if (!move.reason && ['return', 'scrap', 'charge', 'reverse', 'put_back'].includes(action))
    throw new PickFieldError('reason', 'Enter a reason for this movement.');
  return {
    expected_context: sheet.context,
    expected_generation: sheet.generation_id,
    expected_revision: sheet.revision,
    job_id: job.job_id,
    job_digest: job.job_digest,
    move,
  };
}
