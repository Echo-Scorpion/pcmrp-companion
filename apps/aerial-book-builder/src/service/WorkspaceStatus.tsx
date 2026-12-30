import type { ReactNode } from 'react';

export function WorkspaceStatus({
  blocked,
  online,
  pending = false,
  live = true,
  children,
}: {
  blocked: boolean;
  online: boolean;
  pending?: boolean;
  live?: boolean;
  children: ReactNode;
}) {
  const state = blocked ? 'denied' : pending ? 'busy' : online ? 'ready' : 'offline';
  return (
    <span className="workspace-status" data-state={state} role={live ? 'status' : undefined}>
      {children}
    </span>
  );
}
