import type { Locator, Page } from '@playwright/test';
import type {
  CardsQuery,
  CardView,
  KanbanCard,
  LeanReceipt,
  ProcedureContent,
  ProcedureLogEntry,
  ProcedureQuery,
  ProcedureRecord,
  ProcedureResponse,
  ProcedureReview,
  ProcedureSummary,
  RecordAssessment,
  RefillCommand,
  RefillHistory,
  SaveCards,
  SaveProcedure,
  SaveSkillTarget,
  ServiceContext,
  SkillCoverage,
  SkillTarget,
  TrainingEvent,
} from '../../src/service/generated/types.gen';

type LeanGuideReply = { status: number; data: unknown };
declare global {
  interface Window {
    __leanService?: (path: string, raw: string, commandId?: string) => Promise<LeanGuideReply>;
    __leanPrintedSheets?: string[][];
  }
}

const today = '2026-12-24';
const timestamp = today + 'T16:00:00Z';
const station = {
  procedure_id: 'INS-10',
  title: 'Verify clip spacing',
  station: 'Bay 4',
  operation: 'Inspect',
  part_number: 'CLIP-24',
  requires_reverification: true,
  revision_note: 'Measure between the two inside faces.',
};
const current: ProcedureSummary = {
  ...station,
  languages: ['en', 'es'],
  revision: '3',
  signoffs: 1,
  approvals: 1,
  status: 'approved',
  changed_at: timestamp,
};
const content: ProcedureContent = {
  ...station,
  language: 'en',
  signoffs: 1,
  steps: [
    {
      title: 'Match the clip',
      instruction: 'Check the part number on the bin label.',
      expected: 'The label reads CLIP-24.',
      warning: 'Set aside any unmarked part.',
    },
    {
      title: 'Measure the spacing',
      instruction: 'Measure between the two inside faces of the clip.',
      expected: '12 to 14 mm',
      check: { kind: 'measure', unit: 'mm', minimum: '12', maximum: '14' },
    },
  ],
  translations: [
    {
      language: 'es',
      title: 'Verificar la separación del clip',
      steps: [
        {
          title: 'Identificar el clip',
          instruction: 'Verifique el número de pieza en la etiqueta del contenedor.',
          expected: 'La etiqueta indica CLIP-24.',
          warning: 'Aparte las piezas sin identificar.',
        },
        {
          title: 'Medir la separación',
          instruction: 'Mida entre las dos caras interiores del clip.',
          expected: 'De 12 a 14 mm',
        },
      ],
    },
  ],
};

export const practiceBin = {
  card_id: 'BIN-25',
  part_number: 'CLIP-25',
  area: 'Bay 4',
  bin: 'B3',
  stock_unit: 'EA',
  source_kind: 'move',
  source: 'Stores',
  trigger: '10',
  refill: '30',
} as const satisfies KanbanCard;

export const practiceSop = {
  procedure_id: 'INS-25',
  title: 'Check fixture alignment',
  station: 'Bay 4',
  language: 'en',
  revision_note: 'Add a visual check for the two blue marks.',
  step: {
    title: 'Match the blue marks',
    warning: 'Stop if either mark is missing.',
    instruction: 'Line up the blue marks on the fixture and the slide.',
    expected: 'The marks form one straight line.',
  },
  alt: 'Blue marks line up across the fixture and slide.',
} as const;

// Fixed QR modules from scan_grid for the synthetic labels. No remote image service.
const practiceBinGrid = [
  '111111101110101111111',
  '100000101011001000001',
  '101110101100001011101',
  '101110100111101011101',
  '101110101110101011101',
  '100000100011101000001',
  '111111101010101111111',
  '000000000011100000000',
  '100111111000110010111',
  '111100011010111011010',
  '011001111110001100010',
  '010010010101000011100',
  '011101110010011000010',
  '000000001011100001100',
  '111111101000111110111',
  '100000101011110111011',
  '101110101111101110111',
  '101110101011100101100',
  '101110100110001101111',
  '100000100000011101110',
  '111111101111000101010',
];
const practiceSopGrid = [
  '111111101001101111111',
  '100000100101101000001',
  '101110101101001011101',
  '101110100111101011101',
  '101110100101101011101',
  '100000101111101000001',
  '111111101010101111111',
  '000000000100100000000',
  '101000110010000100101',
  '001111010001011000100',
  '010101101001110110101',
  '100111011011011110000',
  '001100110111111001011',
  '000000001010000100010',
  '111111101010001011101',
  '100000100110100001110',
  '101110100100001100101',
  '101110100101011010000',
  '101110101001110101111',
  '100000100011011001001',
  '111111101111111101011',
];
const binGrid = [
  '111111100010101111111',
  '100000100011001000001',
  '101110100010001011101',
  '101110100110001011101',
  '101110100101101011101',
  '100000101000001000001',
  '111111101010101111111',
  '000000000110000000000',
  '100101101111110100000',
  '010100010001011100101',
  '010011101001011001000',
  '101101000000111010011',
  '101011101111001101000',
  '000000001110011010011',
  '111111100001101101101',
  '100000101100001100100',
  '101110100110111011101',
  '101110101100011010011',
  '101110100111011000101',
  '100000100011100010001',
  '111111101110010000000',
];
const stationGrid = [
  '111111100100101111111',
  '100000101111001000001',
  '101110100111001011101',
  '101110100010001011101',
  '101110101010101011101',
  '100000100000101000001',
  '111111101010101111111',
  '000000000111100000000',
  '101010100111000010010',
  '010101011000001101110',
  '010101100000100011111',
  '011000000100001001010',
  '110101111000101100001',
  '000000001011010111000',
  '111111100001011010111',
  '100000100001110100100',
  '101110101111011001111',
  '101110100110001111010',
  '101110101010100000101',
  '100000100000001100011',
  '111111101100101000001',
];

