// The browser regressions and full-window tutorials exercise the same service UI and responses.
import type { Page } from '@playwright/test';
import { fixture } from './engineeringBomCases';
import type {
  CompareDesigns,
  BomRoutingOperation,
  DesignPair,
  ProductionMatch,
  OperationInstruction,
  OccurrenceSubstitute,
  WorkspaceCommand,
  WorkspaceQuery,
  ReadSupplyExposure,
  ReadMaterialEstimate,
  ReadProductionReview,
  PackEstimate,
  StructuralLine,
} from '../../src/service/generated/types.gen';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});

function component(
  part: string,
  path: string[],
  ids: string[],
  amount: number,
  builds: number,
  item: string,
  reference = '',
): StructuralLine {
  return {
    part_number: part,
    path: [...path, part],
    occurrence_path: ids,
    position_path: ids.map(Number),
    position: Number(item),
    item_number: item,
    quantity: amount,
    extended: amount * builds,
    unit: 'EA',
    effective_from: null,
    effective_to: null,
    description: part,
    category: '',
    reference,
    revision: 'A',
  };
}

function numberRequests() {
  const selected = '11111111-1111-4111-8111-111111111199';
  const commands: WorkspaceCommand['command'][] = [];
  function replyToRequest(path: string, body: string) {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body);
      if (query.action === 'copy_numbers') {
        return reply({
          action: query.action,
          conflicts: query.numbers.filter((part: string) => part === 'FAB-002'),
        });
      }
      if (query.action === 'number_rule') {
        const active = query.origin_role !== 'component';
        return reply({
          action: query.action,
          reference: active ? 'Synthetic policy 1' : null,
          reservation_seconds: active ? 90 : null,
        });
      }
    }
    if (!path.endsWith('/command')) return;
    const command: WorkspaceCommand['command'] = JSON.parse(body).command;
    commands.push(command);
    if (command.action === 'offer_number') {
      const part = command.origin_parent ? 'SUGGESTED-2' : 'SUGGESTED-1';
      return reply({
        action: command.action,
        status: 'reserved',
        parents: [part],
        number_offer: {
          offer_id: selected,
          part_number: part,
          rule_reference: command.rule_reference,
          expires_at: new Date(Date.now() + 90_000).toISOString(),
        },
      });
    }
    if (command.action === 'request_part')
      return reply({ action: command.action, status: 'requested', parents: [command.part_number] });
  }
  return { commands, selected, replyToRequest };
}

export async function checkedNumberExample(page: Page) {
  const numbers = numberRequests();
  await fixture(page, 3, undefined, numbers.replyToRequest);
  return numbers;
}

export async function designReviewExample(page: Page) {
  const numbers = numberRequests();
  const calls: CompareDesigns[] = [];
  await fixture(
    page,
    3,
    (q) => ({
      mode: q.mode,
      parent_part_number: q.parent_part_number,
      build_quantity: q.build_quantity ?? 1,
      as_of: q.as_of ?? '2026-12-17',
    }),
    (path, body) => {
      const numberReply = numbers.replyToRequest(path, body);
      if (numberReply) return numberReply;
      if (!path.endsWith('/workspace')) return;
      const query = JSON.parse(body).query as WorkspaceQuery['query'];
      if (query.action === 'history' && query.parent_part_number === 'FAB-002') {
        return reply({
          action: 'history',
          total: 2,
          rows: [
            { action: 'save', revision: 2, revision_label: '2', saved_at: '2026-12-14T10:00:00Z' },
            {
              action: 'save',
              revision: 1,
              revision_label: '1',
              saved_at: '2026-12-03T10:00:00Z',
              source_revision: 'B',
            },
          ],
        });
      }
      if (query.action !== 'compare_designs') return;
      calls.push(query);
      const builds = query.build_quantity ?? 1;
      const before = component('FRAME', ['FAB-001'], ['1'], 1, builds, '1');
      const after = component('FRAME', [query.after.parent_part_number], ['1'], 2, builds, '1');
      const child = (
        parent: StructuralLine,
        part: string,
        item: string,
        position: number,
        note = '',
      ) => ({
        ...component(part, parent.path, ['1', item], 1, parent.extended, item, note),
        position,
        position_path: [1, position],
      });
      const rows: DesignPair[] = [
        {
          before,
          after,
          change: 'changed',
          fields: ['quantity', 'extended'],
          reason: 'Same part under matched parent',
          parent_index: null,
        },
        {
          before: child(before, 'SEAL', '1', 1, 'Check lip'),
          after: child(after, 'SEAL', '1', 3, 'Check lip'),
          change: 'moved',
          fields: ['extended', 'position'],
          reason: 'Relative order changed',
          parent_index: 0,
        },
        {
          before: child(before, 'BOLT', '2', 2),
          after: child(after, 'BOLT', '2', 1),
          change: 'changed',
          fields: ['extended'],
          reason: 'Same occurrence',
          parent_index: 0,
        },
        {
          before: child(before, 'PIN', '3', 3),
          after: child(after, 'PIN', '3', 2),
          change: 'changed',
          fields: ['extended'],
          reason: 'Same occurrence',
          parent_index: 0,
        },
        {
          before: child(before, 'SEAL', '4', 4, 'Check right'),
          after: null,
          change: 'removed',
          fields: [],
          reason: 'Left only',
          parent_index: 0,
        },
        {
          before: child(before, 'SEAL', '5', 5, 'Check edge'),
          after: child(after, 'SEAL', '5', 4, 'Inspect edge'),
          change: 'changed',
          fields: ['extended', 'reference'],
          reason: 'Same occurrence',
          parent_index: 0,
        },
      ];
      return reply({
        action: query.action,
        rows,
        before_label: 'FAB-001 · pc/MRP source',
        after_label: query.after.parent_part_number + ' · Selected',
        as_of: query.as_of ?? null,
        build_quantity: query.build_quantity,
        match: query.match,
        warnings: ['Missing CHILD. Structure may be incomplete.'],
      });
    },
  );
  return { calls, commands: numbers.commands };
}

