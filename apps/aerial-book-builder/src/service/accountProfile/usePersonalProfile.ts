import { useEffect, useRef, useState } from 'react';
import { changeAccountProfile, getAccountProfile } from '../generated/sdk.gen';
import type { PersonalView, ProfileChangeWritable, ServiceContext } from '../generated/types.gen';
import type { UiKey } from '../interfaceLanguage';
import { useSessionWork } from '../sessionWork';
import { reasons } from './profile';
import { checkedPersonal, checkedSave, personalBody, profileName } from './personal';
import { choosePhoto } from './personalPhoto';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
type Attempt = { id: string; body: ProfileChangeWritable };
const unavailable = 'Profile settings are unavailable. Check your sign-in and service connection.';
const revoked = 'This sign-in no longer has access. Reopen Companion to check your account.';
class AccessLost extends Error {}

async function current(context: ServiceContext, signal: AbortSignal) {
  const { data, response } = await getAccountProfile({
    headers,
    body: { expected_context: context, include_personal: true },
    signal,
  });
  signal.throwIfAborted();
  if (response?.status === 401 || response?.status === 403) throw new AccessLost();
  if (response?.status !== 200) throw Error();
  return checkedPersonal(data, context);
}

// This state lives only as long as the caller-keyed profile panel. Keep
// pictures, names and uncertain writes out of navigation and local storage.
export function usePersonalProfile(context: ServiceContext) {
  const { actor_sid, instance_id } = context;
  const [initial, load] = useState<PersonalView>();
  const [name, edit] = useState('');
  const [pixels, paint] = useState<string | null>(null);
  const [version, reload] = useState(0);
  const [busy, work] = useState<'reading' | 'photo' | 'saving' | ''>('reading');
  const [error, warn] = useState<UiKey | ''>('');
  const [saved, confirm] = useState(false);
  const [retry, remember] = useState<Attempt>();
  const pending = useRef<AbortController | null>(null);
  let valid = true;
  let changed = false;
  try {
    changed =
      !!initial && (profileName(name) !== initial.display_name || pixels !== initial.picture);
  } catch {
    valid = false;
  }
  const stale = error === reasons.stale_profile || error === reasons.changed_command;
  const locked = !!busy || !!retry || stale;
  const dirty = !valid || changed;
  useSessionWork('navigation', busy === 'saving' || retry ? 'pending' : dirty ? 'draft' : null);

  function show(person?: PersonalView) {
    load(person);
    edit(person?.display_name ?? '');
    paint(person?.picture ?? null);
    remember(undefined);
  }
  useEffect(() => {
    const task = new AbortController();
    pending.current = task;
    void current({ actor_sid, instance_id }, task.signal)
      .then((person) => {
        if (!task.signal.aborted) show(person);
      })
      .catch(() => {
        if (!task.signal.aborted) warn(unavailable);
      })
      .finally(() => {
        if (!task.signal.aborted) {
          pending.current = null;
          work('');
        }
      });
    return () => {
      task.abort();
      pending.current?.abort();
      pending.current = null;
    };
  }, [actor_sid, instance_id, version]);

  function clear() {
    warn('');
    confirm(false);
  }
  function refresh() {
    if (pending.current) return;
    show();
    clear();
    work('reading');
    reload((n) => n + 1);
  }
  async function selectPhoto(file: File) {
    if (locked || pending.current || !initial) return;
    const task = new AbortController();
    pending.current = task;
    clear();
    work('photo');
    try {
      const picture = await choosePhoto(file, task.signal);
      if (!task.signal.aborted) paint(picture);
    } catch {
      if (!task.signal.aborted) warn('Choose a JPEG or PNG up to 10 MB and 25 megapixels.');
    } finally {
      if (!task.signal.aborted) {
        pending.current = null;
        work('');
      }
    }
  }
  async function save() {
    if (!initial || !changed || !valid || pending.current || stale) return;
    const attempt = retry ?? {
      id: crypto.randomUUID(),
      body: personalBody(context, initial, name, pixels),
    };
    const task = new AbortController();
    pending.current = task;
    clear();
    work('saving');
    try {
      const reply = await changeAccountProfile({
        headers: { ...headers, 'X-PCMRP-Command-Id': attempt.id },
        body: attempt.body,
        signal: task.signal,
      });
      if (task.signal.aborted) return;
      const status = reply.response?.status;
      if (status === 401 || status === 403) {
        show();
        warn(revoked);
        return;
      }
      if (status === 400 || status === 413 || status === 422) {
        remember(undefined);
        warn('Could not save. Check the name and photo and try again.');
        return;
      }
      const result = checkedSave(status, reply.data ?? reply.error, context);
      if (result !== 'saved') {
        remember(undefined);
        warn(reasons[result]);
        return;
      }
      // A retry can replay an old receipt. Read the current revision again
      // before claiming the change is visible or starting a second edit.
      const observed = await current(context, task.signal);
      if (task.signal.aborted) return;
      if (BigInt(observed.revision) <= BigInt(initial.revision)) throw Error();
      show(observed);
      if (
        observed.display_name === attempt.body.personal?.display_name &&
        observed.picture === pixels
      )
        confirm(true);
      else warn('This account changed. Refresh before trying again.');
    } catch (reason) {
      if (!task.signal.aborted) {
        if (reason instanceof AccessLost) {
          show();
          warn(revoked);
          return;
        }
        remember(attempt);
        warn('We could not confirm the save. Retry the same change or refresh your profile.');
      }
    } finally {
      if (!task.signal.aborted) {
        pending.current = null;
        work('');
      }
    }
  }
  return {
    initial,
    name,
    pixels,
    locked,
    valid,
    changed,
    dirty,
    busy,
    error,
    saved,
    retry: !!retry,
    refresh,
    selectPhoto,
    save,
    rename: (value: string) => {
      if (!locked) {
        clear();
        edit(value);
      }
    },
    replace: (next: string | null) => {
      if (!locked) {
        clear();
        paint(next);
      }
    },
  };
}
