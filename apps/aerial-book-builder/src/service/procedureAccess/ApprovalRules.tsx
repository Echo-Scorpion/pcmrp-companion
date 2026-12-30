import { useUiText } from '../interfaceLanguage';
import { LinkPause } from './LinkPause';
import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { SopAccessReport, SopApprovalRule, SopReadPolicy } from '../generated/types.gen';
import { Choices } from './GroupEditor';
import { readerLabels } from './rules';
import { SiteScope } from '../procedureSites/SiteScope';
import { siteRoot } from '../procedureSites/site';

export function ApprovalRules({
  data,
  policy,
  changePolicy,
}: {
  data: SopAccessReport;
  policy: SopReadPolicy;
  changePolicy: (value: SopReadPolicy) => void;
}) {
  const t = useUiText();
  const routes = policy.routes ?? [];
  function edit(routes: SopApprovalRule[]) {
    changePolicy({ ...policy, routes });
  }
  const [index, select] = useState(0);
  const rule = routes[index];
  const site = rule?.site
    ? policy.sites?.find((item) => siteRoot(item.name) === siteRoot(rule.site))
    : undefined;
  const names = readerLabels(
    (data.reviewers ?? []).filter(
      (person) =>
        !rule?.site ||
        site?.supervisors?.includes(person.sid) ||
        data.site_admins?.includes(person.sid),
    ),
  );
  const eligible = [...names.keys()].sort((a, b) => names.get(a)!.localeCompare(names.get(b)!));
  function change(value: Partial<SopApprovalRule>) {
    edit(routes.map((item, i) => (index === i ? { ...item, ...value } : item)));
  }
  return (
    <>
      <div className="lean-stack tight">
        <h3>{t('Who must approve a change?')}</h3>
        <p>
          {t(
            'Every release needs a supervisor signature. Add a rule for a folder or tag to choose who can sign. Subfolders and earlier approved locations count too.',
          )}
        </p>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!policy.require_tags}
            onChange={(event) => changePolicy({ ...policy, require_tags: event.target.checked })}
          />
          {t('Require at least one tag on every draft')}
        </label>
        <label className="lean-check">
          <input
            type="checkbox"
            checked={!!policy.hold_unassigned}
            onChange={(event) => changePolicy({ ...policy, hold_unassigned: event.target.checked })}
          />
          {t('Hold drafts without named reviewers')}
        </label>
        <small>
          {policy.hold_unassigned
            ? t(
                'Authors may save unassigned drafts. To release one, save a revision with named reviewers or a matching group.',
              )
            : t(
                'When nobody is named, any eligible supervisor can review the draft. Every matching rule still applies.',
              )}
        </small>
      </div>
      <LinkPause policy={policy} change={changePolicy} />
      <div className="rule-columns">
        <nav aria-label={t('Approval rules')}>
          {routes.map((item, i) => (
            <button type="button" key={i} aria-pressed={index === i} onClick={() => select(i)}>
              {item.name || t('New rule')}
            </button>
          ))}
          <button
            type="button"
            disabled={routes.length >= 24}
            onClick={() => {
              edit([
                ...routes,
                { name: '', folders: [], tags: [], required: [], independent: true },
              ]);
              select(routes.length);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            {t('Add rule')}
          </button>
        </nav>
        {!rule ? (
          <div className="lean-stack tight rule-start">
            <h4>{t('No folder or tag rules')}</h4>
            <p>
              {t(
                'Authors choose who signs each draft. For example, add a rule for Calibration so an inspector must sign every change.',
              )}
            </p>
          </div>
        ) : (
          <section
            className="lean-stack rule-editor"
            key={index}
            aria-label={t('Edit approval rule')}
          >
            <div className="lean-toolbar">
              <label className="lean-grow">
                {t('Rule name')}
                <input
                  maxLength={96}
                  placeholder={t('Example: Gauge inspection')}
                  value={rule.name}
                  onChange={(event) => change({ name: event.target.value })}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  edit(routes.filter((_, i) => index !== i));
                  select(Math.max(0, index - 1));
                }}
              >
                <Minus size={15} aria-hidden="true" />
                {t('Remove rule')}
              </button>
            </div>
            <SiteScope sites={policy.sites} value={rule.site} change={(site) => change({ site })} />
            <label>
              {t('Who must sign this rule?')}
              <select
                value={rule.mode ?? 'all'}
                onChange={(event) => change({ mode: event.target.value === 'any' ? 'any' : 'all' })}
              >
                <option value="all">{t('Everyone selected')}</option>
                <option value="any">{t('Any one selected reviewer')}</option>
              </select>
            </label>
            <small>
              {rule.mode === 'any'
                ? t(
                    'Select two to eight supervisors. Any one can cover this rule, even when others are away.',
                  )
                : t(
                    'Choose up to two reviewers. Leave the list empty to require an independent supervisor.',
                  )}{' '}
              {t(
                'A draft can require up to two signatures. Together they must cover every matching rule.',
              )}
            </small>
            <div className="rule-grid">
              <Choices
                title={t('Folders')}
                selected={rule.folders ?? []}
                choices={
                  site
                    ? data.folders.filter((folder) => siteRoot(folder) === siteRoot(site.name))
                    : data.folders
                }
                folder
                change={(folders) => change({ folders })}
              />
              <Choices
                title={t('Tags')}
                selected={rule.tags ?? []}
                choices={data.tags}
                change={(tags) => change({ tags })}
              />
              <Choices
                title={rule.mode === 'any' ? t('Alternate reviewers') : t('Required reviewers')}
                selected={rule.required ?? []}
                choices={eligible}
                names={names}
                reader
                change={(required) => change({ required })}
              />
            </div>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={rule.independent !== false}
                onChange={(event) => change({ independent: event.target.checked })}
              />
              {t('Require someone other than the author to approve')}
            </label>
            {rule.independent !== false && !!rule.required?.length && rule.mode !== 'any' && (
              <p className="lean-note">
                {t(
                  'A named reviewer cannot write the draft. Choose a different author or change the rule.',
                )}
              </p>
            )}
            {rule.independent !== false && eligible.length < 2 && (
              <p className="lean-caution">
                {t(
                  'Add a second Procedures supervisor in Settings before using independent approval.',
                )}
              </p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
