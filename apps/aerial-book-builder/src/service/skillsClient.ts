import { UiFailure } from './interfaceLanguage/issue';
import { client } from './generated/client.gen';
import type {
  SkillsItemSave,
  SkillsManual,
  BoardChange,
  BoardStatus,
  ImpactCourse,
  LeanPhoto,
  LeanReceipt,
  ServiceContext,
  SkillCoverage,
  SkillsEmployeeDetails,
  SkillsFile,
  SkillsFileQuery,
  SkillsGroupRef,
  SkillsGroupSave,
  SkillsMatrices,
  SkillsMatricesQuery,
  SkillsMatrixSave,
  SkillsObservation,
  SkillsPair,
  SkillsRecordChange,
  SkillsRegister,
  SkillsReplacement,
  SkillsRevisionImpact,
  SkillsSessionQuery,
  SkillsSessionSave,
  SkillsSessions,
  SkillsUpload,
  SkillsWitnessQuery,
  SkillsWitnessView,
  StationPass,
  StationPasses,
  StationPassQuery,
  SkillTarget,
  TrainingEvent,
} from './generated/types.gen';
import { assessmentReceipt, leanRead, leanWrite, type LeanOwner } from './leanClient';
import type { CommandKind } from './leanCommands';

export type SkillsPerson = {
  employee_id: string;
  employee: string;
  station: string;
  shift: string;
  account_sid: string | null;
  archived: boolean;
};
export type SkillsProfile = SkillsPerson & {
  version: string;
  active_access: boolean;
  details?: SkillsEmployeeDetails | null;
  has_photo?: boolean;
};
export type SkillsPersonChange = SkillsPerson & {
  expected_version: string;
  details?: SkillsEmployeeDetails;
  photo?: LeanPhoto;
  remove_photo?: boolean;
};
export type SkillsAccount = { sid: string; name: string };
export type SkillsQuestion = { prompt: string; choices: string[]; correct?: number };
export type SkillsItem = {
  manual?: SkillsManual | null;
  skill_id: string;
  skill: string;
  level: number;
  material: string;
  check: 'self' | 'quiz' | 'trainer';
  trainer_check: boolean;
  procedure_id: string | null;
  procedure_revision: string | null;
  renew_days: number | null;
  questions: SkillsQuestion[];
};
export type SkillsCourse = {
  course_id: string;
  title: string;
  minutes: number;
  description: string;
  sections: { title: string; items: SkillsItem[] }[];
  levels: string[];
  retries: number;
  manager_name?: string | null;
  level_write_mode?: 'automatic' | 'manager_sign_off';
  unlimited_retries?: boolean;
  reopen_before_retry?: boolean;
  lock_on_failure?: boolean;
  notify_manager_on_failure?: boolean;
  reveal_answers_on_failure?: boolean;
  require_signature: boolean;
  require_photo: boolean;
  trainee_photo?: boolean;
  show_failures: boolean;
  archived: boolean;
};
export type SkillsSummary = Pick<SkillsCourse, 'title' | 'course_id' | 'minutes' | 'archived'> & {
  revision: string;
  items: number;
  completed: number;
  assignments: number;
  done: number;
  assigned_items: number;
  skill_ids: string[];
  waiting: number;
};
export type SkillsEdition = { course: SkillsCourse; revision: string };
export type SkillsGoal = {
  station: string;
  shift: string;
  skill_id: string;
  skill: string;
  level: number;
  minimum: number;
  revision: string;
};
export type SkillsGoalSave = Omit<SkillsGoal, 'revision' | 'skill'> & { expected_version: string };
export type SkillsPlan = {
  station_pass?: boolean;
  course_id: string;
  revision: string;
  employees: string[];
  due_on: string | null;
  targets_only: boolean;
  planned_on?: string | null;
  replacement?: SkillsReplacement;
  group?: SkillsGroupRef;
  matrix?: { matrix_id: string; version: string };
};
export type SkillsPreview = {
  preview: string;
  today: string;
  targets: {
    target: SkillTarget;
    previous_level: number | null;
    achieved_level: number | null;
    expires_on: string | null;
    previous_due_on: string | null;
    previous_planned_on?: string | null;
    version: string;
  }[];
  problems: string[];
};
export type SkillsFilter = {
  employee_id?: string;
  station?: string;
  shift?: string;
  skill_id?: string;
  procedure_id?: string;
};
export type SkillReview = Required<
  Pick<SkillsFilter, 'employee_id' | 'skill_id' | 'procedure_id'>
