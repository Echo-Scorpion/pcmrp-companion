import { sameContext } from '../lib/remoteProtocol';
import { matchesDraft } from './bulkReceipts';
import { LeanRejection, receiptLabels, type CommandKind, type LeanCommands } from './leanCommands';
import type { UiKey } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import {
  changeKanbanRefill,
  confirmKanbanLabels,
  listKanbanCards,
  listProcedures,
  listSkillCoverage,
  readProcedure,
  readProcedureLog,
  readSkillHistory,
  recordProcedure,
  recordSkillAssessment,
  resolveProcedureRecord,
  reviewProcedure,
  saveKanbanCards,
  saveProcedureDraft,
  saveSkillTarget,
  sopAssign,
  sopOrganize,
  sopDecide,
  sopMedia,
  sopRequest,
  sopRequests,
  sopReviewers,
  sopMyFeedback,
  sopStart,
  sopUpload,
  sopWord,
  sopInsights,
  sopImpact,
  sopAccess,
  sopSetAccess,
  sopSiteTeam,
  sopSetSiteTeam,
  sopFeedbackPolicy,
  sopBrand,
  sopCapture,
  sopPair,
  sopSetBrand,
  sopSetFeedback,
  sopPost,
  sopPosts,
} from './generated/sdk.gen';
import type {
  CardsQuery,
  CardsResponse,
  ConfirmLabels,
  LeanReceipt,
  ProcedureLog,
  ProcedureLogQuery,
  ProcedureQuery,
  ProcedureRecord,
  ProcedureResponse,
  ProcedureReview,
  ProceduresQuery,
  ProceduresResponse,
  RecordAssessment,
  RefillCommand,
  ResolveRecord,
  SaveCards,
  SaveProcedure,
  SaveSkillTarget,
  ServiceContext,
  SkillHistoryQuery,
  SkillHistoryResponse,
  SkillsQuery,
  SkillsResponse,
  SopAssign,
  SopOrganize,
  SopDecision,
  SopMediaQuery,
  SopMediaResponse,
  SopRequest,
  SopRequests,
  SopRequestsQuery,
  SopReviewers,
  SopReviewersQuery,
  SopMyFeedback,
  SopMyFeedbackQuery,
  SopStart,
  SopUpload,
  SopWord,
  SopWordQuery,
  SopInsights,
  SopInsightsQuery,
  SopImpact,
  SopImpactQuery,
  SopAccessChange,
  SopFeedbackQuery,
  SopBrandChange,
  SopBrandPolicy,
  SopBrandQuery,
  SopCaptureQuery,
  SopCaptureView,
  SopPair,
  SopFeedbackPolicy,
  SopFeedbackChange,
  PostStatus,
  ManagePost,
  ChangePostWritable,
  SopAccessQuery,
  SopAccessReport,
  SopSiteTeam,
  SopSiteTeamChange,
  SopSiteTeamQuery,
} from './generated/types.gen';

export type LeanOwner = {
  commands: LeanCommands;
  scope?: string;
  context: ServiceContext;
  supervise: boolean;
  manageProcedures?: boolean;
  purchasing: boolean;
  procedures: boolean;
  documents?: boolean;
  superviseDocuments?: boolean;
  valid: () => boolean;
  lost: () => void;
};

const contract = { 'X-PCMRP-Contract': 'companion-v1' } as const;
type Message = { expected_context: ServiceContext };
type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Request<B, H = typeof contract> = { body: B; headers: H; signal: AbortSignal };
type Reply<R> = Promise<{ response?: Response; data?: R; error?: { error?: string } }>;
type CommandHeaders = typeof contract & { 'X-PCMRP-Command-Id': string };

