import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { useEffect, useState } from 'react';
import { Copy, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { LeanLoading, LeanPrint, LeanProblem } from '../LeanShared';
import { SkillsQr } from '../SkillsQr';
import type { BoardStatus, SkillsMatrixEdition } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { verifyPrintedCode } from '../procedureFeedback/paper';
import { training } from '../skillsClient';

type Props = {
  owner: LeanOwner;
  edition: SkillsMatrixEdition;
  fresh: (signal: AbortSignal) => Promise<unknown>;
};
const changed = 'This link has changed. Refresh the live matrix before sharing it.';
async function status(owner: LeanOwner, body: { matrix_id: string }, signal: AbortSignal) {
  const data = await training.board(owner, body, signal);
  if (!owner.valid() || !owner.supervise || !/^(0|[1-9]\d*)$/.test(data.version))
    throw new UiFailure(changed);
  if (data.active) {
    if (
      !data.available ||
      !data.can_manage ||
      !data.token ||
      !/^[A-F0-9]{32}$/.test(data.token) ||
      !data.url ||
      !data.names ||
      !data.expires_at ||
      !(Date.parse(data.expires_at) > Date.now())
    )
      throw new UiFailure(changed);
    const link = new URL(data.url);
    if (link.protocol !== 'https:' || data.url !== link.origin + '/posted/#matrix=' + data.token)
      throw new UiFailure(changed);
    await verifyPrintedCode(data.url, data.qr, new UiFailure(changed));
  } else if (data.token || data.url || data.qr) throw new UiFailure(changed);
  return data;
}
function Label({ value, title }: { value: BoardStatus; title: string }) {
  if (!value.active || !value.qr || !value.expires_at) return null;
  return (
    <div className="skills-slips">
      <section className="skills-slip sm-slip" data-fit>
        <div>
          <strong>UTEM · Live skills matrix</strong>
          <h3>{title}</h3>
          <p>Scan to view current levels. Trainers sign in separately.</p>
          <b>Remove by {new Date(value.expires_at).toLocaleDateString()}</b>
        </div>
        <SkillsQr grid={value.qr} live />
      </section>
    </div>
  );
}

function Panel({ owner, edition, fresh }: Props) {
  const t = useUiText();
  const { matrix_id, definition, version } = edition;
  const view = useLeanData(owner, status, { matrix_id });
  const value = view.data;
  const task = useLeanTask();
  const [days, until] = useState('30');
  const [names, identify] = useState<'initials' | 'full'>('initials');
  const [confirmed, confirm] = useState(false);
  const [notice, tell] = useState('');
  const [mode, action] = useState<'post' | 'revoke'>();
  function refresh(message = '') {
    confirm(false);
    action(undefined);
    tell(message);
    task.clearError();
    view.reload();
  }
  useEffect(() => {
    if (!value?.active || !value.expires_at) return;
    const timer = window.setTimeout(
      view.reload,
      Math.min(60_000, Math.max(200, Date.parse(value.expires_at) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [value, view.reload]);
  const verify = async (signal: AbortSignal) => {
    await fresh(signal);
    const current = await status(owner, { matrix_id }, signal);
    if (
      !value?.url ||
      !current.active ||
      current.version !== value.version ||
      current.url !== value.url ||
      current.expires_at !== value.expires_at
    )
      throw new UiFailure(changed);
    return current;
  };
  if (!value) return <LeanLoading {...view} />;
  if (!value.can_manage)
    return <p>{t('Only a matrix owner or administrator can post a live view.')}</p>;
  if (!value.available)
    return (
      <p className="lean-note">
        {t(
          'The live matrix site is off. An administrator can enable it for staff devices. The signed-in station code below still works.',
        )}
      </p>
    );
  const posting = mode === 'post';
  const allowed = confirmed && (!posting || (/^[1-9]\d{0,2}$/.test(days) && +days <= 365));
  function save() {
    if (!allowed || !mode || !value) return;
    void task.run(
      async (signal) => {
        if (posting) await fresh(signal);
        return training.shareBoard(
          owner,
          {
            matrix_id,
            confirmed: true,
            expected_version: value.version,
            ...(posting ? { days: +days, names, expected_matrix: version } : {}),
          },
          signal,
          () => refresh(),
        );
      },
      () => refresh(posting ? t('The live link is ready.') : t('The live link has been revoked.')),
    );
  }
  return (
    <div className="lean-stack tight">
      <div className="lean-line">
        <p>
          <ShieldCheck size={16} aria-hidden />{' '}
          {t('View from a phone. Signing off requires a trainer account.')}
        </p>
        <button type="button" disabled={task.busy} onClick={() => refresh()}>
          <RefreshCw size={15} />
          {t('Refresh link')}
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {value.active && (
        <>
          <p>
            <strong>{value.names === 'initials' ? t('Initials only') : t('Full names')}</strong>{' '}
            {t('· Expires')} {new Date(value.expires_at!).toLocaleString()}
          </p>
          <div className="lean-preview">
            <Label value={value} title={definition.name} />
          </div>
          <div className="lean-actions">
            <LeanPrint
              owner={owner}
              label={t('Print live matrix code')}
              verify={async (signal) => {
                await verify(signal);
              }}
            >
              <Label value={value} title={definition.name} />
            </LeanPrint>
            <button
              type="button"
              disabled={task.busy}
              onClick={() =>
                void task.run(
                  async (signal) => {
                    const active = await verify(signal);
                    signal.throwIfAborted();
                    await navigator.clipboard.writeText(active.url!);
                  },
                  () => tell(t('Live matrix link copied.')),
                )
              }
            >
              <Copy size={15} />
              {t('Copy matrix link')}
            </button>
          </div>
        </>
      )}
      {!mode ? (
        <div className="lean-actions">
          <button
            type="button"
            className={value.active ? '' : 'lean-primary'}
            onClick={() => {
              tell('');
              action('post');
            }}
          >
            {value.active ? t('Replace live link') : t('Set up live link')}
          </button>
          {value.active && (
            <button
              type="button"
              onClick={() => {
                tell('');
                action('revoke');
              }}
            >
              {t('Revoke live link')}
            </button>
          )}
        </div>
      ) : (
        <fieldset className="lean-panel lean-stack tight" disabled={task.busy}>
          <legend>{posting ? t('What visitors can see') : t('Stop sharing this matrix')}</legend>
          {posting && (
            <>
              <p>
                {t(
                  'Anyone with this code can see the matrix title, levels, targets and current results for {people} people and {skills} skills. Private notes and signatures stay in Companion.',
                )
                  .replace('{people}', String(definition.employees.length))
                  .replace('{skills}', String(definition.skills.length))}
              </p>
              <div className="lean-toolbar">
                <label>
                  {t('Show people as')}
                  <select
                    value={names}
                    onChange={(e) => {
                      identify(e.target.value === 'full' ? 'full' : 'initials');
                      confirm(false);
                    }}
                  >
                    <option value="initials">{t('Initials and row number')}</option>
                    <option value="full">{t('Full names')}</option>
                  </select>
                </label>
                <label>
                  {t('Days of access')}
                  <input
                    type="number"
                    min={1}
                    max={365}
                    step={1}
                    value={days}
                    onChange={(e) => {
                      until(e.target.value);
                      confirm(false);
                    }}
                  />
                </label>
              </div>
              <small>
                {t(
                  'New grades appear automatically. A team or access change can require a fresh link.',
                )}
              </small>
            </>
          )}
          {value.active && (
            <p className="lean-caution">
              {t('The previous link and all printed copies of that code will stop working.')}
            </p>
          )}
          <label className="lean-check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => confirm(e.target.checked)}
            />
            {posting
              ? t('I reviewed the team and approve sharing these results.')
              : t('I want to remove access now.')}
          </label>
          <div className="lean-actions">
            <button className="lean-primary" type="button" disabled={!allowed} onClick={save}>
              {posting ? t('Share live matrix') : t('Stop sharing')}
            </button>
            <button
              type="button"
              onClick={() => {
                confirm(false);
                action(undefined);
                task.clearError();
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </fieldset>
      )}
      <LeanProblem message={task.error} />
    </div>
  );
}

export function LiveBoard(props: Props) {
  const t = useUiText();
  const [open, toggle] = useState(false);
  const [shown, show] = useState(!document.hidden);
  useEffect(() => {
    const update = () => show(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return (
    <details className="lean-panel sm-guide" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        <Smartphone size={16} aria-hidden />
        {t('Share a live matrix by QR code')}
      </summary>
      {open && shown && <Panel key={props.edition.version} {...props} />}
    </details>
  );
}