> & {
  version: string;
};
export type CourseReview = Pick<ImpactCourse, 'employee_id' | 'course_id' | 'revision' | 'code'>;
export type SkillsAssignment = Pick<
  SkillsPerson,
  'employee_id' | 'employee' | 'station' | 'shift' | 'archived'
> & {
  station_pass?: boolean;
  code: string;
  version: string;
  course_id: string;
  title: string;
  revision: string;
  due_on: string | null;
  planned_on: string | null;
  assigned_at: string;
  updated_at: string;
  done: number;
  waiting: number;
  total: number;
  locked: number;
  failure_notice?: boolean;
  cancelled: boolean;
  skill_ids: string[];
};
export type SkillsSignature = { name: string; ink: [number, number][][] };
export type SkillsResult = {
  skill_id: string;
  state: 'open' | 'waiting' | 'done' | 'locked';
  attempts: number;
  remaining: number;
  review_required?: boolean;
  corrections?: { question: number; answer: string }[];
  score: number | null;
  feedback: string | null;
  completed_on: string | null;
  expires_on: string | null;
};
export type SkillsDecision = {
  code: string;
  skill_id?: string;
  action: 'approve' | 'return' | 'retry' | 'cancel' | 'reschedule';
  expected_version: string;
  note: string;
  signature: SkillsSignature;
  due_on?: string;
  planned_on?: string | null;
};
export type SkillsSubmission = {
  code: string;
  skill_id: string;
  expected_version: string;
  confirmed: true;
  reviewed_attempt?: number;
  answers: number[];
  signature: SkillsSignature | null;
  photo: LeanPhoto | null;
  note: string | null;
};
export type SkillsEvent = {
  station_pass?: boolean;
  version: string;
  action: SkillsDecision['action'] | 'assign' | 'pass' | 'fail';
  skill_id: string | null;
  recorded_at: string;
  recorded_by: string | null;
  recorded_by_name: string | null;
  signature: SkillsSignature | null;
  note: string | null;
  score: number | null;
  answers: number[];
  photo: LeanPhoto | null;
  due_on: string | null;
  planned_on: string | null;
};
export type SkillsDetail = {
  today: string;
  assignment: SkillsAssignment;
  course: SkillsCourse;
  results: SkillsResult[];
  events: SkillsEvent[];
  earlier_submissions: SkillsEvent[];
  next_offset: number | null;
  qr: string[];
  blocked: Record<string, string>;
  own: boolean;
};
export type SkillsAudit = Omit<SkillsEvent, 'photo' | 'answers' | 'signature'> & {
  code: string;
  employee_id: string;
  signed_name: string | null;
  has_ink: boolean;
  has_photo: boolean;
  questions: number;
};
export type SkillsReport = {
  goals: SkillsGoal[];
  activity: SkillsAudit[];
  today: string;
  targets: SkillCoverage[];
  history: TrainingEvent[];
  assignments: SkillsAssignment[];
};
export type SkillsSlip = { assignment: SkillsAssignment; qr: string[] };

type Body = { expected_context: ServiceContext };
type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Problem = { default: { error: string } };
type SkillsCommand = Extract<CommandKind, `skills-${string}`>;
type SkillsRead =
  | 'witness-desk'
  | 'register'
  | 'boards'
  | 'passes'
  | 'file'
  | 'matrices'
  | 'sessions'
  | 'courses'
  | 'roster'
  | 'plan'
  | 'queue'
  | 'mine'
  | 'assignment'
  | 'report'
  | 'slips';

