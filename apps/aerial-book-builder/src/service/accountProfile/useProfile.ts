import { useEffect, useRef, useState } from 'react';
import type { UiKey } from '../interfaceLanguage';
import { changeAccountProfile, getAccountProfile } from '../generated/sdk.gen';
import type { ProfileStatus, ServiceContext } from '../generated/types.gen';
import { useSessionWork } from '../sessionWork';
import {
  changeBody,
  checkedProfile,
  checkedResult,
  reasons,
  type Action,
  type Request,
} from './profile';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
type Retry = { input: Request; id: string };

export function useProfile(context: ServiceContext, area: 'users' | 'navigation') {
  const [profile, setProfile] = useState<ProfileStatus>();
  const [reading, setReading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [problem, warn] = useState<UiKey | ''>('');
  const [retry, setRetry] = useState<Retry>();
  const [version, reload] = useState(0);
  const active = useRef<AbortController | null>(null);
  const { actor_sid, instance_id } = context;
  useSessionWork(area, saving || retry ? 'pending' : null);

  useEffect(() => {
    const controller = new AbortController();
    const expected_context = { actor_sid, instance_id };
    void getAccountProfile({ headers, body: { expected_context }, signal: controller.signal })
      .then(({ data, response }) => {
        if (controller.signal.aborted) return;
        if (response?.status !== 200) throw Error();
        setProfile(checkedProfile(data, expected_context));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          warn('Profile settings are unavailable. Check your sign-in and service connection.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setReading(false);
      });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [actor_sid, instance_id, version]);

  function refresh() {
    if (active.current) return;
    setProfile(undefined);
    setReading(true);
    setRetry(undefined);
    warn('');
    reload((n) => n + 1);
  }

  async function run(input: Action) {
    if (!profile || active.current || reading || (retry && retry.input !== input)) return;
    let body;
    try {
      body = changeBody(profile, input);
    } catch {
      warn('Check the email address, account and required confirmation details.');
      return;
    }
    const controller = new AbortController();
    const id = retry?.id ?? crypto.randomUUID();
    active.current = controller;
    setSaving(true);
    warn('');
    try {
      const reply = await changeAccountProfile({
        headers: { ...headers, 'X-PCMRP-Command-Id': id },
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const http = reply.response?.status;
      if (http === 403 || http === 401) {
        setProfile(undefined);
        setRetry(undefined);
        warn('This sign-in no longer has access. Reopen Companion to check your account.');
        return;
      }
      const result = checkedResult(http, reply.data ?? reply.error, context, input.action);
      setRetry(undefined);
      const status = result.status;
      if (status === 'queued' || status === 'verified' || status === 'removed') return result;
      warn(reasons[status]);
    } catch {
      if (controller.signal.aborted) return;
      // Keep only queue commands for idempotent retry. Never retain a mailbox proof.
      if (input.action === 'confirm_contact' || input.action === 'confirm_removal') {
        setProfile(undefined);
        warn('The reply was interrupted. Refresh to check what happened before trying again.');
      } else {
        setRetry({ input, id });
        warn('The reply was interrupted. Retry the same request to check whether it was queued.');
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setSaving(false);
      }
    }
  }
  return {
    profile,
    reading,
    saving,
    problem,
    retry: retry?.input,
    run,
    refresh,
    clear: () => warn(''),
  };
}
