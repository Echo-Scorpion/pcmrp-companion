import type {
  ProcedureResponse,
  ProceduresResponse,
  ProcedureSummary,
  SkillCoverage,
  SopCopyItem,
  SopImpact,
  SopPlacement,
} from '../../src/service/generated/types.gen';
import { leanGuideHandler } from './leanGuideFixture';

export const blueCopy = 'P1234567890ABCDEF00004B17';
export const redCopy = 'P1234567890ABCDEF00004B71';
export const withdrawalNote =
  'Removed both English pages of revision 2 from the blue clipboard beside the Bay 4 gauge. Returned them to document control.';
export const visitTime = '2027-04-05T13:30:00Z';
const child = { procedure_id: 'INS-10', revision: '3' };
const parent = {
  procedure_id: 'ASSEMBLY-2',
  revision: '5',
  title: 'Fit the panel',
  station: 'Bay 8',
};
const conflict = { status: 409, data: { error: 'stale_lean' } };

function issued(copy_id: string, location: string): SopCopyItem {
  return {
    copy_id,
    location,
    procedure_id: child.procedure_id,
    revision: '2',
    current: '3',
    title: 'Verify clip spacing',
    status: 'issued',
    held: false,
    replace: true,
    version: '1',
    language: 'en',
    pages: 2,
    size: 13000,
    paper: { orientation: 'portrait', steps_per_page: 1 },
    sha256: (copy_id === blueCopy ? 'a' : 'b').repeat(64),
    events: [
      {
        version: '1',
        action: 'issued',
        actor: 'Robin Lane',
        at: '2026-12-01T12:00:00Z',
        note: null,
      },
    ],
  };
}

function impact(copies: SopCopyItem[]): Omit<SopImpact, 'contract' | 'context'> {
  const task = {
    station: 'Bay 4',
    revision: '2',
    operation: 'Inspect',
    job: 'J-55',
    held: false,
    recheck: false,
    zone: 'America/Chicago' as const,
  };
  const training: SkillCoverage = {
    target: {
      employee: 'Ari Chen',
      employee_id: 'E-1',
      station: 'Bay 4',
      shift: 'Morning',
      skill_id: 'JIG',
      skill: 'Set the jig',
      level: 3,
      procedure_id: child.procedure_id,
    },
    level: 3,
    version: '2',
    current_revision: '3',
    assessed_revision: '2',
    assessed_on: '2026-12-01',
    expires_on: null,
    gaps: ['reverify'],
    reverify_since: '3',
  };
  return {
    ...child,
    current: '3',
    status: 'approved',
    requires_reverification: true,
    now: visitTime,
    more: [],
    parents: [{ ...parent, status: 'approved', references: ['2'] }],
    copies: copies.flatMap(({ copy_id, procedure_id, revision, location, language, status }) =>
      status === 'withdrawn'
        ? []
        : [{ copy_id, procedure_id, revision, location, language, status }],
    ),
    tasks: [
      {
        ...task,
        task_id: 'T0022334455667788',
        worker: 'Morgan Lake',
        operation_id: 2,
        missed: true,
        was_started: false,
        due_on: '2027-04-04',
        due_at: '2027-04-04T14:00:00Z',
      },
      {
        ...task,
        task_id: 'T0022334455667799',
        worker: 'Jo Park',
        operation_id: 3,
        missed: false,
        was_started: true,
        due_on: '2027-04-05',
        due_at: '2027-04-05T19:00:00Z',
      },
    ],
    training: [
      training,
      {
        ...training,
        target: { ...training.target, skill: 'Measure the gap', skill_id: 'GAP' },
        assessed_revision: '3',
        assessed_on: '2027-04-02',
        gaps: [],
        reverify_since: null,
      },
    ],
    courses: [
      {
        employee: 'Ari Chen',
        employee_id: 'E-1',
        title: 'Start a shift at Bay 4',
        course_id: 'BAY-4',
        revision: '1',
        due_on: '2027-04-09',
        code: '0041A1B2C303',
      },
    ],
  };
}

function assembly(summary: ProcedureSummary): ProcedureSummary {
  return {
    ...summary,
    ...parent,
    part_number: 'PANEL-1',
    operation: 'Fit',
    languages: ['en'],
    requires_reverification: false,
    revision_note: 'Refer to the clip check before fitting the panel.',
    changed_at: '2026-12-03T16:00:00Z',
  };
}

