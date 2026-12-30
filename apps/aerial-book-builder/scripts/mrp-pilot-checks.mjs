// Observe the actual private responses. Never put a response, request body,
// token, filename from the service, or document bytes in diagnostic output.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';

export const missingDrawing = 'PILOT-NODRAW';

// The installed practice shell rejects local document probes before the
// stdio worker sees them (src-tauri/src/remote.rs, Mode::Practice). Deliver
// the same refusal to React. Do not invent a file, a printer or a history.
const localProbes = new Set(
  ['report', 'work-orders', 'books'].flatMap((section) =>
    ['status', 'print.history', 'print.printers'].map((read) => 'service.' + section + '.' + read),
  ),
);
export function checkDesktopProbe(method) {
  if (localProbes.has(method))
    throw new Error('This operation requires the shared Companion workspace');
}

const required = [
  '/inventory/query',
  '/library/query',
  'service.drawing.preview',
  '/reports/table',
  '/reports/prepare',
  '/reports/generate',
  '/inventory/assemblies',
  '/inventory/work-order-components',
  '/work-orders/prepare',
  '/work-orders/generate',
  '/sales-orders/search',
  '/books/prepare',
  '/books/generate',
];
const documentRoute =
  /^\/(reports|work-orders|books)\/(table|bom|prepare|generate|job-status|status)$/;
const identity = /^(?!0{32}$)[a-f0-9]{32}$/;
const digest = /^[a-f0-9]{64}$/;

class CheckFailure extends Error {}

function requireThat(ok, message) {
  if (!ok) throw new CheckFailure(message);
}

function decode(reply) {
  try {
    return JSON.parse(Buffer.from(reply.bodyBase64, 'base64').toString('utf8'));
  } catch {
    throw new CheckFailure('Malformed practice response');
  }
}

function checkBytes(data, descriptor) {
  requireThat(typeof data === 'string', 'Missing retained PDF bytes');
  const bytes = Buffer.from(data, 'base64');
  requireThat(
    bytes.length === descriptor.byte_length &&
      bytes.subarray(0, 5).toString() === '%PDF-' &&
      createHash('sha256').update(bytes).digest('hex') === descriptor.sha256,
    'Retained PDF bytes differ',
  );
}

export function checkReview(review, id, absent = []) {
  const warnings = absent.length ? [id + ':drawings'] : [];
  const problems = absent.map((part_number) => ({
    part_number,
    reason: 'no_association',
    filename: '',
  }));
  requireThat(
    review.preparation_id === id &&
      review.source?.is_stale === false &&
      review.source?.offline === false &&
      same(review.missing_drawings, absent) &&
      same(review.drawing_problems, problems) &&
      same(review.warning_ids, warnings),
    'Unexpected warnings or drawing omissions',
  );
  return warnings;
}

function checkArtifact(artifact) {
  requireThat(
    identity.test(artifact?.artifact_id) &&
      digest.test(artifact.sha256) &&
      Number.isSafeInteger(artifact.byte_length) &&
      artifact.byte_length > 0 &&
      Number.isSafeInteger(artifact.page_count) &&
      artifact.page_count > 0 &&
      artifact.page_count === artifact.page_sizes?.length,
    'Missing or invalid PDF descriptor',
  );
}

function checkDelivery(job, result) {
  const delivery = job.section === 'books' ? result.delivery : result.pdf;
  requireThat(
    delivery?.preparation_id === job.preparation &&
      delivery.source?.offline === false &&
      delivery.source?.is_stale === false,
    'Generated PDF belongs to a different preparation or stale source',
  );
  if (job.section === 'books') {
    const [original] = delivery.originals;
    requireThat(
      delivery.delivery_mode === 'pdf' &&
        delivery.originals.length === 1 &&
        original.section_names.includes('wo_' + missingDrawing) &&
        original.section_names.includes('wo_COMP') &&
        same(
          original.section_names.filter((name) => name.startsWith('drawing_')),
          ['drawing_COMP'],
        ),
      'Unexpected Book sections or original',
    );
    return original.artifact;
  }
  if (job.section === 'work-orders') {
    const [packet] = delivery.packets;
    requireThat(
      delivery.packets.length === 1 &&
        delivery.skipped.length === 0 &&
        packet.part_number === 'COMP' &&
        packet.qty === 30 &&
        packet.has_drawing === true &&
        packet.artifact.page_count >= 2 &&
        packet.artifact.page_count === delivery.artifact.page_count,
      'Unexpected Work Order packet',
    );
    checkArtifact(packet.artifact);
  }
  return delivery.artifact;
}

