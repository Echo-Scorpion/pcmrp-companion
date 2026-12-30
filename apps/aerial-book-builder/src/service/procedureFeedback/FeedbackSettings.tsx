import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { useState } from 'react';
import type { SopFeedbackPolicy, SopFeedbackQuery } from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import { changeRequest, checkedPolicy, savePolicy, type Scope } from './policy';
import './feedback.css';

type Props = { owner: LeanOwner; procedureId?: string; back: () => void };
type Query = Omit<SopFeedbackQuery, 'expected_context'>;

async function load(owner: LeanOwner, query: Query, signal: AbortSignal) {
  if (!owner.supervise || !owner.procedures || !owner.valid())
    throw new UiFailure('Reopen Procedures to check your access.');
  return checkedPolicy(
    await lean.sopFeedbackPolicy(owner, query, signal),
    query.procedure_id ?? undefined,
  );
}

function PolicyForm({
  owner,
  policy,
  refresh,
}: {
  owner: LeanOwner;
  policy: SopFeedbackPolicy;
  refresh: (notice?: string) => void;
}) {
  const t = useUiText();
  const {
    procedure_id: key,
    existing_total: total,
    existing_enabled: enabled,
    future_enabled: future,
  } = policy;
  const [scope, choose] = useState<Scope>(key ? 'procedure' : 'future');
  const [value, set] = useState('');
  const [note, edit] = useState('');
  const [confirmed, check] = useState(false);
  const task = useLeanTask();
  const on = value === 'on';
  const existing = scope === 'existing' || scope === 'all';
  const existingCount =
    total + ' ' + (total === 1 ? t('existing procedure') : t('existing procedures'));
  const target = key
    ? t('all revisions of') + ' ' + key
    : scope === 'all'
      ? existingCount + ' ' + t('and all future procedures')
      : existing
        ? existingCount
        : t('future procedures only');
  const changes = key
    ? Number(on !== policy.enabled)
    : existing
      ? on
        ? total - enabled
        : enabled
      : 0;
  const defaultChanges = (scope === 'future' || scope === 'all') && future !== on;
  const changed = !!value && (!!changes || defaultChanges);
  const sentence = (on ? t('Turn feedback on for') : t('Turn feedback off for')) + ' ' + target;
  function reset() {
    check(false);
    task.clearError();
  }
  function save() {
    if (!changed || !note.trim() || !confirmed || task.busy) return;
    void task.run(
      async (signal) => {
        const command = changeRequest(policy, scope, on, note);
        return savePolicy(
          policy,
          command,
          {
            valid: () => owner.procedures && owner.supervise && owner.valid(),
            read: () => load(owner, key ? { procedure_id: key } : {}, signal),
            save: (body) => lean.sopSetFeedback(owner, body, signal),
          },
          signal,
        );
      },
      () =>
        refresh(
          (on ? t('Feedback turned on for') : t('Feedback turned off for')) + ' ' + target + '.',
        ),
    );
  }
  return (
    <section className="lean-stack">
      <div className="lean-panel lean-stack tight">
        {key ? (
          <>
            <h3>
              {key} {t('· Feedback is')} {policy.enabled ? t('on') : t('off')}
            </h3>
            <p>
              {t(
                'This setting follows the procedure ID, including earlier sheets and later revisions.',
              )}
            </p>
          </>
        ) : (
          <>
            <h3>
              {t('Feedback is on for')} {enabled} {t('of')} {existingCount}
            </h3>
            <p>
              {t('Feedback for future procedures is')} {future ? t('on') : t('off')}
              {t(
                '. Existing procedures include IDs with drafts. A later revision keeps its procedure’s setting.',
              )}
            </p>
          </>
        )}
      </div>
      <p>
        {t(
          'Turning feedback on allows signed-in readers to send comments. Readers with print access also get a feedback code on approved sheets. Turning it off blocks new comments from old copies too. Earlier comments, responses and requests for missing instructions stay available.',
        )}
      </p>
      <fieldset className="lean-stack" disabled={task.busy}>
        <div className="lean-fields">
          {!key && (
            <label>
              {t('Apply to')}
              <select
                value={scope}
                onChange={(e) => {
                  choose(e.target.value as Scope);
                  set('');
                  reset();
                }}
              >
                <option value="future">{t('Future procedures only')}</option>
                <option value="existing">{t('Existing procedures only')}</option>
                <option value="all">{t('Existing and future procedures')}</option>
              </select>
            </label>
          )}
          <label>
            {t('Accept new feedback')}
            <select
              value={value}
              onChange={(e) => {
                set(e.target.value);
                reset();
              }}
            >
              <option value="">{t('Choose a setting')}</option>
              <option value="on">{t('On')}</option>
              <option value="off">{t('Off')}</option>
            </select>
          </label>
        </div>
        {existing && (
          <p className="lean-caution">
            {t(
              'This replaces individual choices across all folders, including restricted procedures.',
            )}
          </p>
        )}
        {value && !changed && (
          <p role="status">{t('This selection already matches the current settings.')}</p>
        )}
        {changed && (
          <>
            {existing && (
              <p role="status">
                {changes} {t('of')} {existingCount} {t('will change.')}
              </p>
            )}
            <label>
              {t('Reason for changing feedback')}
              <textarea
                value={note}
                maxLength={1200}
                rows={2}
                onChange={(e) => {
                  edit(e.target.value);
                  reset();
                }}
              />
            </label>
            <label className="lean-check">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => check(e.target.checked)}
              />
              {sentence}
            </label>
          </>
        )}
        <div className="lean-actions">
          <button
            type="button"
            className="lean-primary"
            disabled={!changed || !confirmed || !note.trim()}
            onClick={save}
          >
            {task.busy ? t('Checking settings…') : t('Save feedback settings')}
          </button>
          <button type="button" onClick={() => refresh()}>
            {t('Refresh settings')}
          </button>
        </div>
        <LeanProblem message={task.error} />
      </fieldset>
    </section>
  );
}

export function FeedbackSettings({ owner, procedureId, back }: Props) {
  const t = useUiText();
  const permitted = owner.supervise && owner.procedures;
  const result = useLeanData(
    owner,
    load,
    procedureId ? { procedure_id: procedureId } : {},
    permitted,
  );
  const [notice, tell] = useState('');
  if (!permitted) return null;
  return (
    <>
      <LeanHeading
        title={procedureId ? t('Procedure feedback') : t('Feedback settings')}
        back={back}
      />
      <section className="lean-body lean-stack sop-feedback">
        {notice && (
          <p role="status" className="lean-confirm">
            {notice}
          </p>
        )}
        {result.data ? (
          <PolicyForm
            owner={owner}
            policy={result.data}
            refresh={(message) => {
              tell(message ?? '');
              result.reload();
            }}
          />
        ) : (
          <LeanLoading {...result} />
        )}
      </section>
    </>
  );
}
