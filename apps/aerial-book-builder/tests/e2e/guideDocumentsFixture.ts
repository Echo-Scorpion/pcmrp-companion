import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type {
  ControlledDefinition,
  ControlledDocumentApproval,
  ControlledEntry,
  ControlledFormApproval,
  ControlledItem,
  ControlledLink,
  ControlledPin,
  ControlledPublication,
  ControlledQuery,
  ControlledSelection,
  ControlledSubmission,
  ControlledUpload,
} from '../../src/service/generated/types.gen';

// A single, locally drawn sheet. Revision B calls out the left index notch.
// Keep the same PDF byte check and preview path used for a managed original.
function sheet(label: string) {
  const holes = label === 'plate' ? [120, 172, 224, 276] : [123, 198, 273];
  const ink =
    [
      '0.15 0.24 0.36 RG 1 w 4 4 392 142 re S',
      '2 w 67 32 m 331 32 l 331 97 l 300 124 l 98 124 l 67 97 l 67 83 l 79 83 l 79 69 l 67 69 l h S',
      ...holes.map(
        (x) => `q 1 0 0 1 ${x} 76 cm 0 -12 m 16 -12 16 12 0 12 c -16 12 -16 -12 0 -12 c S Q`,
      ),
      '0.6 w [6 4] 0 d 50 76 m 354 76 l 198 132 m 198 24 l S [] 0 d',
      '1 w 67 28 m 67 11 l 331 28 m 331 11 l 67 16 m 331 16 l S',
      '67 16 m 75 19 l 75 13 l h f 331 16 m 323 19 l 323 13 l h f',
      label === 'B' ? '0.8 0.22 0 RG 3 w 21 122 m 61 85 l S 60 96 m 61 85 l 49 86 l S' : '',
    ].join('\n') + '\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 150] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${ink.length} >>\nstream\n${ink}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(start).padStart(10, '0') + ' 00000 n \n';
  });
  const start = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return {
    file: {
      byte_length: pdf.length,
      media_type: 'application/pdf' as const,
      sha256: createHash('sha256').update(pdf).digest('hex'),
    },
    data_base64: Buffer.from(pdf).toString('base64'),
  };
}

// Provide Playwright with a single in-memory file. No file on the workstation
// is opened, and the fixture accepts only these exact drawing bytes.
export function documentLessonFile() {
  const original = sheet('plate');
  return {
    name: 'DW-26-A.pdf',
    mimeType: original.file.media_type,
    buffer: Buffer.from(original.data_base64, 'base64'),
  };
}

export const plateChecks = [
  { label: 'Plate width', minimum: '49.90', maximum: '50.10' },
  { label: 'Plate thickness', minimum: '2.90', maximum: '3.10' },
] as const;

