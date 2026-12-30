import { useState } from 'react';
import { CopyPlus } from 'lucide-react';
import type { ProcedureResponse, SopReviewers } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { lean, type LeanOwner } from '../leanClient';
import { LeanProblem } from '../LeanShared';
import { useLeanTask } from '../leanHooks';
import { leanIdHint } from '../leanValues';
import { LookupDialog } from '../LookupDialog';
import { routingProblem } from '../procedureAccess/approval';
import { readerLabels } from '../procedureAccess/rules';
import { copyLocations } from './site';
import { checkedPreview, copyProblem, copyScope, makeCopy, type Destination } from './copy';
import './copy.css';

type Props = {
  owner: LeanOwner;
  detail: ProcedureResponse;
  open: (id: string, revision: string) => void;
};

export default function SiteCopy({ owner, detail, open }: Props) {
  const t = useUiText();
  const [visible, show] = useState(false);
  const destinations = copyLocations(detail.content.folder, detail.sites);
  if (!owner.supervise || !destinations.length) return null;
  return (
    <>
      <button type="button" onClick={() => show(true)}>
        <CopyPlus size={15} aria-hidden />
        {t('Copy to another site')}
      </button>
      {visible && (
        <CopyDialog
          owner={owner}
          detail={detail}
          destinations={destinations}
          open={open}
          close={() => show(false)}
        />
      )}
    </>
  );
}