const problems: Record<string, UiKey> = {
  changed_command:
    'This request was already used with different details. Refresh and review the record.',
  unlisted_tag:
    'This tag is unavailable. Choose an existing tag from Settings or ask an administrator to add it.',
  stale_lean: 'Someone changed this record. Refresh and review the latest version.',
  lean_transition: 'This action is no longer available. Refresh and check the current state.',
  lean_open_pull: 'Finish or cancel the open refill before changing this card.',
  kanban_pending: 'This card is already waiting for review. Open Reviews to check it.',
  kanban_review:
    'Ask another Kanban supervisor to review this change. Only the author can withdraw it.',
  kanban_policy:
    'Review the latest Kanban settings. Add a change note before sending a card for approval.',
  kanban_patch:
    'Check the quantities, bins and supply action for every selected card. No changes were saved.',
  kanban_quantity:
    'Enter the amount put away in the unit on the card. Use up to the amount still needed. Refresh the card if it changed.',
  kanban_supply:
    'That order line changed or no longer matches this part and unit. Check open orders again.',
  kanban_assigned:
    'Another open refill already uses that order line. Check both cards before continuing.',
  lean_not_approved: 'Choose an approved procedure or leave the procedure ID blank.',
  lean_reviewed: 'You already reviewed this revision. A different supervisor must sign next.',
  lean_check: 'Check every required entry, language and measurement. Explain any failure.',
  lean_hold: 'This operation has an open hold. Ask the station supervisor to review it.',
  lean_operation:
    'Reopen My Work to check the released job, operation number, name and assignment.',
  lean_skill_date: 'Enter an assessment date no later than today.',
  lean_skill_identity:
    'Another target uses this skill ID with a different name. Check the existing target or choose a distinct skill ID.',
  lean_skill_retraining:
    'This assessment predates the required training change. Reopen the skill and check the approval date.',
  task_calendar: 'Choose today or a later start date in the selected time zone.',
  task_duplicate:
    'This employee already has this check at one of these times. Check the dates and station before assigning it again.',
  task_changed: 'This task changed. Refresh to see who has it and what was recorded.',
  task_early: 'This check starts on its due date. Choose a task due today or earlier.',
  task_employee: 'Choose another employee with access to Procedures and any linked job.',
  task_alerts_unavailable:
    'Missed check notifications are unavailable. Ask the service owner to check the database upgrade.',
  task_revision: 'The approved revision changed. Refresh and check the assigned revision.',
  task_evidence: 'Record an observation or attach a photo of the completed work.',
  skills_link:
    'This sign-in or employee ID already belongs to another training record. Check People.',
  skills_account: 'Choose a current sign-in with Skills access or leave the record unlinked.',
  skills_archived: 'Restore this training record before making changes.',
  skills_matrix_changed:
    'The supervisor, people or skills changed. Refresh the matrix and check the selection.',
  skills_observation:
    'Record a different observation for each person. Check the evidence and try again.',
  skills_open_course:
    'Finish this person’s assigned training before recording a separate observation for the same skill.',
  skills_changed:
    'The target, assessment or approved procedure changed. Reopen the assignment and check the latest instructions.',
  skills_revision:
    'The approved procedure changed. Open the course and choose the current revision.',
  skills_preview: 'The assignment changed. Check the people and targets, then preview again.',
  skills_date: 'Choose a deadline of today or later. Plan the session on or before that date.',
  skills_self: 'Ask a different Skills supervisor to check your work.',
  skills_narrow: 'There are too many records for one view. Choose a person, station or skill.',
  skills_locked: 'No attempts remain. Ask your trainer to review the result and allow another try.',
  skills_evidence: 'Add the required signature or photo before submitting.',
  skills_answers: 'Choose one answer for every quiz question.',
  skills_file: 'This file is missing, incomplete or unreadable. Choose the original file again.',
  skills_install:
    'Course records are unavailable on this service. Ask the administrator to install the Skills update.',
  lean_missing: 'This record is unavailable. Check the ID, revision and your access.',
  sop_media: 'This file is incomplete or unreadable. Attach a supported file and save again.',
  sop_pair: 'This phone link is unavailable. Reopen the draft or make a new code.',
  sop_capture: 'The transfer is incomplete. Check your phone and try again.',
  sop_media_limit: 'Too much unfinished media. Finish an earlier upload or retry tomorrow.',
  sop_approver: 'Check the assigned reviewers. Choose a current Procedures supervisor.',
  sop_owner: 'Choose a current Procedures supervisor with access to this work, or clear the owner.',
  sop_tags: 'Add at least one procedure tag and save a new draft for review.',
  sop_unassigned:
    'This draft is on hold. Save a revision with named reviewers before approving it.',
  sop_assignee: 'Choose a current Procedures supervisor who can review this job and operation.',
  sop_team:
    'Check the colleagues in Share a draft. For ordered reviews without contributors, ask an administrator to update the service.',
  sop_stage: 'Refresh this revision. The assigned reviewers need to sign in order.',
  sop_route: 'The required reviewers changed. Reopen the draft and check its approval rules.',
  sop_site: 'Check the site folder and active members before continuing.',
  sop_transfer: 'Check both sites and preview the current approved copy again.',
  sop_order_conflict:
    'A folder with that name is already there. Pick another folder or change the name first.',
  sop_author: 'An independent reviewer must sign. Ask another supervisor to review this draft.',
  sop_author_only: 'Only the author can withdraw a draft.',
  sop_withdraw: 'Shorten the note to 1,170 characters before withdrawing this draft.',
  sop_link: 'This link needs a current approved procedure. Look it up again before saving.',
  sop_start: 'This timer belongs to another run or was already used. Refresh and check Activity.',
  sop_output: 'This Word file is too large. Print the approved copy or use fewer photos.',
  sop_insights_narrow: 'Over 3,000 entries. Choose fewer days, one station or an instruction ID.',
  sop_access_changed:
    'Reading access or affected work changed. Reload the rules and review them again.',
  sop_members: 'A reader is no longer available. Reload the rules and review the employee list.',
  sop_print: 'This procedure is for on-screen use. Ask your supervisor for a copy.',
  sop_feedback_disabled:
    'Feedback is off for this procedure. Refresh to see the latest settings. Earlier feedback is still available.',
  sop_feedback_settings:
    'Feedback settings are unavailable. Ask the service owner to update the database.',
  sop_post_disabled:
    'Visitor links are unavailable. Check the website and the current approval before sharing.',
  sop_source: 'Check the current approved document, page and revision before saving or approving.',
  sop_source_access: 'This change requires access to Documents.',
  sop_copy_install: 'This service needs the paper copy update before it can track printed sheets.',
  sop_copy_pdf: 'The PDF could not be verified. Prepare a new preview and check the pages again.',
  sop_copy_busy: 'Other files are being checked. Try issuing the copy again in a moment.',
  sop_copy_changed: 'This copy has already changed. Refresh Paper copies and check its history.',
};

