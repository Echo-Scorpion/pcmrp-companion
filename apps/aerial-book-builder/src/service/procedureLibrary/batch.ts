import { formatUi, issueText, UiFailure } from '../interfaceLanguage/issue';
import type { UiText } from '../interfaceLanguage';
import type {
  LeanReceipt,
  ProcedureResponse,
  ProcedureSummary,
  SaveProcedure,
  SopRouteScope,
} from '../generated/types.gen';
import { LeanRejection } from '../leanCommands';
import { matchesDraft } from '../bulkReceipts';
import { decideReview, type ReviewDecision, type ReviewPolicy } from './batchApproval';
import { readerLabels } from '../procedureAccess/rules';
import type { Patch } from './catalog';
import { applyDetails, checkSelection, type DisplayChange } from './batchDetails';
import { needsSourceReview } from '../instructionSourceTools';
import { siteRoot } from '../procedureSites/site';

export type BatchChecks = {
  t?: UiText;
  author: string;
  read: (row: ProcedureSummary) => Promise<ProcedureResponse>;
  reviewers: (scope: SopRouteScope) => Promise<ReviewPolicy>;
};
export type Reply = Pick<LeanReceipt, 'reference' | 'revision' | 'outcome'>;
export type Save = (
  draft: Omit<SaveProcedure, 'expected_context'>,
  onReplay: (reply: Reply) => void,
) => Promise<Reply>;
export type BatchRow = Patch &
  ReviewDecision & {
    detailsPreview?: DisplayChange[];
    training?: boolean;
    sourceSnapshot?: string | null;
  };
export type BatchResult = {
  id: string;
  target?: string;
  submitted: boolean;
  revision?: string;
  message: string;
};
type Assessment = { item: BatchRow; source?: ProcedureResponse };

function mismatch(change: Patch, source: ProcedureResponse, t: UiText) {
  const { row } = change;
  const { procedure_id: id, revision } = row;
  const { content, selected, current, latest } = source;
  if (
    selected.procedure_id !== id ||
    content.procedure_id !== id ||
    selected.status !== 'approved' ||
    selected.revision !== revision ||
    current?.revision !== revision ||
    current.procedure_id !== id ||
    current.status !== 'approved'
  )
    return t('The approved copy changed. Refresh first.');
  if (latest.procedure_id !== id || latest.revision !== revision || latest.status !== 'approved')
    return t('A newer revision already exists. Review it separately.');
  if (source.held) return t('A job check is on hold. Review the issue first.');
  if (source.held !== false) return t('Could not verify job holds. Refresh before revising.');
  if (
    needsSourceReview(source) ||
    (!source.source_snapshot && content.steps.some((step) => step.document_source))
  )
    return t('Check document access and current originals in the individual procedure.');
  if (source.links_changed?.length)
    return t('A linked instruction changed. Open this procedure to review it.');
  if (
    (content.folder ?? null) !== (row.folder ?? null) ||
    (content.review_on ?? null) !== (row.review_on ?? null) ||
    JSON.stringify(content.tags ?? []) !== JSON.stringify(row.tags ?? []) ||
    (content.signoffs ?? 1) !== row.signoffs
  )
    return t('The folder, tags, review date or approvals changed. Refresh first.');
}

async function assess(
  change: Patch,
  checks: BatchChecks,
  signal: AbortSignal,
): Promise<Assessment> {
  const t: UiText = checks.t ?? ((key) => key);
  const { row, fields, changes, problem } = change;
  const skip = (message: string): Assessment => ({
    item: { ...change, ready: false, route: '', rules: '', message },
  });
  if (problem || (!changes.length && !change.details && !change.ownership))
    return skip(problem || t('Already matches'));
  if (Object.keys(fields).some((field) => !['folder', 'tags', 'review_on'].includes(field)))
    return skip(
      t('Change work instructions in the individual procedure and review training needs.'),
    );
  try {
    signal.throwIfAborted();
    const source = await checks.read(row);
    signal.throwIfAborted();
    const conflict = mismatch(change, source, t);
    if (conflict) return skip(conflict);
    const details = applyDetails(row, source.content, change.details, checks.t);
    if (details.problem) return skip(details.problem);
    const current = source.accountable_owner;
    const ownership =
      change.ownership?.sid === (current?.sid ?? null) ? undefined : change.ownership;
    if (!details.changes.length && !changes.length && !ownership) return skip(t('Already matches'));
    const final = { ...details.next, ...fields };
    if (source.sites && siteRoot(final.folder) !== siteRoot(source.content.folder))
      return skip(
        t('Keep this site or open the approved procedure and choose Copy to another site.'),
      );
    const policy = await checks.reviewers({
      procedure_id: row.procedure_id,
      folder: final.folder ?? null,
      tags: final.tags ?? [],
      ...(final.signoffs === 2 ? { signoffs: 2 } : {}),
    });
    signal.throwIfAborted();
    const decision = decideReview(
      policy,
      checks.author,
      source.approvers ?? [],
      final.signoffs ?? 1,
      source.review_pool,
      t,
    );
    if (decision.ready && (current || ownership)) {
      const after = ownership ? ownership.sid : current?.sid;
      if (after && !policy.people.some((person) => person.sid === after))
        return skip(
          t('Choose a current Procedures supervisor with access to this work, or clear the owner.'),
        );
      // Pin the identities separately. Different colleagues can share a display name.
      decision.reviewerKey = JSON.stringify([decision.reviewerKey, current?.sid, after]);
      if (ownership) {
        const people =
          current && !policy.people.some((person) => person.sid === current.sid)
            ? [...policy.people, current]
            : policy.people;
        const labels = readerLabels(people);
        details.changes.push({
          label: 'Accountable owner',
          before: current ? (labels.get(current.sid) ?? current.sid) : '',
          after: after ? (labels.get(after) ?? after) : '',
        });
      }
    }
    if (decision.ready && source.handoff?.ordered) {
      if (
        decision.approvers.length !== 2 ||
        decision.approvers.some((sid, i) => source.approvers?.[i]?.sid !== sid)
      )
        return skip(t('Check the review order in the individual procedure.'));
      decision.reviewerKey = JSON.stringify(['ordered', decision.reviewerKey]);
      decision.route = t('In order ·') + ' ' + decision.route;
    }
    return {
      item: {
        ...change,
        ownership,
        ...decision,
        detailsPreview: details.changes,
        training: details.training,
        sourceSnapshot: source.source_snapshot,
      },
      source: { ...source, content: final },
    };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof LeanRejection && error.rulesOutPriorSave)
      return skip(error.localized ? issueText(error.localized, t) : error.message);
    throw error;
  }
}

