import { useCallback, useEffect, useState } from 'react';
import { counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import type { SavePersonalMenuBody, UserAccessResponse } from './generated/types.gen';
import { personalMenu, type MenuLayout as Layout, type MenuMode as Mode } from './menuDefault';

type Preference = { key?: string; layout?: Layout; temporary: boolean; inherited?: boolean };

const legacy = 'companion.navigation.v1';
const migrated = 'companion.navigation.v2/migrated';

export function confirmMenuSave(body: SavePersonalMenuBody, data: unknown) {
  return (
    record(data) &&
    data.contract === 'companion-v1' &&
    isContext(data.context) &&
    sameContext(data.context, body.expected_context) &&
    counter(data.revision) &&
    // Menu revisions share a sequence across employees. A replay confirms
    // the original command, whose revision must still exceed its own base.
    BigInt(data.revision) > BigInt(body.expected_revision ?? '0')
  );
}

function preferenceKey(profile: string | undefined, mode: Mode) {
  return profile ? `companion.navigation.v2/${mode}/${profile}` : undefined;
}

export async function readNavigationChoice(
  profile: string | undefined,
  mode: Mode,
  signal: AbortSignal,
): Promise<Preference> {
  const key = preferenceKey(profile, mode);
  if (!key) return { temporary: true };
  try {
    // v1 had no owner. Only the first authenticated, non-practice sign-in can
    // inherit it. Serialize competing windows and leave v1 alone for old clients.
    if (mode === 'service' && navigator.locks && localStorage.getItem(migrated) === null) {
      await navigator.locks.request(legacy, { signal }, () => {
        if (signal.aborted || localStorage.getItem(migrated) !== null) return;
        const previous = localStorage.getItem(legacy);
        localStorage.setItem(migrated, '1');
        if ((previous === 'top' || previous === 'compact') && localStorage.getItem(key) === null)
          localStorage.setItem(key, previous);
      });
    }
  } catch {
    // A lock denial or full store can block the one-time claim while this
    // employee's own choice is still readable. Never fall back to unowned v1.
  }
  try {
    const saved = localStorage.getItem(key);
    const layout = saved === 'top' || saved === 'compact' || saved === 'side' ? saved : undefined;
    return { key, layout, temporary: false };
  } catch {
    return { key, temporary: true };
  }
}

export function saveNavigationChoice(
  profile: string | undefined,
  mode: Mode,
  layout: Layout,
): Preference {
  const key = preferenceKey(profile, mode);
  let temporary = !key;
  try {
    if (key) localStorage.setItem(key, layout);
  } catch {
    temporary = true;
  }
  return { key, layout, temporary };
}

export function useNavigationPreference(
  profile: string | undefined,
  mode: Mode,
  connecting: boolean,
  access: UserAccessResponse | null,
) {
  const key = preferenceKey(profile, mode);
  const [selected, setSelected] = useState<Preference>();
  // Never render a previous sign-in's choice while another profile loads.
  const current = selected?.key === key ? selected : undefined;
  const personal = personalMenu(profile, mode, access);
  const initialDefault = personal?.default_menu;
  const waitingForAccess = mode === 'service' && !access;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void readNavigationChoice(profile, mode, controller.signal).then((saved) => {
      if (!controller.signal.aborted) setSelected(saved);
    });
    return () => controller.abort();
  }, [key, mode, profile]);

  // Only an unconfigured profile needs an access read. Bound the wait for
  // offline starts, then hold the layout steady for the life of this window.
  useEffect(() => {
    if (!key || !current || current.layout) return;
    const timer = window.setTimeout(
      () => {
        setSelected((previous) =>
          previous?.key === key && !previous.layout
            ? { ...previous, layout: initialDefault ?? 'side', inherited: !!initialDefault }
            : previous,
        );
      },
      waitingForAccess ? 1200 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [current, key, initialDefault, waitingForAccess]);

  const choose = useCallback(
    (layout: Layout) => {
      setSelected(saveNavigationChoice(profile, mode, layout));
    },
    [profile, mode],
  );
  const pending = key ? !current?.layout : connecting;
  return {
    layout: pending ? null : (current?.layout ?? 'side'),
    choose,
    identified: !!key,
    temporary: current?.temporary ?? !key,
    inherited: current?.inherited === true,
    personal,
  };
}

export type NavigationPreference = ReturnType<typeof useNavigationPreference>;
