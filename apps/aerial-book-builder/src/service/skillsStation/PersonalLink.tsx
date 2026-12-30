import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ClipboardCopy, Link2, ShieldCheck, X } from 'lucide-react';
import { trainingAddress } from '../../station/keys';
import { useUiText } from '../interfaceLanguage';
import type { StationStatus } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { LeanLoading, LeanProblem } from '../LeanShared';
import { useLeanData, useLeanTask } from '../leanHooks';
import { training, type SkillsAssignment } from '../skillsClient';
import { available, changeOne, pickStatus, type Action, type Shown } from './passes';
import { openDraft, type Channel } from './draft';
import { PrivateDraft } from './PrivateDraft';

type Props = { owner: LeanOwner; learner: SkillsAssignment; close: () => void };
const reasons = {
  origin: 'The training address has not been set up.',
  account:
    'Link the learner’s Windows account in People first. For a shared device, use a station slip.',
  closed: 'This assignment has ended.',
  document: 'This course needs an original document. Open it in Companion to review the file.',
  access: 'Open this assignment in Companion. Its permissions require the desktop app.',
} as const;
const changed = 'The personal link changed. Refresh its status before sharing.';
const copied = 'Link copied. Send it only to the named learner.';
const revoked = 'Access revoked.';
const reviewDraft = 'Check the draft in your app. Nothing was sent by Companion.';
const failedDraft = 'Could not open a draft. Check access or copy the private link.';

async function current(owner: LeanOwner, body: { subjects: string[] }, signal: AbortSignal) {
  const { items, origin } = await training.passes(owner, body, signal);
  if (!owner.valid() || !owner.supervise || items.length !== 1) throw new Error(changed);
  return { item: pickStatus(items, body.subjects[0]), origin };
}

export function PersonalLink({ owner, learner, close }: Props) {
  const t = useUiText();
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const subject = 'PERSONAL/' + learner.code;
  const view = useLeanData(owner, current, { subjects: [subject] });
  return (
    <dialog
      ref={modal}
      className="course-link-dialog"
      aria-label={t('Personal course link')}
      onCancel={close}
    >
      <div className="lean-line">
        <h3>
          <Link2 aria-hidden size={18} /> {t('Personal course link')}
        </h3>
        <button type="button" aria-label={t('Close')} onClick={close}>
          <X size={18} />
        </button>
      </div>
      <p>
        <strong>{learner.employee}</strong> · {learner.employee_id}
      </p>
      <p>
        {learner.title} · {learner.station} / {learner.shift}
      </p>
      {view.data ? (
        <Actions
          owner={owner}
          first={view.data.item}
          origin={view.data.origin}
          reload={view.reload}
        />
      ) : (
        <LeanLoading {...view} />
      )}
    </dialog>
  );
}