function basis(value) {
  return [value.generation_id, value.policy_revision, value.business_date];
}

export class PilotChecks {
  #attempts = [];
  #jobs = new Map();
  #context;
  #table;
  #drawing;

  constructor(instanceId, invoke) {
    this.instanceId = instanceId;
    this.invoke = invoke;
  }

  async call(method, params) {
    const http = method === 'service.http';
    const attempt = { path: http ? params.path : method, passed: false };
    this.#attempts.push(attempt);
    try {
      const reply = await this.invoke(method, params);
      if (http) {
        requireThat(reply.status === 200, 'Service request refused');
        const route = documentRoute.exec(params.path);
        if (route) this.#observe(route[1], route[2], JSON.parse(params.body), decode(reply));
      } else if (method === 'service.drawing.preview') {
        checkBytes(reply.data, params);
        this.#drawing = params.sha256;
      }
      attempt.passed = true;
      return reply;
    } catch (error) {
      if (error instanceof CheckFailure) throw error;
      throw new CheckFailure('Practice invocation rejected or returned invalid data');
    }
  }

  #observe(section, action, request, response) {
    const status = action === 'job-status' || action === 'status';
    // Report preparation uses preparation_id on admission, then job_id on
    // ordinary job-status reads. Both identify the same retained operation.
    const legacy = section === 'reports' && (action === 'prepare' || action === 'status');
    const id = legacy ? response.preparation_id : response.job_id;
    const operation = legacy ? 'prepare' : response.operation;
    requireThat(
      identity.test(id) &&
        response.contract === 'companion-v1' &&
        response.context?.instance_id === this.instanceId &&
        response.error === null &&
        ['queued', 'running', 'completed'].includes(response.state),
      'A document job failed or returned an invalid state',
    );
    if (!status) {
      this.#context ??= request.expected_context;
      requireThat(
        response.state === 'queued' &&
          !this.#jobs.has(id) &&
          operation === (action === 'bom' ? 'table' : action) &&
          same(this.#context, request.expected_context) &&
          same(this.#context, response.context),
        'Expected a fresh queued job for the current operator',
      );
      const job = { section, operation, state: 'queued', basis: basis(response) };
      this.#admit(job, request);
      this.#jobs.set(id, job);
      return;
    }

    const job = this.#jobs.get(id);
    requireThat(
      id === (legacy ? request.preparation_id : request.job_id) &&
        job?.section === section &&
        job.operation === operation &&
        same(this.#context, response.context) &&
        same(job.basis, basis(response)) &&
        !(job.state === 'completed' && response.state !== 'completed') &&
        !(job.state === 'running' && response.state === 'queued'),
      'Status belongs to a different job, operator or source',
    );
    if (response.state === 'completed') this.#complete(id, job, response);
    job.state = response.state;
  }

  #admit(job, request) {
    if (job.operation === 'generate') {
      const prepared = this.#jobs.get(request.preparation_id);
      requireThat(
        prepared?.section === job.section &&
          prepared.operation === 'prepare' &&
          prepared.state === 'completed' &&
          same(job.basis, prepared.basis) &&
          same(request.accepted_warning_ids ?? [], prepared.warnings) &&
          (job.section !== 'books' || request.delivery_mode === 'pdf') &&
          (job.section !== 'work-orders' || same(prepared.items, [['COMP', 30]])),
        'PDF requested without its completed, reviewed preparation',
      );
      job.preparation = request.preparation_id;
      return;
    }
    requireThat(same(basis(request), job.basis), 'Document request basis changed');
    if (job.section === 'work-orders') {
      if (job.operation === 'table') {
        requireThat(request.part_number === 'UTLN-TEST', 'Unexpected assembly');
      } else {
        job.items = request.items.map(({ part_number, qty }) => [part_number, qty]);
        requireThat(
          [
            [['UTLN-TEST', 3]],
            [
              ['UTLN-TEST', 3],
              ['COMP', 30],
            ],
            [['COMP', 30]],
          ].some((items) => same(items, job.items)),
          'Unexpected manual selection',
        );
      }
      return;
    }
    requireThat(same(request.sales_order, ['SO1']), 'Wrong sales order');
    if (job.section === 'books') {
      requireThat(
        request.sections.checklist === false &&
          same(request.forced_work_order_part_numbers, [missingDrawing]),
        'Unexpected Book selection',
      );
    } else if (job.operation === 'prepare') {
      requireThat(
        this.#table && request.table_id === this.#table && request.visible_parts.includes('COMP'),
        'Report preparation does not match the reviewed table',
      );
    }
  }

  #complete(id, job, result) {
    if (job.operation === 'generate') {
      const artifact = checkDelivery(job, result);
      checkArtifact(artifact);
      requireThat(!job.artifact || same(job.artifact, artifact), 'Retained original changed');
      job.artifact = artifact;
      return;
    }
    if (job.operation === 'table') {
      if (job.section === 'reports') {
        const table = result.table;
        requireThat(
          digest.test(table.table_id) &&
            same(table.aerial_parts, ['UTLN-TEST']) &&
            table.items.some(
              (row) =>
                row.part_number === 'COMP' && row.qty_required === 10 && row.net_needed === 7,
            ),
          'Report did not resolve the SO1 shortage',
        );
        this.#table = table.table_id;
      } else {
        requireThat(
          result.bom?.bom_id === id && result.bom.root.part_number === 'UTLN-TEST',
          'Wrong manual BOM',
        );
      }
      return;
    }
    const review = result.reviewed;
    let absent = [];
    if (job.section === 'books') {
      requireThat(same(review.root_parts, ['UTLN-TEST']), 'Unexpected Book root');
      absent = [missingDrawing];
    } else if (job.section === 'work-orders') {
      const items = review.packets.map(({ part_number, qty }) => [part_number, qty]);
      const component = review.packets.find((packet) => packet.part_number === 'COMP');
      requireThat(
        same(job.items, items) &&
          review.skipped.length === 0 &&
          (!component ||
            (component.drawings.length === 1 &&
              this.#drawing &&
              component.drawings[0].sha256 === this.#drawing &&
              component.drawings[0].page_count === 1)),
        'Work Order quantities or drawing differ',
      );
      if (items.some(([part]) => part === 'UTLN-TEST')) absent = ['UTLN-TEST'];
    }
    job.warnings = checkReview(review, id, absent);
  }

