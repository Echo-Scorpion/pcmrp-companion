import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import '../../src/service/workspace.css';
import '../../src/service/settings.css';
import { UserAccessContext } from '../../src/service/userAccess';
import ControlledDocuments from '../../src/service/ControlledDocuments';
import DynamicForms from '../../src/service/DynamicForms';
import ControlledWorkLinks from '../../src/service/ControlledWorkLinks';
import type { WorkSelection } from '../../src/service/controlledClient';
import type { InventorySession } from '../../src/service/inventorySession';
import type { UserAccessResponse } from '../../src/service/generated/types.gen';

const root = createRoot(document.getElementById('root')!);
const params = new URLSearchParams(location.search);
const forms = params.has('forms');
const Page = forms ? DynamicForms : ControlledDocuments;
const target = params.has('job')
  ? {
      job: 'WO-15',
      serial: '23',
      operation: '20 WELD',
      part: 'BRACKET',
      bom_revision: 'D',
      occurrence: 'ROOT/010/020',
    }
  : undefined;
let inWork = !!target;
let selection: WorkSelection | undefined;
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
type Level = 'supervisor' | 'member' | 'off';
const signed = (
  window as Window & {
    fixtureAccess?: Partial<Record<Level, UserAccessResponse>>;
  }
).fixtureAccess;
const sessions = new Map<Level, InventorySession>();
function show(level: Level, active = true) {
  const access =
    signed?.[level] ??
    ({
      contract: 'companion-v1',
      context,
      role: 'Administrator',
      systems: {
        revision: '1',
        enabled: level === 'off' ? [] : ['documents', 'forms'],
        supervised: level === 'supervisor' ? ['documents', 'forms'] : [],
      },
    } as UserAccessResponse);
  if (!sessions.has(level)) {
    const source = { context: access.context, role: access.role };
    const state = { online: true, blocked: false, view: source };
    sessions.set(level, {
      getSnapshot: () => state,
      subscribe: () => () => {},
      getActorSid: () => source.context.actor_sid,
      getSource: () => source,
      refreshAccess: () => Promise.resolve(),
    } as unknown as InventorySession);
  }
  root.render(
    <div
      className="companion-workspace"
      style={{ display: 'flex', height: '100%', paddingTop: signed ? 42 : 0 }}
    >
      <UserAccessContext.Provider value={access}>
        {inWork && target ? (
          <ControlledWorkLinks
            system={forms ? 'forms' : 'documents'}
            session={sessions.get(level)!}
            active={active}
            target={target}
            onOpen={(next) => {
              selection = next;
              inWork = false;
              show(level);
            }}
          />
        ) : (
          <Page
            session={sessions.get(level)!}
            active={active}
            target={target}
            initialSelection={selection}
          />
        )}
      </UserAccessContext.Provider>
    </div>,
  );
}
Object.assign(window, { show });
show('supervisor');