export function isStaleRecord(reason: unknown) {
  return (
    reason instanceof LeanRejection &&
    reason.rulesOutPriorSave &&
    reason.localized?.label === problems.stale_lean
  );
}

function verify(owner: LeanOwner, signal: AbortSignal, revoked = false) {
  signal.throwIfAborted();
  if (revoked || !owner.valid()) {
    owner.commands.clear();
    owner.lost();
    throw new UiFailure('Your access changed. Reopen this page when your access is confirmed.');
  }
}

async function checked<R extends Envelope>(
  owner: LeanOwner,
  response: Reply<R>,
  signal: AbortSignal,
  write?: CommandKind,
): Promise<R> {
  const { data, response: result, error } = await response;
  const code = result?.status;
  verify(
    owner,
    signal,
    code === 401 ||
      code === 403 ||
      error?.error === 'context_changed' ||
      (!!data?.context && !sameContext(data.context, owner.context)),
  );
  if (code === 409) {
    const reason = error?.error ?? '';
    if (write === 'review-procedure' && (reason === 'sop_copy_busy' || reason === 'sop_output'))
      throw new LeanRejection(
        new UiFailure(
          reason === 'sop_copy_busy'
            ? 'Another file is being checked. Your draft is still saved. Try approval again in a moment.'
            : 'Could not save the approval PDF. Your draft is still saved. Check the instruction and its photos, then try again.',
        ),
        true,
      );
    const paused =
      reason === 'sop_link' &&
      write &&
      ['sop-start', 'record-procedure', 'task-start', 'task-submit'].includes(write);
    throw new LeanRejection(
      new UiFailure(
        paused
          ? 'Work paused because a linked instruction changed. Keep this screen open to retain your answers. Ask a supervisor to check the assigned revision before continuing.'
          : Object.hasOwn(problems, reason)
            ? problems[reason]
            : 'This record changed. Refresh and try again.',
      ),
      Object.hasOwn(problems, reason) &&
        !['lean_operation', 'sop_assignee', 'changed_command'].includes(reason) &&
        // Only a final assessment looks up its earlier receipt before consuming
        // the pair. Expiry on an open/check request cannot rule out a prior save.
        !(reason === 'sop_pair' && write !== 'assess' && write !== 'skills-observation') &&
        !(
          write &&
          ['record-procedure', 'sop-start'].includes(write) &&
          reason === 'lean_missing'
        ) &&
        !(write === 'sop-set-site-team' && ['lean_missing', 'sop_site'].includes(reason)) &&
        !(write === 'sop-organize' && reason === 'lean_missing') &&
        !(write?.startsWith('task-') && ['lean_missing', 'task_employee'].includes(reason)) &&
        !(write?.startsWith('skills-') && ['lean_missing', 'skills_preview'].includes(reason)),
    );
  }
  if (code === 400 || code === 422)
    throw new LeanRejection(
      new UiFailure('Check required fields, quantities, dates and image sizes.'),
      false,
    );
  if (code === 404 || code === 426)
    throw new LeanRejection(
      new UiFailure('This service does not support the selected action.'),
      false,
    );
  if (
    code !== 200 ||
    data?.contract !== 'companion-v1' ||
    !sameContext(data.context, owner.context)
  )
    throw new UiFailure(
      write
        ? 'The save could not be confirmed. Retry with the same details.'
        : 'The shared service could not load these records. Refresh to try again.',
    );
  return data;
}