function selectRevision(detail: ProcedureResponse, isParent: boolean, revision?: string) {
  const previous: ProcedureSummary = {
    ...detail.selected,
    revision: '2',
    languages: ['en'],
    requires_reverification: false,
    revision_note: 'Add the gap check.',
    changed_at: '2026-11-30T16:00:00Z',
  };
  detail.history.push(previous);
  if (isParent) {
    const summary = assembly(detail.selected);
    detail.current = detail.latest = detail.selected = summary;
    detail.history = [summary];
    detail.links_changed = [child];
    detail.content = {
      procedure_id: parent.procedure_id,
      station: parent.station,
      title: parent.title,
      part_number: summary.part_number,
      operation: summary.operation,
      revision_note: summary.revision_note,
      signoffs: 1,
      requires_reverification: false,
      language: 'en',
      steps: [
        {
          title: 'Check the clip before fitting',
          instruction: 'Read the linked clip check before fitting the panel.',
          expected: 'The correct clip is ready.',
          link: { procedure_id: child.procedure_id, revision: '2' },
        },
      ],
    };
  } else if (revision === '2') {
    detail.selected = previous;
    detail.content.revision_note = previous.revision_note;
    detail.content.requires_reverification = false;
    detail.content.translations = [];
    detail.content.steps[1].instruction = 'Measure the clip gap.';
  }
}

// The practice visit is a separate event from opening the confirmation panel.
// No PDF, file, printer or real service is involved in this lesson.
export function revisionPractice() {
  const base = leanGuideHandler();
  const posted = issued(blueCopy, 'Bay 4 · Blue clipboard');
  posted.status = 'placed';
  posted.version = '2';
  posted.events.push({
    version: '2',
    action: 'placed',
    actor: 'Sam Park',
    at: '2026-12-01T12:30:00Z',
    note: 'Both pages posted beside the gauge.',
  });
  const copies = [posted, issued(redCopy, 'Bay 4 · Red binder')];
  const writes: string[] = [];
  const lookups: string[] = [];
  let takenDown = false;
  function handle(path: string, raw: string, command?: string): { status: number; data: unknown } {
    const query = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context: query.expected_context, ...data }),
    });
    if (path === '/lean/sop-placement') {
      const body: SopPlacement = query;
      if (
        !command ||
        !takenDown ||
        posted.status !== 'placed' ||
        body.action !== 'withdrawn' ||
        body.procedure_id !== posted.procedure_id ||
        body.revision !== posted.revision ||
        body.copy_id !== posted.copy_id ||
        body.expected_version !== posted.version ||
        body.note !== withdrawalNote
      )
        return conflict;
      posted.status = 'withdrawn';
      posted.version = '3';
      posted.events.push({
        version: '3',
        action: 'withdrawn',
        actor: 'Robin Lane',
        at: visitTime,
        note: body.note,
      });
      writes.push(body.copy_id);
      return reply({
        outcome: 'sop_withdrawn',
        reference: posted.copy_id,
        revision: posted.version,
      });
    }
    if (command) return conflict;
    const search: string = (query.search ?? '').toLowerCase();
    if (path === '/lean/sop-impact') {
      return query.procedure_id === child.procedure_id && query.revision === child.revision
        ? reply(impact(copies))
        : conflict;
    }
    if (path === '/lean/sop-copies') {
      lookups.push(query.search);
      return reply({
        items: copies.filter(
          (item) =>
            (item.status !== 'withdrawn' || query.include_withdrawn) &&
            (!query.replacements || (item.replace && item.status !== 'withdrawn')) &&
            [item.copy_id, item.procedure_id, item.title, item.location].some((value) =>
              value.toLowerCase().includes(search),
            ),
        ),
        next_offset: null,
      });
    }
    if (path === '/lean/procedures') {
      const response = base(path, raw);
      const list = response.data as unknown as ProceduresResponse;
      const current = list.items[0];
      list.items = [current, assembly(current)].filter((item) =>
        [item.procedure_id, item.title, item.station].some((value) =>
          value.toLowerCase().includes(search),
        ),
      );
      return response;
    }
    if (path === '/lean/procedure') {
      const isParent = query.procedure_id === parent.procedure_id;
      if (
        isParent
          ? query.revision && query.revision !== parent.revision
          : query.procedure_id !== child.procedure_id ||
            (query.revision && !['2', '3'].includes(query.revision))
      )
        return conflict;
      const response = base(path, JSON.stringify({ ...query, ...child }));
      selectRevision(response.data as unknown as ProcedureResponse, isParent, query.revision);
      return response;
    }
    return base(path, raw);
  }
  return {
    handle,
    lookups,
    writes,
    confirmTakenDown: () => {
      takenDown = true;
    },
  };
}
