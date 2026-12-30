import type { UiText } from '../interfaceLanguage';
import type { SopApprovalPlan, SopPerson, SopReviewers } from '../generated/types.gen';
import { recommend, routingProblem } from '../procedureAccess/approval';
import { readerLabels } from '../procedureAccess/rules';

export type ReviewPolicy = Pick<SopReviewers, 'people' | 'route'>;
type Route = { route: string; rules: string; message: string };
export type ReviewDecision = Route &
  (
    | { ready: false }
    | {
        ready: true;
        reviewerKey: string;
        approvers: string[];
        signoffs: 1 | 2;
        pool_preview?: string;
      }
  );

function validPlan(plan: SopApprovalPlan) {
  const distinct = (values: string[]) =>
    Array.isArray(values) &&
    values.every((value) => typeof value === 'string' && !!value.trim()) &&
    values.length === new Set(values).size;
  return (
    typeof plan.independent === 'boolean' &&
    distinct(plan.rules) &&
    (!!plan.rules.length || !!plan.hold_unassigned || !!plan.missing_tag) &&
    (!plan.pools ||
      (Array.isArray(plan.pools) &&
        plan.pools.every(
          (pool) => !!pool?.name && distinct(pool.members) && pool.members.length >= 2,
        ))) &&
    (!plan.candidates || distinct(plan.candidates)) &&
    distinct(plan.required) &&
    distinct(plan.unavailable)
  );
}

// Keep every existing signer. The editor's suggestion adds required people
// and can increase the quorum, but never picks an unnamed second reviewer.
export function decideReview(
  policy: ReviewPolicy,
  author: string,
  previous: SopPerson[],
  minimum: number,
  previousPool = false,
  t: UiText = (key) => key,
): ReviewDecision {
  const { people, route: plan } = policy;
  if (
    !author ||
    !Array.isArray(people) ||
    people.some((person) => !person?.sid) ||
    new Set(people.map((person) => person.sid)).size !== people.length ||
    (plan != null && !validPlan(plan)) ||
    ![1, 2].includes(minimum)
  )
    return {
      ready: false,
      message: t('Cannot verify the approval rules. Refresh before revising.'),
      route: '',
      rules: '',
    };
  const names = readerLabels(people);
  const assigned = previous.map((person) => person.sid);
  const rules = plan
    ? [...plan.rules, ...(plan.independent ? [t('Independent review')] : [])].join(' · ')
    : '';
  const required = plan?.required ?? [];
  const display = (sids: string[]) =>
    sids.map((sid) => names.get(sid) ?? t('Unavailable supervisor')).join(' ' + t('and') + ' ');
  const skip = (message: string): ReviewDecision => ({
    ready: false,
    message,
    rules,
    route: required.length ? t('Required ·') + ' ' + display(required) : '',
  });
  if (plan?.missing_tag) return skip(t('Add at least one tag to this procedure.'));
  if (previousPool && !plan?.pools?.length)
    return skip(t('The previous alternate reviewers changed. Check the individual procedure.'));
  if (plan?.pools?.length && (previousPool || !assigned.length)) {
    const problem = routingProblem(plan, [], author, [], false, t);
    if (problem) return skip(problem);
    const options = plan.candidates ?? [];
    if (!plan.pool_preview || options.length < minimum || options.some((sid) => !names.has(sid)))
      return skip(t('Check the available alternate reviewers in the individual procedure.'));
    return {
      ready: true,
      rules,
      approvers: [],
      signoffs: minimum === 2 ? 2 : 1,
      pool_preview: plan.pool_preview,
      route:
        (minimum === 2 ? t('Two signatures') : t('One signature')) +
        ' · ' +
        options.map((sid) => names.get(sid)).join(', '),
      message: t('Each approval rule must be met.'),
      reviewerKey: JSON.stringify([
        author,
        minimum,
        assigned,
        plan.pool_preview,
        options,
        options.map((id) => names.get(id)),
        plan.rules,
        plan.pools,
        !!plan.independent,
      ]),
    };
  }
  if (plan?.hold_unassigned && !assigned.length && !required.length)
    return skip(t('This draft would be on hold. Choose reviewers in the individual procedure.'));
  if (
    assigned.length &&
    (assigned.length !== minimum || new Set(assigned).size !== assigned.length)
  )
    return skip(t('Check the assigned reviewers in the individual procedure.'));
  const problem = routingProblem(plan, [...assigned, ...required], author, [], false, t);
  if (problem) return skip(problem);
  if ([...assigned, ...required].some((id) => !names.has(id)))
    return skip(
      t('A reviewer is unavailable. Choose a current supervisor in the individual procedure.'),
    );
  const next = plan
    ? recommend(plan, assigned, minimum)
    : { signoffs: minimum === 2 ? (2 as const) : (1 as const), approvers: assigned };
  if (!next)
    return skip(
      t(
        'Keeping the previous reviewers would require more than two signatures. Review this procedure separately.',
      ),
    );
  if (next.approvers.some((id) => !id))
    return skip(
      t('A second reviewer must be chosen. Open the individual procedure to choose one.'),
    );
  if (people.filter((person) => !plan?.independent || person.sid !== author).length < next.signoffs)
    return skip(
      t(
        'Too few eligible supervisors are available. Ask an administrator to check the review rules.',
      ),
    );
  const route = next.approvers.length
    ? display(next.approvers)
    : next.signoffs === 2
      ? t('Two supervisors')
      : t('One supervisor');
  // Bind identities and displayed names, independent of the interface language.
  const reviewerKey = JSON.stringify([
    author,
    minimum,
    assigned,
    next.approvers,
    next.approvers.map((id) => names.get(id)),
    next.signoffs,
    plan?.rules ?? [],
    required,
    !!plan?.independent,
    plan?.pools,
    !!plan?.hold_unassigned,
  ]);
  const added = next.approvers.filter((id) => !assigned.includes(id));
  const message = added.length
    ? (added.length > 1 ? t('Adds required reviewers') : t('Adds required reviewer')) +
      ' · ' +
      display(added)
    : t('Ready for review');
  return { ready: true, route, rules, reviewerKey, ...next, message };
}
