import { context, generated, prepared, tableJob } from '../../src/service/reportTestFixtures';
import type { ReportWorkResponse } from '../../src/service/generated/types.gen';
import { printDevice, printQueue, printReceipt } from '../../src/service/reportPrintTestFixtures';
import {
  requestKey,
  selectionKey,
  validPrintRequest,
  type PrintReceipt,
} from '../../src/service/reportPrintProtocol';
import { validReportSelection } from '../../src/service/reportFiles';

export type ReportScenario = {
  allocation?: boolean;
  hold?: Partial<Record<ReportWorkResponse['operation'], boolean>>;
  warning: boolean;
  loseResponse: boolean;
  failDownload: boolean;
  cancelSave: boolean;
  queuedReads: number;
  losePrintReply: boolean;
  printState: PrintReceipt['state'];
  spoolMissing: boolean;
};
type Entry = { result: ReportWorkResponse; reads: number; queuedReads: number };
const response = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});

/** Synthetic IPC edge only; no Windows authentication, disk, PDF rendering or print. */
export class ReportFixture {
  private readonly commands = new Map<string, { path: string; body: string; job: string }>();
  private readonly jobs = new Map<string, Entry>();
  private readonly copies = new Set<string>();
  private readonly prints = new Map<string, PrintReceipt>();
  private windowsSubmissions = 0;
  private observations = 0;
  handle(method: string, params: Record<string, unknown>, scenario: ReportScenario): unknown {
    if (method === 'fixture.stats')
      return { commands: this.commands.size, jobs: this.jobs.size, copies: this.copies.size };
    if (method === 'fixture.print-stats')
      return {
        submissions: this.windowsSubmissions,
        observations: this.observations,
        receipts: this.prints.size,
      };
    if (method === 'fixture.drop-report-copy') {
      this.copies.clear();
      return true;
    }
    if (method === 'fixture.other-window-print') {
      const prior = [...this.prints.values()].at(-1);
      if (!prior) throw new Error('No prior fixture print');
      const request = {
        ...prior.request,
        submission_id: crypto.randomUUID(),
        replaces: prior.request.submission_id,
        duplicate_risk_confirmed: true,
      };
      const receipt = { ...printReceipt(request), observed_at: prior.observed_at + 1 };
      this.prints.set(request.submission_id, receipt);
      this.windowsSubmissions++;
      return request.submission_id;
    }
    if (method.startsWith('service.report.print.')) return this.print(method, params, scenario);
    if (method.startsWith('service.report.')) {
      const key = JSON.stringify(params);
      if (method === 'service.report.status') return { available: this.copies.has(key) };
      if (method === 'service.report.download') {
        if (scenario.failDownload)
          throw new Error('Fixture download interrupted; no automatic retry');
        const job = this.jobs.get(String(params.job_id));
        if (!job?.result.pdf) throw new Error('Unknown fixture original');
        this.copies.add(key);
        return { available: true };
      }
      if (!this.copies.has(key)) throw new Error('Download this Report first');
      if (method === 'service.report.open') return { launched: true };
      if (method === 'service.report.save') return { saved: !scenario.cancelSave };
      throw new Error('Unexpected fixture Report action');
    }
    const body = JSON.parse(String(params.body || '{}'));
    if (params.path === '/reports/job-status') {
      const entry = this.jobs.get(body.job_id);
      if (!entry) return response({ error: 'not_found' }, 404);
      entry.reads++;
      const value = this.stage(entry, scenario);
      if (body.include_snapshot && value.state === 'completed') {
        const preparation = value.pdf?.preparation_id ?? value.job_id;
        const command = [...this.commands.values()].find((item) => item.job === preparation);
        const request = JSON.parse(command!.body);
        const table = [...this.jobs.values()].find(
          (item) => item.result.table?.table_id === request.table_id,
        )?.result.table;
        value.snapshot = {
          scope: {
            sales_order: request.sales_order ?? [],
            aerials: request.aerials ?? [],
            unit_types: request.unit_types ?? [],
          },
          table_id: value.table?.table_id ?? request.table_id,
          root_parts: ['ROOT'],
          filter_search: value.table ? '' : (request.filter_search ?? null),
          filter_needs_only: !!request.filter_needs_only,
          filter_types: request.filter_types ?? [],
          items: value.table
            ? null
            : table!.items.filter((item) => request.visible_parts.includes(item.part_number)),
        };
      }
      if (scenario.allocation && value.table && body.explain_part === 'PART-002') {
        value.explanation = {
          part_number: 'PART-002',
          contributions: [
            { sales_order: 'SO1', required: '4', to_make: '4' },
            { sales_order: 'SO2', required: '2', to_make: '2' },
          ],
          allocated_elsewhere: '1',
          unassigned_required: '0',
          unassigned_to_make: '0',
          material_starts: '4',
          materials: [
            {
              part_number: 'CLIP',
              required: '12',
              on_hand: '8',
              supports: '4',
              limiting: true,
              receipts: [
                {
                  supply_id: 'pcmrp-po-line:PO7:2',
                  quantity: '4',
                  available_date: '2026-12-30',
                  timing: 'after_need',
                },
              ],
            },
          ],
        };
      }
      return response(value);
    }
    const id = String(params.commandId),
      path = String(params.path),
      raw = String(params.body);
    const previous = this.commands.get(id);
    if (previous) {
      if (previous.path !== path || previous.body !== raw)
        return response({ contract: 'companion-v1', context, reason: 'changed_command' }, 409);
      const value = this.stage(this.jobs.get(previous.job)!, scenario);
      return response(path === '/reports/prepare' ? this.preparation(value) : value);
    }
    if (!['/reports/table', '/reports/prepare', '/reports/generate'].includes(path))
      throw new Error('Unexpected fixture Report path');
    const jobId = id.replaceAll('-', '');
    let result: ReportWorkResponse;
    if (path === '/reports/table') {
      result = {
        ...tableJob(),
        job_id: jobId,
        generation_id: body.generation_id,
        policy_revision: body.policy_revision,
        business_date: body.business_date,
      };
      const base = result.table!.items[0];
      result.table = {
        ...result.table!,
        planning: { ...result.table!.planning, as_of_date: body.business_date },
        items: Array.from({ length: 451 }, (_, index) => ({
          ...base,
          part_number: `PART-${String(index + 1).padStart(3, '0')}`,
          description: `Production bracket ${index + 1}`,
          ticket_type: index % 2 ? 'Weld' : 'Fab',
          net_needed: index % 5 ? 4 : 0,
          ...(scenario.allocation && index === 1
            ? { qty_required: 6, net_needed: 6, on_hand: 0 }
            : {}),
        })),
      };
    } else if (path === '/reports/prepare') {
      const { preparation_id: _id, ...value } = prepared(scenario.warning);
      result = {
        ...value,
        job_id: jobId,
        operation: 'prepare',
        table: null,
        pdf: null,
        generation_id: body.generation_id,
        policy_revision: body.policy_revision,
        business_date: body.business_date,
      };
      result.reviewed = {
        ...result.reviewed!,
        preparation_id: jobId,
        warning_ids: scenario.warning ? [`${jobId}:source`] : [],
      };
    } else {
      const parent = this.jobs.get(body.preparation_id)?.result;
      if (!parent?.reviewed)
        return response(
          { contract: 'companion-v1', context, reason: 'preparation_unavailable' },
          409,
        );
      result = {
        ...generated(),
        job_id: jobId,
        generation_id: parent.generation_id,
        policy_revision: parent.policy_revision,
        business_date: parent.business_date,
      };
      result.pdf = {
        ...result.pdf!,
        preparation_id: parent.job_id,
        source: parent.reviewed.source,
        artifact: { ...result.pdf!.artifact, artifact_id: jobId },
      };
      if (
        JSON.stringify(body.accepted_warning_ids ?? []) !==
        JSON.stringify(parent.reviewed.warning_ids)
      )
        result = { ...result, state: 'failed', error: 'warnings_changed', pdf: null };
    }
    const entry = { result, reads: 0, queuedReads: scenario.queuedReads };
    this.jobs.set(jobId, entry);
    this.commands.set(id, { path, body: raw, job: jobId });
    const value = this.stage(entry, scenario);
    return response(path === '/reports/prepare' ? this.preparation(value) : value);
  }
  private stage(entry: Entry, scenario: ReportScenario) {
    const value = structuredClone(entry.result);
    if (entry.reads < entry.queuedReads || scenario.hold?.[value.operation]) {
      value.state = entry.reads ? 'running' : 'queued';
      value.state_revision = entry.reads ? '2' : '1';
      value.table = null;
      value.reviewed = null;
      value.pdf = null;
      value.error = null;
    }
    return value;
  }
  private print(
    method: string,
    params: Record<string, unknown>,
    scenario: ReportScenario,
  ): unknown {
    if (method === 'service.report.print.printers') return [{ name: printQueue, attributes: 0 }];
    if (method === 'service.report.print.history') {
      if (!validReportSelection(params) || !this.jobs.has(params.job_id))
        throw new Error('Unknown fixture original');
      return {
        version: 1,
        device_id: printDevice,
        selection: params,
        receipts: [...this.prints.values()].filter(
          (item) => selectionKey(item.request.selection) === selectionKey(params),
        ),
      };
    }
    if (!validPrintRequest(params) || params.device_id !== printDevice)
      throw new Error('Invalid fixture print ownership');
    const previous = this.prints.get(params.submission_id);
    if (previous && requestKey(previous.request) !== requestKey(params))
      throw new Error('Changed fixture print intent');
    if (method === 'service.report.print.submit') {
      if (previous) return previous;
      if (!this.copies.has(JSON.stringify(params.selection)))
        throw new Error('Download the fixture original first');
      const others = [...this.prints.values()].filter(
        (item) => selectionKey(item.request.selection) === selectionKey(params.selection),
      );
      if (others.length && !others.some((item) => item.request.submission_id === params.replaces))
        return {
          version: 1,
          device_id: printDevice,
          request: params,
          not_submitted: true,
          reason: 'previous_submission_required',
        };
      const receipt = printReceipt(params, scenario.printState);
      this.prints.set(params.submission_id, receipt);
      this.windowsSubmissions++;
      if (scenario.losePrintReply) {
        scenario.losePrintReply = false;
        throw new Error('Fixture print response lost after submission');
      }
      return receipt;
    }
    if (method === 'service.report.print.observe' && previous) {
      this.observations++;
      const receipt: PrintReceipt = {
        ...previous,
        revision: previous.revision + 1,
        spool: scenario.spoolMissing
          ? {
              state: 'missing',
              job_id: null,
              status_bits: null,
              total_pages: null,
              pages_printed: null,
              win32_error: 87,
            }
          : {
              state: 'observed',
              job_id: 701,
              status_bits: 0x80,
              total_pages: 1,
              pages_printed: 1,
              win32_error: null,
            },
      };
      this.prints.set(params.submission_id, receipt);
      return receipt;
    }
    throw new Error('Unknown fixture print action');
  }
  private preparation(value: ReportWorkResponse) {
    const { job_id, operation: _operation, table: _table, pdf: _pdf, ...rest } = value;
    return { ...rest, preparation_id: job_id };
  }
}
