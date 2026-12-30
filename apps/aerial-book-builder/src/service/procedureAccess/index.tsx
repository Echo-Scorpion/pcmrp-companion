import { useUiText } from '../interfaceLanguage';
import { useState } from 'react';
import { ArrowRight, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { leanDateTime } from '../leanValues';
import type { SopAccessReport, SopReadPolicy } from '../generated/types.gen';
import { GroupEditor } from './GroupEditor';
import { ApprovalRules } from './ApprovalRules';
import { LinkPauseReview } from './LinkPause';
import { approvalError } from './approval';
import { AccessReview } from './Review';
import { emptyGroup, policyKey, reviewReady, ruleError } from './rules';
import { SiteEditor } from '../procedureSites/SiteEditor';
import { siteError } from '../procedureSites/site';
import './access.css';

function EditRules({
  owner,
  data,
  reload,
  confirmed,
}: {
  owner: LeanOwner;
  data: SopAccessReport;
  reload: () => void;
  confirmed: () => void;
}) {
  const t = useUiText();
  const [policy, edit] = useState<SopReadPolicy>(data.policy);
  const [index, select] = useState(0);
  const [tab, setTab] = useState<'groups' | 'approval' | 'sites'>('groups');
  const [preview, review] = useState<SopAccessReport>();
  const [reason, explain] = useState('');
  const [checkedCards, confirmCards] = useState(false);
  const [checkedApproval, confirmApproval] = useState(false);
  const [checkedLinks, confirmLinks] = useState(false);
  const [checkedSites, confirmSites] = useState(false);
  const task = useLeanTask();
  const groups = policy.groups ?? [];
  const changed = policyKey(policy) !== policyKey(data.policy);
  const readerError = ruleError(policy, data.people, data.kanban_people, t);
  const reviewerError = approvalError(policy.routes ?? [], data.reviewers ?? [], t);
  const error = readerError
    ? t('Reading groups') + ' · ' + readerError
    : reviewerError
      ? t('Approval rules ·') + ' ' + reviewerError
      : siteError(policy, data, t);
  function change(value: SopReadPolicy) {
    task.clearError();
    confirmCards(false);
    confirmApproval(false);
    confirmLinks(false);
    confirmSites(false);
    review(undefined);
    edit(value);
  }
  function compare() {
    if (error || !changed) return;
    confirmCards(false);
    confirmApproval(false);
    confirmLinks(false);
    confirmSites(false);
    void task.run(async (signal) => {
      const next = await lean.sopAccess(owner, { proposed: policy }, signal);
      if (
        next.revision !== data.revision ||
        !next.preview ||
        policyKey(next.policy) !== policyKey(data.policy)
      )
        throw new Error(t('Someone changed the rules. Reload to see the saved settings.'));
      return next;
    }, review);
  }
  function save() {
    if (
      !preview?.preview ||
      !reviewReady(
        data.revision,
        preview.revision,
        preview.preview,
        reason,
        checkedCards,
        checkedApproval,
        checkedSites,
        checkedLinks,
      )
    )
      return;
    const command = {
      expected_revision: data.revision,
      reviewed: preview.preview.digest,
      reason: reason.trim(),
      proposed: policy,
      ...(preview.preview.kanban_changed ? { reviewed_kanban: true } : {}),
      ...(preview.preview.approval_changed ? { reviewed_approval: true } : {}),
      ...(preview.preview.link_pause_changed ? { reviewed_links: true } : {}),
      ...(preview.preview.sites_changed ? { reviewed_sites: true } : {}),
    };
    void task.run((signal) => lean.sopSetAccess(owner, command, signal), confirmed);
  }
  const group = groups[index];
  return (
    <fieldset className="lean-panel lean-stack rule-form" disabled={task.busy}>
      {!preview ? (
        <>
          <div className="lean-actions" role="group" aria-label={t('Rule type')}>
            <button type="button" aria-pressed={tab === 'groups'} onClick={() => setTab('groups')}>
              {t('Reading groups')}
            </button>
            <button
              type="button"
              aria-pressed={tab === 'approval'}
              onClick={() => setTab('approval')}
            >
              {t('Approval rules')}
            </button>
            {data.site_admins && (
              <button type="button" aria-pressed={tab === 'sites'} onClick={() => setTab('sites')}>
                {t('Sites')}
              </button>
            )}
          </div>
          {tab === 'sites' ? (
            <SiteEditor data={data} policy={policy} change={change} />
          ) : tab === 'approval' ? (
            <ApprovalRules data={data} policy={policy} changePolicy={change} />
          ) : (
            <>
              <div className="lean-stack tight">
                <h3>{t('Who can read these instructions?')}</h3>
                <p>
                  {policy.sites?.length
                    ? t(
                        'Site membership is required. Reading groups further limit what a reader can see. Local supervisors keep access within their sites.',
                      )
                    : t(
                        'Everyone with Procedures can read an approved instruction unless a group protects it. Supervisors and administrators keep access. Add people to Procedures in Settings first.',
                      )}
                </p>
                <p>
                  {t(
                    'Older revisions stay protected. If a procedure links to a protected one, both use the rule. A reader must belong to every group that matches.',
                  )}
                </p>
              </div>
              <div className="rule-columns">
                <nav aria-label={t('Reading groups')}>
                  {groups.map((item, i) => (
                    <button
                      type="button"
                      key={i}
                      aria-pressed={index === i}
                      onClick={() => select(i)}
                    >
                      <span>{item.name.trim() || t('New group')}</span>
                      <small>
                        {item.members?.length || 0}{' '}
                        {item.members?.length === 1 ? t('reader') : t('readers')}
                        {item.kanban &&
                          ' · ' + t('Kanban') + ' ' + (item.kanban_members?.length ?? 0)}
                      </small>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      change({ ...policy, groups: [...groups, emptyGroup()] });
                      select(groups.length);
                    }}
                    disabled={groups.length >= 24}
                  >
                    <Plus size={16} aria-hidden="true" />
                    {t('Add group')}
                  </button>
                </nav>
                {group ? (
                  <GroupEditor
                    key={index}
                    data={data}
                    group={group}
                    sites={policy.sites}
                    update={(value) =>
                      change({
                        ...policy,
                        groups: groups.map((item, i) => (i === index ? value : item)),
                      })
                    }
                    remove={() => {
                      change({ ...policy, groups: groups.filter((_, i) => i !== index) });
                      select(Math.max(0, index - 1));
                    }}
                  />
                ) : (
                  <div className="lean-stack tight rule-start">
                    <h4>{t('No restricted folders or tags')}</h4>
                    <p>
                      {t(
                        'For example, add a Cutting group, choose the Setup folder and select the people who should read those sheets.',
                      )}
                    </p>
                  </div>
                )}
              </div>
              <div className="lean-stack tight">
                <label className="lean-check">
                  <input
                    type="checkbox"
                    checked={policy.reader_print !== false}
                    onChange={(event) => change({ ...policy, reader_print: event.target.checked })}
                  />
                  {t('Allow readers to print and save Word copies')}
                </label>
                <small>
                  {t(
                    'Applies to all procedures. Turning this off keeps on-screen instructions and job checks available.',
                  )}
                </small>
              </div>
            </>
          )}
          {data.reason && (
            <p className="rule-info">
              {t('Last change ·')} {data.changed_by || t('Administrator')} ·{' '}
              {data.changed_at && leanDateTime(data.changed_at)} · {data.reason}
            </p>
          )}
          {!!error && <p className="lean-caution">{error}</p>}
        </>
      ) : (
        <>
          <AccessReview review={preview} reason={reason} change={explain} policy={policy} />
          {preview.preview?.link_pause_changed && (
            <LinkPauseReview
              preview={preview.preview}
              pause={!!policy.pause_changed_links}
              checked={checkedLinks}
              confirm={confirmLinks}
            />
          )}
          {preview.preview?.sites_changed && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={checkedSites}
                onChange={(e) => confirmSites(e.target.checked)}
              />
              {t(
                'I checked the site memberships and which instructions and codes will be affected.',
              )}
            </label>
          )}
          {preview.preview?.approval_changed && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={checkedApproval}
                onChange={(event) => confirmApproval(event.target.checked)}
              />
              {t('I checked who can approve and which drafts may need a new revision.')}
            </label>
          )}
          {preview.preview?.kanban_changed && (
            <label className="lean-check">
              <input
                type="checkbox"
                checked={checkedCards}
                onChange={(event) => confirmCards(event.target.checked)}
              />
              {t('I checked which cards and open refills these Kanban readers can see.')}
            </label>
          )}
        </>
      )}
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        {preview ? (
          <>
            <button
              type="button"
              onClick={() => {
                review(undefined);
                task.clearError();
              }}
            >
              {t('Back to rules')}
            </button>
            <button
              type="button"
              className="lean-primary"
              disabled={
                !!error ||
                !changed ||
                !reviewReady(
                  data.revision,
                  preview.revision,
                  preview.preview,
                  reason,
                  checkedCards,
                  checkedApproval,
                  checkedSites,
                  checkedLinks,
                )
              }
              onClick={save}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              {task.busy ? t('Saving…') : t('Save rules')}
            </button>
          </>
        ) : (
          <>
            {changed && (
              <button
                type="button"
                onClick={() => {
                  change(data.policy);
                  select(0);
                  explain('');
                }}
              >
                {t('Discard edits')}
              </button>
            )}
            <button
              type="button"
              className="lean-primary"
              disabled={!!error || !changed}
              onClick={compare}
            >
              {task.busy ? t('Checking…') : t('Review changes')}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </>
        )}
        {!!task.error && (
          <button type="button" onClick={reload}>
            <RefreshCw size={16} aria-hidden="true" />
            {t('Reload saved rules')}
          </button>
        )}
      </div>
    </fieldset>
  );
}

export default function ProcedureAccess({ owner, back }: { owner: LeanOwner; back: () => void }) {
  const t = useUiText();
  const view = useLeanData(owner, lean.sopAccess, {}, owner.supervise);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <LeanHeading title={t('Access and approval')} back={back} />
      <div className="lean-body lean-stack sop-rules">
        {saved && view.data && (
          <p role="status" className="lean-confirm">
            {t('Procedure rules saved.')}
          </p>
        )}
        {!owner.supervise ? (
          <LeanProblem message={t('Only an administrator can manage reading access.')} />
        ) : view.data ? (
          <EditRules
            key={view.data.revision}
            owner={owner}
            data={view.data}
            reload={() => {
              setSaved(false);
              view.reload();
            }}
            confirmed={() => {
              setSaved(true);
              view.reload();
            }}
          />
        ) : (
          <LeanLoading error={view.error} reload={view.reload} />
        )}
      </div>
    </>
  );
}