function read<B extends Message, R extends Envelope>(send: (request: Request<B>) => Reply<R>) {
  return async (owner: LeanOwner, values: Omit<B, 'expected_context'>, signal: AbortSignal) => {
    verify(owner, signal);
    const body = { ...values, expected_context: owner.context } as B;
    return checked(owner, send({ headers: contract, body, signal }), signal);
  };
}

function write<B extends Message>(
  kind: CommandKind,
  send: (request: Request<B, CommandHeaders>) => Reply<LeanReceipt>,
  verifyReceipt?: (receipt: LeanReceipt, body: B) => boolean,
) {
  async function dispatch(owner: LeanOwner, encoded: string, id: string, signal: AbortSignal) {
    verify(owner, signal);
    const body: B = JSON.parse(encoded);
    const receipt = await checked(
      owner,
      send({ headers: { ...contract, 'X-PCMRP-Command-Id': id }, body, signal }),
      signal,
      kind,
    );
    if (
      typeof receipt.outcome !== 'string' ||
      !Object.hasOwn(receiptLabels, receipt.outcome) ||
      typeof receipt.reference !== 'string' ||
      !receipt.reference ||
      typeof receipt.revision !== 'string' ||
      !/^\d+$/.test(receipt.revision) ||
      (verifyReceipt && !verifyReceipt(receipt, body))
    )
      throw new UiFailure('The shared service did not return a complete receipt.');
    return receipt;
  }
  return async (
    owner: LeanOwner,
    values: Omit<B, 'expected_context'>,
    signal: AbortSignal,
    onReplay?: (receipt: LeanReceipt) => void,
  ) => {
    verify(owner, signal);
    const encoded = JSON.stringify({ ...values, expected_context: owner.context });
    if (new TextEncoder().encode(encoded).length > 256 * 1024)
      throw new UiFailure('The record exceeds 256 KB. Reduce photo sizes or split the batch.');
    return owner.commands.submit(owner, kind, encoded, signal, dispatch, onReplay);
  };
}

export { read as leanRead, write as leanWrite };

export function assessmentReceipt(
  receipt: LeanReceipt,
  body: Pick<RecordAssessment, 'employee_id' | 'skill_id' | 'expected_version'>,
) {
  return (
    receipt.outcome === 'assessed' &&
    receipt.reference === body.employee_id + '/' + body.skill_id &&
    receipt.revision === String(BigInt(body.expected_version) + 1n)
  );
}

