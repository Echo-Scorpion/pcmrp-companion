import { SharedTagField } from './sharedTags/SharedTagField';
import { useUiText } from './interfaceLanguage';
import { useState } from 'react';
import { Check, Copy, RotateCcw, Save } from 'lucide-react';
import { HistoryActor } from './HistoryActor';
import { LeanHeading, LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import { useLeanData, useLeanTask } from './leanHooks';
import { useLeanDraft } from './leanDrafts';
import type { LeanOwner } from './leanClient';
import { leanCode, leanDateTime, leanLabel } from './leanValues';
import {
  kanban,
  type Card,
  type KanbanAccess,
  type KanbanDecision,
  type KanbanPolicy,
  type Publication,
  type Submission,
} from './kanbanClient';
import { splitNames, tagProblem } from './kanbanCards';
import { HeadingFields } from './KanbanDesign';
import { KanbanCompare } from './KanbanCompare';
import ExcelExport from './ExcelExport';
import { exportVersions } from './kanbanExcel';
import { layouts, sizes } from './kanbanPaper';

type Screen = { owner: LeanOwner; close: () => void };
type Settings = Screen & { access: KanbanAccess; saved: () => void };

export function KanbanSettings(props: Settings) {
  const t = useUiText();
  const { access, close } = props;
  return (
    <>
      <LeanHeading title={t('Kanban settings')} back={close} />
      {access.can_configure && access.policy ? (
        <SettingsEditor {...props} initial={access.policy} />
      ) : (
        <LeanProblem message={t('Ask an Administrator to change Kanban settings.')} />
      )}
    </>
  );
}

function SettingsEditor({
  owner,
  close,
  access,
  initial,
  saved,
}: Settings & { initial: KanbanPolicy }) {
  const t = useUiText();
  const [policy, setPolicy, discard, restored] = useLeanDraft(
    ['kanban-settings', access.revision],
    initial,
  );
  const task = useLeanTask();
  const private_tags = splitNames(policy.private_tags.join(','));
  const labels = policy.headings;
  const tagError = tagProblem(private_tags);
  const problem = tagError
    ? t(tagError)
    : Object.values(labels).every((label) => label == null || leanLabel(label, 24)) &&
        leanCode(labels.trigger) !== leanCode(labels.refill)
      ? ''
      : t('Use short labels and different words for the trigger and refill.');
  return (
    <form
      className="lean-body lean-stack kb-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (!problem)
          void task.run(
            (signal) =>
              kanban.settings(
                owner,
                { expected_revision: access.revision, policy: { ...policy, private_tags } },
                signal,
                discard,
              ),
            () => {
              discard();
              saved();
            },
          );
      }}
    >
      {restored && (
        <p role="status">{t('Unsaved settings restored. Check the changes before saving.')}</p>
      )}
      <fieldset className="lean-stack" disabled={task.busy}>
        <section className="lean-panel lean-stack">
          <h3>{t('Who can use these cards?')}</h3>
          <label className="lean-check">
            <input
              type="checkbox"
              checked={policy.approval_required}
              onChange={(e) => setPolicy({ ...policy, approval_required: e.target.checked })}
            />
            {t('Require a second Kanban supervisor to approve changes')}
          </label>
          <small>
            {t(
              'Applies to new cards, edits, imports and retirements. Pending changes still need a decision. SOP approval is separate.',
            )}
          </small>
          <label>
            {t('Operator actions')}
            <select
              value={policy.operator_actions}
              onChange={(e) =>
                setPolicy({
                  ...policy,
                  operator_actions: e.target.value as KanbanPolicy['operator_actions'],
                })
              }
            >
              <option value="view">{t('View only')}</option>
              <option value="request">{t('View and request refills')}</option>
              <option value="confirm">{t('View, request and confirm refills')}</option>
            </select>
          </label>
          <SharedTagField
            label={t('Supervisor-only tags (comma separated)')}
            value={policy.private_tags.join(',')}
            maxLength={240}
            placeholder={t('Tool room, Controlled')}
            change={(value) => setPolicy({ ...policy, private_tags: value.split(',') })}
          />
          <small>
            {t(
              'Cards with any of these tags are hidden from operators, including when scanned. A printed copy is still readable. Collect old labels when access changes.',
            )}
          </small>
          <p>
            {t(
              'To share a tag with a procedure, open Procedures → Access and approval → Reading groups. Choose a group and turn on Kanban. Supervisor-only tags here still take priority.',
            )}
          </p>
        </section>
        <section className="lean-panel lean-stack">
          <h3>{t('Printed labels for new cards')}</h3>
          <p>
            {t(
              'To change existing cards, select them and choose Edit selected. Each changed card will get a new version.',
            )}
          </p>
          <HeadingFields value={labels} change={(headings) => setPolicy({ ...policy, headings })} />
        </section>
        <LeanProblem message={problem || task.error} />
        <div className="lean-actions">
          <button className="lean-primary" disabled={!!problem} type="submit">
            <Save size={16} />
            {t('Save Kanban settings')}
          </button>
          <button
            type="button"
            onClick={() => {
              discard();
              close();
            }}
          >
            {t('Cancel')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

type Reviews = Screen & {
  id?: string;
  notice: string;
  open: (id: string) => void;
  revise: (proposal: { card: Card; base: string; submission: string }) => void;
};
const decisions = { approve: 'Approved', return: 'Returned', withdraw: 'Withdrawn' } as const;

function ReviewItem({
  owner,
  item,
  done,
  open,
  revise,
}: {
  owner: LeanOwner;
  item: Submission;
  done: (message: string) => void;
  open: Reviews['open'];
  revise: Reviews['revise'];
}) {
  const t = useUiText();
  const task = useLeanTask();
  const [note, change, discard] = useLeanDraft(['kanban-review', item.submission], '');
  const author = item.author === owner.context.actor_sid;
  const protectedTerms = item.has_supplier && !owner.purchasing;
  const id = item.card.card_id;
  const status = item.decision
    ? t(decisions[item.decision])
    : author
      ? t('Awaiting another supervisor')
      : t('Needs your review');
  function decide(decision: KanbanDecision) {
    if (!leanLabel(note) || protectedTerms) return;
    void task.run(
      (signal) =>
        kanban.review(
          owner,
          { submission: item.submission, decision, note: note.trim() },
          signal,
          discard,
        ),
      (result) => {
        discard();
        done(
          t(decisions[decision]) +
            ' ' +
            id +
            (decision === 'approve'
              ? ' · V' + result.revision + t('. Replace the printed labels.')
              : t('. The released list is unchanged.')),
        );
      },
    );
  }
  return (
    <details className="lean-panel kb-fold kb-submission">
      <summary>
        <strong>
          {id} · {item.card.part_number}
        </strong>{' '}
        · {status} · {item.base_version === '0' ? t('New card') : t('From V') + item.base_version}
      </summary>
      <div className="lean-stack">
        <p>
          <HistoryActor id={item.author} name={item.author_name} /> ·{' '}
          {leanDateTime(item.submitted_at)} · {item.note}
        </p>
        {item.decision && (
          <p className="lean-note">
            {status} {t('by')} <HistoryActor id={item.reviewer} name={item.reviewer_name} />
            {item.decision_at && ' · ' + leanDateTime(item.decision_at)} · {item.review_note}
          </p>
        )}
        {protectedTerms && (
          <p role="status">
            {t(
              'Supplier details are protected. A supervisor with Purchasing access can review the full change.',
            )}
          </p>
        )}
        <KanbanCompare before={item.previous} after={item.card} />
        {!item.decision && !protectedTerms && (
          <>
            <p>
              {author
                ? t(
                    'A different supervisor must approve this change. To edit it, withdraw it first.',
                  )
                : t(
                    'Check the part, both counts, bin locations and any supplier details. Approval replaces the current card.',
                  )}
            </p>
            <label>
              {t('Decision note')}
              <input
                maxLength={96}
                value={note}
                disabled={task.busy}
                placeholder={
                  author
                    ? t('Why are you withdrawing it?')
                    : t('What did you check or what needs fixing?')
                }
                onChange={(e) => change(e.target.value)}
              />
            </label>
            <LeanProblem message={task.error} />
            <div className="lean-actions">
              {author ? (
                <button
                  type="button"
                  disabled={task.busy || !leanLabel(note)}
                  onClick={() => decide('withdraw')}
                >
                  {t('Withdraw change')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="lean-primary"
                    disabled={task.busy || !leanLabel(note)}
                    onClick={() => decide('approve')}
                  >
                    <Check size={16} />
                    {t('Approve and release')}
                  </button>
                  <button
                    type="button"
                    disabled={task.busy || !leanLabel(note)}
                    onClick={() => decide('return')}
                  >
                    <RotateCcw size={14} />
                    {t('Return for changes')}
                  </button>
                </>
              )}
            </div>
          </>
        )}
        <div className="lean-actions">
          {item.decision && item.decision !== 'approve' && author && !protectedTerms && (
            <button
              type="button"
              onClick={() =>
                revise({ card: item.card, base: item.base_version, submission: item.submission })
              }
            >
              {t('Revise this change')}
            </button>
          )}
          {(item.decision === 'approve' || item.previous) && (
            <button type="button" disabled={task.busy} onClick={() => open(id)}>
              {t('Open current card')}
            </button>
          )}
        </div>
      </div>
    </details>
  );
}

export function KanbanReviews({ owner, id, close, open, revise, notice }: Reviews) {
  const t = useUiText();
  const [filter, setFilter] = useLeanDraft<{
    view: 'pending' | 'reviewed';
    search: string;
    offset: number;
  }>(
    ['kanban-review-filter', id],
    { view: id ? 'reviewed' : 'pending', search: '', offset: 0 },
    (previous) => (notice ? { view: 'pending', search: '', offset: 0 } : previous),
  );
  const [message, setMessage] = useState(notice);
  const view = useLeanData(owner, kanban.desk, {
    ...filter,
    search: filter.search.trim(),
    card_id: id,
  });
  return (
    <>
      <LeanHeading title={t('Kanban reviews') + (id ? ' · ' + id : '')} back={close} />
      <section className="lean-body lean-stack">
        {message && (
          <p className="lean-note" role="status">
            {message}
          </p>
        )}
        <div className="lean-toolbar">
          <label>
            {t('Show changes')}
            <select
              value={filter.view}
              onChange={(e) =>
                setFilter({ ...filter, offset: 0, view: e.target.value as typeof filter.view })
              }
            >
              <option value="pending">{t('Waiting for review')}</option>
              <option value="reviewed">{t('Decisions')}</option>
            </select>
          </label>
          <label>
            {t('Search changes')}
            <input
              type="search"
              maxLength={80}
              placeholder={t('Card ID, part or note')}
              value={filter.search}
              onChange={(e) => setFilter({ ...filter, offset: 0, search: e.target.value })}
            />
          </label>
          <button type="button" onClick={view.reload}>
            {t('Refresh')}
          </button>
        </div>
        {!view.data ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {!view.data.submissions.length && (
              <p>
                {filter.view === 'pending'
                  ? t('No matching cards are waiting for review.')
                  : t('No matching decisions yet.')}
              </p>
            )}
            {view.data.submissions.map((item) => (
              <ReviewItem
                key={item.submission}
                owner={owner}
                item={item}
                open={open}
                revise={revise}
                done={(value) => {
                  setMessage(value);
                  setFilter({ ...filter, offset: 0 });
                  view.reload();
                }}
              />
            ))}
            <LeanPager
              offset={filter.offset}
              next={view.data.next_offset}
              size={10}
              onPage={(offset) => setFilter({ ...filter, offset })}
            />
          </>
        )}
      </section>
    </>
  );
}

function ReleasedChanges({
  versions,
  index,
  prior,
}: {
  versions: Publication[];
  index: number;
  prior?: Card | null;
}) {
  const t = useUiText();
  const item = versions[index];
  const adjacent = versions[index + 1];
  if (!/^[1-9][0-9]*$/.test(item.version) || item.version === '1') return null;
  const previous = (BigInt(item.version) - BigInt(1)).toString();
  const before = adjacent ? (adjacent.version === previous ? adjacent.card : undefined) : prior;
  if (!before || before.card_id !== item.card.card_id) return null;
  return (
    <details className="kb-fold">
      <summary>
        {t('Show changes')} · V{previous} → V{item.version}
      </summary>
      <KanbanCompare
        before={before}
        after={item.card}
        changesOnly
        versions={[previous, item.version]}
      />
    </details>
  );
}

const actions = {
  queue: 'Queued',
  unqueue: 'Removed from queue',
  printed: 'Printed',
  place: 'Placed',
} as const;
export function KanbanVersions({
  owner,
  id,
  close,
  copy,
  reviews,
}: Screen & { id: string; copy: (card: Card) => void; reviews: () => void }) {
  const t = useUiText();
  const [offset, setOffset] = useState(0);
  const page = useLeanData(owner, kanban.desk, { view: 'history', card_id: id, offset });
  const data = page.data;
  return (
    <>
      <LeanHeading title={t('Version history ·') + ' ' + id} back={close}>
        <button type="button" onClick={reviews}>
          {t('Review decisions')}
        </button>
        <ExcelExport
          disabled={!data}
          title={t('Export versions and print activity')}
          source={id}
          workbook={(signal) => exportVersions(owner, id, signal)}
        />
      </LeanHeading>
      <section className="lean-body lean-stack">
        {!data ? (
          <LeanLoading {...page} />
        ) : (
          <>
            {data.versions.length > 0 && <h3>{t('Released versions')}</h3>}
            {data.versions.map((item, index) => (
              <details key={item.version} className="lean-panel kb-fold">
                <summary>
                  <strong>
                    V{item.version} · {item.card.part_number} ·{' '}
                    {item.card.retired ? t('Retired') : item.card.area + ' / ' + item.card.bin}
                  </strong>{' '}
                  · {leanDateTime(item.changed_at)}
                </summary>
                <div className="lean-stack">
                  <p>
                    {t('Created by')} <HistoryActor id={item.author} name={item.author_name} />
                    {item.note && ' · ' + item.note}
                  </p>
                  {item.reviewer && (
                    <p>
                      {t('Approved by')}{' '}
                      <HistoryActor id={item.reviewer} name={item.reviewer_name} /> ·{' '}
                      {item.review_note}
                    </p>
                  )}
                  <ReleasedChanges versions={data.versions} index={index} prior={data.prior_card} />
                  <KanbanCompare after={item.card} />
                  {item.has_supplier && !owner.purchasing ? (
                    <small>
                      {t(
                        'Purchasing access is required to view the supplier details and duplicate this version.',
                      )}
                    </small>
                  ) : (
                    <div>
                      <button type="button" onClick={() => copy(item.card)}>
                        <Copy size={15} />
                        {t('Duplicate as a new card')}
                      </button>
                    </div>
                  )}
                </div>
              </details>
            ))}
            {data.prints.length > 0 && (
              <>
                <h3>{t('Print activity')}</h3>
                <div className="lean-scroll">
                  <table className="lean-table">
                    <thead>
                      <tr>
                        <th>{t('Version')}</th>
                        <th>{t('When')}</th>
                        <th>{t('Who')}</th>
                        <th>{t('Action')}</th>
                        <th>{t('Size and layout')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.prints.map((p, index) => (
                        <tr key={index}>
                          <td>V{p.version}</td>
                          <td>{leanDateTime(p.recorded_at)}</td>
                          <td>
                            <HistoryActor id={p.actor} name={p.actor_name} />
                          </td>
                          <td>{t(actions[p.action])}</td>
                          <td>
                            {[p.size && t(sizes[p.size]), p.layout && t(layouts[p.layout])]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {!data.versions.length && !data.prints.length && (
              <p>{t('No history found for this card.')}</p>
            )}
            <LeanPager offset={offset} next={data.next_offset} size={10} onPage={setOffset} />
          </>
        )}
      </section>
    </>
  );
}
