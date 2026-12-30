import { useReceiptCounts, useSessionWork } from './sessionWork';
import {
  Activity,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { RefreshCw } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { hasPermission, UserAccessContext } from './userAccess';
import { ControlledActivation } from './useControlledTask';
import {
  controlledClient,
  type ControlledClient,
  type ControlledPageProps,
  type ControlledSystem,
} from './controlledClient';
import type { ServiceContext, UserAccessResponse } from './generated/types.gen';

export type ControlledRights = { client: ControlledClient; supervisor: boolean; editBom: boolean };
type GateProps = Pick<ControlledPageProps, 'active' | 'session'> & {
  system: ControlledSystem;
  compact?: boolean;
  viewingLibrary?: boolean;
  children: (rights: ControlledRights) => ReactNode;
};

function Authorized({
  session,
  active,
  compact,
  viewingLibrary,
  system,
  context,
  supervisor,
  editBom,
  children,
}: GateProps & {
  context: ServiceContext;
  supervisor: boolean;
  editBom: boolean;
}) {
  const [denied, setDenied] = useState(false);
  const [dirty, markDirty] = useState(false);
  useSessionWork(system, !compact && !denied && dirty ? 'draft' : null);
  const counts = useReceiptCounts(system);
  const [client] = useState(() =>
    controlledClient(
      system,
      context,
      () => {
        counts.reset();
        markDirty(false);
        setDenied(true);
      },
      counts,
    ),
  );
  // Switching back from the linked folder resumes private editors just like
  // returning from a different workspace. Recheck access before revealing them.
  const activation = useMemo(
    () => ({ active: active && !viewingLibrary, markDirty }),
    [active, viewingLibrary],
  );
  const [checked, setChecked] = useState(activation);
  const checking = active && !compact && activation !== checked;
  // The designer may have only local fields and no selected service record.
  // Confirm the current employee's grants before resuming any saved panel.
  useLayoutEffect(() => {
    if (!checking || denied) return;
    let current = true;
    void session.refreshAccess().then(
      () => {
        if (current) setChecked(activation);
      },
      () => {
        if (current) {
          counts.reset();
          markDirty(false);
          setDenied(true);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [checking, denied, session, activation, counts]);
  if (!denied) {
    // Suspend all work (including PDF effects) but keep the live editor in
    // this authorized window. The access subscription stays outside Activity.
    return (
      <ControlledActivation.Provider value={activation}>
        {checking && (
          <div className="cd-message" role="status">
            Checking your access…
          </div>
        )}
        <Activity mode={active && !checking ? 'visible' : 'hidden'}>
          {children({ client, supervisor, editBom })}
        </Activity>
      </ControlledActivation.Provider>
    );
  }
  if (!active) return null;
  return (
    <div className="cd-message" role="alert">
      Access changed. Recheck your sign-in before opening these records.
      <button
        type="button"
        className="workspace-button"
        onClick={async () => {
          await session.refreshAccess();
          setDenied(false);
        }}
      >
        <RefreshCw size={15} />
        Recheck access
      </button>
    </div>
  );
}

function accessKey(system: ControlledSystem, access: UserAccessResponse | null) {
  if (!access?.systems?.enabled.includes(system)) return null;
  const grants = Object.entries(access.permissions ?? {})
    .filter(([, allowed]) => allowed)
    .map(([name]) => name)
    .sort();
  return JSON.stringify([
    system,
    access.context.instance_id,
    access.context.actor_sid,
    access.role,
    access.systems.supervised.includes(system),
    grants,
    [...access.systems.enabled].sort(),
  ]);
}

// The session can lose its employee or source before the next access poll.
// Unmount the entire work area, including previews and unsaved answers, on loss.
export function ControlledAccess(props: GateProps) {
  const { session, active, system, compact } = props;
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const access = useContext(UserAccessContext);
  const [owner, setOwner] = useState({ session, epoch: 0 });
  if (owner.session !== session) setOwner({ session, epoch: owner.epoch + 1 });
  if (compact && !active) return null;
  const source = session.getSource();
  const key = accessKey(system, access);
  if (
    !state.online ||
    state.blocked ||
    !source ||
    !access?.systems ||
    !key ||
    (state.access !== undefined &&
      state.access !== access &&
      accessKey(system, state.access) !== key) ||
    session.getActorSid() !== source.context.actor_sid ||
    access.role !== source.role ||
    !sameContext(source.context, access.context)
  ) {
    return compact || !active ? null : (
      <div className="cd-message" role="status">
        {!state.online
          ? 'Reconnect to view private records.'
          : 'This system is unavailable for the signed-in employee.'}
      </div>
    );
  }
  const supervisor = access.systems.supervised.includes(system);
  const editBom = hasPermission(source, access, 'edit_bom_drafts');
  return (
    <Authorized
      key={JSON.stringify([owner.epoch, key, source.generation_id])}
      {...props}
      context={source.context}
      supervisor={supervisor}
      editBom={editBom}
    />
  );
}