export const lean = {
  sopAssign: write<SopAssign>('sop-assign', sopAssign),
  sopOrganize: write<SopOrganize>(
    'sop-organize',
    sopOrganize,
    (receipt, body) =>
      receipt.outcome === 'reordered' &&
      receipt.reference === body.item &&
      BigInt(receipt.revision) > 0n,
  ),
  sopDecide: write<SopDecision>('sop-decide', sopDecide),
  sopMedia: read<SopMediaQuery, SopMediaResponse>(sopMedia),
  sopRequest: write<SopRequest>('sop-request', sopRequest),
  sopRequests: read<SopRequestsQuery, SopRequests>(sopRequests),
  sopReviewers: read<SopReviewersQuery, SopReviewers>(sopReviewers),
  sopMyFeedback: read<SopMyFeedbackQuery, SopMyFeedback>(sopMyFeedback),
  sopStart: write<SopStart>('sop-start', sopStart),
  sopUpload: write<SopUpload>('sop-upload', sopUpload),
  sopWord: read<SopWordQuery, SopWord>(sopWord),
  sopInsights: read<SopInsightsQuery, SopInsights>(sopInsights),
  sopImpact: read<SopImpactQuery, SopImpact>(sopImpact),
  sopAccess: read<SopAccessQuery, SopAccessReport>(sopAccess),
  sopSiteTeam: read<SopSiteTeamQuery, SopSiteTeam>(sopSiteTeam),
  sopSetSiteTeam: write<SopSiteTeamChange>(
    'sop-set-site-team',
    sopSetSiteTeam,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === 'Site team' &&
      BigInt(receipt.revision) === BigInt(body.expected_revision) + 1n,
  ),
  sopFeedbackPolicy: read<SopFeedbackQuery, SopFeedbackPolicy>(sopFeedbackPolicy),
  sopBrand: read<SopBrandQuery, SopBrandPolicy>(sopBrand),
  sopCapture: read<SopCaptureQuery, SopCaptureView>(sopCapture),
  sopPair: write<SopPair>(
    'sop-pair',
    sopPair,
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.pair_id &&
      receipt.revision === (body.action === 'open' ? '1' : '2'),
  ),
  sopSetBrand: write<SopBrandChange>(
    'sop-set-brand',
    sopSetBrand,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === 'Brand' &&
      BigInt(receipt.revision) === BigInt(body.expected_revision) + 1n,
  ),
  sopSetFeedback: write<SopFeedbackChange>(
    'sop-set-feedback',
    sopSetFeedback,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === (body.procedure_id ?? 'Feedback') &&
      BigInt(receipt.revision) === BigInt(body.expected_revision) + 1n,
  ),
  sopPosts: read<ManagePost, PostStatus>(sopPosts),
  sopPost: write<ChangePostWritable>(
    'sop-post',
    sopPost,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === (body.procedure_id ?? 'Folder') &&
      BigInt(receipt.revision) === BigInt(body.expected_version) + 1n,
  ),
  sopSetAccess: write<SopAccessChange>(
    'sop-set-access',
    sopSetAccess,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === 'Procedures' &&
      BigInt(receipt.revision) === BigInt(body.expected_revision) + 1n,
  ),
  cards: read<CardsQuery, CardsResponse>(listKanbanCards),
  saveCards: write<SaveCards>('save-cards', saveKanbanCards),
  labels: write<ConfirmLabels>('confirm-labels', confirmKanbanLabels),
  refill: write<RefillCommand>('refill', changeKanbanRefill),
  procedures: read<ProceduresQuery, ProceduresResponse>(listProcedures),
  procedure: read<ProcedureQuery, ProcedureResponse>(readProcedure),
  log: read<ProcedureLogQuery, ProcedureLog>(readProcedureLog),
  saveProcedure: write<SaveProcedure>('save-procedure', saveProcedureDraft, matchesDraft),
  review: write<ProcedureReview>('review-procedure', reviewProcedure),
  record: write<ProcedureRecord>(
    'record-procedure',
    recordProcedure,
    (receipt, body) =>
      body.action !== 'feedback' ||
      (receipt.outcome === 'recorded' && receipt.revision === body.revision),
  ),
  resolve: write<ResolveRecord>('resolve-record', resolveProcedureRecord),
  skills: read<SkillsQuery, SkillsResponse>(listSkillCoverage),
  history: read<SkillHistoryQuery, SkillHistoryResponse>(readSkillHistory),
  target: write<SaveSkillTarget>('save-target', saveSkillTarget),
  assess: write<RecordAssessment>(
    'assess',
    recordSkillAssessment,
    (receipt, body) => !body.witness_pair_id || assessmentReceipt(receipt, body),
  ),
};

export async function latestTraining(
  owner: LeanOwner,
  query: Omit<SkillHistoryQuery, 'expected_context'>,
  signal: AbortSignal,
) {
  const file: SkillHistoryResponse & { today?: string | null } = await lean.history(
    owner,
    query,
    signal,
  );
  // Older services supply their local calendar only with the matrix.
  const today =
    file.today ?? (await lean.skills(owner, { search: query.employee_id }, signal)).today;
  return { ...file, today };
}