export async function manualNumberExample(page: Page) {
  const requests: string[] = [];
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body);
      if (query.action === 'copy_numbers') {
        requests.push(query.numbers[0]);
        return reply({
          action: 'copy_numbers',
          conflicts: query.numbers[0] === 'TAKEN' ? ['TAKEN'] : [],
        });
      }
    }
    if (path.endsWith('/command')) {
      requests.push(JSON.parse(body).command.action);
      return reply({ action: 'request_part', status: 'requested', parents: ['NEW-01'] });
    }
  });
  return requests;
}

const sampleJob = 'WO-10AB789012345678';

export async function occurrenceReviewExample(page: Page, routed = false) {
  const paths = { path: ['FAB-001', 'FAB-003'], positions: [2], versions: ['pc/MRP A'] };
  const scopeHash = 'b'.repeat(64);
  const at = '2026-12-24T09:00:00Z';
  const key = '11111111-1111-4111-8111-111111111115';
  const commands: WorkspaceCommand['command'][] = [];
  const opened: number[] = [];
  const sheets: number[] = [];
  const routes: BomRoutingOperation[] = ['Bench A', 'Bench B'].map((work_center, i) => ({
    name: 'Inspection',
    operation_id: i + 2,
    work_center,
    build_on: '2026-12-24',
    job_id: sampleJob,
    routing_revision: 'SHOP-B',
    routing_fingerprint: 'c'.repeat(64),
  }));
  let instructions: OperationInstruction[] = [];
  let alternatives: OccurrenceSubstitute[] = [];
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body);
      if (query.action === 'occurrence_review') {
        const selected = query.scope.occurrence_path[0] === '2';
        opened.push(query.scope.revision);
        return reply({
          action: query.action,
          ...paths,
          positions: [selected ? 2 : 3],
          scope_hash: selected ? scopeHash : 'a'.repeat(64),
          active: true,
          unit: 'EA',
          effective_from: '2026-01-01',
          effective_to: null,
          line: doc('FAB-001').source_lines[selected ? 1 : 2],
          routing_options: routed && selected ? routes : [],
          instructions: selected ? instructions : [],
          substitutes: selected ? alternatives : [],
          history: [],
        });
      }
      if (query.action === 'operation_sheet') {
        sheets.push(query.revision);
        return reply({
          action: query.action,
          rows: instructions.map((instruction) => ({ ...paths, instruction })),
          unresolved: 0,
        });
      }
    }
    if (path.endsWith('/command')) {
      const command = JSON.parse(body).command as WorkspaceCommand['command'];
      commands.push(command);
      if (command.action === 'link_instruction') {
        instructions = [{ ...command, recorded_by: 'QA', recorded_at: at, link_id: key }];
      } else if (command.action === 'propose_substitute') {
        alternatives = [
          {
            ...command,
            description: 'Alternate',
            effective_to: command.effective_to ?? null,
            proposal_id: key,
            proposed_at: at,
            proposed_by: 'Engineering',
            status: 'proposed',
            reviewed_at: null,
            reviewed_by: null,
            review_reason: null,
            applies: false,
            unavailable: '',
          },
        ];
      } else if (command.action === 'approve_substitute') {
        alternatives = [
          {
            ...alternatives[0],
            status: 'approved',
            reviewed_by: 'QA',
            reviewed_at: at,
            review_reason: command.reason,
            applies: true,
          },
        ];
      }
      return reply({
        action: command.action,
        status: 'recorded',
        parents: ['FAB-001'],
        revision: 0,
        proposal_id: key,
      });
    }
  });
  if (routed) {
    const bom = doc('FAB-001');
    bom.draft = {
      actor_sid: context.actor_sid,
      saved_at: at,
      revision: 4,
      revision_label: '1',
      lines: [],
      source_fingerprint: '0'.repeat(64),
    };
    bom.native_release = { state: 'captured', revision: 4, operation_id: key };
  }
  return { commands, doc, saves, scopeHash, opened, sheets, routes };
}

