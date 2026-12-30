import { useState } from 'react';
import type { SopSiteTeam, SopSiteSelection } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { Choices } from '../procedureAccess/GroupEditor';
import { readerLabels } from '../procedureAccess/rules';
import { teamChanges, teamProblem, matchesReview } from './team';

type ReaderNames = Map<string, string>;
const list = (ids: string[], names: ReaderNames) => ids.map((id) => names.get(id) ?? id).join(', ');

function TeamFields({
  data,
  draft,
  names,
  change,
}: {
  data: SopSiteTeam;
  draft: SopSiteSelection;
  names: ReaderNames;
  change: (selection: SopSiteSelection) => void;
}) {
  const t = useUiText();
  const editable = [...names.keys()].filter((id) => !data.protected.includes(id));
  return (
    <>
      <p>{t('Only the selected site changes. Central reading groups still apply.')}</p>
      <div className="rule-grid">
        <div className="lean-stack tight">
          {editable.length ? (
            <Choices
              title={t('Site readers')}
              reader
              names={names}
              choices={editable}
              selected={draft.members.filter((id) => editable.includes(id))}
              change={(ids) => change({ ...draft, members: [...data.protected, ...ids] })}
            />
          ) : (
            <p className="rule-info">
              {t(
                'No readers can be changed locally. Ask an administrator to select eligible readers.',
              )}
            </p>
          )}
          {data.fixed_readers > 0 && (
            <small>
              {t('Readers managed centrally')} · {data.fixed_readers}
            </small>
          )}
          {!!data.protected.length && (
            <small>
              {t('Reading groups require these readers')} · {list(data.protected, names)}
            </small>
          )}
        </div>
        <div className="lean-stack tight">
          <Choices
            title={t('Site tags')}
            choices={data.current.tags}
            selected={draft.tags}
            change={(tags) => change({ ...draft, tags })}
          />
          <small>
            {t(
              'Type a tag, then choose Use tag. Clear a selection to remove a suggestion. Saved instructions and access rules keep their tags.',
            )}
          </small>
        </div>
      </div>
    </>
  );
}

function TeamReview({
  checked,
  draft,
  names,
}: {
  checked: SopSiteTeam;
  draft: SopSiteSelection;
  names: ReaderNames;
}) {
  const t = useUiText();
  const { added, removed, addedTags, removedTags } = teamChanges(checked.current, draft);
  const view = checked.preview;
  if (!view) return null;
  return (
    <>
      <h3>
        {t('Review changes')} · {checked.site}
      </h3>
      <div className="rule-summary">
        {added.length > 0 && (
          <p>
            <b>{t('Readers to add')}</b> · {list(added, names)}
          </p>
        )}
        {removed.length > 0 && (
          <p>
            <b>{t('Readers to remove')}</b> · {list(removed, names)}
          </p>
        )}
        {addedTags.length > 0 && (
          <p>
            <b>{t('Add tags')}</b> · {addedTags.join(', ')}
          </p>
        )}
        {removedTags.length > 0 && (
          <p>
            <b>{t('Remove tags')}</b> · {removedTags.join(', ')}
          </p>
        )}
        <p>
          {t('Approved instructions with changed access')} · {view.instructions}
        </p>
        <p>
          {t('Open task dates losing access')} · {view.outstanding}
        </p>
        {view.outstanding > 0 && (
          <p className="lean-caution">{t('Reassign affected checks before removing readers.')}</p>
        )}
      </div>
    </>
  );
}