// Deliberately limited to the demonstrated cases. Each story gets a new set of practice records.
export function leanGuideHandler(optionalApproval = false) {
  const card: CardView = {
    card: {
      card_id: 'BIN-24',
      part_number: station.part_number,
      description: 'Retaining clip',
      area: 'Stores',
      bin: 'A1',
      second_bin: 'A2',
      source: 'Practice Supply',
      source_kind: 'buy',
      stock_unit: 'EA',
      trigger: '20',
      refill: '40',
      procedure_id: station.procedure_id,
    },
    version: '2',
    changed_at: timestamp,
    event_at: null,
    grid: binGrid,
    needs_label: true,
    refill: null,
  };
  const cards = [card];
  let instruction: Omit<ProcedureResponse, 'contract' | 'context'> | undefined;
  const history: RefillHistory[] = [];
  const entries: ProcedureLogEntry[] = [];
  const target: SkillTarget = {
    employee_id: 'E-18',
    employee: 'Sample Trainee',
    station: station.station,
    shift: 'Day',
    skill_id: 'GAUGE',
    skill: 'Inspection',
    level: 3,
    procedure_id: station.procedure_id,
  };
  const row: SkillCoverage = {
    target,
    version: '2',
    level: 3,
    assessed_on: '2026-12-01',
    assessed_revision: '2',
    expires_on: null,
    current_revision: '3',
    reverify_since: '3',
    reverify_on: today,
    gaps: ['reverify'],
  };
  const items: SkillCoverage[] = [row];
  const events: TrainingEvent[] = [
    {
      version: '2',
      target,
      recorded_at: '2026-12-01T16:00:00Z',
      recorded_by: 'S-1-5-21-1-2-3-2015',
      recorded_by_name: 'Morgan Park',
      assessment: {
        level: 3,
        assessed_on: '2026-12-01',
        procedure_id: station.procedure_id,
        procedure_revision: '2',
        evidence: 'Observed on fixture A.',
        kind: 'observed',
      },
    },
    {
      version: '1',
      target,
      recorded_at: '2026-11-30T16:00:00Z',
      recorded_by: 'S-1-5-21-1-2-3-2015',
      recorded_by_name: 'Morgan Park',
      assessment: null,
    },
  ];
  return (path: string, raw: string, commandId?: string): LeanGuideReply => {
    const body = JSON.parse(raw) as { expected_context: ServiceContext };
    const context = body.expected_context;
    const reply = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    const receipt = (outcome: LeanReceipt['outcome'], revision: string, reference: string) =>
      reply({ outcome, revision, reference });
    const conflict = { status: 409, data: { error: 'stale_lean' } };
    switch (path) {
      case '/lean/cards': {
        const ids = (body as CardsQuery).card_ids;
        const selected = ids?.length
          ? cards.filter((row) => ids.includes(row.card.card_id))
          : cards;
        return reply({
          items: selected,
          total: selected.length,
          access: {
            revision: '0',
            can_request: true,
            can_confirm: true,
            can_configure: false,
            policy: {
              approval_required: false,
              operator_actions: 'confirm',
              private_tags: [],
              headings: {
                trigger: 'When this many remain',
                refill: 'Replenish this many',
                source: 'From',
                purchase: 'Purchase',
              },
            },
          },
          history: selected.includes(card) ? history : [],
          next_offset: null,
        });
      }
      case '/lean/save-cards': {
        const { rows } = body as SaveCards;
        const saved = rows[0];
        if (
          !commandId ||
          rows.length !== 1 ||
          saved.expected_version !== '0' ||
          saved.card.card_id !== practiceBin.card_id ||
          saved.card.second_bin ||
          cards.some((row) => row.card.card_id === saved.card.card_id)
        )
          return conflict;
        cards.push({
          card: saved.card,
          version: '1',
          changed_at: timestamp,
          event_at: null,
          grid: practiceBinGrid,
          needs_label: true,
          refill: null,
        });
        return receipt('saved', '1', saved.card.card_id);
      }
      case '/lean/refill': {
        const request = body as RefillCommand;
        if (
          !commandId ||
          request.card_id !== card.card.card_id ||
          request.version !== card.version ||
          request.expected_event !== (card.refill?.event ?? '0')
        )
          return conflict;
        const state =
          request.action === 'request' && !card.refill
            ? 'requested'
            : request.action === 'reorder' && card.refill?.state === 'requested'
              ? 'reordered'
              : request.action === 'refill' && card.refill?.state === 'reordered'
                ? 'refilled'
                : null;
        if (!state) return conflict;
        const event = String(history.length + 1);
        card.refill = {
          event,
          state,
          request: '1',
          reason: null,
          reference: null,
          expected_date: null,
        };
        card.event_at = timestamp;
        history.unshift({
          version: card.version,
          recorded_at: timestamp,
          refill: card.refill,
          recorded_by: context.actor_sid,
          recorded_by_name: 'Sam Penn',
        });
        return receipt(state, event, 'BIN-24/2/1');
      }
      case '/lean/sop-reviewers':
        return reply({ people: [{ sid: context.actor_sid, name: 'Robin Lane' }] });
      case '/lean/procedures':
        return reply({
          items: instruction ? [current, instruction.selected] : [current],
          next_offset: null,
        });
      case '/lean/save-procedure': {
        const save = body as SaveProcedure;
        const draft = save.content;
        const step = draft.steps[0];
        if (
          !commandId ||
          instruction ||
          save.expected_revision !== '0' ||
          save.expected_status !== null ||
          draft.procedure_id !== practiceSop.procedure_id ||
          !draft.revision_note ||
          !step?.photo?.data ||
          !step.photo.alt ||
          step.check?.kind !== 'pass' ||
          !step.warning
        )
          return conflict;
        const summary: ProcedureSummary = {
          procedure_id: draft.procedure_id,
          revision: '1',
          title: draft.title,
          station: draft.station,
          part_number: draft.part_number ?? null,
          operation: draft.operation ?? null,
          languages: [draft.language, ...(draft.translations ?? []).map((t) => t.language)],
          status: 'draft',
          requires_reverification: draft.requires_reverification,
          revision_note: draft.revision_note,
          changed_at: timestamp,
          approvals: 0,
          signoffs: draft.signoffs ?? 1,
        };
        instruction = {
          content: draft,
          selected: summary,
          latest: summary,
          current: null,
          author: context.actor_sid,
          author_name: 'Robin Lane',
          reviews: [],
          grid: practiceSopGrid,
          history: [summary],
          next_offset: null,
          held: false,
        };
        return receipt('draft', summary.revision, summary.procedure_id);
      }
      case '/lean/review-procedure': {
        const review = body as ProcedureReview;
        if (!instruction || !commandId) return conflict;
        const { selected, reviews } = instruction;
        if (
          review.procedure_id !== selected.procedure_id ||
          review.revision !== selected.revision ||
          instruction.current ||
          review.decision !== 'approve' ||
          (!optionalApproval && !review.note?.trim()) ||
          reviews.some((entry) => entry.reviewer === context.actor_sid) ||
          review.reviewed_languages.length !== selected.languages.length ||
          !selected.languages.every((code) => review.reviewed_languages.includes(code))
        )
          return conflict;
        selected.approvals++;
        selected.status = selected.approvals === selected.signoffs ? 'approved' : 'reviewing';
        reviews.push({
          decision: selected.status,
          reviewer: context.actor_sid,
          reviewer_name: 'Robin Lane',
          reviewed_at: timestamp,
          note: review.note ?? '',
        });
        if (selected.status === 'approved') instruction.current = selected;
        return receipt(selected.status, selected.revision, selected.procedure_id);
      }
      case '/lean/procedure': {
        const query = body as ProcedureQuery;
        if (instruction && query.procedure_id === instruction.selected.procedure_id)
          return !query.revision || query.revision === instruction.selected.revision
            ? reply(optionalApproval ? { ...instruction, allow_blank_approval: true } : instruction)
            : conflict;
        if (query.procedure_id !== current.procedure_id) return conflict;
        return reply({
          content,
          selected: current,
          current,
          latest: current,
          author: 'S-1-5-21-1-2-3-2015',
          author_name: 'Morgan Park',
          reviews: [],
          grid: stationGrid,
          history: [current],
          next_offset: null,
          held: entries.length > 0,
        });
      }
      case '/lean/record-procedure': {
        const record = body as ProcedureRecord;
        const reading = record.answers?.[0];
        if (
          !commandId ||
          record.action !== 'run' ||
          record.procedure_id !== station.procedure_id ||
          record.revision !== '3' ||
          record.expected_current !== '3' ||
          record.job !== 'J55' ||
          record.operation !== station.operation ||
          reading?.step !== 2 ||
          reading.value !== '14.2' ||
          !record.note ||
          entries.length
        )
          return conflict;
        entries.push({
          record_id: 'R-24',
          recorded_at: timestamp,
          actor: context.actor_sid,
          actor_name: 'Casey Stone',
          action: record.action,
          revision: record.revision,
          job: record.job,
          operation: record.operation,
          language: record.language,
          serial: null,
          step: null,
          answers: [reading],
          failed: [2],
          note: record.note,
          resolution: null,
          resolved_at: null,
          resolved_by: null,
        });
        return receipt('held', record.revision, 'R-24');
      }
      case '/lean/procedure-log':
        return reply({ entries, next_offset: null });
      case '/lean/skills':
        return reply({ items, today, next_offset: null });
      case '/lean/skill-history':
        return reply({ events, next_offset: null });
      case '/lean/save-target': {
        const save = body as SaveSkillTarget;
        if (
          !commandId ||
          save.expected_version !== '0' ||
          save.target.employee_id !== 'E-19' ||
          save.target.procedure_id !== station.procedure_id ||
          items.length > 1
        )
          return conflict;
        items.push({
          ...row,
          target: save.target,
          version: '1',
          level: null,
          assessed_on: null,
          assessed_revision: null,
          gaps: ['unassessed'],
        });
        return receipt('saved', '1', 'E-19/GAUGE');
      }
      case '/lean/assess': {
        const { assessment, expected_version, employee_id, skill_id } = body as RecordAssessment;
        if (
          !commandId ||
          expected_version !== row.version ||
          employee_id !== target.employee_id ||
          skill_id !== target.skill_id ||
          assessment.procedure_revision !== current.revision ||
          assessment.assessed_on !== today ||
          assessment.level !== target.level ||
          !assessment.evidence
        )
          return conflict;
        row.version = '3';
        row.assessed_revision = current.revision;
        row.assessed_on = assessment.assessed_on;
        row.gaps = [];
        events.unshift({
          version: row.version,
          recorded_at: timestamp,
          recorded_by: 'S-1-5-21-1-2-3-2015',
          recorded_by_name: 'Morgan Park',
          target,
          assessment,
        });
        return receipt('assessed', row.version, 'E-18/GAUGE');
      }
      default:
        return { status: 404, data: { error: 'unknown_route' } };
    }
  };
}