// Use the same generated transport, context checks, size limits and lost-reply
// recovery as the matrix. The native client admits only these exact routes.
function read<B extends object, R extends object>(route: SkillsRead) {
  return leanRead<Body & B, Envelope & R>(({ body, signal, headers }) =>
    client.post<{ 200: Envelope & R }, Problem>({
      url: '/lean/skills-' + route,
      body,
      signal,
      headers: { ...headers, 'Content-Type': 'application/json' },
    }),
  );
}
function write<B extends object>(
  kind: SkillsCommand,
  verify?: (receipt: LeanReceipt, body: B) => boolean,
) {
  return leanWrite<Body & B>(
    kind,
    ({ body, signal, headers }) =>
      client.post<{ 200: LeanReceipt }, Problem>({
        url: '/lean/' + kind,
        body,
        signal,
        headers: { ...headers, 'Content-Type': 'application/json' },
      }),
    verify,
  );
}

function verifiedAssignment(receipt: LeanReceipt, plan: SkillsPlan) {
  if (!plan.replacement && (!(plan.group || plan.matrix) || plan.targets_only)) return true;
  const codes = receipt.reference.split(',');
  const old = new Set(plan.replacement?.previous.map(({ code }) => code));
  return (
    receipt.outcome === 'saved' &&
    receipt.revision === plan.revision &&
    codes.length === plan.employees.length &&
    new Set(codes).size === codes.length &&
    codes.every((code) => /^[A-F0-9]{12}$/.test(code) && !old.has(code))
  );
}

export type MatrixAppointment = Pick<
  SkillsRecordChange,
  'employee_id' | 'skill_id' | 'expected_version' | 'planned_on' | 'clear_plan'
> & { matrix_id: string };

