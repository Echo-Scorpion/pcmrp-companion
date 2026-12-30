import type { SopAccessPreview, SopReadPolicy } from '../generated/types.gen';
import { useUiText } from '../interfaceLanguage';

export function LinkPause({
  policy,
  change,
}: {
  policy: SopReadPolicy;
  change: (next: SopReadPolicy) => void;
}) {
  const t = useUiText();
  return (
    <div className="lean-stack tight">
      <label className="lean-check">
        <input
          type="checkbox"
          checked={!!policy.pause_changed_links}
          onChange={(e) => change({ ...policy, pause_changed_links: e.target.checked })}
        />
        {t('Pause work when a linked instruction changes')}
      </label>
      <small>
        {policy.pause_changed_links
          ? t(
              'Block new runs, check submissions and training results on any revision that links to an older approval. Readers can still check the original steps.',
            )
          : t(
              'Warn readers when a linked instruction changes. They can still record work on their assigned revision.',
            )}
      </small>
      <small>{t('New approvals and posted guides always require current links.')}</small>
    </div>
  );
}

export function LinkPauseReview({
  preview,
  pause,
  checked,
  confirm,
}: {
  preview: SopAccessPreview;
  pause: boolean;
  checked: boolean;
  confirm: (checked: boolean) => void;
}) {
  const t = useUiText();
  return (
    <section className="lean-stack tight lean-caution">
      <h3>
        {pause ? t('Pause work on changed links') : t('Return to warnings for changed links')}
      </h3>
      <p>
        {t('Affected revisions')} · {preview.link_revisions ?? 0}
        {' · '}
        {t('Unfinished timed runs')} · {preview.linked_starts ?? 0}
        {' · '}
        {t('Open assigned checks')} · {preview.linked_tasks ?? 0}
      </p>
      <p>
        {pause
          ? t(
              'Tell operators before saving. They cannot submit unfinished work on these revisions while paused. Keep entered answers open and ask a supervisor to review them.',
            )
          : t(
              'People can submit work on these revisions again if their assignment and access still permit it.',
            )}
      </p>
      <p>
        {t(
          'Saved records stay intact. Updating a link requires a new approval. Earlier assignments keep their original revision.',
        )}
      </p>
      <label className="lean-check">
        <input type="checkbox" checked={checked} onChange={(e) => confirm(e.target.checked)} />
        {t('I reviewed how this affects current work and training.')}
      </label>
    </section>
  );
}

export function LinkPauseNotice() {
  const t = useUiText();
  return (
    <p role="alert" className="lean-caution">
      {t(
        'Work paused because a linked instruction changed. Keep this screen open to retain your answers. Ask a supervisor to check the assigned revision before continuing.',
      )}
    </p>
  );
}