export async function registerLeanFixture(page: Page) {
  await page.exposeFunction('__leanService', leanGuideHandler());
}

// Capture the actual verified print portal in this practice page only. No OS printer or file.
export async function capturePracticeLabels(page: Page) {
  await page.addInitScript(() => {
    window.__leanPrintedSheets = [];
    window.print = () => {
      const tickets = [...document.querySelectorAll('.lean-paper .kb-ticket')];
      window.__leanPrintedSheets!.push(
        tickets.map(
          (ticket) =>
            ticket.querySelector('.kb-top strong')?.textContent +
            ' · ' +
            ticket.querySelector('[role="img"]')?.getAttribute('aria-label'),
        ),
      );
    };
  });
}

// A small local PNG for the real Photo input. Draw only the practice fixture,
// leaving the application's image processing, preview and saved step intact.
export async function attachPracticeDiagram(input: Locator) {
  const data = await input.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 560;
    canvas.height = 320;
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = '#f8fafc';
    pen.fillRect(0, 0, 560, 320);
    pen.fillStyle = '#cbd5e1';
    pen.fillRect(26, 28, 508, 130);
    pen.fillStyle = '#94a3b8';
    pen.fillRect(105, 162, 350, 130);
    pen.fillStyle = '#0f172a';
    pen.font = 'bold 28px sans-serif';
    pen.fillText('Fixture', 54, 78);
    pen.fillText('Slide', 134, 260);
    pen.fillStyle = '#0049ca';
    pen.fillRect(269, 72, 22, 86);
    pen.fillRect(269, 162, 22, 86);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await input.setInputFiles({
    name: 'aligned-marks.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  });
}
