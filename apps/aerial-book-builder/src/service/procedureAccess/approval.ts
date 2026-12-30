import type { UiText } from '../interfaceLanguage';
import { UiFailure, issueText } from '../interfaceLanguage/issue';
import type { SopApprovalPlan, SopApprovalRule, SopPerson } from '../generated/types.gen';
import { ruleError } from './rules';

export function approvalError(
  routes: SopApprovalRule[],
  eligible: SopPerson[],
  t: UiText = (key) => key,
) {
  for (const route of routes) {
    const people = route.required ?? [];
    if (people.length !== new Set(people).size)
      return t('Choose each reviewer only once per rule.');
    if (route.mode === 'any') {
      if (people.length < 2 || people.length > 8)
        return t('Choose two to eight alternate reviewers.');
    } else if (people.length > 2) return t('Choose at most two required reviewers per rule.');
    if (!route.required?.length && route.independent === false)
      return t('Choose a reviewer or require an independent signature.');
  }
  return ruleError(
    {
      groups: routes.map(({ name, folders, tags, required }) => ({
        name,
        folders,
        tags,
        members: required,
      })),
    },
    eligible,
    undefined,
    t,
  );
}

export function recommend(plan: SopApprovalPlan, existing: string[], minimum: number) {
  const people = [...new Set([...existing.filter(Boolean), ...plan.required])];
  if (people.length > 2) return null;
  const signoffs = minimum === 2 || people.length === 2 ? (2 as const) : (1 as const);
  if (people.length === 1 && signoffs === 2) people.push('');
  return { signoffs, approvers: people };
}

export function routingIssue(
  plan: SopApprovalPlan | null | undefined,
  assigned: string[],
  author: string | null,
  signers: string[] = [],
  pooled = false,
) {
  if (!plan) return;
  if (plan.missing_tag)
    return new UiFailure('Add at least one tag before saving a draft for review.');
  if (signers.length && plan.hold_unassigned && !assigned.length)
    return new UiFailure(
      'This draft is on hold. Create a revision with named reviewers before approving it.',
    );
  if (plan.required.length > 2)
    return new UiFailure(
      'More than two reviewers are required. Ask an administrator to check overlapping approval rules.',
    );
  if (plan.unavailable.length)
    return new UiFailure(
      'A required reviewer is unavailable. Check the assignment and approval rules, then create a revision with an eligible reviewer.',
    );
  const usePool = !assigned.length && !signers.length && !!plan.pools?.length;
  const roster = usePool ? (plan.candidates ?? []) : assigned;
  if (usePool && (!roster.length || !/^[a-f0-9]{64}$/.test(plan.pool_preview ?? '')))
    return new UiFailure(
      'No reviewer group can complete this draft as written. Check the required supervisor reviews or choose specific reviewers.',
    );
  if (!plan.required.every((id) => roster.includes(id)))
    return new UiFailure('Include all required reviewers in the draft.');
  const missing = plan.pools?.find((group) => !group.members.some((id) => roster.includes(id)));
  if (missing) return new UiFailure('Include a reviewer from {group}.', { group: missing.name });
  const chosen = pooled ? signers : [...roster, ...signers];
  if (plan.independent && plan.authors?.some((id) => id !== author && chosen.includes(id)))
    return new UiFailure(
      'An earlier author of this draft cannot approve it. Choose someone who has not edited it.',
    );
  if (plan.independent && author && chosen.includes(author))
    return new UiFailure('This rule requires someone other than the author to approve the draft.');
  if (
    plan.pools?.length &&
    signers.length &&
    !plan.candidates?.includes(signers[signers.length - 1])
  )
    return new UiFailure(
      'You cannot sign under the current approval rules. Check the remaining reviewers or create a new revision.',
    );
  return;
}

export function routingProblem(
  plan: SopApprovalPlan | null | undefined,
  assigned: string[],
  author: string | null,
  signers: string[] = [],
  pooled = false,
  t: UiText = (key) => key,
) {
  const issue = routingIssue(plan, assigned, author, signers, pooled);
  return issue ? issueText(issue, t) : '';
}
