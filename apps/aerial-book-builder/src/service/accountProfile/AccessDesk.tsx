import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MailPlus, X } from 'lucide-react';
import type { ServiceContext, WorkRequests, WorkRequest, Invitation } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { InviteEmployee } from './InviteEmployee';
import { useAccessDesk, type Decision } from './useAccessDesk';
import './accessDesk.css';

type Section = 'create' | 'queue' | 'existing' | 'domains';
const labels = {
  create: 'Invite a new employee',
  queue: 'Access requests',
  existing: 'Existing employee',
  domains: 'Work domains',
} as const;

function Domains({ list, save }: { list: WorkRequests; save: (command: Decision) => void }) {
  const t = useUiText();
  const [current, set] = useState(list.domains);
  const changed =
    current.length !== list.domains.length || list.domains.some((d) => !current.includes(d));
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 font-semibold">{t('Work domains')}</legend>
      <p>
        {t('Only verified addresses from these domains can request access. You decide who joins.')}
      </p>
      {Array.from(new Set([...list.available_domains, ...list.domains])).map((d) => (
        <label className="flex items-center gap-2" key={d}>
          <input
            type="checkbox"
            disabled={!list.available_domains.includes(d) && !current.includes(d)}
            checked={current.includes(d)}
            onChange={(e) =>
              set(e.target.checked ? [...current, d] : current.filter((v) => v !== d))
            }
          />
          <bdi>{d}</bdi>
        </label>
      ))}
      {changed && (
        <p className="text-warning">
          {t('Saving changes clears pending domain requests and their invitations.')}
        </p>
      )}
      <button
        type="button"
        className="settings-button workspace-primary"
        disabled={!changed || current.some((x) => !list.available_domains.includes(x))}
        onClick={() => save({ action: 'domains', domains: current })}
      >
        {t('Save domains')}
      </button>
    </fieldset>
  );
}

