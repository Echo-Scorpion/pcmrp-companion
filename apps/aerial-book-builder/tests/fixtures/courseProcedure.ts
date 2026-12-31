import { expect, type Page } from '@playwright/test';
import type {
  ProcedureContent,
  ProcedureQuery,
  ProcedureResponse,
  ProcedureReview,
  ProcedureSummary,
  RecordAssessment,
  SaveProcedure,
  ServiceContext,
  SkillCoverage,
  TrainingEvent,
} from '../../src/service/generated/types.gen';
import { operator, supervisor, taskFixture } from '../e2e/taskGuideFixture';

const author = { sid: 'S-1-5-21-1-2-3-2015', name: 'Morgan Park' };
const people = { author, reviewer: supervisor, worker: operator };
type Role = keyof typeof people;
const today = '2027-03-12';
const now = today + 'T14:30:00Z';
const previous: ProcedureContent = {
  procedure_id: 'INS-10',
  title: 'Verify clip spacing',
  station: 'Bay 4',
  part_number: 'CLIP-24',
  operation: 'Inspect',
  revision_note: 'Check the part number before using the gauge.',
  language: 'en',
  requires_reverification: false,
  signoffs: 1,
  steps: [
    {
      title: 'Match the clip',
      instruction: 'Check the bin label and measure the clip.',
      expected: 'The label reads CLIP-24. The gap is 12 to 14 mm.',
      warning: 'Set aside any unmarked part.',
    },
  ],
};

function summary(content: ProcedureContent, revision: string): ProcedureSummary {
  const approved = revision === '2';
  return {
    procedure_id: content.procedure_id,
    title: content.title,
    station: content.station,
    part_number: content.part_number ?? null,
    operation: content.operation ?? null,
    revision_note: content.revision_note,
    requires_reverification: content.requires_reverification,
    signoffs: content.signoffs ?? 1,
    languages: [content.language],
    status: approved ? 'approved' : 'draft',
    approvals: approved ? 1 : 0,
    changed_at: approved ? '2027-02-22T15:00:00Z' : now,
    revision,
  };
}

