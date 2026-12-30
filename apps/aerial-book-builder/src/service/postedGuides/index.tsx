import { useId, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { Copy, Link2, QrCode, RefreshCw, X } from 'lucide-react';
import { languageDirection } from '../../localization/locales';
import { lean, type LeanOwner } from '../leanClient';
import { useUiLanguage, useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { LeanLoading, LeanPrint, LeanProblem, LeanQr } from '../LeanShared';
import { useLeanData, useLeanTask } from '../leanHooks';
import type { PostStatus } from '../generated/types.gen';
import {
  address,
  changed,
  readyToPost,
  unchanged,
  validateGuide,
  visitorReason,
  type Target,
  type Kind,
} from './share';
import './share.css';

type Props = { owner: LeanOwner; target: Target; title: string };
type Notice = 'Visitor links are ready.' | 'Visitor access revoked.';
const labels = { steps: 'Step by step', pdf: 'Live PDF', folder: 'Browse folder' } as const;

async function inspect(owner: LeanOwner, target: Target, signal: AbortSignal) {
  const status = await lean.sopPosts(owner, address(target), signal);
  return { status, kinds: await validateGuide(status, target) };
}

function LinkRow({
  owner,
  target,
  title,
  status,
  kind,
}: { status: PostStatus; kind: Kind } & Props) {
  const t = useUiText();
  const language = useUiLanguage();
  const task = useLeanTask();
  const [copied, copy] = useState(false);
  const link = status.links?.[kind];
  if (!link) return null;
  const name = t(labels[kind]);
  const qrLabel = name + ' ' + t('QR code');
  async function verify(signal: AbortSignal) {
    const next = await inspect(owner, target, signal);
    if (!unchanged(status, next.status, kind)) throw new UiFailure(changed);
  }
  function copyLink() {
    copy(false);
    void task.run(
      async (signal) => {
        await verify(signal);
        signal.throwIfAborted();
        await navigator.clipboard.writeText(link!.url);
      },
      () => copy(true),
    );
  }
  const sheet = (
    <div className="visitor-label" data-fit lang={language} dir={languageDirection(language)}>
      <strong dir="auto">{title}</strong>
      {'procedure_id' in target && (
        <span>
          <bdi>{target.procedure_id}</bdi> · {t('Current approval')}
        </span>
      )}
      <LeanQr grid={link.grid} label={qrLabel} />
      <strong>{name}</strong>
      {status.protected && <span>{t('Ask your supervisor for the password')}</span>}
      <span>
        {t('Expires')} {new Date(status.expires_at!).toLocaleDateString(language)}
      </span>
    </div>
  );
  return (
    <section className="visitor-link" aria-label={name}>
      <LeanQr grid={link.grid} label={qrLabel} />
      <div className="lean-stack tight">
        <h4>{name}</h4>
        <p>
          {kind === 'pdf'
            ? t('Open the latest approved PDF.')
            : kind === 'folder'
              ? t(
                  'Only guides with active visitor links appear here. A protected guide still needs its own password.',
                )
              : t('Read one step at a time, switch languages and view pictures and video.')}
        </p>
        <div className="lean-actions">
          {navigator.clipboard && (
            <button type="button" disabled={task.busy} onClick={copyLink}>
              <Copy size={15} />
              {copied ? t('Link copied.') : t('Copy link')}
            </button>
          )}
          <LeanPrint owner={owner} verify={verify} label={t('Print QR label')}>
            {sheet}
          </LeanPrint>
        </div>
        <LeanProblem message={task.error} />
      </div>
    </section>
  );
}

function Configure({
  owner,
  target,
  status,
  reload,
}: {
  owner: LeanOwner;
  target: Target;
  status: PostStatus;
  reload: (result?: Notice) => void;
}) {
  const t = useUiText();
  const [action, choose] = useState<'publish' | 'revoke'>();
  const [days, setDays] = useState('30');
  const [password, edit] = useState('');
  const [protect, enable] = useState(true);
  const [checked, confirm] = useState(false);
  const task = useLeanTask();
  const rev = 'revision' in target ? target.revision : undefined;
  const existing = !!status.expires_at;
  const mismatch = !!rev && !!status.revision && rev !== status.revision;
  const adding = action === 'publish';
  const submit = existing ? t('Replace links') : t('Create visitor links');
  function select(next?: typeof action) {
    edit('');
    enable(true);
    confirm(false);
    choose(next);
    task.clearError();
  }
  function save() {
    if (
      !action ||
      !checked ||
      (adding && (!status.available || mismatch || !readyToPost(+days, checked, protect, password)))
    )
      return;
    const data = {
      ...address(target),
      expected_version: status.version,
      confirmed: true as const,
      action,
      ...(adding ? { days: +days, revision: rev, ...(protect ? { password } : {}) } : {}),
    };
    edit('');
    confirm(false);
    void task.run(
      (signal) => lean.sopPost(owner, data, signal, () => reload()),
      () => reload(adding ? 'Visitor links are ready.' : 'Visitor access revoked.'),
    );
  }
  if (!action)
    return (
      <>
        {mismatch && <p role="alert">{t(changed)}</p>}
        <div className="lean-actions">
          {status.available && !mismatch && (
            <button
              className={existing ? '' : 'lean-primary'}
              type="button"
              onClick={() => select('publish')}
            >
              <Link2 size={16} />
              {submit}
            </button>
          )}
          {existing && (
            <button type="button" onClick={() => select('revoke')}>
              {t('Revoke access')}
            </button>
          )}
        </div>
      </>
    );
  return (
    <div className="lean-panel lean-stack">
      <h4>{adding ? submit : t('Revoke visitor access')}</h4>
      {existing && (
        <p className="lean-caution">
          {t(
            'The old links and printed codes will stop working. Files already saved or printed will stay with their recipients.',
          )}
        </p>
      )}
      {adding && (
        <>
          <label>
            {t('Days until expiry')}
            <input
              type="number"
              min={1}
              max={365}
              step={1}
              value={days}
              onChange={(event) => {
                confirm(false);
                setDays(event.target.value);
              }}
            />
          </label>
          <label className="visitor-choice">
            <input
              type="checkbox"
              checked={protect}
              onChange={(event) => {
                enable(event.target.checked);
                confirm(false);
                edit('');
              }}
            />
            {t('Require a password')}
          </label>
          {protect ? (
            <label>
              {t('Visitor password · 15 to 128 characters')}
              <input
                autoComplete="new-password"
                type="password"
                value={password}
                maxLength={128}
                onChange={(event) => {
                  confirm(false);
                  edit(event.target.value);
                }}
              />
              <small>{t('Choose a unique password. Share it separately from the code.')}</small>
            </label>
          ) : (
            <p className="lean-caution">
              {t('Anyone who gets the link and can reach the site will have access.')}
            </p>
          )}
        </>
      )}
      <label className="visitor-choice">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => confirm(event.target.checked)}
        />
        {adding
          ? 'folder' in target
            ? t(
                'I approve sharing the list of posted guides in this folder and its subfolders without employee sign-in.',
              )
            : t(
                'I approve visitor access to the current and future approved steps, pictures, clips and available PDFs without employee sign-in.',
              )
          : t('Block these links and any printed visitor codes now.')}
      </label>
      <LeanProblem message={task.error} />
      <div className="lean-actions">
        <button
          className="lean-primary"
          type="button"
          disabled={
            task.busy || !checked || (adding && !readyToPost(+days, checked, protect, password))
          }
          onClick={save}
        >
          {task.busy ? t('Saving…') : adding ? t('Confirm sharing') : t('Revoke links now')}
        </button>
        <button type="button" disabled={task.busy} onClick={() => select()}>
          {t('Cancel')}
        </button>
      </div>
    </div>
  );
}

function Panel({ owner, target, title, close }: Props & { close: () => void }) {
  const t = useUiText();
  const language = useUiLanguage();
  const modal = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [notice, say] = useState<Notice>();
  const view = useLeanData(owner, inspect, target);
  const status = view.data?.status;
  useLayoutEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);
  function reload(result?: Notice) {
    say(result);
    view.reload();
  }
  useEffect(() => {
    const conceal = () => {
      if (document.hidden) close();
    };
    document.addEventListener('visibilitychange', conceal);
    return () => document.removeEventListener('visibilitychange', conceal);
  }, [close]);
  useEffect(() => {
    if (!status?.active || !status.expires_at) return;
    const time = Date.parse(status.expires_at) - Date.now();
    if (time > 2_147_483_647) return;
    const timer = setTimeout(() => view.reload(), Math.max(time + 180, 300));
    return () => clearTimeout(timer);
  }, [status, view]);
  return (
    <dialog aria-labelledby={id} ref={modal} className="visitor-dialog" onCancel={close}>
      <div className="lean-line">
        <h3 id={id}>{t('Visitor links')}</h3>
        <div className="lean-actions">
          <button type="button" onClick={() => reload()}>
            <RefreshCw size={15} />
            {t('Refresh')}
          </button>
          <button type="button" aria-label={t('Close visitor links')} onClick={close}>
            <X size={17} />
          </button>
        </div>
      </div>
      <div className="visitor-content lean-stack">
        <div>
          <strong dir="auto">{title}</strong>
          <p>
            {'procedure_id' in target ? (
              <>
                <bdi>{target.procedure_id}</bdi> · {t('Approved revision')} {target.revision}
              </>
            ) : (
              t('Folder and subfolders')
            )}
          </p>
        </div>
        {notice && <p role="status">{t(notice)}</p>}
        {!status ? (
          <LeanLoading {...view} />
        ) : (
          <>
            {status.reason && <p className="lean-caution">{visitorReason(status.reason, t)}</p>}
            {status.origin && (
              <p>
                {t('Read-only access through')} <strong dir="ltr">{status.origin}</strong>.{' '}
                {t('Only approved content can be shared. Restricted work stays private.')}
              </p>
            )}
            {status.active && (
              <p className="lean-note">
                {status.protected ? t('Password required') : t('Anyone with this link')}{' '}
                {t('· Expires')} {new Date(status.expires_at!).toLocaleString(language)}
                {'folder' in target && (
                  <>
                    {' '}
                    · {t('Posted guides')} {status.count}
                  </>
                )}
              </p>
            )}
            {view.data?.kinds.map((kind) => (
              <LinkRow
                key={kind}
                owner={owner}
                target={target}
                title={title}
                kind={kind}
                status={status}
              />
            ))}
            <Configure owner={owner} target={target} status={status} reload={reload} />
          </>
        )}
      </div>
    </dialog>
  );
}

export default function VisitorLinks(props: Props) {
  const t = useUiText();
  const [open, toggle] = useState(false);
  if (!props.owner.manageProcedures || !props.owner.supervise) return null;
  return (
    <>
      <button type="button" onClick={() => toggle(true)}>
        <QrCode size={15} />
        {t('Visitor links')}
      </button>
      {open && <Panel {...props} key={JSON.stringify(props.target)} close={() => toggle(false)} />}
    </>
  );
}