export function AccessDesk({
  context,
  existing,
  close,
}: {
  context: ServiceContext;
  existing: ReactNode;
  close: () => void;
}) {
  const t = useUiText();
  const { list, initial, reading, notice, problem, busy, offset, missed, refresh, clear, submit } =
    useAccessDesk(context);
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, select] = useState<Section>('queue');
  const [candidate, edit] = useState<WorkRequest>();
  const [removing, remove] = useState<Invitation | WorkRequest>();
  const canUse = list?.mail_ready && !list.company_required;
  const locked = busy || !!missed;
  useEffect(() => {
    const root = dialog.current;
    if (root && !root.open) root.showModal();
    return () => root?.close();
  }, []);
  function move(choice: Section) {
    clear();
    edit(undefined);
    remove(undefined);
    select(choice);
  }
  async function save(command?: Decision) {
    if (await submit(command)) {
      edit(undefined);
      remove(undefined);
      select(
        command?.action === 'domains' || missed?.body.action === 'domains' ? 'domains' : 'queue',
      );
    }
  }
  const action = removing && 'username' in removing ? 'withdraw' : 'decline';
  const withdraw = action === 'withdraw';
  const title = withdraw ? 'Withdraw invitation' : 'Decline request';
  const sections = (['queue', 'create', 'existing', 'domains'] as const).filter((key) =>
    key === 'existing' ? !!existing : !!canUse && (key !== 'domains' || list?.can_configure),
  );
  // Older services only support existing employees. After a queue has loaded,
  // a failed page change needs its own retry, never a different invitation form.
  const fallback = existing && (initial || !problem);
  const active = canUse ? section : fallback ? 'existing' : undefined;
  return (
    <dialog
      ref={dialog}
      className="access-desk"
      aria-label={t('Invite by email')}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>
          <MailPlus size={20} aria-hidden />
          {t('Invite by email')}
        </h2>
        <button
          type="button"
          className="settings-button"
          disabled={busy}
          aria-label={t('Close')}
          onClick={close}
        >
          <X size={17} aria-hidden />
        </button>
      </header>
      <div className="access-body">
        {reading ? (
          <p role="status">{t('Checking private delivery…')}</p>
        ) : (
          <>
            {list?.company_required && (
              <p>
                {t('Sign in with your company account and complete the second verification step.')}
              </p>
            )}
            {list && !list.mail_ready && !existing && (
              <p>
                {t(
                  'Email invitations are unavailable until private delivery is set up on this service.',
                )}
              </p>
            )}
            {sections.length > 1 && (
              <div className="access-choices">
                {sections.map((key) => (
                  <button
                    key={key}
                    className="settings-button"
                    type="button"
                    disabled={locked}
                    aria-pressed={active === key}
                    onClick={() => move(key)}
                  >
                    {t(labels[key])}
                  </button>
                ))}
              </div>
            )}
            {notice && (
              <p className="text-success" role="status">
                {t(notice)}
              </p>
            )}
            {problem && (canUse || !fallback) && (
              <div role="alert" className="settings-notice">
                <p>{t(problem)}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {missed && (
                    <button
                      type="button"
                      className="settings-button"
                      disabled={busy}
                      onClick={() => void save()}
                    >
                      {t('Retry original request')}
                    </button>
                  )}
                  <button
                    className="settings-button"
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      move('queue');
                      refresh();
                    }}
                  >
                    {t('Refresh')}
                  </button>
                </div>
              </div>
            )}
            {active === 'existing' && existing}
            {canUse && list && (
              <fieldset disabled={locked} className="min-w-0 space-y-3">
                {active === 'domains' && list.can_configure ? (
                  <Domains list={list} save={save} />
                ) : active === 'create' || candidate ? (
                  <InviteEmployee
                    request={candidate}
                    domains={list.available_domains}
                    options={list.procedure_options ?? []}
                    onSend={save}
                    cancel={() => move('queue')}
                  />
                ) : removing ? (
                  <div className="space-y-3">
                    <h3>{t(title)}?</h3>
                    <strong>
                      <bdi>{removing.display_name}</bdi>
                    </strong>
                    <p>
                      <bdi>{removing.email}</bdi>
                    </p>
                    <div className="settings-form-actions">
                      <button
                        type="button"
                        className="settings-button"
                        onClick={() => remove(undefined)}
                      >
                        {t('Cancel')}
                      </button>
                      <button
                        type="button"
                        className="settings-button"
                        onClick={() => void save({ action, request_id: removing.request_id })}
                      >
                        {t(title)}
                      </button>
                    </div>
                  </div>
                ) : active === 'queue' ? (
                  <>
                    <div className="access-line">
                      <h3>{t('Access requests')}</h3>
                      <button type="button" className="settings-button" onClick={() => refresh()}>
                        {t('Refresh')}
                      </button>
                    </div>
                    {!list.requests.length && <p>{t('No requests awaiting review.')}</p>}
                    {list.requests.map((row) => (
                      <article className="access-line" key={row.request_id}>
                        <div>
                          <strong>
                            <bdi>{row.display_name}</bdi>
                          </strong>
                          <p>
                            <bdi>{row.email}</bdi>
                          </p>
                          <time dateTime={row.received_at}>
                            {new Date(row.received_at).toLocaleString()}
                          </time>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            className="settings-button"
                            type="button"
                            onClick={() => {
                              clear();
                              remove(row);
                            }}
                          >
                            {t('Decline request')}
                          </button>
                          <button
                            className="settings-button workspace-primary"
                            type="button"
                            onClick={() => {
                              clear();
                              edit(row);
                            }}
                          >
                            {t('Review access')}
                          </button>
                        </div>
                      </article>
                    ))}
                    {list.invitations.length > 0 && <h3>{t('Pending invitations')}</h3>}
                    {list.invitations.map((row) => (
                      <article className="access-line" key={row.request_id}>
                        <div>
                          <strong>
                            <bdi>{row.display_name}</bdi>
                          </strong>{' '}
                          · <bdi>{row.username}</bdi>
                          <p>
                            <bdi>{row.email}</bdi>
                          </p>
                          <time dateTime={row.expires_at}>
                            {t('Active until')} {new Date(row.expires_at).toLocaleString()}
                          </time>
                        </div>
                        <button
                          className="settings-button"
                          type="button"
                          onClick={() => {
                            clear();
                            remove(row);
                          }}
                        >
                          {t('Withdraw invitation')}
                        </button>
                      </article>
                    ))}
                    {(offset > 0 || list.next_offset !== null) && (
                      <div className="settings-form-actions">
                        <button
                          type="button"
                          className="settings-button"
                          disabled={!offset}
                          onClick={() => refresh(offset - 50)}
                        >
                          {t('Previous')}
                        </button>
                        <button
                          type="button"
                          className="settings-button"
                          disabled={list.next_offset === null}
                          onClick={() => refresh(list.next_offset ?? 0)}
                        >
                          {t('Next')}
                        </button>
                      </div>
                    )}
                  </>
                ) : null}
              </fieldset>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
