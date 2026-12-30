import { SopColorButton } from './SopColors';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { SopDecision, SopLink, SopRequestRow } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { lean } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask } from './leanHooks';
import { leanDateTime } from './leanValues';
import { LeanHeading, LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { LinkPicker, PickSupervisor } from './SopAuthorTools';

type Actions = {
  owner: LeanOwner;
  create: (request: SopRequestRow) => void;
  open: (source: SopLink) => void;
};

function Ask({
  owner,
  done,
  sites,
}: {
  owner: LeanOwner;
  done: (message: string) => void;
  sites?: string[] | null;
}) {
  const t = useUiText();
  const [form, change, discard] = useLeanDraft(['sop-request'], {
    site: sites?.length === 1 ? sites[0] : '',
    title: '',
    station: '',
    reason: '',
  });
  const task = useLeanTask();
  const ready =
    !!(form.title.trim() && form.station.trim() && form.reason.trim()) &&
    (!sites || sites.includes(form.site));
  function submit() {
    if (!ready) return;
    void task.run(
      (signal) =>
        lean.sopRequest(
          owner,
          {
            title: form.title.trim(),
            station: form.station.trim(),
            reason: form.reason.trim(),
            ...(sites ? { site: form.site } : {}),
          },
          signal,
          discard,
        ),
      (receipt) => {
        discard();
        done(t('Request saved ·') + ' ' + receipt.reference);
      },
    );
  }
  return (
    <fieldset className="lean-panel lean-stack" disabled={task.busy}>
      <h3>{t('Ask for a procedure')}</h3>
      <div className="lean-fields">
        {sites && (
          <label>
            {t('Site')}
            <select
              value={form.site ?? ''}
              onChange={(e) => change({ ...form, site: e.target.value })}
            >
              <option value="">{t('Choose a site')}</option>
              {sites.map((site) => (
                <option value={site} key={site}>
                  {site}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('What do you need to do?')}
          <input
            maxLength={96}
            placeholder={t('Check clip spacing')}
            value={form.title}
            onChange={(e) => change({ ...form, title: e.target.value })}
          />
        </label>
        <label>
          {t('Station')}
          <input
            maxLength={96}
            placeholder={t('Assembly 2')}
            value={form.station}
            onChange={(e) => change({ ...form, station: e.target.value })}
          />
        </label>
      </div>
      <label>
        {t('Why is this needed?')}
        <textarea
          maxLength={1200}
          rows={3}
          placeholder={t('We need a photo of the gauge and the limits for the new clip.')}
          value={form.reason}
          onChange={(e) => change({ ...form, reason: e.target.value })}
        />
      </label>
      <small>
        {t('Supervisors can read and assign this request here. Check Closed for the result.')}
      </small>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button type="button" className="lean-primary" disabled={!ready} onClick={submit}>
          {t('Save request')}
        </button>
        <button
          type="button"
          onClick={() => {
            discard();
            done('');
          }}
        >
          {t('Discard request')}
        </button>
      </div>
    </fieldset>
  );
}

function Decision({
  owner,
  row,
  create,
  done,
}: Omit<Actions, 'open'> & { row: SopRequestRow; done: (message: string) => void }) {
  const t = useUiText();
  const [decision, choose] = useState<SopDecision['decision']>('assigned');
  const [assignee, pick] = useState('');
  const [source, link] = useState<SopLink | null>(null);
  const [note, write, discard] = useLeanDraft(['sop-decision', row.request_id, row.version], '');
  const task = useLeanTask();
  const assign = decision === 'assigned';
  const complete = decision === 'completed';
  const ready = assign
    ? assignee && assignee !== row.assignee?.sid
    : !!(note.trim() && (!complete || source));
  function submit() {
    if (!ready) return;
    void task.run(
      (signal) =>
        lean.sopDecide(
          owner,
          {
            request_id: row.request_id,
            expected_version: row.version,
            decision,
            note: note.trim() || null,
            assignee: assign ? assignee : null,
            link: complete ? source : null,
          },
          signal,
          discard,
        ),
      () => {
        discard();
        done(row.title + ' · ' + t(decision));
      },
    );
  }
  return (
    <fieldset className="lean-stack tight" disabled={task.busy}>
      <div className="lean-actions">
        <button type="button" onClick={() => create(row)}>
          <Plus size={16} />
          {t('Start a draft')}
        </button>
        <small>{t('After approval, return here and link the approved procedure.')}</small>
      </div>
      <label>
        {t('Next action')}
        <select
          value={decision}
          onChange={(e) => choose(e.target.value as SopDecision['decision'])}
        >
          <option value="assigned">
            {row.assignee ? t('Change author') : t('Assign an author')}
          </option>
          <option value="completed">{t('Complete with an approved procedure')}</option>
          <option value="declined">{t('Decline this request')}</option>
        </select>
      </label>
      {assign && (
        <PickSupervisor
          owner={owner}
          site={row.site}
          value={assignee}
          change={pick}
          label={t('Author')}
        />
      )}
      {complete && (
        <LinkPicker owner={owner} site={row.site} id="" current={source} choose={link} />
      )}
      <label>
        {t('Reply to the requester')}
        {assign ? ' ' + t('(optional)') : ''}
        <textarea rows={2} maxLength={1200} value={note} onChange={(e) => write(e.target.value)} />
      </label>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button type="button" className="lean-primary" disabled={!ready} onClick={submit}>
          {assign ? t('Assign author') : complete ? t('Complete request') : t('Decline request')}
        </button>
      </div>
    </fieldset>
  );
}

function Row({
  owner,
  row,
  create,
  open,
  done,
}: Actions & { row: SopRequestRow; done: (message: string) => void }) {
  const t = useUiText();
  const [expanded, toggle] = useState(false);
  return (
    <section className="lean-panel lean-stack">
      <div className="lean-line">
        <h3>{row.title}</h3>
        <strong>{t(row.status)}</strong>
      </div>
      <div>
        <b>
          {row.site && row.site + ' / '}
          {row.station}
        </b>{' '}
        · {row.requester && (row.requester.name ?? row.requester.sid) + ' · '}
        {leanDateTime(row.created_at)}
        <p dir="auto">{row.reason}</p>
        <small>{row.request_id}</small>
      </div>
      {row.assignee && (
        <p>
          {t('Author ·')} {row.assignee.name ?? row.assignee.sid}
        </p>
      )}
      {row.note && <p className="lean-note">{row.note}</p>}
      {row.status !== 'requested' && (
        <small>
          {t('Updated')} {leanDateTime(row.changed_at)}
          {row.changed_by && ' · ' + (row.changed_by.name ?? row.changed_by.sid)}
        </small>
      )}
      {row.link && (
        <div className="lean-actions">
          <button type="button" onClick={() => open(row.link!)}>
            {t('Open')} {row.link.procedure_id} {t('· Revision')} {row.link.revision}
          </button>
        </div>
      )}
      {owner.supervise && (row.status === 'requested' || row.status === 'assigned') && (
        <>
          <div className="lean-actions">
            <button type="button" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
              {expanded ? t('Hide actions') : t('Review request')}
            </button>
          </div>
          {expanded && <Decision owner={owner} row={row} create={create} done={done} />}
        </>
      )}
    </section>
  );
}

export function SopRequests({
  owner,
  back,
  create,
  open,
  scanned = false,
}: { back: () => void; scanned?: boolean } & Actions) {
  const t = useUiText();
  const [closed, show] = useLeanDraft(['sop-closed'], false);
  const [offset, page] = useLeanDraft(['sop-request-offset'], 0);
  const [asking, ask] = useLeanDraft(['sop-asking'], scanned, (prior) => scanned || prior);
  const [notice, tell] = useState('');
  const view = useLeanData(owner, lean.sopRequests, { closed, offset });
  function done(message: string) {
    tell(message);
    page(0);
    view.reload();
  }
  return (
    <>
      <LeanHeading
        title={owner.supervise ? t('Procedure requests') : t('My procedure requests')}
        back={back}
      >
        <button type="button" onClick={view.reload}>
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        <button
          type="button"
          className="lean-primary"
          disabled={asking || !view.data || view.data.sites?.length === 0}
          onClick={() => {
            ask(true);
            tell('');
          }}
        >
          <Plus size={16} />
          {t('Request procedure')}
        </button>
        <SopColorButton />
      </LeanHeading>
      <div className="lean-body lean-stack">
        {view.data?.sites?.length === 0 && (
          <p className="lean-caution">
            {t('Ask an administrator to add you to a site before requesting an instruction.')}
          </p>
        )}
        {asking && view.data && view.data.sites?.length !== 0 && (
          <Ask
            owner={owner}
            sites={view.data.sites}
            done={(message) => {
              ask(false);
              show(false);
              done(message);
            }}
          />
        )}
        {notice && (
          <p role="status" className="lean-confirm">
            {notice}
          </p>
        )}
        <div className="lean-actions">
          {['Open', 'Closed'].map((label, n) => (
            <button
              key={label}
              type="button"
              aria-pressed={closed === !!n}
              onClick={() => {
                show(!!n);
                page(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {view.data ? (
          <>
            {!view.data.items.length && (
              <p className="lean-panel">
                {closed
                  ? t('No closed requests.')
                  : t(
                      'No open requests. Choose Request procedure to describe a missing instruction.',
                    )}
              </p>
            )}
            {view.data.items.map((row) => (
              <Row
                key={row.request_id + row.version}
                owner={owner}
                row={row}
                create={create}
                open={open}
                done={done}
              />
            ))}
            <LeanPager size={20} offset={offset} next={view.data.next_offset} onPage={page} />
          </>
        ) : (
          <LeanLoading {...view} />
        )}
      </div>
    </>
  );
}
