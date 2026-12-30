import {
  assemblyPage,
  bomJob,
  generatedIndividual,
  manualNode,
  preparedIndividual,
} from '../../src/service/individualTestFixtures';
import type { IndividualWorkResponse } from '../../src/service/generated/types.gen';
import { individualSelection } from '../../src/service/individualFiles';
import { packetFixture } from '../../src/service/workOrderPacketTestFixtures';
import {
  groupRequestKey,
  validGroupRequest,
  type PrintGroupRequest,
  type PrintGroupStatus,
} from '../../src/service/individualPrintProtocol';
import { selectionKey } from '../../src/service/reportPrintProtocol';
import { printDevice, printQueue, printReceipt } from '../../src/service/reportPrintTestFixtures';

export type IndividualScenario = {
  retainedBook?: boolean;
  verifiedDispatch?: boolean;
  /** Match the browser clock when recording time-limited, synthetic release evidence. */
  observedAt?: number;
  holdAssemblyPage?: boolean;
  slowComponentPage?: boolean;
  classifications?: Record<string, string>;
  warning: boolean;
  loseResponse: boolean;
  queuedReads: number;
  cancelSave: boolean;
  failDownload: boolean;
  groupFailure?: 'uncertain' | 'not_submitted' | 'unknown';
  loseGroupReply?: boolean;
  loseResumeReply?: boolean;
};
type Source = {
  generation: string;
  revision: string;
  planningDate: string;
  changedIdentityPath?: string | null;
  offline?: boolean;
  forbidden?: boolean;
};
type Entry = { result: IndividualWorkResponse; reads: number; queuedReads: number };
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
function componentChildren(parent: string, scenario: IndividualScenario) {
  if (scenario.slowComponentPage && parent === 'UTLN-TEST')
    return Array.from({ length: 101 }, (_, index) => ({
      ...manualNode(),
      part_number: `CHILD-${index + 1}`,
    }));
  if (!['UTLN-TEST', 'FAB-001'].includes(parent)) return [];
  return [
    {
      ...manualNode(),
      part_number: parent === 'FAB-001' ? 'FAB-002' : 'COMP-TEST',
      description: 'Component assembly',
      level: 1,
      qty_per: 10,
      qty_required: 10,
      ticket_type:
        parent === 'FAB-001'
          ? (scenario.classifications?.['FAB-002'] ?? 'CNC Plasma')
          : (scenario.classifications?.['COMP-TEST'] ?? 'Weld'),
      item_number: '0001',
    },
  ];
}
/** Synthetic native edge only; never submits Windows jobs or accesses real PDFs. */
export class IndividualFixture {
  private releaseAssemblyPage?: () => void;
  private readonly printGroups = new Map<string, PrintGroupStatus>();
  private packetAttempts = 0;
  private groupContinuations = 0;
  private readonly commands = new Map<string, { path: string; body: string; job: string }>();
  private readonly jobs = new Map<string, Entry>();
  private readonly copies = new Set<string>();
  private readonly actions: string[] = [];
  handle(
    method: string,
    params: Record<string, unknown>,
    scenario: IndividualScenario,
    source: Source,
  ): unknown {
    if (method === 'fixture.release-assembly-page') {
      this.releaseAssemblyPage?.();
      return true;
    }
    if (method === 'fixture.print.stats')
      return {
        packetAttempts: this.packetAttempts,
        continuations: this.groupContinuations,
        groups: structuredClone([...this.printGroups.values()]),
      };
    if (method.startsWith('service.work-orders.print.'))
      return this.print(method, params, scenario, source);
    if (method === 'fixture.stats')
      return {
        commands: this.commands.size,
        jobs: this.jobs.size,
        copies: this.copies.size,
        actions: [...this.actions],
      };
    if (method.startsWith('service.work-orders.')) {
      const job = this.jobs.get(String(params.job_id))?.result;
      const artifact = params.artifact as { artifact_id?: string } | undefined;
      if (
        !job?.pdf ||
        !artifact?.artifact_id ||
        JSON.stringify(individualSelection(job, artifact.artifact_id)) !== JSON.stringify(params)
      )
        throw new Error('Unknown fixture original');
      const key = JSON.stringify(params);
      if (method === 'service.work-orders.status') return { available: this.copies.has(key) };
      if (method === 'service.work-orders.download') {
        if (scenario.failDownload) throw new Error('Fixture download interrupted; nothing retried');
        this.copies.add(key);
        return { available: true };
      }
      if (!this.copies.has(key)) throw new Error('Download this original first');
      this.actions.push(method);
      if (method === 'service.work-orders.open') return { launched: true };
      if (method === 'service.work-orders.save') return { saved: !scenario.cancelSave };
      throw new Error('Unexpected fixture original action');
    }
    const body = JSON.parse(String(params.body ?? '{}'));
    const path = String(params.path);
    if (path === '/inventory/work-order-components') {
      const { context, role, freshness, contract } = assemblyPage();
      const children = componentChildren(body.part_number, scenario);
      const response = reply({
        context,
        role,
        freshness,
        contract,
        generation_id: source.generation,
        policy_revision: source.revision,
        cursor: source.revision,
        result: {
          part_number: body.part_number,
          business_date: source.planningDate,
          total: children.length,
          rows: children
            .slice(body.offset, body.offset + 100)
            .map(
              ({
                part_number,
                description,
                part_assy,
                ticket_type,
                qty_per,
                qty_required,
                on_hand,
              }) => ({
                part_number,
                description,
                part_assy,
                ticket_type,
                qty_per,
                qty_required,
                on_hand,
              }),
            ),
        },
      });
      return scenario.slowComponentPage && body.offset
        ? new Promise((resolve) => setTimeout(() => resolve(response), 800))
        : response;
    }
    if (path === '/inventory/assemblies') {
      const page = assemblyPage();
      if (body.include_stock_targets) {
        page.result.items[0].stock_targets = {
          minimum: 5,
          maximum: 12,
          shortage_to_minimum: 2,
          replenishment_quantity: 2,
        };
      }
      page.generation_id = source.generation;
      page.policy_revision = source.revision;
      page.cursor = source.revision;
      page.result.business_date = source.planningDate;
      if (scenario.holdAssemblyPage) {
        const root = page.result.items[0];
        const all = Array.from({ length: 500 }, (_, index) => ({
          ...root,
          partno: `ASSEMBLY-${index.toString().padStart(3, '0')}`,
          parttype: 'Weld',
        })).concat([{ ...root, partno: 'RARE-501', parttype: 'CNC Plasma' }]);
        const matching = all.filter(
          (row) =>
            row.partno.includes((body.query ?? '').toUpperCase()) &&
            (!body.type_filter || body.type_filter === row.parttype),
        );
        const response = reply({
          ...page,
          result: {
            ...page.result,
            items: matching.slice(body.offset, body.offset + body.limit),
            total: matching.length,
          },
        });
        if (!body.offset) return response;
        return new Promise((resolve) => {
          this.releaseAssemblyPage = () => resolve(response);
        });
      }
      if (source.changedIdentityPath === path)
        page.context = { ...page.context, actor_sid: 'S-1-5-21-1-2-3-1002' };
      page.result.items[0].parttype =
        scenario.classifications?.['UTLN-TEST'] ?? page.result.items[0].parttype;
      page.result.items.push({
        ...page.result.items[0],
        partno: 'COMP-TEST',
        descript: 'Component assembly',
        parttype: scenario.classifications?.['COMP-TEST'] ?? 'Weld',
      });
      page.result.items.push({
        ...page.result.items[0],
        partno: 'FAB-001',
        descript: 'Boom mounting bracket',
        parttype: scenario.classifications?.['FAB-001'] ?? 'CNC Plasma',
      });
      page.result.total = page.result.items.length;
      return reply(page);
    }
    if (path === '/work-orders/job-status') {
      const entry = this.jobs.get(body.job_id);
      if (!entry) return reply({ error: 'not_found' }, 404);
      entry.reads++;
      const saved = this.stage(entry);
      if (body.packet_number) {
        if (!saved.pdf?.packets[body.packet_number - 1]) return reply({ error: 'not_found' }, 404);
        const status = packetFixture(saved, body.packet_number, scenario.observedAt ?? Date.now());
        if (!scenario.verifiedDispatch) {
          status.state = 'unconnected';
          status.observed_at = status.valid_until = null;
          status.release = status.materials = status.progress = null;
          status.packet.revision = scenario.retainedBook ? 'R1' : '';
        }
        saved.packet_status = status;
      }
      if (body.compare_book_id) {
        if (!scenario.retainedBook || body.compare_book_id !== '6'.repeat(32) || !saved.reviewed)
          return reply({ error: 'not_found' }, 404);
        saved.overlap = {
          job_id: body.compare_book_id,
          preparation_id: '5'.repeat(32),
          business_date: saved.business_date,
          generated: true,
          builds: [
            {
              packet_number: 1,
              sales_order: 'SO1',
              unit_parts: ['ROOT'],
              lines: [
                {
                  part_number: 'UTLN-TEST',
                  revision: 'R1',
                  match: 'same_revision',
                  quantity: '2',
                  occurrences: 1,
                },
              ],
            },
          ],
        };
      }
      return reply(saved);
    }
    const id = String(params.commandId),
      raw = String(params.body);
    const old = this.commands.get(id);
    if (old) {
      if (old.path !== path || old.body !== raw)
        return reply(
          { contract: 'companion-v1', context: bomJob().context, reason: 'changed_command' },
          409,
        );
      return reply(this.stage(this.jobs.get(old.job)!));
    }
    const jobId = id.replaceAll('-', '');
    let result: IndividualWorkResponse;
    if (path === '/work-orders/bom') {
      result = bomJob();
      result.bom!.bom_id = jobId;
      result.bom!.root.part_number = body.part_number;
      result.bom!.root.children = [
        {
          ...manualNode(),
          part_number: 'COMP-TEST',
          description: 'Component assembly',
          level: 1,
          qty_per: 10,
          qty_required: 10,
          ticket_type: 'Weld',
        },
      ];
      result.bom!.planning.as_of_date = body.business_date;
    } else if (path === '/work-orders/prepare') {
      result = preparedIndividual();
      result.reviewed!.preparation_id = jobId;
      result.reviewed!.planning.as_of_date = body.business_date;
      result.reviewed!.packets = body.items.map((item: { part_number: string; qty: number }) => ({
        ...preparedIndividual().reviewed!.packets[0],
        ...item,
        root: {
          ...manualNode(),
          part_number: item.part_number,
          rev_level: scenario.retainedBook || scenario.verifiedDispatch ? 'R1' : '',
          ticket_type:
            scenario.classifications?.[item.part_number] ??
            (item.part_number === 'FAB-001' ? 'CNC Plasma' : manualNode().ticket_type),
          qty_required: item.qty,
          children: scenario.verifiedDispatch
            ? [
                {
                  ...manualNode(),
                  part_number: 'CLIP',
                  item_number: '10',
                  description: 'Retaining clip',
                  level: 1,
                  qty_per: 2,
                  qty_required: 2,
                },
              ]
            : componentChildren(item.part_number, scenario),
        },
      }));
      if (scenario.warning) {
        result.reviewed!.warning_ids = [jobId + ':source', jobId + ':drawings'];
        result.reviewed!.source.is_stale = true;
        result.reviewed!.missing_drawings = [body.items[0].part_number];
        result.reviewed!.drawing_problems = [
          { part_number: body.items[0].part_number, reason: 'no_association', filename: '' },
        ];
        for (const packet of result.reviewed!.packets) packet.drawings = [];
      }
    } else if (path === '/work-orders/generate') {
      const parent = this.jobs.get(body.preparation_id)?.result;
      if (!parent?.reviewed) throw new Error('Missing fixture preparation');
      result = generatedIndividual();
      if (body.separate_request) result.separate_request = body.separate_request;
      result.generation_id = parent.generation_id;
      result.policy_revision = parent.policy_revision;
      result.business_date = parent.business_date;
      result.pdf!.preparation_id = parent.job_id;
      result.pdf!.source = parent.reviewed.source;
      result.pdf!.artifact.artifact_id = jobId;
      result.pdf!.packets = parent.reviewed.packets.map((packet, index) => ({
        part_number: packet.part_number,
        qty: packet.qty,
        has_drawing: !!packet.drawings.length,
        artifact: {
          ...result.pdf!.artifact,
          artifact_id: String(index + 1).padStart(32, '0'),
          page_count: packet.drawings.length ? 2 : 1,
          page_sizes: packet.drawings.length
            ? [
                [612, 792],
                [612, 792],
              ]
            : [[612, 792]],
        },
      }));
      result.pdf!.artifact.page_count = result.pdf!.packets.reduce(
        (total, packet) => total + packet.artifact.page_count,
        0,
      );
      result.pdf!.artifact.page_sizes = result.pdf!.packets.flatMap(
        (packet) => packet.artifact.page_sizes,
      );
      if (
        JSON.stringify(body.accepted_warning_ids ?? []) !==
        JSON.stringify(parent.reviewed.warning_ids)
      )
        result = { ...result, state: 'failed', error: 'warnings_changed', pdf: null };
    } else throw new Error('Unexpected fixture Individual path');
    if (path !== '/work-orders/generate') {
      result.generation_id = body.generation_id;
      result.policy_revision = body.policy_revision;
      result.business_date = body.business_date;
    }
    result.job_id = jobId;
    const entry = { result, reads: 0, queuedReads: scenario.queuedReads };
    this.jobs.set(jobId, entry);
    this.commands.set(id, { path, body: raw, job: jobId });
    return reply(this.stage(entry));
  }
  private stage(entry: Entry) {
    const value = structuredClone(entry.result);
    if (entry.reads < entry.queuedReads) {
      value.state = entry.reads ? 'running' : 'queued';
      value.state_revision = entry.reads ? '2' : '1';
      value.bom = value.reviewed = value.pdf = null;
      delete value.separate_request;
      value.error = null;
    }
    return value;
  }
  private print(
    method: string,
    params: Record<string, unknown>,
    scenario: IndividualScenario,
    source: Source,
  ): unknown {
    if (method.endsWith('.printers')) return [{ name: printQueue, attributes: 1 }];
    if (source.offline || source.forbidden) throw new Error('Fixture print authority unavailable');
    if (method.endsWith('.history')) {
      return {
        version: 1,
        device_id: printDevice,
        selection: params,
        groups: [...this.printGroups.values()]
          .filter(
            (group) =>
              selectionKey(group.request.selection) ===
              selectionKey(params as unknown as PrintGroupRequest['selection']),
          )
          .map((group) => ({
            group_id: group.request.group_id,
            ordinal: group.ordinal,
            revision: group.revision,
            admitted: group.admitted,
            packet_count: group.packets.length,
            attempted: group.packets.filter((row) => row.attempted).length,
            submitted: group.packets.filter((row) => row.receipt?.state === 'submitted').length,
            uncertain: group.packets.filter(
              (row) =>
                row.attempted &&
                ((!row.receipt && !row.refused) || row.receipt?.state === 'uncertain'),
            ).length,
          })),
      };
    }
    if (method.endsWith('.status')) {
      const group = this.printGroups.get(String(params.group_id));
      if (
        !group ||
        selectionKey(group.request.selection) !==
          selectionKey(params.selection as PrintGroupRequest['selection'])
      )
        throw new Error('Unknown fixture print group');
      return structuredClone(group);
    }
    const request = (method.endsWith('.resume') ? params.request : params) as PrintGroupRequest;
    if (!validGroupRequest(request) || request.device_id !== printDevice)
      throw new Error('Invalid fixture group intent');
    const job = this.jobs.get(request.selection.job_id)?.result;
    if (!job?.pdf || selectionKey(individualSelection(job)) !== selectionKey(request.selection))
      throw new Error('Unknown fixture group original');
    let group = this.printGroups.get(request.group_id);
    if (group && groupRequestKey(group.request) !== groupRequestKey(request))
      throw new Error('Changed fixture group intent');
    const previous = [...this.printGroups.values()]
      .filter((value) => selectionKey(value.request.selection) === selectionKey(request.selection))
      .at(-1);
    if (method.endsWith('.submit')) {
      if (group) return structuredClone(group); // Exact replay never continues.
      if (
        previous
          ? request.replaces !== previous.request.group_id ||
            request.replaces_revision !== previous.revision ||
            !request.duplicate_risk_confirmed
          : request.replaces !== null
      )
        throw new Error('Review latest fixture group');
      group = {
        version: 1,
        request: structuredClone(request),
        ordinal: this.printGroups.size + 1,
        revision: 2,
        admitted: true,
        packets: job.pdf.packets.map((row, index) => {
          const parent = previous?.packets[index].receipt?.request.submission_id ?? null;
          return {
            part_number: row.part_number,
            qty: row.qty,
            has_drawing: row.has_drawing,
            request: {
              submission_id: crypto.randomUUID(),
              device_id: request.device_id,
              selection: individualSelection(job, row.artifact.artifact_id),
              printer_name: request.printer_name,
              copies: request.copies,
              staple: request.staple,
              direct_pdf_confirmed: request.direct_pdf_confirmed,
              replaces: parent,
              duplicate_risk_confirmed: parent !== null,
            },
            attempted: false,
            receipt: null,
            journal_unavailable: false,
            refused: null,
          };
        }),
      };
      this.printGroups.set(request.group_id, group);
    } else {
      if (!group || previous !== group || group.revision !== params.expected_revision)
        throw new Error('Fixture group history changed');
      if (
        group.packets.some((row) => row.attempted && row.receipt?.state !== 'submitted') &&
        params.remaining_risk_confirmed !== true
      )
        throw new Error('Review uncertain fixture packets');
      this.groupContinuations++;
    }
    group.revision++;
    if (scenario.failDownload)
      throw new Error('Fixture original verification interrupted before printing');
    // The synthetic edge models verify-all-before-first-dispatch, without any
    // actual PDF reads, native authentication or Windows printing.
    for (const row of group.packets) this.copies.add(JSON.stringify(row.request.selection));
    for (const row of group.packets) {
      if (row.attempted) continue;
      row.attempted = true;
      group.revision++;
      this.packetAttempts++;
      if (scenario.groupFailure !== 'unknown') {
        row.receipt = printReceipt(row.request, scenario.groupFailure ?? 'submitted');
        group.revision += row.receipt.revision;
      }
      if (scenario.groupFailure) break;
    }
    if (method.endsWith('.submit') && scenario.loseGroupReply)
      throw new Error('Fixture lost group reply');
    if (method.endsWith('.resume') && scenario.loseResumeReply)
      throw new Error('Fixture lost continuation reply');
    return structuredClone(group);
  }
}