function CopyDialog({
  owner,
  detail,
  destinations,
  open,
  close,
}: Props & { destinations: string[]; close: () => void }) {
  const t = useUiText();
  const task = useLeanTask();
  const source = detail.selected;
  const [destination, edit] = useState<Destination>({
    site: destinations.length === 1 ? destinations[0] : '',
    subfolder: '',
    id: '',
    signoffs: detail.content.signoffs ?? 1,
  });
  const [review, inspect] = useState<SopReviewers>();
  const [reason, explain] = useState('');
  const [assigned, assign] = useState<string[]>([]);
  const [confirmed, confirm] = useState(false);
  const [interrupted, stopped] = useState(false);
  const scope = copyScope(detail, destination);
  const preview = review?.copy_preview;
  const author = owner.context.actor_sid;
  const choices = readerLabels(review?.people.filter((person) => person.sid !== author) ?? []);
  const pool = !!review?.route?.pools?.length;
  const approvers = pool ? [] : assigned;
  const problem = routingProblem(review?.route, approvers, author, [], false, t);
  const ready =
    confirmed &&
    !problem &&
    reason.trim() &&
    (pool || new Set(assigned.filter((sid) => choices.has(sid))).size === destination.signoffs);
  const originalIssue = copyProblem(detail);
  function compare() {
    if (!scope) return;
    void task.run(
      async (signal) => {
        const data = await lean.sopReviewers(owner, { scope }, signal);
        checkedPreview(detail, destination, data);
        return data;
      },
      (result) => {
        inspect(result);
        confirm(false);
        stopped(false);
        assign(
          Array.from({ length: destination.signoffs }, (_, i) => result.route?.required[i] ?? ''),
        );
      },
    );
  }
  function save() {
    if (!review || !ready || !scope || !owner.supervise || interrupted) return;
    void task.run(
      async (signal) => {
        const cmd = makeCopy(detail, destination, review, author, approvers, reason);
        try {
          const result = await lean.saveProcedure(owner, cmd, signal);
          if (
            result.reference !== cmd.content.procedure_id ||
            result.revision !== '1' ||
            result.outcome !== 'draft'
          )
            throw new Error(
              t(
                'Check the destination library before trying again. No matching receipt was returned.',
              ),
            );
          return result;
        } catch (error) {
          if (!signal.aborted) stopped(true);
          throw error;
        }
      },
      (result) => open(result.reference, result.revision),
    );
  }
  return (
    <LookupDialog
      title={t('Copy to another site')}
      closeLabel={t('Close site copy')}
      onClose={() => {
        if (!task.busy) close();
      }}
    >
      <fieldset className="site-copy-panel" disabled={task.busy}>
        <div>
          <strong>
            {t('Copy from')} · {detail.content.folder} · {source.procedure_id} {t('· Revision')}{' '}
            {source.revision}
          </strong>
          <h3>{detail.content.title}</h3>
          <p>
            {t(
              'The original stays in place. The receiving site gets a separate draft and must review it before use. Training records, signatures and job history stay with the original.',
            )}
          </p>
        </div>
        {originalIssue ? (
          <p className="lean-caution">{originalIssue}</p>
        ) : !preview ? (
          <>
            <div className="site-copy-fields">
              <label>
                {t('Destination site')}
                <select
                  value={destination.site}
                  onChange={(e) => edit({ ...destination, site: e.target.value })}
                >
                  <option value="">{t('Choose a site')}</option>
                  {destinations.map((site) => (
                    <option value={site} key={site}>
                      {site}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('Subfolder (optional)')}
                <input
                  value={destination.subfolder}
                  maxLength={96}
                  placeholder={t('Inspection / Line 1')}
                  onChange={(e) => edit({ ...destination, subfolder: e.target.value })}
                />
              </label>
              <label>
                {t('New procedure ID')}
                <input
                  value={destination.id}
                  maxLength={31}
                  placeholder="GAGE-02"
                  onChange={(e) => edit({ ...destination, id: e.target.value.toUpperCase() })}
                />
              </label>
              <label>
                {t('Approval required')}
                <select
                  disabled={detail.content.signoffs === 2}
                  value={destination.signoffs}
                  onChange={(e) =>
                    edit({ ...destination, signoffs: e.target.value === '2' ? 2 : 1 })
                  }
                >
                  <option value="1">{t('One independent signature')}</option>
                  <option value="2">{t('Two independent signatures')}</option>
                </select>
              </label>
            </div>
            <small>
              {leanIdHint}{' '}
              {t('Choose a new ID and keep the full folder name within 96 characters.')}
            </small>
            <div className="site-copy-actions">
              <button type="button" disabled={!scope} className="site-next" onClick={compare}>
                {task.busy ? t('Checking…') : t('Review copy')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="site-copy-check">
              <strong>
                {scope?.procedure_id} · {scope?.folder}
              </strong>
              <p>
                {preview.readers} {t('eligible readers after approval ·')} {preview.supervisors}{' '}
                {t('supervisors ·')} {preview.attachments} {t('photos or files ·')}{' '}
                {detail.content.steps.length} {t('steps')}
              </p>
              <p>
                {t('Tags ·')} {detail.content.tags?.join(', ') || t('None')}
              </p>
            </div>
            <div>
              <strong>{t('Reviewers at the destination')}</strong>
              <p>{review?.route?.rules.join(' · ')}</p>
              {pool ? (
                <p>
                  {destination.signoffs === 1 ? t('One signature') : t('Two signatures')}{' '}
                  {t('required from')}{' '}
                  {review?.route?.candidates
                    ?.map((sid) => choices.get(sid) ?? t('Unavailable reviewer'))
                    .join(', ') || t('no available group')}
                  .
                </p>
              ) : (
                <div className="site-copy-fields">
                  {assigned.map((selected, i) => (
                    <label key={i}>
                      {t('Reviewer')} {i + 1}
                      <select
                        value={selected}
                        onChange={(e) => {
                          assign(assigned.map((v, j) => (j === i ? e.target.value : v)));
                          confirm(false);
                        }}
                      >
                        <option value="">{t('Choose a supervisor')}</option>
                        {[...choices].map(([id, name]) => (
                          <option
                            key={id}
                            value={id}
                            disabled={assigned.includes(id) && selected !== id}
                          >
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              {choices.size < destination.signoffs && (
                <p role="alert">
                  {t('Ask an administrator to add another supervisor to the destination site.')}
                </p>
              )}
              {problem && <p role="alert">{problem}</p>}
            </div>
            <label>
              {t('Reason for this copy')}
              <input
                maxLength={1200}
                value={reason}
                onChange={(e) => {
                  explain(e.target.value);
                  confirm(false);
                }}
                placeholder={t('Start the same inspection at the South bench')}
              />
            </label>
            <label className="site-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => confirm(e.target.checked)}
              />
              {t('I checked both sites and the destination reviewers.')}
            </label>
            <div className="site-copy-actions">
              <button
                type="button"
                onClick={() => {
                  inspect(undefined);
                  task.clearError();
                  confirm(false);
                }}
              >
                {t('Back to destination')}
              </button>
              <button
                type="button"
                disabled={!ready || interrupted}
                className="site-next"
                onClick={save}
              >
                {task.busy ? t('Saving…') : t('Create destination draft')}
              </button>
            </div>
            {interrupted && (
              <p role="alert">
                {t(
                  'Check the new ID in Procedures and resolve any pending save before trying again.',
                )}
              </p>
            )}
          </>
        )}
        <LeanProblem message={task.error} />
      </fieldset>
    </LookupDialog>
  );
}