// The editor, reviewer, assessor and task form all read back the same saved steps.
// The standard task fixture supplies the station QR grid and check/hold history.
function trainingCase() {
  const tasks = taskFixture();
  const writes: string[] = [];
  const original = summary(previous, '2');
  let latest = original;
  let current = original;
  let content = previous;
  const reviews: ProcedureResponse['reviews'] = [];
  const target = {
    employee_id: 'E-18',
    employee: operator.name,
    station: previous.station,
    shift: 'Day',
    skill_id: 'GAUGE',
    skill: 'Inspection',
    level: 3,
    procedure_id: previous.procedure_id,
  };
  const events: TrainingEvent[] = [
    {
      version: '2',
      target,
      recorded_at: '2027-03-01T14:00:00Z',
      recorded_by: supervisor.sid,
      recorded_by_name: supervisor.name,
      assessment: {
        level: 3,
        assessed_on: '2027-03-01',
        procedure_id: target.procedure_id,
        procedure_revision: original.revision,
        evidence: 'Observed on fixture A.',
        kind: 'observed',
      },
    },
  ];

  function handle(path: string, raw: string, commandId?: string) {
    const body = JSON.parse(raw) as { expected_context: ServiceContext };
    const context = body.expected_context;
    const actor = Object.values(people).find((person) => person.sid === context.actor_sid);
    const forbidden = { status: 403, data: { error: 'forbidden' } };
    const stale = { status: 409, data: { error: 'stale_lean' } };
    if (!actor) return forbidden;
    const reply = (data: object) => ({
      status: 200,
      data: structuredClone({ contract: 'companion-v1', context, ...data }),
    });
    if (commandId) writes.push(actor.name + ' ' + path);
    if (path.startsWith('/lean/task-') || path === '/lean/resolve-record') {
      if (current.revision !== '3' || actor === author) return forbidden;
      return tasks.handle(path, raw, commandId);
    }

    switch (path) {
      case '/lean/procedures': {
        const { show } = body as typeof body & { show?: string };
        const items =
          show === 'mine'
            ? actor === supervisor && latest.status === 'draft'
              ? [latest]
              : []
            : [actor === operator || show === 'approved' ? current : latest];
        return reply({ items, next_offset: null });
      }
      case '/lean/sop-reviewers':
        return actor === operator ? forbidden : reply({ people: [author, supervisor] });
      case '/lean/procedure': {
        const query = body as ProcedureQuery;
        const revision = query.revision ?? current.revision;
        const selected = revision === original.revision ? original : latest;
        if (query.procedure_id !== selected.procedure_id || revision !== selected.revision)
          return stale;
        if (actor === operator && selected.status !== 'approved') return forbidden;
        const { grid } = tasks.handle(path, raw).data as ProcedureResponse;
        const isOriginal = selected === original;
        const visible = actor === operator ? current : latest;
        return reply({
          selected,
          latest: visible,
          current,
          grid,
          content: isOriginal ? previous : content,
          author: author.sid,
          author_name: author.name,
          approvers: isOriginal ? [] : [supervisor],
          reviews: isOriginal ? [] : reviews,
          history: visible === original ? [original] : [visible, original],
          next_offset: null,
          held: false,
        });
      }
      case '/lean/save-procedure': {
        if (actor !== author) return forbidden;
        const save = body as SaveProcedure & { approvers?: string[] };
        const draft = save.content;
        const [setup, measurement] = draft.steps;
        const example = setup as typeof setup & {
          photo_role?: string;
          fields?: { text: string }[];
        };
        const check = measurement?.check;
        if (
          !commandId ||
          latest !== original ||
          save.expected_revision !== original.revision ||
          save.expected_status !== 'approved' ||
          draft.procedure_id !== previous.procedure_id ||
          draft.station !== previous.station ||
          draft.operation !== previous.operation ||
          !draft.revision_note ||
          !draft.requires_reverification ||
          draft.signoffs !== 1 ||
          save.approvers?.length !== 1 ||
          save.approvers[0] !== supervisor.sid ||
          draft.steps.length !== 2 ||
          !setup?.photo?.data ||
          !setup.photo.alt ||
          setup.check ||
          example.photo_role !== 'good' ||
          !example.fields?.[0]?.text ||
          measurement.title !== 'Measure the spacing' ||
          !measurement.warning ||
          check?.kind !== 'measure' ||
          check.minimum !== '12' ||
          check.maximum !== '14' ||
          check.unit !== 'mm'
        )
          return stale;
        content = draft;
        latest = summary(content, '3');
        return reply({
          outcome: 'draft',
          revision: latest.revision,
          reference: latest.procedure_id,
        });
      }
      case '/lean/review-procedure': {
        if (actor !== supervisor) return forbidden;
        const review = body as ProcedureReview;
        if (
          !commandId ||
          latest.status !== 'draft' ||
          review.procedure_id !== latest.procedure_id ||
          review.revision !== latest.revision ||
          review.decision !== 'approve' ||
          !review.note?.trim() ||
          review.reviewed_languages.join() !== content.language
        )
          return stale;
        latest.status = 'approved';
        latest.approvals = 1;
        current = latest;
        reviews.push({
          reviewer: actor.sid,
          reviewer_name: actor.name,
          decision: 'approved',
          reviewed_at: now,
          note: review.note,
        });
        return reply({
          outcome: 'approved',
          revision: current.revision,
          reference: current.procedure_id,
        });
      }
    }

    if (actor !== supervisor) return forbidden;
    const last = events[0];
    const assessment = last.assessment!;
    const recheck =
      current.requires_reverification && current.revision !== assessment.procedure_revision;
    switch (path) {
      case '/lean/skills': {
        const row: SkillCoverage = {
          target,
          version: last.version,
          level: assessment.level,
          assessed_on: assessment.assessed_on,
          assessed_revision: assessment.procedure_revision ?? null,
          expires_on: null,
          current_revision: current.revision,
          reverify_since: current.requires_reverification ? current.revision : null,
          reverify_on: current.requires_reverification ? today : null,
          gaps: recheck ? ['reverify'] : [],
        };
        return reply({ items: [row], today, next_offset: null });
      }
      case '/lean/skill-history':
        return reply({ events, today, next_offset: null });
      case '/lean/assess': {
        const {
          assessment: evidence,
          employee_id,
          skill_id,
          expected_version,
        } = body as RecordAssessment;
        if (
          !commandId ||
          !recheck ||
          expected_version !== last.version ||
          employee_id !== target.employee_id ||
          skill_id !== target.skill_id ||
          evidence.procedure_id !== current.procedure_id ||
          evidence.procedure_revision !== current.revision ||
          evidence.level !== 3 ||
          evidence.kind !== 'observed' ||
          !evidence.evidence.trim() ||
          evidence.assessed_on !== today
        )
          return stale;
        events.unshift({
          target,
          version: '3',
          recorded_at: now,
          recorded_by: actor.sid,
          recorded_by_name: actor.name,
          assessment: evidence,
        });
        return reply({
          outcome: 'assessed',
          revision: '3',
          reference: employee_id + '/' + skill_id,
        });
      }
      default:
        return { status: 404, data: { error: 'unknown_route' } };
    }
  }

  return { handle, writes };
}

export async function procedurePractice(page: Page) {
  const { handle, writes } = trainingCase();
  await page.clock.setFixedTime(new Date(now));
  await page.exposeFunction('__leanService', handle);
  await page.addInitScript(({ author, reviewer, worker }) => {
    // Apply the employee after the shared test bootstrap, before the app reads access.
    document.addEventListener(
      'readystatechange',
      () => {
        const role = new URL(location.href).searchParams.get('practice');
        const person = role === 'author' ? author : role === 'reviewer' ? reviewer : worker;
        window.__inventoryScenario.role = 'Operator';
        window.__serviceContext = { actor_sid: person.sid };
        window.__pilotSettings = {
          revision: '1',
          settings: (['procedures', 'skills'] as const).map((system) => ({
            system,
            mode: 'pilot' as const,
            revision: '1',
            members:
              system === 'procedures' ? [author.sid, reviewer.sid, worker.sid] : [reviewer.sid],
            supervisors: system === 'procedures' ? [author.sid, reviewer.sid] : [reviewer.sid],
            changed_at: '2027-03-12T13:00:00Z',
            changed_by: reviewer.sid,
          })),
        };
      },
      { once: true },
    );
  }, people);

  async function signIn(role: Role) {
    await page.goto('/?practice=' + role);
    await expect(page.getByRole('status')).toHaveText('Connected');
    await expect(page.getByRole('navigation', { name: 'Workflows' })).toHaveAttribute(
      'data-navigation',
      'side',
    );
    expect(await page.evaluate(() => window.__serviceContext?.actor_sid)).toBe(people[role].sid);
  }
  return { signIn, writes };
}
