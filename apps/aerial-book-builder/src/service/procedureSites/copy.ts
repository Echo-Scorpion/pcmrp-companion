import { UiFailure } from '../interfaceLanguage/issue';
import type {
  ProcedureResponse,
  SopReviewers,
  SaveProcedure,
  SopRouteScope,
} from '../generated/types.gen';
import { leanCode, leanId, leanLabel } from '../leanValues';
import { routingIssue } from '../procedureAccess/approval';
import { siteRoot, destinationFolder, copyLocations } from './site';

export type Destination = { site: string; subfolder: string; id: string; signoffs: 1 | 2 };
export class CopyApprovalProblem extends UiFailure {}
type Original = {
  procedure_id: string;
  title: string;
  folder?: string | null;
  tags?: string[];
  signoffs?: number;
};

export function copyProblem(detail: ProcedureResponse) {
  const { content, selected, current, latest } = detail;
  if (
    !current ||
    [current, selected, latest].some(
      (value) =>
        value.status !== 'approved' ||
        value.procedure_id !== content.procedure_id ||
        value.revision !== selected.revision,
    )
  )
    return 'Open the latest approved revision without a newer draft.';
  if (detail.held) return 'Resolve the job hold before copying.';
  if (content.steps.some((step) => step.link))
    return 'This instruction links to another procedure. Prepare the destination instructions separately so every link stays within its own site.';
  if (
    detail.source_snapshot ||
    detail.source_review_required ||
    detail.manual ||
    content.steps.some((step) => step.document_source)
  )
    return 'This procedure uses a controlled source. Create a new draft from Documents with the correct destination access.';
  return '';
}

export function copyScope(
  detail: ProcedureResponse,
  selection: Destination,
): SopRouteScope | undefined {
  if (copyProblem(detail)) return;
  return targetScope(detail.content, detail.selected.revision, detail.sites, selection);
}

export function targetScope(
  original: Original,
  revision: string,
  sites: string[] | null | undefined,
  selection: Destination,
): SopRouteScope | undefined {
  const id = leanCode(selection.id);
  const folder = destinationFolder(selection.site, selection.subfolder);
  if (
    !leanId.test(id) ||
    id === original.procedure_id ||
    !folder ||
    !leanLabel(folder) ||
    !copyLocations(original.folder, sites).includes(selection.site) ||
    selection.signoffs < (original.signoffs ?? 1)
  )
    return;
  return {
    procedure_id: id,
    folder,
    copy_from: { procedure_id: original.procedure_id, revision },
    tags: original.tags ?? [],
    signoffs: selection.signoffs,
  };
}

export function checkedPreview(
  detail: ProcedureResponse,
  selection: Destination,
  review: SopReviewers,
) {
  const scope = copyScope(detail, selection);
  return checkedTarget(detail.content, scope, selection, review);
}

export function checkedTarget(
  original: Original,
  scope: SopRouteScope | undefined,
  selection: Destination,
  review: SopReviewers,
) {
  const source = review.copy_preview;
  if (
    !source ||
    !scope?.copy_from ||
    !scope.folder ||
    !scope.procedure_id ||
    !review.route?.independent ||
    !review.sites?.includes(source.source_site) ||
    !review.sites.includes(source.destination_site) ||
    source.source.procedure_id !== scope.copy_from.procedure_id ||
    source.source.revision !== scope.copy_from.revision ||
    source.title !== original.title ||
    siteRoot(source.source_site) !== siteRoot(original.folder) ||
    source.destination_site !== selection.site ||
    !/^[a-f0-9]{64}$/.test(source.digest)
  )
    throw new UiFailure(
      'The approved revision or site access changed. Reopen the procedure and check both sites.',
    );
  return { source, route: review.route, id: scope.procedure_id, folder: scope.folder };
}

export function makeCopy(
  detail: ProcedureResponse,
  selection: Destination,
  review: SopReviewers,
  author: string | null,
  assigned: string[],
  reason: string,
): Omit<SaveProcedure, 'expected_context'> {
  const { source, route } = checkedPreview(detail, selection, review);
  const approval = copyApproval(selection, review.people, route, author, assigned);
  return copyDraft(detail, selection, source.digest, approval, reason);
}

export function copyApproval(
  selection: Destination,
  people: SopReviewers['people'],
  route: NonNullable<SopReviewers['route']>,
  author: string | null,
  assigned: string[],
) {
  const pool = !!route.pools?.length && !assigned.length;
  const eligible = people.filter((person) => person.sid !== author).map((person) => person.sid);
  const reviewers = pool ? (route.candidates ?? []) : assigned;
  const problem = routingIssue(route, assigned, author);
  if (problem) throw new CopyApprovalProblem(problem.label, problem.values);
  if (
    !author ||
    !reviewers.every((sid) => eligible.includes(sid)) ||
    new Set(reviewers).size < selection.signoffs ||
    (!pool && reviewers.length !== selection.signoffs)
  )
    throw new UiFailure(
      'Explain the change and select a different eligible supervisor for each signature.',
    );
  return pool ? { pool_preview: route.pool_preview } : { approvers: assigned };
}

export function copyDraft(
  detail: ProcedureResponse,
  selection: Destination,
  digest: string,
  approval: ReturnType<typeof copyApproval>,
  reason: string,
): Omit<SaveProcedure, 'expected_context'> {
  const scope = copyScope(detail, selection);
  if (!scope?.procedure_id || !scope.folder || !scope.copy_from || !/^[a-f0-9]{64}$/.test(digest))
    throw new UiFailure(
      'The approved revision or site access changed. Reopen the procedure and check both sites.',
    );
  if (!leanLabel(reason, 1200))
    throw new UiFailure('Enter a reason for review in up to 1,200 characters.');
  return {
    content: {
      ...detail.content,
      procedure_id: scope.procedure_id,
      folder: scope.folder,
      revision_note: reason.trim(),
      signoffs: selection.signoffs,
      requires_reverification: true,
    },
    expected_revision: '0',
    expected_status: null,
    site_copy: { source: scope.copy_from, reviewed: digest },
    ...(approval.approvers
      ? { approvers: approval.approvers }
      : { pool_preview: approval.pool_preview }),
  };
}