export async function inspectBatch(
  changes: Patch[],
  checks: BatchChecks,
  signal: AbortSignal,
  progress?: (completed: number) => void,
) {
  const summary: BatchRow[] = [];
  checkSelection(changes.map((item) => item.row));
  for (const change of changes) {
    signal.throwIfAborted();
    const { item } = await assess(change, checks, signal);
    signal.throwIfAborted();
    summary.push(item);
    progress?.(summary.length);
  }
  return summary;
}

// Keep the reviewed order. A definite per-item rejection can be skipped.
// An interrupted or uncertain save must be recovered before any other write.
export async function submitBatch(
  batch: BatchRow[],
  reason: string,
  checks: BatchChecks,
  save: Save,
  report: (result: BatchResult) => void,
  signal: AbortSignal,
) {
  const t: UiText = checks.t ?? ((key) => key);
  const note = reason.trim();
  checkSelection(batch.map((item) => item.row));
  if (!note || note.length > 1200)
    throw new UiFailure('Enter a reason for review in up to 1,200 characters.');
  for (const item of batch) {
    if (!item.ready) continue;
    const { item: checked, source } = await assess(item, checks, signal);
    signal.throwIfAborted();
    const id = item.row.procedure_id;
    if (
      checked.ready &&
      (checked.sourceSnapshot !== item.sourceSnapshot ||
        checked.training !== item.training ||
        JSON.stringify(checked.detailsPreview) !== JSON.stringify(item.detailsPreview))
    ) {
      report({
        id,
        submitted: false,
        message: t('The approved details or document access changed. Review this revision again.'),
      });
      continue;
    }
    if (!source || !checked.ready || checked.reviewerKey !== item.reviewerKey) {
      report({
        id,
        submitted: false,
        message: checked.ready ? t('The reviewers changed. Refresh first.') : checked.message,
      });
      continue;
    }
    const confirm = (receipt: Reply) => {
      if (
        !matchesDraft(receipt, {
          content: { procedure_id: id },
          expected_revision: item.row.revision,
        })
      )
        throw new UiFailure(
          'The receipt for {id} did not match. Check revision history before continuing.',
          { id },
        );
      report({
        id,
        submitted: true,
        revision: receipt.revision,
        message: formatUi(t('Revision {revision} sent for review'), { revision: receipt.revision }),
      });
    };
    let reply: Reply;
    try {
      reply = await save(
        {
          // Only a new title or work station triggers reassessment. Preserve
          // prior training for catalog and paper changes.
          content: {
            ...source.content,
            revision_note: note,
            signoffs: checked.signoffs,
            requires_reverification: checked.training === true,
          },
          expected_revision: item.row.revision,
          expected_status: 'approved',
          expect_no_holds: true,
          ...(checked.ownership ? { accountable_owner: checked.ownership } : {}),
          ...(checked.sourceSnapshot ? { expected_source_snapshot: checked.sourceSnapshot } : {}),
          // Keep the selected order, leaving the previous revision's
          // supervisor conversation in its history.
          ...(source.handoff ? { handoff: source.handoff.ordered ? { ordered: true } : {} } : {}),
          ...(checked.approvers.length ? { approvers: checked.approvers } : {}),
          ...(checked.pool_preview ? { pool_preview: checked.pool_preview } : {}),
        },
        confirm,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof LeanRejection && error.rulesOutPriorSave)) throw error;
      report({
        id,
        submitted: false,
        message: error.localized ? issueText(error.localized, t) : error.message,
      });
      continue;
    }
    confirm(reply);
  }
}
