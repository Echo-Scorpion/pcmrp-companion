import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type {
  ControlledDetail,
  LeanReceipt,
  ProcedureContent,
  SaveProcedure,
  SopRouteScope,
} from '../generated/types.gen';
import { decideReview, type ReviewPolicy } from '../procedureLibrary/batchApproval';
import { contentIssue } from '../procedureWork';
import { changedManual, checkOriginal, type ManualReference } from './manual';

export type DraftChecks = {
  t?: UiText;
  author: string;
  valid: () => boolean;
  read: (source: ManualReference) => Promise<ControlledDetail>;
  reviewers: (scope: SopRouteScope) => Promise<ReviewPolicy>;
};
type Receipt = Pick<LeanReceipt, 'reference' | 'revision' | 'outcome'>;
type Save = (
  draft: Omit<SaveProcedure, 'expected_context'>,
  replay: (reply: Receipt) => void,
) => Promise<Receipt>;

export async function checkDraft(
  base: ProcedureContent,
  source: ManualReference,
  api: DraftChecks,
  signal: AbortSignal,
) {
  function live() {
    signal.throwIfAborted();
    if (!api.valid()) throw new UiFailure('Reopen Procedures to check your access.');
  }
  live();
  if (base.procedure_id !== source.code || base.steps.length !== 1)
    throw new UiFailure(changedManual);
  const detail = await api.read(source);
  live();
  checkOriginal(source, detail);
  if (detail.publication.title !== base.title) throw new UiFailure(changedManual);
  const content = { ...base, steps: [{ ...base.steps[0], document_source: source }] };
  const problem = contentIssue(content, api.t)?.message;
  if (problem) throw Error(problem);
  const policy = await api.reviewers({
    procedure_id: base.procedure_id,
    folder: base.folder ?? null,
    tags: base.tags ?? [],
  });
  live();
  const route = decideReview(policy, api.author, [], 1, false, api.t);
  if (!route.ready) throw Error(route.message);
  return { base, source, route, content: { ...content, signoffs: route.signoffs } };
}
export type CheckedDraft = Awaited<ReturnType<typeof checkDraft>>;

export async function sendDraft(
  checked: CheckedDraft,
  api: DraftChecks,
  save: Save,
  done: (id: string) => void,
  signal: AbortSignal,
) {
  const { base, source, route } = checked;
  const next = await checkDraft(base, source, api, signal);
  if (
    route.reviewerKey !== next.route.reviewerKey ||
    JSON.stringify(checked.content) !== JSON.stringify(next.content)
  )
    throw new UiFailure('The draft or its required reviewers changed. Review again.');
  const received = (reply: Receipt) => {
    if (
      reply.reference !== base.procedure_id ||
      reply.revision !== '1' ||
      reply.outcome !== 'draft'
    )
      throw new UiFailure(
        'The draft receipt did not match. Check revision history before continuing.',
      );
    done(base.procedure_id);
  };
  signal.throwIfAborted();
  const reply = await save(
    {
      content: next.content,
      expected_revision: '0',
      expected_status: null,
      ...(next.route.approvers.length ? { approvers: next.route.approvers } : {}),
      ...(next.route.pool_preview ? { pool_preview: next.route.pool_preview } : {}),
    },
    received,
  );
  signal.throwIfAborted();
  received(reply);
}
