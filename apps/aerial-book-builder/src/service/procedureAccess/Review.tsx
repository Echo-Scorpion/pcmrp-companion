import { useUiText } from '../interfaceLanguage';
import { readerLabels } from './rules';
import { SiteInventory } from '../procedureSites/SiteEditor';
import type { SopAccessReport, SopReadPolicy } from '../generated/types.gen';

export function PolicyDetails({ policy, data }: { policy: SopReadPolicy; data: SopAccessReport }) {
  const t = useUiText();
  const names = readerLabels(data.people);
  const cards = readerLabels(data.kanban_people ?? []);
  const signatures = readerLabels(data.reviewers ?? []);
  return (
    <div className="rule-summary">
      {policy.sites?.map((place) => (
        <div key={place.name}>
          <strong>
            {t('Site')} · {place.name}
          </strong>
          <p>
            {t('Site readers')} ·{' '}
            {place.members?.map((id) => names.get(id) ?? id).join(', ') || t('None')}
          </p>
          <p>
            {t('Site supervisors')} ·{' '}
            {place.supervisors?.map((id) => signatures.get(id) ?? id).join(', ') ||
              t('Administrators only')}
          </p>
          {!!place.managers?.length && (
            <p>
              {t('Site managers')} ·{' '}
              {place.managers.map((id) => signatures.get(id) ?? id).join(', ')}
            </p>
          )}
          {!!place.eligible_readers?.length && (
            <p>
              {t('Eligible site readers')} ·{' '}
              {place.eligible_readers.map((id) => names.get(id) ?? id).join(', ')}
            </p>
          )}
          {place.reader_tags?.map(({ sid, tags }) => (
            <p key={sid}>
              {t('Tagged instructions only')} · <bdi>{names.get(sid) ?? sid}</bdi> ·{' '}
              <bdi>{tags.join(' · ')}</bdi>
            </p>
          ))}
          {place.reader_tags?.length === 0 && (
            <p>
              {t('Reader limits')} · {t('None')}
            </p>
          )}
          {!!place.tags?.length && (
            <p>
              {t('Site tags')} · {place.tags.join(', ')}
            </p>
          )}
        </div>
      ))}
      <p>{policy.require_tags ? t('At least one tag required.') : t('Tags optional.')}</p>
      <p>
        {policy.hold_unassigned
          ? t('Unassigned drafts are held until revised.')
          : t('Unassigned drafts go to eligible supervisors for review.')}
      </p>
      {(policy.routes ?? []).map((rule) => (
        <div key={rule.name}>
          <strong>
            {t('Approval ·')} {rule.name}
          </strong>
          {rule.site && (
            <p>
              {t('Site')} · {rule.site}
            </p>
          )}
          {!!rule.folders?.length && (
            <p>
              {t('Folders ·')} {rule.folders.join(', ')}
            </p>
          )}
          {!!rule.tags?.length && (
            <p>
              {t('Tags ·')} {rule.tags.join(', ')}
            </p>
          )}
          <p>
            {rule.required?.length
              ? (rule.mode === 'any' ? t('Any one ·') : t('Required ·')) +
                ' ' +
                rule.required
                  .map((id) => signatures.get(id) ?? t('Unavailable reviewer'))
                  .join(', ')
              : t('Any supervisor')}
          </p>
          <p>
            {rule.independent === false ? t('The author may sign.') : t('The author cannot sign.')}
          </p>
        </div>
      ))}
      <p>
        {policy.reader_print === false
          ? t('Readers can use instructions on screen only.')
          : t('Readers can print and save Word copies.')}
      </p>
      {!policy.groups?.length ? (
        <p>
          {policy.sites?.length
            ? t('Reading follows site membership.')
            : t('Everyone with Procedures can read all approved instructions.')}
        </p>
      ) : (
        policy.groups.map((group) => (
          <div key={group.name}>
            <strong>{group.name}</strong>
            {group.site && (
              <p>
                {t('Site')} · {group.site}
              </p>
            )}
            {!!group.folders?.length && (
              <p>
                {t('Folders ·')} {group.folders.join(', ')}
              </p>
            )}
            {!!group.tags?.length && (
              <p>
                {t('Tags ·')} {group.tags.join(', ')}
              </p>
            )}
            <p>
              {group.members?.length
                ? t('Readers ·') +
                  ' ' +
                  group.members.map((s) => names.get(s) ?? s + ' ' + t('(unavailable)')).join(', ')
                : t('Supervisors and administrators only')}
            </p>
            {group.kanban && (
              <p>
                {t('Kanban readers ·')}{' '}
                {group.kanban_members?.length
                  ? group.kanban_members
                      .map((id) => cards.get(id) ?? t('Unavailable reader'))
                      .join(', ')
                  : t('Kanban supervisors and administrators only')}
              </p>
            )}
          </div>
        ))
      )}
    </div>
  );
}
export function AccessReview({
  review,
  policy,
  reason,
  change,
}: {
  review: SopAccessReport;
  policy: SopReadPolicy;
  reason: string;
  change: (value: string) => void;
}) {
  const t = useUiText();
  const preview = review.preview!;
  return (
    <div className="lean-stack">
      <h3>{t('Check who can read and approve')}</h3>
      <SiteInventory inventory={preview.site_inventory} />
      {preview.sites_changed && !policy.sites?.length && (
        <p className="lean-caution">
          {t(
            'Removing the final site returns all instructions and requests to shared access. Only reading groups will continue to restrict readers.',
          )}
        </p>
      )}
      {preview.approval_changed && (
        <p>
          {t(
            'These settings apply to new drafts and the next approval. A saved group or hold still protects its original revision. Each release requires a signed review.',
          )}
        </p>
      )}
      {!!preview.pending_review && (
        <p className="lean-caution">
          {t('Drafts awaiting review under these approval rules ·')} {preview.pending_review}
          {t('. A supervisor may need to save a new draft with the required reviewers.')}
        </p>
      )}
      <div className="rule-totals">
        <div>
          <strong>{preview.restricted}</strong>{' '}
          {preview.restricted === 1 ? t('protected procedure') : t('protected procedures')}
        </div>
        <div>
          <strong>{preview.linked}</strong> {t('included through links')}
        </div>
        <div>
          <strong>{preview.outstanding}</strong>{' '}
          {preview.outstanding === 1 ? t('task') : t('tasks')} {t('hidden from assignees')}
        </div>
      </div>
      {!!preview.examples.length && (
        <p>
          {t('Protected IDs')}
          {preview.restricted > preview.examples.length
            ? ' (' + t('first') + ' ' + preview.examples.length + ')'
            : ''}{' '}
          · {preview.examples.join(', ')}
        </p>
      )}
      {(preview.kanban_changed || !!preview.kanban_cards) && (
        <div className="lean-stack tight">
          <h4>{t('Kanban after this change')}</h4>
          <p>
            {t('Cards covered by shared tags ·')} {preview.kanban_cards ?? 0}
            {t('. Open refills on those cards ·')} {preview.kanban_open ?? 0}.
          </p>
          {!!preview.kanban_examples?.length && (
            <p>
              {preview.kanban_examples.length < (preview.kanban_cards ?? 0)
                ? t('Sample card IDs')
                : t('Card IDs')}{' '}
              · {preview.kanban_examples.join(', ')}
            </p>
          )}
          {!!preview.kanban_removed && (
            <p className="lean-caution">
              {t('Cards losing shared tag protection ·')} {preview.kanban_removed}
              {t('. Other operators may now see them.')}
              {!!preview.kanban_removed_examples?.length && (
                <>
                  {' '}
                  {preview.kanban_removed_examples.length < preview.kanban_removed
                    ? t('Sample IDs')
                    : t('IDs')}{' '}
                  · {preview.kanban_removed_examples.join(', ')}
                </>
              )}
            </p>
          )}
          {!!preview.kanban_private_tags?.length && (
            <p className="lean-caution">
              {t('Supervisor-only tags in Kanban ·')} {preview.kanban_private_tags.join(', ')}
              {t('. Cards in this review that remain supervisor-only ·')}{' '}
              {preview.kanban_supervisor_only ?? 0}
              {t('. Adding a reader here cannot override those tags.')}
            </p>
          )}
          <p>
            {t(
              'Check each group’s Kanban readers below. Every matching group applies across all versions. Supervisor-only tags in Kanban still take priority.',
            )}
          </p>
        </div>
      )}
      {!!preview.unmatched.length && (
        <p className="lean-caution">
          {t('No current matches for')} {preview.unmatched.join(', ')}
          {t('. Check the spelling. These groups will apply to future approvals.')}
        </p>
      )}
      {!!preview.outstanding && (
        <p className="lean-caution">
          {t(
            'Some people would have tasks they could no longer open. Check the reader lists or reassign that work in Track tasks. It stays on the supervisor’s board.',
          )}
        </p>
      )}
      <div className="rule-changes">
        <section>
          <h4>{t('Now')}</h4>
          <PolicyDetails policy={review.policy} data={review} />
        </section>
        <section>
          <h4>{t('After you save')}</h4>
          <PolicyDetails policy={policy} data={review} />
        </section>
      </div>
      <p>
        {t(
          'These rules do not recall files or paper copies people already have. Team leads keep their supervisor access.',
        )}
      </p>
      <label>
        {t('Reason for this change')}
        <textarea
          rows={2}
          maxLength={1200}
          value={reason}
          onChange={(event) => change(event.target.value)}
          placeholder={t('Example: Keep setup sheets with the trained cutting team.')}
        />
      </label>
    </div>
  );
}
