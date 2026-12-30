import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureContent } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { planOnSave, rememberSources, type LanguagePlan } from './autoTranslation';

type Request = { plans: LanguagePlan[]; owner: LeanOwner };

export function useSaveTranslations(
  owner: LeanOwner,
  draft: ProcedureContent,
  before: ProcedureContent | undefined,
  blocked: boolean,
  apply: (next: ProcedureContent) => void,
) {
  const [open, review] = useState<Request>();
  const confirmed = useRef(new Map<string, ProcedureContent>());
  const last = useRef<ProcedureContent | undefined>(undefined);
  useLayoutEffect(() => {
    rememberSources(confirmed.current, draft, before, last.current);
    last.current = draft;
  }, [draft, before]);
  const close = useCallback(() => review(undefined), []);
  const active =
    !!open &&
    !blocked &&
    owner.supervise &&
    owner.valid() &&
    open.plans[0].draft === draft &&
    owner.context.actor_sid === open.owner.context.actor_sid &&
    owner.context.instance_id === open.owner.context.instance_id;
  // A closed review must never revive if the same draft or account returns.
  if (open && !active) review(undefined);
  function intercept() {
    if (blocked || !owner.supervise || !owner.valid()) return false;
    const plans = planOnSave(draft, before, confirmed.current);
    if (!plans.length) return false;
    review({ plans, owner });
    return true;
  }
  function accept(next: ProcedureContent) {
    if (!open || !active) return;
    for (const plan of open.plans) confirmed.current.set(plan.local.language, next);
    close();
    apply(next);
  }
  return { intercept, dialog: active && open ? { ...open, close, apply: accept } : undefined };
}
