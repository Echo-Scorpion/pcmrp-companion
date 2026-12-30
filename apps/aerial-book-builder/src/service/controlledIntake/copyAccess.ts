import { sameContext } from '../../lib/remoteProtocol';
import type { InventoryResponse } from '../generated/types.gen';
import type { InventorySession, InventorySessionState } from '../inventorySession';
import type { CheckAccess } from './linkedFile';

type Session = Pick<InventorySession, 'getActorSid' | 'refreshAccess'> & {
  getSnapshot: () => Pick<InventorySessionState, 'online' | 'blocked' | 'access'>;
  getSource: () => Pick<InventoryResponse, 'context' | 'role' | 'generation_id'> | null;
};

export function copyAccess(session: Session): CheckAccess {
  const owner = session.getSource();
  return async (refresh) => {
    if (refresh) await session.refreshAccess();
    const { access, online, blocked } = session.getSnapshot();
    const source = session.getSource();
    return (
      online &&
      !blocked &&
      !!source &&
      !!owner &&
      !!access?.systems &&
      access.systems.enabled.includes('documents') &&
      access.systems.supervised.includes('documents') &&
      access.role === source.role &&
      source.role === owner.role &&
      source.generation_id === owner.generation_id &&
      session.getActorSid() === owner.context.actor_sid &&
      sameContext(owner.context, source.context) &&
      sameContext(owner.context, access.context)
    );
  };
}