export const training = {
  previewAppointment: read<{ validate_only: MatrixAppointment }, SkillsRegister>('register'),
  appointment: write<{ change: MatrixAppointment; preview: string }>(
    'skills-record',
    (receipt, { change }) =>
      receipt.outcome === 'saved' &&
      receipt.reference === change.employee_id + '/' + change.skill_id &&
      receipt.revision === String(BigInt(change.expected_version) + 1n),
  ),
  witnessDesk: read<Omit<SkillsWitnessQuery, 'expected_context'>, SkillsWitnessView>(
    'witness-desk',
  ),
  pair: write<Omit<SkillsPair, 'expected_context'>>(
    'skills-pair',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.pair_id &&
      receipt.revision === (body.action === 'open' ? '1' : '2'),
  ),
  board: read<{ matrix_id: string }, BoardStatus>('boards'),
  saveItem: write<Omit<SkillsItemSave, 'expected_context'>>(
    'skills-item',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.link.skill_id &&
      receipt.revision === (body.link.procedure?.revision ?? body.link.manual?.revision),
  ),
  shareBoard: write<Omit<BoardChange, 'expected_context'>>(
    'skills-board',
    (receipt, body) =>
      receipt.reference === body.matrix_id &&
      receipt.outcome === 'saved' &&
      receipt.revision === String(BigInt(body.expected_version) + 1n),
  ),
  passes: read<Omit<StationPassQuery, 'expected_context'>, StationPasses>('passes'),
  pass: write<Omit<StationPass, 'expected_context'>>(
    'skills-pass',
    (receipt, body) =>
      receipt.reference === body.subject &&
      receipt.outcome === 'saved' &&
      receipt.revision === String(BigInt(body.expected_version) + 1n),
  ),
  file: read<Omit<SkillsFileQuery, 'expected_context'>, SkillsFile>('file'),
  upload: write<Omit<SkillsUpload, 'expected_context'>>(
    'skills-upload',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.upload_id &&
      receipt.revision === String(body.offset + atob(body.data_base64).length),
  ),
  matrices: read<Omit<SkillsMatricesQuery, 'expected_context'>, SkillsMatrices>('matrices'),
  matrix: write<Omit<SkillsMatrixSave, 'expected_context'>>(
    'skills-matrix',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.matrix_id &&
      BigInt(receipt.revision) === BigInt(body.expected_version) + 1n,
  ),
  sessions: read<Omit<SkillsSessionQuery, 'expected_context'>, SkillsSessions>('sessions'),
  saveSession: write<Omit<SkillsSessionSave, 'expected_context'>>(
    'skills-session',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.session_id &&
      receipt.revision === String(BigInt(body.expected_version) + 1n),
  ),
  group: write<Omit<SkillsGroupSave, 'expected_context'>>(
    'skills-group',
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.group_id &&
      BigInt(receipt.revision) === BigInt(body.expected_version) + 1n,
  ),
  observe: write<Omit<SkillsObservation, 'expected_context'>>(
    'skills-observation',
    assessmentReceipt,
  ),
  roster: read<object, { people: SkillsProfile[]; accounts: SkillsAccount[] }>('roster'),
  courses: read<
    { course_id?: string; manager_choices?: boolean },
    {
      today: string;
      managers?: string[];
      catalog: SkillsSummary[];
      selected: SkillsEdition | null;
      skills: SkillTarget[];
    }
  >('courses'),
  plan: read<SkillsPlan, SkillsPreview>('plan'),
  queue: read<
    SkillsFilter & { course_id?: string; impact_revision?: string },
    { today: string; assignments: SkillsAssignment[]; impact?: SkillsRevisionImpact[] }
  >('queue'),
  mine: read<
    object,
    { today: string; linked: boolean; assignments: SkillsAssignment[]; targets: SkillCoverage[] }
  >('mine'),
  assignment: read<{ code: string; review: boolean; offset?: number }, SkillsDetail>('assignment'),
  report: read<SkillsFilter, SkillsReport>('report'),
  slips: read<{ codes: string[] }, { slips: SkillsSlip[] }>('slips'),
  people: write<{ people: SkillsPersonChange[] }>('skills-people'),
  course: write<{ course: SkillsCourse; expected_version: string }>('skills-course'),
  assign: write<SkillsPlan & { preview: string; replace_individual_plans?: boolean }>(
    'skills-assign',
    verifiedAssignment,
  ),
  submit: write<SkillsSubmission>('skills-submit'),
  goal: write<SkillsGoalSave>('skills-goal'),
  decide: write<SkillsDecision>('skills-check'),
};

// The matrix search uses substrings. The report accepts exact IDs and reads
// current coverage, including a target that has since been archived.
export async function readSkillReview(owner: LeanOwner, linked: SkillReview, signal: AbortSignal) {
  if (!owner.supervise) throw new UiFailure('Ask a Skills supervisor to review this record.');
  const { employee_id, skill_id, procedure_id, version } = linked;
  const { targets } = await training.report(owner, { employee_id, skill_id, procedure_id }, signal);
  const row = targets.length === 1 ? targets[0] : undefined;
  if (
    !row ||
    row.target.employee_id !== employee_id ||
    row.target.skill_id !== skill_id ||
    row.target.procedure_id !== procedure_id ||
    row.target.archived ||
    row.version !== version
  )
    throw new UiFailure('This skill record changed. Refresh the follow-up list in Procedures.');
  return row;
}

export async function readLesson(
  owner: LeanOwner,
  query: { code: string; review: boolean; offset?: number; expected?: CourseReview },
  signal: AbortSignal,
) {
  const { expected, code, review, offset } = query;
  if ((review && !owner.supervise) || (expected && (!review || expected.code !== code)))
    throw new UiFailure('Ask a Skills supervisor to review this assignment.');
  const detail = await training.assignment(owner, { code, review, offset }, signal);
  const { assignment, course } = detail;
  if (
    assignment.code !== code ||
    course.course_id !== assignment.course_id ||
    (expected &&
      (assignment.employee_id !== expected.employee_id ||
        assignment.course_id !== expected.course_id ||
        assignment.revision !== expected.revision))
  )
    throw new UiFailure('The assignment does not match. Reopen it from Skills or Procedures.');
  return detail;
}