export function documentLessonService(replacement?: {
  original: Pick<ControlledUpload, 'file' | 'data_base64'>;
  pages: number;
  withdrawn: () => boolean;
}) {
  const actor = { name: 'Taylor Reed', at: '2026-12-21T15:00:00Z', sid: 'S-1-5-21-1-2-3-1001' };
  const earlier = { ...actor, at: '2026-12-14T15:00:00Z' };
  const current: ControlledPublication = {
    code: 'DW-15',
    title: 'Bracket orientation',
    kind: 'drawing',
    scope: { part: 'FAB-001' },
    label: 'B',
    revision: '2',
    latest_label: 'B',
    latest_revision: '2',
    status: 'current',
    approved: actor,
    withdrawn: null,
    withdrawal_reason: null,
    reason: 'Identify the index notch on the left flange.',
  };
  const previous: ControlledPublication = {
    ...current,
    label: 'A',
    revision: '1',
    status: 'superseded',
    approved: earlier,
    reason: 'Initial approval of the bracket orientation sheet.',
  };
  const template: ControlledPublication = {
    ...current,
    code: 'FI-15',
    title: 'Bracket inspection',
    kind: 'form',
    label: 'A',
    revision: '1',
    latest_label: 'A',
    latest_revision: '1',
    reason: 'Record bracket width and confirm the inspection.',
  };
  const layout: ControlledDefinition = {
    file: null,
    pages: null,
    reference: null,
    source: null,
    instructions: 'Record the measured width before assembly.',
    fields: [
      {
        key: 'width',
        label: 'Width',
        kind: 'measurement',
        minimum: '3.000',
        maximum: '3.500',
        unit: 'mm',
        required: true,
      },
      { key: 'checked', label: 'Inspection complete', kind: 'signoff', required: true },
    ],
  };
  const work = { part: 'FAB-001', job: 'WO-15', serial: '23', operation: '20 WELD' };
  const publications = [current, previous, template];
  const definitions = new Map<ControlledPublication, ControlledDefinition>([[template, layout]]);
  const originals = new Map<ControlledPublication, Pick<ControlledUpload, 'file' | 'data_base64'>>([
    [current, replacement?.original ?? sheet('B')],
    [previous, sheet('A')],
  ]);
  let upload: ControlledUpload | undefined;
  const links: Array<{ publication: ControlledPublication; link: ControlledLink }> = [];
  const entries = new Map<string, ControlledEntry[]>();
  function attach(
    publication: ControlledPublication,
    scope: ControlledPin['scope'] = work,
    note = '',
  ) {
    const link_id = randomUUID();
    const link: ControlledLink = {
      scope,
      note,
      link_id,
      version: '0',
      issued: publication === previous ? earlier : actor,
      stage: null,
      updated: null,
      exceptions: [],
    };
    links.unshift({ publication, link });
    entries.set(link_id, []);
    return { code: publication.code, revision: publication.revision, link_id, version: '0' };
  }
  attach(previous);
  attach(template);
  return (path: string, raw: string, commandId?: string) => {
    if (replacement?.withdrawn()) {
      current.status = 'withdrawn';
      current.withdrawn = { ...actor, at: '2026-12-22T15:00:00Z' };
      current.withdrawal_reason = 'Review the orientation of the index notch.';
    }
    const request = JSON.parse(raw) as ControlledQuery & ControlledSelection;
    const forms = path.startsWith('/forms/');
    const library: ControlledItem[] = publications
      .filter((publication) => (publication.kind === 'form') === forms)
      .map((publication) => ({ publication, link: null }));
    const issued = links.filter((item) => (item.publication.kind === 'form') === forms);
    const reply = (data: object) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(
        JSON.stringify({ contract: 'companion-v1', context: request.expected_context, ...data }),
      ).toString('base64'),
    });
    if (path.endsWith('/list')) {
      const rows = request.view === 'links' ? issued : library;
      const items = rows.filter(
        ({ publication: p, link }) =>
          (!request.code || request.code === p.code) &&
          (request.view !== 'catalog' || p.status === 'current') &&
          (!request.search ||
            [p.code, p.title, ...Object.values(link?.scope ?? p.scope)]
              .join(' ')
              .toUpperCase()
              .includes(request.search.toUpperCase())),
      );
      return reply({ items, next_offset: null });
    }
    if (path === '/documents/upload') {
      const part = JSON.parse(raw) as ControlledUpload;
      const expected = sheet('plate');
      if (
        !commandId ||
        !part.upload_id ||
        part.offset !== 0 ||
        part.file.media_type !== expected.file.media_type ||
        part.file.sha256 !== expected.file.sha256 ||
        part.file.byte_length !== expected.file.byte_length ||
        part.data_base64 !== expected.data_base64
      )
        throw new Error('Use the synthetic mounting plate drawing');
      upload = part;
      return reply({ upload_id: part.upload_id, received: part.file.byte_length });
    }
    if (path === '/documents/approve' || path === '/forms/approve') {
      const approval = JSON.parse(raw) as ControlledDocumentApproval | ControlledFormApproval;
      const { code, label, title, reason, scope, instructions } = approval;
      if (
        !commandId ||
        !approval.confirmed ||
        approval.expected_revision !== '0' ||
        !title ||
        (forms && !reason) ||
        label !== 'A' ||
        publications.some((p) => p.code === code)
      )
        throw new Error('Review and confirm a new tutorial revision');
      const publication: ControlledPublication = {
        ...current,
        code,
        label,
        title,
        reason: reason ?? '',
        scope,
        latest_label: label,
        revision: '1',
        latest_revision: '1',
        kind: forms ? 'form' : 'drawing',
      };
      const definition: ControlledDefinition = {
        fields: [],
        file: null,
        pages: null,
        source: null,
        reference: null,
        instructions: instructions ?? '',
      };
      if ('fields' in approval) {
        if (
          !forms ||
          code !== 'FI-26' ||
          approval.fields.length !== plateChecks.length ||
          plateChecks.some((expected, i) => {
            const field = approval.fields[i];
            return (
              field.kind !== 'measurement' ||
              !field.required ||
              field.label !== expected.label ||
              field.unit !== 'mm' ||
              field.minimum !== expected.minimum ||
              field.maximum !== expected.maximum
            );
          })
        )
          throw new Error('Check both required measurements and limits');
        definition.fields = approval.fields;
      } else {
        if (
          forms ||
          code !== 'DW-26' ||
          approval.kind !== 'drawing' ||
          approval.source !== 'Engineering' ||
          !upload ||
          approval.upload_id !== upload.upload_id ||
          approval.sha256 !== upload.file.sha256
        )
          throw new Error('Review the uploaded engineering drawing before approval');
        definition.file = upload.file;
        definition.pages = 1;
        definition.source = approval.source;
        definition.reference = approval.reference ?? null;
        definition.source_version = approval.source_version ?? null;
        originals.set(publication, { file: upload.file, data_base64: upload.data_base64 });
        upload = undefined;
      }
      definitions.set(publication, definition);
      publications.unshift(publication);
      return reply({ code, revision: publication.revision });
    }
    const row = request.link_id
      ? issued.find(({ link }) => link.link_id === request.link_id)
      : library.find(
          ({ publication: p }) =>
            p.code === request.code && (!request.revision || p.revision === request.revision),
        );
    if (!row) throw new Error('Unknown tutorial record');
    const { publication, link } = row;
    const history = link ? entries.get(link.link_id) : undefined;
    if (path.endsWith('/detail')) {
      const definition: ControlledDefinition = definitions.get(publication) ?? {
        fields: [],
        file: originals.get(publication)!.file,
        pages: publication === current ? (replacement?.pages ?? 1) : 1,
        source: 'Engineering',
        reference: 'DW-15',
        instructions: 'Check the orientation of the index notch.',
      };
      const entry =
        history?.filter((item) => !request.version || item.version === request.version).at(-1) ??
        null;
      return reply({ publication, link, definition, entry });
    }
    if (path === '/documents/content') {
      const original = originals.get(publication);
      if (!original || original.file.sha256 !== JSON.parse(raw).sha256)
        throw new Error('Different sheet requested');
      return reply({ ...original, code: publication.code, revision: publication.revision });
    }
    if (!commandId) throw new Error('Missing command ID');
    if (path === '/documents/pin' || path === '/forms/issue') {
      const { scope, note } = JSON.parse(raw) as ControlledPin;
      const expected =
        publication.code === 'FI-26'
          ? { job: 'WO-26', serial: '31', operation: '1 · Finish' }
          : { ...work, job: 'WO-16', serial: '24' };
      if (
        publication.status !== 'current' ||
        Object.entries(expected).some(([key, value]) => scope[key as keyof typeof scope] !== value)
      )
        throw new Error('Check the tutorial work references');
      return reply(attach(publication, scope, note));
    }
    if (path === '/forms/respond' && link && history) {
      const { answers, stage, note, reason, signed, expected_version } = JSON.parse(
        raw,
      ) as ControlledSubmission;
      if (link.version !== expected_version || signed !== (stage === 'complete'))
        throw new Error('Unexpected tutorial response');
      const version = String(history.length + 1);
      history.push({
        answers,
        stage,
        version,
        note: note ?? '',
        reason: reason ?? '',
        recorded: actor,
        exceptions: [],
      });
      Object.assign(link, { version, stage, updated: actor });
      return reply({
        code: publication.code,
        revision: publication.revision,
        link_id: link.link_id,
        version,
      });
    }
    throw new Error('Unexpected document tutorial request');
  };
}

// The shared shell owns identity, access and all unrelated service requests.
// Wait for the shell's init script to finish before wrapping its test IPC.
export async function installDocumentLessonFixture(page: Page, service = documentLessonService()) {
  await page.exposeFunction('__documentLesson', service);
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener(
      'DOMContentLoaded',
      () => {
        type Request = { method: string; params: Record<string, string> };
        const test = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, request: Request) => Promise<unknown> };
          __documentLesson: (path: string, body: string, commandId?: string) => Promise<unknown>;
        };
        const ipc = test.__TAURI_INTERNALS__;
        const original = ipc.invoke.bind(ipc);
        ipc.invoke = (command, request) => {
          if (
            command === 'sidecar_call' &&
            request?.method === 'service.http' &&
            /^\/(documents|forms)\//.test(request.params.path)
          )
            return test.__documentLesson(
              request.params.path,
              request.params.body,
              request.params.commandId,
            );
          return original(command, request);
        };
      },
      { once: true },
    );
  });
}