export function SiteTeam({
  owner,
  sites,
  initial,
  back,
}: {
  owner: LeanOwner;
  sites: string[];
  initial: string;
  back: () => void;
}) {
  const t = useUiText();
  const [site, choose] = useState(
    sites.includes(initial) ? initial : sites.length === 1 ? sites[0] : '',
  );
  const [edits, edit] = useState<SopSiteSelection>();
  const [checked, review] = useState<SopSiteTeam>();
  const [confirmed, confirm] = useState(false);
  const [reason, explain] = useState('');
  const [saved, acknowledge] = useState(false);
  const task = useLeanTask();
  const view = useLeanData(
    owner,
    lean.sopSiteTeam,
    { site },
    owner.supervise && !!site && sites.includes(site),
  );
  const data = view.data?.site === site ? view.data : undefined;
  const names = readerLabels(data?.candidates ?? []);
  const draft = edits ?? data?.current;
  const changed =
    data &&
    draft &&
    Object.values(teamChanges(data.current, draft)).some((diff) => diff.length > 0);
  const issue = data && draft ? teamProblem(data, draft) : '';
  function change(selection?: SopSiteSelection) {
    edit(selection);
    review(undefined);
    confirm(false);
    task.clearError();
    acknowledge(false);
    if (!selection) explain('');
  }
  function compare() {
    if (!data || !draft || !changed || issue) return;
    void task.run(async (signal) => {
      const result = await lean.sopSiteTeam(owner, { site, proposed: draft }, signal);
      if (!matchesReview(data, draft, result))
        throw new UiFailure('The site team changed. Reload before reviewing.');
      return result;
    }, review);
  }
  function save() {
    if (
      !checked?.preview ||
      !data ||
      !draft ||
      !confirmed ||
      !reason.trim() ||
      !matchesReview(data, draft, checked)
    )
      return;
    const command = {
      site,
      expected_revision: data.revision,
      proposed: draft,
      reviewed: checked.preview.digest,
      reason: reason.trim(),
      confirmed: true as const,
    };
    void task.run(
      (signal) => lean.sopSetSiteTeam(owner, command, signal),
      () => {
        change();
        acknowledge(true);
        view.reload();
      },
    );
  }
  return (
    <>
      <LeanHeading title={t('Manage site team')} back={task.busy ? undefined : back} />
      <div className="lean-body lean-stack sop-rules">
        <fieldset disabled={task.busy} className="lean-panel lean-stack rule-form">
          <label>
            {t('Site')}
            <select
              value={site}
              disabled={!!changed || !!checked}
              onChange={(event) => {
                change();
                choose(event.target.value);
              }}
            >
              <option value="" disabled>
                {t('Choose a site')}
              </option>
              {sites.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {saved && data && (
            <p className="lean-confirm" role="status">
              {t('Site changes saved.')}
            </p>
          )}
          {site && !data && (
            <LeanLoading
              error={view.data ? t('The site team changed. Reload before reviewing.') : view.error}
              reload={view.reload}
            />
          )}
          {data && draft && (
            <>
              {checked ? (
                <>
                  <TeamReview checked={checked} draft={draft} names={names} />
                  <label>
                    {t('Reason for change')}
                    <textarea
                      required
                      rows={3}
                      value={reason}
                      maxLength={1200}
                      onChange={(event) => explain(event.target.value)}
                    />
                  </label>
                  <label className="lean-check">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => confirm(event.target.checked)}
                    />
                    {t('I checked the reader and tag changes for this site.')}
                  </label>
                </>
              ) : (
                <TeamFields key={site} data={data} draft={draft} names={names} change={change} />
              )}
              {issue && <LeanProblem message={t(issue)} />}
              <LeanProblem message={task.error} />
              <div className="lean-actions">
                {checked ? (
                  <>
                    <button type="button" onClick={() => change(draft)}>
                      {t('Edit changes')}
                    </button>
                    <button
                      type="button"
                      className="lean-primary"
                      disabled={!confirmed || !reason.trim() || !!task.error}
                      onClick={save}
                    >
                      {task.busy ? t('Saving…') : t('Save site changes')}
                    </button>
                  </>
                ) : (
                  <>
                    {changed && (
                      <button type="button" onClick={() => change()}>
                        {t('Discard edits')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="lean-primary"
                      disabled={!changed || !!issue}
                      onClick={compare}
                    >
                      {task.busy ? t('Checking…') : t('Review changes')}
                    </button>
                  </>
                )}
                {task.error && (
                  <button
                    type="button"
                    onClick={() => {
                      change();
                      view.reload();
                    }}
                  >
                    {t('Discard edits and refresh')}
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
      </div>
    </>
  );
}