export async function supplyReviewExample(page: Page) {
  const parents = ['LEFT', 'RIGHT', 'OTHER'].map((part, i) => ({
    part_number: part,
    line_id: String(i + 1),
    quantity: i === 0 ? 25 : 15,
    unit: 'EA',
    item_number: '010',
    reference: '',
  }));
  const previews: ReadSupplyExposure[] = [];
  const position = (n: number) => ({
    method: 'buy',
    order_demand: n,
    shelf_demand: 0,
    planning_eligible_on_hand: 0,
    open_purchase_supply: 0,
    to_make: n,
    recommendation: n ? 'Review sizing' : 'None',
  });
  const materials = [
    { part_number: 'SPECIAL', unit: 'EA', before: position(0), after: position(4) },
    { part_number: 'STANDARD', unit: 'EA', before: position(4), after: position(0) },
  ];
  const pack: PackEstimate = {
    request_id: '17',
    revision: '2',
    supplier_id: 'V1',
    supplier_name: 'Fastener supply',
    recorded_date: '2026-12-01',
    valid_until: '2026-12-31',
    currency: 'USD',
    price: '15.23',
    basis: 'pack',
    units_per_pack: '10',
    minimum_units: null,
    discount_percent: '10',
    order_units: '1',
    stock_quantity: '10',
    extra: '6',
    total: '13.707',
    lead_days: 8,
    estimated_date: '2026-12-25',
    days_late: 5,
  };
  const other = {
    ...pack,
    supplier_id: 'V2',
    supplier_name: 'Other supply',
    currency: 'CAD',
    price: '12',
    discount_percent: null,
    total: '12',
  };
  const standard = {
    ...pack,
    price: '1.27',
    basis: 'unit',
    units_per_pack: '1',
    extra: '0',
    discount_percent: null,
    order_units: '4',
    stock_quantity: '4',
    total: '5.08',
  };
  const empty = { quantity: 0, offers: [], reasons: [] };
  const requests: ReadMaterialEstimate[] = [];
  const { saves } = await fixture(
    page,
    3,
    (q) => ({
      mode: q.mode,
      build_quantity: 1,
      as_of: q.as_of ?? '2026-12-17',
      parent_part_number: q.parent_part_number,
      ...(q.mode === 'where_used' ? { parents } : { materials }),
    }),
    (path, body) => {
      if (!path.endsWith('/workspace')) return;
      const query = JSON.parse(body).query as ReadSupplyExposure | ReadMaterialEstimate;
      if (query.action === 'supply_exposure') {
        previews.push(query);
        return reply({
          action: query.action,
          part_number: query.part_number,
          unit: 'EA',
          as_of: query.as_of,
          before_demand: 55,
          after_demand: 15,
          open_quantity: 55,
          possible_before: 0,
          possible_after: 40,
          aggregate_mismatch: false,
          purchases: [
            {
              supply_id: 'pcmrp-po-line:B12:17',
              status: 'OPEN',
              open_quantity: 55,
              available_date: '2026-12-18',
              remaining: 40,
              peg: null,
              counted: true,
              held: false,
            },
          ],
          demand: [
            {
              reference: 'sale-003',
              parent: 'OTHER',
              sales_order: 'SO-3',
              quantity: 15,
              need_by: '2026-12-23',
              kind: 'sale',
            },
          ],
        });
      }
      if (query.action !== 'material_estimate') return;
      requests.push(query);
      const evidence = {
        unit: 'EA',
        first_need: '2026-12-20',
        demand: [
          {
            parent: 'FRAME',
            sales_order: '7',
            reference: 'sale-1',
            quantity: 4,
            kind: 'sale',
            need_by: '2026-12-20',
          },
        ],
        purchases: [],
      };
      return reply({
        action: query.action,
        prices_visible: true,
        as_of: query.analysis.as_of,
        warnings: [],
        rows: [
          {
            ...evidence,
            part_number: 'SPECIAL',
            before: empty,
            after: { quantity: 4, offers: [pack, other], reasons: [] },
          },
          {
            ...evidence,
            part_number: 'STANDARD',
            before: { quantity: 4, offers: [standard], reasons: [] },
            after: empty,
          },
        ],
      });
    },
  );
  return { saves, parents, previews, materials, requests };
}