function Actions({
  owner,
  first,
  origin,
  reload,
}: {
  owner: LeanOwner;
  first: StationStatus;
  origin?: string | null;
  reload: () => void;
}) {
  const t = useUiText();
  const [item, set] = useState(first);
  const [confirm, ask] = useState<Exclude<Action, 'issue'>>();
  const [notice, tell] = useState<
    typeof copied | typeof revoked | typeof reviewDraft | typeof failedDraft
  >();
  const [visible, show] = useState(false);
  const [channel, choose] = useState<Channel>();
  const task = useLeanTask();
  const secret = useRef<Shown | undefined>(undefined);
  const visibility = useRef(0);
  const forget = useCallback(() => {
    secret.current = undefined;
    visibility.current++;
  }, []);
  const hide = useCallback(() => {
    forget();
    show(false);
    choose(undefined);
    tell(undefined);
    ask(undefined);
  }, [forget]);
  useLayoutEffect(() => {
    const conceal = () => {
      if (document.hidden || !document.hasFocus()) hide();
    };
    document.addEventListener('visibilitychange', conceal);
    window.addEventListener('blur', conceal);
    return () => {
      document.removeEventListener('visibilitychange', conceal);
      window.removeEventListener('blur', conceal);
      forget();
    };
  }, [forget, hide]);
  useLayoutEffect(() => {
    if (!visible) return;
    const timer = setTimeout(hide, 120000);
    return () => clearTimeout(timer);
  }, [visible, hide]);
  const unavailable = item.personal_unavailable || (!origin ? 'origin' : undefined);
  function save(action: Action) {
    hide();
    const before = visibility.current;
    void task.run(
      (signal) => changeOne(owner, item, action, signal),
      ({ status, shown }) => {
        set(status);
        if (action === 'revoke') {
          tell(revoked);
          return;
        }
        if (shown && visibility.current === before && !document.hidden) {
          secret.current = shown;
          show(true);
        }
      },
    );
  }
  function confirmChange(action: 'replace' | 'revoke') {
    choose(undefined);
    tell(undefined);
    ask(action);
  }
  function share(method: Channel, recipient: string) {
    send({ channel: method, recipient });
  }
  function send(draft?: { channel: Channel; recipient: string }) {
    const key = secret.current;
    if (!key) return;
    tell(undefined);
    void task.run(async (signal) => {
      const status = await current(owner, { subjects: [first.subject] }, signal);
      signal.throwIfAborted();
      const address = trainingAddress(origin, 'PERSONAL', key.key);
      if (
        secret.current !== key ||
        document.hidden ||
        !address ||
        !available(key, status.item) ||
        status.origin !== origin ||
        status.item.personal_unavailable
      ) {
        hide();
        throw new Error(t(changed));
      }
      if (draft && origin) {
        const opened = await openDraft(owner, key, origin, draft.channel, draft.recipient);
        signal.throwIfAborted();
        if (secret.current === key) tell(opened ? reviewDraft : failedDraft);
        return;
      }
      try {
        await navigator.clipboard.writeText(address);
      } catch {
        throw new Error(
          t('This device could not copy the link. Check clipboard access and try again.'),
        );
      }
      if (secret.current === key) tell(copied);
    });
  }
  return (
    <div className="lean-stack">
      <p className="lean-note">
        {unavailable
          ? t(reasons[unavailable])
          : t(
              'Let this learner open the course on a work device using their own Windows account. No station code is needed.',
            )}
      </p>
      {!unavailable && (
        <small>
          {t(
            'If the phone cannot sign in to the work network, open My training in Companion on a work computer. Never send another person’s link.',
          )}
        </small>
      )}
      {item.active && item.expires_at && (
        <strong>
          <ShieldCheck size={16} /> {t('Private link active until')}{' '}
          {new Date(item.expires_at).toLocaleString()}
        </strong>
      )}
      {visible && (
        <div>
          <p>{t('This link is for one learner. Share it privately.')}</p>
          <small>{t('Once hidden, you must replace a link to copy it again.')}</small>
        </div>
      )}
      {visible && !unavailable && !confirm && (
        <PrivateDraft
          busy={task.busy}
          channel={channel}
          choose={(next) => {
            tell(undefined);
            choose(next);
          }}
          open={share}
        />
      )}
      {notice && (
        <p className={notice === failedDraft ? 'lean-note' : 'lean-good'} role="status">
          {t(notice)}
        </p>
      )}
      <LeanProblem message={task.error} />
      {confirm ? (
        <div>
          <p>{t('The old course link will stop working.')}</p>
          <div className="lean-actions">
            <button type="button" disabled={task.busy} onClick={() => ask(undefined)}>
              {t('Cancel')}
            </button>
            <button type="button" disabled={task.busy} onClick={() => save(confirm)}>
              {confirm === 'revoke' ? t('Revoke link') : t('Replace link')}
            </button>
          </div>
        </div>
      ) : (
        <div className="lean-actions">
          {!item.active && !unavailable && (
            <button
              type="button"
              className="lean-primary"
              disabled={task.busy}
              onClick={() => save('issue')}
            >
              {t('Create link')}
            </button>
          )}
          {visible && !unavailable && (
            <button
              type="button"
              className={channel ? undefined : 'lean-primary'}
              disabled={task.busy}
              onClick={() => send()}
            >
              <ClipboardCopy size={16} />
              {t('Copy private link')}
            </button>
          )}
          {item.active && !unavailable && (
            <button type="button" disabled={task.busy} onClick={() => confirmChange('replace')}>
              {t('Replace')}
            </button>
          )}
          {item.active && (
            <button type="button" disabled={task.busy} onClick={() => confirmChange('revoke')}>
              {t('Revoke')}
            </button>
          )}
          <button type="button" disabled={task.busy} onClick={reload}>
            {t('Refresh status')}
          </button>
        </div>
      )}
    </div>
  );
}
