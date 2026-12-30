import { useUiText, type UiKey } from '../interfaceLanguage';
import { formatUi, UiFailure } from '../interfaceLanguage/issue';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { KeyRound, Monitor, ShieldCheck } from 'lucide-react';
import { grouped, trainingAddress } from '../../station/keys';
import type { StationPasses, StationStatus } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanLoading, LeanPrint, LeanProblem, LeanQr } from '../LeanShared';
import { SkillsQr } from '../SkillsQr';
import { training, type SkillsSlip } from '../skillsClient';
import { available, changeOne, verifyBatch, type Action, type Shown } from './passes';
import './passes.css';

type Props = { owner: LeanOwner };
type Confirm = { action: Action; items: StationStatus[]; title: string };
const date = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const subject = (slip: SkillsSlip) => slip.assignment.code;
const desk = 'STATION';

function Sheet({ passes, slips }: { passes: Shown[]; slips: SkillsSlip[] }) {
  return (
    <div className="skills-slips">
      {passes.map((pass) => {
        const a = slips.find((s) => s.assignment.code === pass.subject)!.assignment;
        return (
          <section key={pass.subject} data-fit className="skills-slip">
            <div>
              <strong>Private training pass · {a.employee_id}</strong>
              <h3>{a.employee}</h3>
              <p>{a.title}</p>
              <p>
                {a.station} / {a.shift}
                {a.due_on ? ' · Due ' + a.due_on : ''}
              </p>
              <p>
                At the training station, scan this square or type the code. Check your name. Choose
                Finish and sign out when done.
              </p>
              <b>Keep private · Valid until {date(pass.expires)}</b>
            </div>
            <div>
              <SkillsQr grid={pass.grid} employee={a.employee} />
              <b>{grouped(pass.key)}</b>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Panel({
  owner,
  initial,
  slips,
  refresh,
}: Props & { initial: StationPasses; slips?: SkillsSlip[]; refresh: () => void }) {
  const t = useUiText();
  const task = useLeanTask();
  const [items, setItems] = useState(initial.items);
  const [secret, show] = useState<Shown[]>([]);
  const [pending, confirm] = useState<Confirm>();
  const [progress, tell] = useState<
    | { kind: 'check' | 'partial'; current: number; total: number }
    | { kind: 'issue' | 'replace'; total: number }
    | { kind: 'revoke' | 'station' }
  >();
  const [copied, copy] = useState<UiKey>();
  const visibility = useRef(0);
  const setup = !slips;
  const names = new Map(slips?.map(({ assignment: a }) => [a.code, a]));
  const valid = secret.filter((p) => items.some((s) => available(p, s)));
  const deskPass = setup ? valid.find((p) => p.subject === desk) : undefined;
  const selected = slips?.filter((s) => valid.some((p) => p.subject === subject(s))) ?? [];
  const incomplete = (s: StationStatus) => {
    const a = names.get(s.subject);
    return setup ? s.subject === desk : !!a && !a.cancelled && !a.archived && a.done < a.total;
  };
  const fresh = items.filter((s) => !s.active && incomplete(s));
  const invalidateSession = useCallback(() => {
    // Late responses must not reveal a private pass after blur or unmount.
    visibility.current++;
  }, []);
  const conceal = useCallback(() => {
    invalidateSession();
    show([]);
    copy(undefined);
    confirm(undefined);
  }, [invalidateSession]);
  useLayoutEffect(() => {
    function clear() {
      if (document.hidden || !document.hasFocus()) conceal();
    }
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      invalidateSession();
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [conceal, invalidateSession]);
  useLayoutEffect(() => {
    if (!secret.length) return;
    const timer = window.setTimeout(conceal, 120_000);
    return () => window.clearTimeout(timer);
  }, [conceal, secret]);
  async function process(request: Confirm, signal: AbortSignal) {
    const session = visibility.current;
    const count = request.items.length;
    let total = 0;
    confirm(undefined);
    copy(undefined);
    try {
      for (const item of request.items) {
        if (session !== visibility.current || document.hidden)
          throw new UiFailure(
            'The panel was hidden. Check active passes and replace any you could not collect.',
          );
        tell({ kind: 'check', current: total + 1, total: count });
        const { status, shown } = await changeOne(owner, item, request.action, signal);
        signal.throwIfAborted();
        total += 1;
        setItems((prev) => prev.map((p) => (p.subject === status.subject ? status : p)));
        show((prev) => [
          ...prev.filter((p) => p.subject !== status.subject),
          ...(shown && session === visibility.current && !document.hidden ? [shown] : []),
        ]);
        if (session !== visibility.current || document.hidden)
          throw new UiFailure(
            'The panel was hidden. Check active passes and replace any you could not collect.',
          );
      }
      tell(
        request.action === 'revoke'
          ? { kind: 'revoke' }
          : setup
            ? { kind: 'station' }
            : { kind: request.action, total },
      );
    } catch (e) {
      tell({ kind: 'partial', current: total, total: count });
      throw e;
    }
  }
  function propose(action: Action, rows: StationStatus[], title: string) {
    const request = { action, items: rows, title };
    if (action === 'issue') void task.run((signal) => process(request, signal));
    else confirm(request);
  }
  function statusMessage() {
    switch (progress?.kind) {
      case 'check':
        return formatUi(t('Checking {current} of {total}'), progress) + '…';
      case 'partial':
        return (
          progress.current +
          ' ' +
          t('of') +
          ' ' +
          progress.total +
          ' ' +
          t('confirmed. Check the rest before trying again.')
        );
      case 'revoke':
        return t('Access revoked.');
      case 'station':
        return t('Station pass verified.');
      case 'issue':
        return progress.total === 1
          ? t('1 issued.')
          : formatUi(t('{count} issued.'), { count: progress.total });
      case 'replace':
        return progress.total === 1
          ? t('1 replaced.')
          : formatUi(t('{count} replaced.'), { count: progress.total });
    }
  }
  function copyLink(p: Shown) {
    const address = trainingAddress(initial.origin, setup ? 'DESK' : 'LEARN', p.key);
    if (!address) return;
    copy(undefined);
    const session = visibility.current;
    void navigator.clipboard?.writeText(address).then(
      () => {
        if (session === visibility.current)
          copy(
            setup
              ? 'Private link copied. Share it with the station supervisor only.'
              : 'Private link copied. Share it with the named learner only.',
          );
      },
      () => {
        if (session === visibility.current) copy('The clipboard is unavailable. Use the QR code.');
      },
    );
  }
  if (
    items.length !== (slips?.length ?? 1) ||
    new Set(items.map((s) => s.subject)).size !== items.length ||
    items.some((s) => (setup ? s.subject !== desk : !names.has(s.subject)))
  )
    return (
      <LeanProblem
        message={t('The service did not confirm these passes. Refresh and check the assignments.')}
      />
    );
  const held = task.busy || !!pending;
  return (
    <div className="lean-stack tight skills-passes">
      <div className="lean-line">
        <p>
          {setup
            ? t(
                'A supervisor sets up the station once. Each worker then scans a private lesson slip. Anyone who has the station code still needs a lesson slip.',
              )
            : t(
                'Give one slip to each person. Previous codes stay private. Replace a lost slip to block the old one.',
              )}
        </p>
        <div className="lean-actions">
          {!setup && fresh.length > 1 && (
            <button
              className="lean-primary"
              type="button"
              disabled={held}
              onClick={() => propose('issue', fresh, '')}
            >
              {t('Issue')} {fresh.length} {t('new passes')}
            </button>
          )}
          {secret.length > 0 && (
            <button type="button" onClick={conceal}>
              {t('Hide codes')}
            </button>
          )}
          <button type="button" onClick={refresh} disabled={held}>
            {t('Refresh status')}
          </button>
        </div>
      </div>
      {setup && (
        <p>
          {initial.origin
            ? t('On the supervised device open') +
              ' ' +
              initial.origin +
              '/training/ ' +
              t('and scan the station code.')
            : t(
                'There is no shared station address configured. Ask your administrator to enable the staff training page before giving out slips.',
              )}
        </p>
      )}
      {pending && (
        <div role="alert" className="lean-panel lean-stack tight">
          <strong>
            {pending.action === 'revoke' ? t('Revoke') : t('Replace')}{' '}
            {setup ? t('station pass') : pending.title}?
          </strong>
          <p>
            {setup
              ? t(
                  'This blocks the previous station code on every connected device. Each device must be set up again.',
                )
              : t(
                  'The old slip stops working immediately. This leaves all saved training results in place.',
                )}
          </p>
          <div className="lean-actions">
            <button
              type="button"
              className="lean-primary"
              onClick={() => void task.run((signal) => process(pending, signal))}
            >
              {pending.action === 'revoke' ? t('Revoke access') : t('Replace code')}
            </button>
            <button type="button" onClick={() => confirm(undefined)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
      <LeanProblem message={task.error} />
      {(progress || copied) && <p role="status">{copied ? t(copied) : statusMessage()}</p>}
      <div className="skills-pass-list">
        {items.map((s) => {
          const a = names.get(s.subject);
          const title = setup ? '' : a!.employee + ' · ' + a!.title;
          const active = valid.find((p) => p.subject === s.subject);
          return (
            <div className="lean-line skills-pass-row" key={s.subject}>
              <div>
                <strong>{setup ? t('Shared station') : title}</strong>
                <p>
                  {a ? a.employee_id + ' · ' : ''}
                  {s.active && s.expires_at
                    ? t('Active until') + ' ' + date(s.expires_at)
                    : !incomplete(s)
                      ? t('No training due')
                      : s.version === '0'
                        ? t('No pass issued')
                        : t('Inactive')}
                </p>
              </div>
              <div className="lean-actions">
                {active &&
                  navigator.clipboard &&
                  trainingAddress(initial.origin, setup ? 'DESK' : 'LEARN', active.key) && (
                    <button type="button" disabled={held} onClick={() => copyLink(active)}>
                      {setup ? t('Copy station link') : t('Copy lesson link')}
                    </button>
                  )}
                {s.active && (
                  <button
                    type="button"
                    disabled={held}
                    onClick={() => propose('revoke', [s], title)}
                  >
                    {t('Revoke')}
                  </button>
                )}
                {incomplete(s) && (
                  <button
                    type="button"
                    disabled={held}
                    className={s.active ? '' : 'lean-primary'}
                    onClick={() => propose(s.active ? 'replace' : 'issue', [s], title)}
                  >
                    <KeyRound size={16} />
                    {s.active ? t('Replace') : setup ? t('Create station pass') : t('Issue pass')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {valid.length > 0 && (
        <div className="lean-line">
          <strong>
            <ShieldCheck size={16} />{' '}
            {t(
              'Keep codes private. They disappear after two minutes or when you leave this window.',
            )}
          </strong>
          {!setup && (
            <LeanPrint
              owner={owner}
              disabled={held}
              verify={async (signal) => {
                const session = visibility.current;
                await verifyBatch(owner, selected, valid, signal);
                if (session !== visibility.current || document.hidden)
                  throw new Error(t('The private passes were hidden. Check the current slips.'));
              }}
            >
              <Sheet passes={valid} slips={selected} />
            </LeanPrint>
          )}
        </div>
      )}
      {deskPass && (
        <div className="skills-pass-key">
          <LeanQr grid={deskPass.grid} label={t('Private station code')} />
          <div>
            <b>{t('Use only on a supervised training device')}</b>
            <p>{t('Scan the square or enter this code during setup.')}</p>
            <code>{grouped(deskPass.key)}</code>
          </div>
        </div>
      )}
      {selected.length > 0 && (
        <div className="lean-preview">
          <Sheet passes={valid} slips={selected} />
        </div>
      )}
    </div>
  );
}

function LoadPanel({ owner, slips }: Props & { slips?: SkillsSlip[] }) {
  const view = useLeanData(owner, training.passes, { subjects: slips?.map(subject) ?? [desk] });
  if (!view.data) return <LeanLoading {...view} />;
  return <Panel owner={owner} slips={slips} initial={view.data} refresh={view.reload} />;
}
export function StationSetup({ owner }: Props) {
  const t = useUiText();
  const [open, toggle] = useState(false);
  return (
    <details
      className="lean-panel skills-pass-setup"
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>
        <Monitor size={16} /> {t('Shared training station')}
      </summary>
      {open && <LoadPanel owner={owner} />}
    </details>
  );
}
export function PassDesk({
  owner,
  slips,
  back,
}: Props & { slips: SkillsSlip[]; back: () => void }) {
  const t = useUiText();
  return (
    <>
      <div className="lean-line">
        <h3>
          {t('Private training slips ·')} {slips.length}
        </h3>
        <button type="button" onClick={back}>
          {t('View assignments')}
        </button>
      </div>
      <StationSetup owner={owner} />
      <LoadPanel owner={owner} slips={slips} />
    </>
  );
}
