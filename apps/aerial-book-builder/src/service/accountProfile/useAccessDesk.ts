import { useEffect, useRef, useState } from 'react';
import { readWorkRequests, reviewWorkRequest } from '../generated/sdk.gen';
import type {
  ServiceContext,
  WorkDecision,
  WorkDecisionResult,
  WorkRequests,
} from '../generated/types.gen';
import { useSessionWork } from '../sessionWork';
import type { UiKey } from '../interfaceLanguage';
import { checkedDesk, checkedOutcome } from './entry';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const changed = 'Access requests changed. Refresh and review the latest list.';
const lost = 'The reply was interrupted. Retry the same request to check whether it was queued.';
const unavailable = 'Profile settings are unavailable. Check your sign-in and service connection.';
const advice = {
  unavailable: 'This change is unavailable. Check the account and contact with an administrator.',
  stale_request: changed,
  stale_policy: changed,
  changed_command: changed,
  taken: 'An invitation is already pending or this address is in use.',
  duplicate_username: 'Username in use. Choose another.',
} as const;
const success = {
  invited: 'Employee invitation queued.',
  configured: 'Work domains saved.',
  withdrawn: 'Invitation withdrawn.',
  declined: 'Request declined.',
} as const satisfies Partial<Record<WorkDecisionResult['status'], UiKey>>;
export type Decision = Omit<WorkDecision, 'expected_context' | 'expected_revision'>;
type Submission = { id: string; body: WorkDecision };

export function useAccessDesk({ instance_id, actor_sid }: ServiceContext) {
  const [list, show] = useState<WorkRequests>();
  const [offset, page] = useState(0);
  const [revision, reload] = useState(0);
  const [reading, read] = useState(true);
  const [problem, warn] = useState<UiKey>();
  const [notice, announce] = useState<UiKey>();
  const [busy, wait] = useState(false);
  const [missed, retry] = useState<Submission>();
  const active = useRef<AbortController>(null);
  useSessionWork('users', busy || missed ? 'pending' : null);

  useEffect(() => {
    const controller = new AbortController();
    const expected_context = { instance_id, actor_sid };
    void readWorkRequests({
      headers,
      body: { expected_context, offset },
      signal: controller.signal,
    })
      .then((reply) => {
        if (controller.signal.aborted) return;
        if (reply.response?.status !== 200) throw Error();
        show(checkedDesk(reply.data, expected_context, offset));
      })
      .catch(() => {
        if (!controller.signal.aborted) warn(unavailable);
      })
      .finally(() => {
        if (!controller.signal.aborted) read(false);
      });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [revision, offset, instance_id, actor_sid]);

  function clear() {
    if (active.current || missed) return;
    warn(undefined);
    announce(undefined);
  }
  function refresh(next = 0, note?: UiKey) {
    if (active.current) return;
    page(next);
    reload((n) => n + 1);
    read(true);
    show(undefined);
    retry(undefined);
    warn(undefined);
    announce(note);
  }
  async function submit(change?: Decision) {
    if (!list || active.current || reading || !!change === !!missed) return false;
    const request = missed ?? {
      id: crypto.randomUUID(),
      body: { ...change!, expected_context: list.context, expected_revision: list.revision },
    };
    const controller = new AbortController();
    active.current = controller;
    wait(true);
    warn(undefined);
    announce(undefined);
    let note: UiKey | undefined;
    try {
      const response = await reviewWorkRequest({
        headers: { ...headers, 'X-PCMRP-Command-Id': request.id },
        body: request.body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return false;
      const status = response.response?.status;
      if (status === 403 || status === 401) {
        show(undefined);
        retry(undefined);
        warn('This sign-in no longer has access. Reopen Companion to check your account.');
        return false;
      }
      const result = checkedOutcome(status, response.data ?? response.error, request.body);
      retry(undefined);
      if (result in advice) {
        warn(advice[result as keyof typeof advice]);
        return false;
      }
      note = success[result as keyof typeof success];
      return true;
    } catch {
      if (!controller.signal.aborted) {
        retry(request);
        warn(lost);
      }
      return false;
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        wait(false);
        if (note) refresh(0, note);
      }
    }
  }
  return {
    list,
    initial: revision === 0,
    reading,
    notice,
    problem,
    busy,
    offset,
    missed,
    refresh,
    clear,
    submit,
  };
}
