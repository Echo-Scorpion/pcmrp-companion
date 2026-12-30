import { useEffect, useState } from 'react';
import { useUiText } from '../interfaceLanguage';
import type { SopRouteScope } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { readerLabels } from './rules';
import { routingProblem } from './approval';

export function useApprovalRoute(
  owner: LeanOwner,
  procedure_id: string,
  folder: string | null | undefined,
  tags: string,
  approvers: string[],
  signoffs: 1 | 2,
  previousPool = false,
) {
  const t = useUiText();
  const words = tags
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const query =
    /^[A-Z0-9][A-Z0-9._-]{0,30}$/.test(procedure_id) &&
    words.length <= 8 &&
    words.every((tag) => tag.length <= 96)
      ? JSON.stringify({
          procedure_id,
          folder: folder?.trim() || null,
          tags: words,
          ...(signoffs === 2 ? { signoffs } : {}),
        })
      : '';
  const [key, settle] = useState(query);
  useEffect(() => {
    if (key === query) return;
    const timer = setTimeout(() => settle(query), 200);
    return () => clearTimeout(timer);
  }, [key, query]);
  const active = !!query && key === query;
  const view = useLeanData(
    owner,
    lean.sopReviewers,
    { scope: active ? (JSON.parse(key) as SopRouteScope) : undefined },
    active,
  );
  const plan = active ? view.data?.route : undefined;
  const problem =
    routingProblem(plan, approvers, owner.context.actor_sid, [], false, t) ||
    (previousPool && !approvers.length && !plan?.pools?.length
      ? t('The previous group of reviewers no longer applies. Choose who must sign this revision.')
      : '');
  return {
    plan,
    poolPreview:
      !problem && !approvers.length && plan?.pools?.length ? plan.pool_preview : undefined,
    problem,
    waiting: !!query && (!active || (!view.data && !view.error)),
    error: active ? view.error : undefined,
    reload: view.reload,
    names: readerLabels(view.data?.people ?? []),
    restrictedTags: view.data?.restricted_tags,
  };
}
