import { useSessionWork } from './sessionWork';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { configureCompanySystem, listCompanySystems, listServiceUsers } from './client';
import type { ServiceContext, ServiceUser, SystemsResponse } from './generated/types.gen';
import {
  buildRule,
  changeAudience,
  changeRoster,
  currentRule,
  modeLabel,
  systemCatalog,
  systemIds,
  type Rule,
  type SystemId,
} from './companySystems';
import './companySystems.css';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const label = (user: ServiceUser) => user.display_name?.trim() || user.account_name;
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
type Snapshot = { state: SystemsResponse; users: ServiceUser[] };

export function CompanySystems({
  context,
  onAccessChanged,
}: {
  context: ServiceContext;
  onAccessChanged: () => Promise<void>;
}) {
  const { actor_sid, instance_id } = context;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<Rule>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const request = useRef<AbortController | null>(null);
  const retry = useRef<{ payload: string; id: string } | null>(null);
  const [stale, setStale] = useState(false);
  const [awaitingSave, setAwaitingSave] = useState(false);

  const load = useCallback(
    async (selected: SystemId = 'dispatch') => {
      request.current?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      request.current = controller;
      setBusy(true);
      setError('');
      try {
        const [settings, roster] = await Promise.all([
          listCompanySystems({ headers, signal, body: {} }),
          listServiceUsers({
            headers,
            signal,
            body: { include_purchasing: true, include_managed_details: true },
          }),
        ]);
        if (signal.aborted) return;
        if (
          [settings, roster].some(
            (reply) => reply.response?.status === 401 || reply.response?.status === 403,
          )
        ) {
          setSnapshot(null);
          setDraft(undefined);
          void onAccessChanged();
          setError('Administrator access is required to manage systems.');
          return;
        }
        const identity = { actor_sid, instance_id };
        if (
          settings.response?.status !== 200 ||
          roster.response?.status !== 200 ||
          settings.data?.contract !== 'companion-v1' ||
          roster.data?.contract !== 'companion-v1' ||
          !sameContext(settings.data.context, identity) ||
          !sameContext(roster.data.context, identity) ||
          !Array.isArray(settings.data.settings) ||
          !Array.isArray(roster.data.users)
        )
          throw new Error();
        setSnapshot({
          state: settings.data,
          users: [...roster.data.users].sort((a, b) => label(a).localeCompare(label(b))),
        });
        setDraft(currentRule(selected, settings.data.settings));
        setQuery('');
        setStale(false);
        retry.current = null;
        setAwaitingSave(false);
      } catch {
        if (!signal.aborted) {
          setStale(true);
          setError('Could not refresh company settings. Reload before making another change.');
        }
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [actor_sid, instance_id, onAccessChanged],
  );

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  async function save() {
    if (!draft || !snapshot || busy || stale) return;
    const rule = buildRule(draft);
    if (!rule) return;
    const body = { ...rule, expected_revision: snapshot.state.revision, expected_context: context };
    const payload = JSON.stringify(body);
    if (retry.current?.payload !== payload) retry.current = { payload, id: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setAwaitingSave(true);
      const result = await configureCompanySystem({
        body,
        signal,
        headers: { ...headers, 'X-PCMRP-Command-Id': retry.current.id },
      });
      if (signal.aborted) return;
      if (result.response?.status === 409) {
        setAwaitingSave(false);
        setStale(true);
        setError(
          'This setting or employee list has changed. Reload to review the latest choices before saving.',
        );
        return;
      }
      if (result.response?.status === 403 || result.response?.status === 401) {
        setSnapshot(null);
        setDraft(undefined);
        setError('Administrator access is no longer available.');
        void onAccessChanged();
        return;
      }
      if (
        result.response?.status !== 200 ||
        result.data?.contract !== 'companion-v1' ||
        !sameContext(result.data.context, context) ||
        BigInt(result.data.revision) !== BigInt(body.expected_revision) + 1n
      )
        throw new Error();
      confirm?.('systems');
      setAwaitingSave(false);
      setNotice(
        systemCatalog[rule.system][0] +
          ' saved. Other workstations will pick up the change on their next access check.',
      );
      await Promise.all([load(rule.system), onAccessChanged()]);
    } catch {
      if (!signal.aborted)
        setError(
          'Could not confirm the save. Retry the same choices or reload to see what was saved.',
        );
    } finally {
      if (request.current === controller && !signal.aborted) setBusy(false);
    }
  }

  const selected = draft?.system;
  const previous = selected && snapshot ? currentRule(selected, snapshot.state.settings) : null;
  const saved = snapshot?.state.settings.find((row) => row.system === selected);
  const next = draft && buildRule(draft);
  const changed =
    !!draft &&
    !!previous &&
    (draft.mode !== previous.mode || JSON.stringify(next) !== JSON.stringify(buildRule(previous)));
  const confirm = useSessionWork(
    'systems',
    snapshot && awaitingSave ? 'pending' : changed ? 'draft' : null,
  );
  const roster = snapshot?.users.filter((user) => user.enabled) ?? [];
  const inactive =
    draft &&
    [...new Set([...draft.members, ...draft.supervisors])].filter(
      (sid) => !roster.some((user) => user.sid === sid),
    );
  const unlisted = !!inactive?.length;
  const queryText = query.trim().toLowerCase();
  const matches = roster.filter((user) =>
    (label(user) + ' ' + user.account_name).toLowerCase().includes(queryText),
  );
  const lastActor = snapshot?.users.find((user) => user.sid === saved?.changed_by);

  function choose(id: SystemId) {
    if (!snapshot || changed || busy) return;
    setDraft(currentRule(id, snapshot.state.settings));
    setQuery('');
    setError('');
    setNotice('');
  }

  return (
    <section className="company-systems" aria-label="Company systems">
      <header className="settings-title">
        <div>
          <h2>
            <SlidersHorizontal size={20} aria-hidden />
            Company systems
          </h2>
          <p>Try a new workflow with a few people first. Turning it off keeps saved work.</p>
        </div>
        <button
          className="settings-button"
          disabled={busy || (changed && !stale)}
          onClick={() => {
            setNotice('');
            void load(selected);
          }}
        >
          <RefreshCw size={15} aria-hidden /> Reload
        </button>
      </header>
      {error && (
        <p className="company-warning" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="company-note" role="status">
          <Check size={17} aria-hidden />
          {notice}
        </p>
      )}
      {(!snapshot || !draft) && busy && <p role="status">Loading systems and employees…</p>}
      {snapshot && draft && (
        <div className="company-split">
          <div className="company-list" aria-label="Systems">
            {systemIds.map((id) => {
              const [title, dept] = systemCatalog[id];
              const rule = currentRule(id, snapshot.state.settings);
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={id === selected ? 'true' : undefined}
                  disabled={busy || changed}
                  onClick={() => choose(id)}
                >
                  <span>
                    <strong>{title}</strong>
                    <small>{dept}</small>
                  </span>
                  <span data-scope={rule.mode}>
                    {rule.mode === 'pilot'
                      ? rule.members.length + ' selected'
                      : modeLabel[rule.mode]}
                  </span>
                  <ChevronRight aria-hidden size={15} />
                </button>
              );
            })}
          </div>
          <div className="company-editor">
            <h3>{systemCatalog[draft.system][0]}</h3>
            <p>{systemCatalog[draft.system][2]}</p>
            <fieldset disabled={busy || stale}>
              <legend>Who can use this system?</legend>
              <div className="company-audience">
                {(['off', 'pilot', 'everyone'] as const).map((mode) =>
                  mode === 'everyone' && draft.system === 'agent-api' ? null : (
                    <label key={mode} data-checked={draft.mode === mode}>
                      <input
                        type="radio"
                        name="company-mode"
                        checked={mode === draft.mode}
                        onChange={() => {
                          setNotice('');
                          setQuery('');
                          const choice = changeAudience(draft, mode);
                          setDraft(
                            mode === 'pilot' && draft.system !== 'agent-api'
                              ? {
                                  ...choice,
                                  members: roster
                                    .filter((user) => user.role === 'Administrator')
                                    .map((user) => user.sid),
                                }
                              : choice,
                          );
                        }}
                      />
                      {modeLabel[mode]}
                    </label>
                  ),
                )}
              </div>
              {draft.mode === 'off' ? (
                <p>Your existing workflows and printed documents stay available.</p>
              ) : (
                <>
                  <p>
                    {draft.system === 'agent-api'
                      ? 'Select every person who needs access, including administrators.'
                      : 'Administrators can supervise enabled systems. Select other supervisors below.'}
                  </p>
                  <div className="company-search">
                    <Search size={16} aria-hidden />
                    <input
                      type="search"
                      aria-label="Find an employee"
                      placeholder="Find an employee"
                      value={query}
                      onChange={(e) => setQuery(e.currentTarget.value)}
                    />
                    <span>
                      {draft.mode === 'everyone'
                        ? roster.length
                        : roster.filter(
                            (user) =>
                              draft.members.includes(user.sid) ||
                              (user.role === 'Administrator' && draft.system !== 'agent-api'),
                          ).length}{' '}
                      selected
                    </span>
                  </div>
                  <div className="company-roster">
                    <table>
                      <thead>
                        <tr>
                          <th>Employee</th>
                          <th>Access</th>
                          {draft.system !== 'agent-api' && <th>Supervisor</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {matches.map((user) => {
                          const admin =
                            user.role === 'Administrator' && draft.system !== 'agent-api';
                          const included =
                            draft.mode === 'everyone' || admin || draft.members.includes(user.sid);
                          return (
                            <tr key={user.sid}>
                              <th scope="row">
                                {label(user)}
                                {user.display_name && <small>{user.account_name}</small>}
                                {admin && <small>Administrator</small>}
                              </th>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={'Access for ' + label(user)}
                                  checked={included}
                                  disabled={admin || draft.mode === 'everyone'}
                                  onChange={(e) =>
                                    setDraft(
                                      changeRoster(
                                        draft,
                                        user.sid,
                                        'member',
                                        e.currentTarget.checked,
                                      ),
                                    )
                                  }
                                />
                              </td>
                              {draft.system !== 'agent-api' && (
                                <td>
                                  <input
                                    type="checkbox"
                                    aria-label={'Supervisor for ' + label(user)}
                                    disabled={!included || admin}
                                    checked={admin || draft.supervisors.includes(user.sid)}
                                    onChange={(e) =>
                                      setDraft(
                                        changeRoster(
                                          draft,
                                          user.sid,
                                          'supervisor',
                                          e.currentTarget.checked,
                                        ),
                                      )
                                    }
                                  />
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {!matches.length && <p>No enabled employees match.</p>}
                  </div>
                  {unlisted && (
                    <button
                      className="settings-button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          members: draft.members.filter((id) => !inactive.includes(id)),
                          supervisors: draft.supervisors.filter((id) => !inactive.includes(id)),
                        })
                      }
                    >
                      Remove unavailable employees ({inactive.length})
                    </button>
                  )}
                  {draft.mode === 'pilot' && !draft.members.length && (
                    <p>Choose at least one employee for this pilot.</p>
                  )}
                </>
              )}
            </fieldset>
            <div className="company-actions">
              <button
                type="button"
                className="settings-button company-save"
                disabled={busy || stale || !changed || !next || unlisted}
                onClick={() => void save()}
              >
                <ShieldCheck aria-hidden size={16} />
                {busy ? 'Checking…' : 'Save access'}
              </button>
              {changed && previous && (
                <button
                  className="settings-button"
                  disabled={busy}
                  onClick={() => {
                    setDraft(previous);
                    setQuery('');
                    setNotice('');
                  }}
                >
                  Discard changes
                </button>
              )}
              {changed && <span>Save or discard before switching systems.</span>}
            </div>
            {saved && (
              <p className="company-last">
                Last changed by {lastActor ? label(lastActor) : 'a previous administrator'} ·{' '}
                {stamp.format(new Date(saved.changed_at))}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