export async function productionReviewExample(page: Page, released = false) {
  const requests: ReadProductionReview[] = [];
  const writes: string[] = [];
  const preparation = '11111111111141118111111111111111';
  const { doc } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/command')) writes.push(JSON.parse(body).command.action);
    if (!path.endsWith('/workspace')) return;
    const query = JSON.parse(body).query as ReadProductionReview;
    if (query.action !== 'production_review') return;
    requests.push(query);
    const line = { part_number: 'FAB-003', item_number: '2', unit: 'EA', quantity: 5 };
    const row: ProductionMatch = {
      kind: 'book',
      stage: 'prepared',
      preparation_id: preparation,
      generated_ids: [],
      release_id: null,
      release_reference: null,
      released_on: null,
      closed_on: null,
      generation_id: 'c'.repeat(64),
      prepared_for: '2026-10-10',
      recorded_at: '2026-10-10T10:00:00Z',
      packet: 1,
      roots: ['FAB-001'],
      path: ['FAB-001'],
      positions: [],
      sales_order: 'SO-7',
      need_by: '2026-10-20',
      captured_revision: 'B',
      overlap: 'possible',
      evidence: ['The captured sales need falls on or after the effective date.'],
      changes: [
        {
          change: 'changed',
          fields: ['reference'],
          reason: 'Same part under matched parent',
          before: { ...line, reference: 'Check left edge' },
          after: { ...line, reference: 'Verify left-hole spacing' },
        },
      ],
    };
    const jobs: ProductionMatch[] = released
      ? [sampleJob, 'WO-10AB789012345679'].map((job, i) => ({
          ...row,
          preparation_id: null,
          kind: 'dispatch',
          stage: 'released',
          release_id: job,
          packet: null,
          release_reference: 'Dispatch · ' + (i ? 'Blocked' : 'Active') + ' · Route SHOP-B · 2 EA',
          released_on: '2026-10-12',
          prepared_for: '2026-10-15',
          operation_links: i
            ? []
            : [
                {
                  path: ['FAB-001', 'FAB-003'],
                  positions: [2],
                  versions: ['Release B'],
                  instruction: {
                    operation: 'Inspection',
                    instruction_id: 'QA-402',
                    instruction_version: 'B',
                    fallback: 'Check the spacing with the left-hand gauge.',
                    link_id: '11111111-1111-4111-8111-111111111115',
                    recorded_by: 'Quality',
                    recorded_at: '2026-10-13T10:00:00Z',
                    routing: {
                      name: 'Inspection',
                      operation_id: 3,
                      work_center: 'Bench B',
                      job_id: job,
                      build_on: '2026-10-15',
                      routing_revision: 'SHOP-B',
                      routing_fingerprint: 'c'.repeat(64),
                    },
                  },
                },
              ],
          evidence: [
            'Released serial FAB-001',
            'Check the retained routing and work in progress with Production.',
          ],
        }))
      : [];
    return reply({
      action: query.action,
      correction: query.revision ? 'Preliminary 0.1' : 'pc/MRP C',
      effective_date: query.effective_date,
      release_records_available: released,
      scanned: query.release_id ? 0 : query.preparation_id ? 1 : 2,
      dispatch_scanned: query.preparation_id
        ? 0
        : query.release_id
          ? jobs.filter((j) => j.release_id === query.release_id).length
          : jobs.length,
      unreadable: 0,
      next_offset: null,
      rows: query.release_id
        ? jobs.filter((j) => j.release_id === query.release_id)
        : query.preparation_id
          ? [row]
          : [
              row,
              ...jobs,
              {
                ...row,
                kind: 'individual',
                stage: 'generated',
                preparation_id: '2'.repeat(32),
                generated_ids: ['3'.repeat(32)],
                captured_revision: null,
                overlap: 'uncertain',
                changes: [],
                evidence: ['Confirm revision.'],
              },
            ],
    });
  });
  const bom = doc('FAB-001');
  bom.source_revision = 'C';
  bom.source_lines[1].reference = 'Verify left-hole spacing';
  bom.draft = {
    revision: 1,
    revision_label: '0.1',
    source_fingerprint: bom.source_fingerprint,
    actor_sid: context.actor_sid,
    saved_at: '2026-10-11T11:00:00Z',
    header_comment: 'Correction',
    lines: bom.source_lines,
  };
  return { preparation, writes, requests, sampleJob };
}
