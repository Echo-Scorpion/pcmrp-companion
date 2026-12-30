import { useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { isSystemPage } from './workspacePages';
import { useUiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import { UserAccessContext } from './userAccess';
import { sameContext } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';
import type { PolicyCommands, PolicyIntent } from './policyCommands';
import {
  summarizeWork,
  useSessionWork,
  useWorkMarkers,
  workLabels,
  type WorkArea,
} from './sessionWork';

function policyArea(intent: PolicyIntent) {
  if (['type-create', 'type-update', 'type-delete'].includes(intent.edit.kind)) return 'types';
  return intent.book ? 'books' : 'inventory';
}

export function PolicyWork({
  commands,
  context,
}: {
  commands: PolicyCommands;
  context: ServiceContext;
}) {
  const state = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const pending = state.pending
    .filter((item) => sameContext(item.body.expected_context, context))
    .map((item) => policyArea(item.body));
  const confirm = useSessionWork(
    'inventory',
    'pending',
    pending.filter((area) => area === 'inventory').length,
  );
  useSessionWork('books', 'pending', pending.filter((area) => area === 'books').length);
  useSessionWork('types', 'pending', pending.filter((area) => area === 'types').length);
  const last = useRef<string | null>(null);
  const saved = state.lastApplied;
  useEffect(() => {
    if (!saved || saved.id === last.current || !sameContext(saved.intent.expected_context, context))
      return;
    last.current = saved.id;
    confirm?.(policyArea(saved.intent));
  }, [saved, context, confirm]);
  return null;
}

const states = {
  draft: 'Unsaved here',
  pending: 'Awaiting confirmation',
  shared: 'Shared submissions',
} as const;

export function SessionSummary({
  employee,
  company = false,
  busy,
  onReturn,
}: {
  employee: boolean;
  company?: boolean;
  busy: boolean;
  onReturn: (area: WorkArea) => void;
}) {
  const t = useUiText();
  const access = useContext(UserAccessContext);
  const items = useWorkMarkers().filter(({ area }) => {
    if (area === 'systems') return access?.role === 'Administrator' && !!access.systems;
    return !isSystemPage(area) || access?.systems?.enabled.includes(area);
  });
  return (
    <section className="settings-session-summary" aria-label={t('This session')}>
      <h3>
        {company ? t('Company sign-in') : employee ? t('Companion employee') : t('Windows account')}{' '}
        · {t('This workstation')}
      </h3>
      <p>
        {access ? (
          <>
            {t('Last verified service role')} · {t(access.role)}.
          </>
        ) : (
          t('Service permissions unavailable.')
        )}{' '}
        {t('This summary covers work in this window. Check other windows separately.')}
      </p>
      {(['draft', 'pending', 'shared'] as const).map((state) => {
        const rows = summarizeWork(items, state);
        if (!rows.length) return null;
        const total = rows.reduce((sum, row) => sum + row.count, 0);
        return (
          <section key={state} aria-label={t(states[state])}>
            <h4>
              {t(states[state])} · {total}
            </h4>
            <ul>
              {rows.map(({ area, count }) => (
                <li key={area}>
                  <span>
                    {t(workLabels[area])}
                    {count > 1 && ' × ' + count}
                  </span>
                  {state !== 'shared' && (
                    <button
                      type="button"
                      className="settings-button"
                      disabled={busy}
                      aria-label={formatUi(t('Return to {area}'), {
                        area: t(workLabels[area]).toLowerCase(),
                      })}
                      onClick={() => onReturn(area)}
                    >
                      {t('Return')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {!items.some((item) => item.state !== 'shared') ? (
        <p>{t('No tracked drafts or requests awaiting confirmation.')}</p>
      ) : (
        <p className="text-warning">
          {t(
            'Save drafts before switching accounts. Check unconfirmed requests before repeating them.',
          )}
        </p>
      )}
      <p>
        {t(
          'You may lose unsaved changes when switching accounts. The service keeps confirmed submissions. Recovery records saved on this computer stay with their original sign-in.',
        )}
      </p>
    </section>
  );
}