  async verify() {
    requireThat(
      this.#attempts.every((call) => call.passed),
      'Rejected or pending invocation',
    );
    for (const job of this.#jobs.values()) {
      requireThat(job.state === 'completed', 'Document job never completed');
    }
    for (const path of required) {
      requireThat(
        this.#attempts.some((call) => call.path === path),
        'Missing practice operation ' + path,
      );
    }
    for (const [id, job] of this.#jobs) {
      if (!job.artifact) continue;
      // These small synthetic originals fit a single service chunk. No native
      // save, print, file opening or viewer command is involved.
      const { artifact_id, sha256 } = job.artifact;
      const reply = await this.call('service.http', {
        path: '/' + job.section + '/pdf-content',
        method: 'POST',
        body: JSON.stringify({ job_id: id, artifact_id, sha256 }),
        contentType: 'application/json',
        contract: 'companion-v1',
        cursor: '',
        commandId: '',
      });
      const pdf = decode(reply);
      requireThat(
        pdf?.contract === 'companion-v1' &&
          same(pdf.context, this.#context) &&
          pdf.job_id === id &&
          pdf.artifact_id === artifact_id &&
          pdf.sha256 === sha256 &&
          pdf.byte_length === job.artifact.byte_length &&
          pdf.offset === 0 &&
          pdf.next_offset === null,
        'Retained PDF response belongs to a different document',
      );
      checkBytes(pdf.data_base64, job.artifact);
    }
  }
}
