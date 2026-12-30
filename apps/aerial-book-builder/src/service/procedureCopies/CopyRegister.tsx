import { formatUi } from '../interfaceLanguage/issue';
import { useUiText, type UiKey, type UiText } from '../interfaceLanguage';
import { useDeferredValue, useState } from 'react';
import { Download, History, MapPin, RefreshCw, Archive, CheckCheck } from 'lucide-react';
import type { SopCopyEvent, SopCopyItem } from '../generated/types.gen';
import { paperFinish } from '../instructionPaper';
import type { LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { LeanHeading, LeanLoading, LeanPager, LeanProblem } from '../LeanShared';
import { languageName } from '../procedureWork';
import { identify, place, register, saveOriginal } from './client';
import { copyState } from './model';
import { ProtectedDownload } from './ProtectedDownload';
import './copies.css';

type Props = { owner: LeanOwner; open?: (id: string) => void };
const names = { issued: 'Issued', placed: 'Placed', withdrawn: 'Withdrawn' } as const;
function eventText(entry: SopCopyEvent, t: UiText) {
  return (
    t(names[entry.action]) +
    ' ' +
    t('by') +
    ' ' +
    entry.actor +
    ' · ' +
    new Date(entry.at).toLocaleString()
  );
}

export function CopyRegister({
  owner,
  open,
  back,
  initial,
}: Props & { back: () => void; initial?: string }) {
  const t = useUiText();
  return (
    <>
      <LeanHeading
        title={t('Paper copies')}
        back={back}
        help={t(
          'To issue one, open the approved steps, choose Print and select Track a paper copy. Ordinary printouts are not tracked. Check each location before withdrawing a sheet.',
        )}
      />
      <div className="lean-body">
        <CopyList owner={owner} open={open} initial={initial} />
      </div>
    </>
  );
}

type Scope = 'active' | 'replace' | 'all';
export function CopyList({ owner, open, initial = '' }: Props & { initial?: string }) {
  const t = useUiText();
  const [text, setText] = useState(initial);
  const [scope, select] = useState<Scope>(initial ? 'all' : 'active');
  const [offset, page] = useState(0);
  const [message, report] = useState<{ label: UiKey; details?: string }>();
  const task = useLeanTask();
  const query = useDeferredValue(text.trim());
  const view = useLeanData(owner, register, {
    search: query,
    replacements: scope === 'replace',
    include_withdrawn: scope === 'all',
    offset,
  });
  const current = query === text.trim();
  function change(value: string, next: Scope) {
    setText(value);
    page(0);
    select(next);
    report(undefined);
    task.clearError();
  }
  function update(item: SopCopyItem, action: 'placed' | 'withdrawn', note: string) {
    report(undefined);
    void task.run(
      (signal) =>
        place(
          owner,
          {
            ...identify(item),
            expected_version: item.version,
            action,
            note: note.trim() || null,
          },
          signal,
          view.reload,
        ),
      () => {
        report({ label: names[action], details: item.procedure_id + ' · ' + item.location });
        view.reload();
      },
    );
  }
  return (
    <fieldset
      disabled={task.busy}
      className="lean-stack sop-register"
      aria-label={t('Tracked paper copies')}
    >
      <div className="lean-toolbar">
        <label className="lean-grow">
          {t('Find a paper copy')}
          <input
            type="search"
            placeholder={t('Location, title, procedure or copy number')}
            maxLength={96}
            value={text}
            onChange={(event) => change(event.target.value, scope)}
          />
        </label>
        <label>
          {t('Show')}
          <select value={scope} onChange={(event) => change(text, event.target.value as Scope)}>
            <option value="active">{t('Active copies')}</option>
            <option value="replace">{t('Needs replacement')}</option>
            <option value="all">{t('Include withdrawn')}</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            task.clearError();
            report(undefined);
            view.reload();
          }}
        >
          <RefreshCw size={15} />
          {t('Refresh')}
        </button>
      </div>
      {message && (
        <p role="status" className="lean-confirm">
          {[t(message.label), message.details].filter(Boolean).join(' · ')}
        </p>
      )}
      {task.busy && <p role="status">{t('Checking this copy…')}</p>}
      <LeanProblem message={task.error} />
      {current && view.data ? (
        <>
          {!view.data.items.length && (
            <p className="lean-note">
              {offset
                ? t('Nothing else on this page. Go to the previous page.')
                : query
                  ? t('No copies match. Check the number or include withdrawn copies.')
                  : scope === 'replace'
                    ? t('No active copies need a replacement.')
                    : t(
                        'No copies here yet. Open an approved procedure, choose Print, then Track a paper copy.',
                      )}
            </p>
          )}
          {view.data.items.map((item) => (
            <CopyRow
              key={item.copy_id + item.version}
              item={item}
              open={open}
              save={(password) => {
                report(undefined);
                void task.run(
                  async (signal) => {
                    try {
                      return await saveOriginal(owner, item, signal, password);
                    } catch (error) {
                      if (!signal.aborted && owner.valid()) view.reload();
                      throw error;
                    }
                  },
                  (label) => report({ label }),
                );
              }}
              update={(action, note) => update(item, action, note)}
            />
          ))}
          <LeanPager offset={offset} size={25} next={view.data.next_offset} onPage={page} />
        </>
      ) : (
        <LeanLoading {...view} />
      )}
    </fieldset>
  );
}

function CopyRow({
  item,
  open,
  save,
  update,
}: Pick<Props, 'open'> & {
  item: SopCopyItem;
  save: (password?: string) => void;
  update: (action: 'placed' | 'withdrawn', note: string) => void;
}) {
  const t = useUiText();
  const [action, choose] = useState<'placed' | 'withdrawn' | 'archive'>();
  const [note, setNote] = useState('');
  const status = copyState(item);
  const last = item.events.at(-1);
  const old = item.current !== item.revision;
  const protectedCopy = (
    <ProtectedDownload
      label={[
        item.procedure_id + ' ' + t('· Rev') + ' ' + item.revision,
        item.language,
        item.location,
        item.copy_id,
      ].join(' · ')}
      reference={status.archived}
      save={(password) => {
        choose(undefined);
        save(password);
      }}
    />
  );
  return (
    <article
      className="lean-panel lean-stack tight sop-copy-row"
      aria-label={item.procedure_id + ' ' + t('at') + ' ' + item.location}
    >
      <div className="lean-line">
        <h3>
          <MapPin size={16} aria-hidden /> {item.location}
        </h3>
        <strong className="sop-copy-status" data-action={status.archived && status.withdraw}>
          {t(status.label)}
        </strong>
      </div>
      <div>
        <strong>
          {item.procedure_id} {t('· Rev')} {item.revision} · {item.title}
        </strong>
        <p className="sop-copy-meta">
          {item.copy_id} · {languageName(item.language)} ·{' '}
          {item.pages === 1 ? t('1 page') : item.pages + ' ' + t('pages')}
        </p>
        {last && <p>{eventText(last, t)}</p>}
      </div>
      {status.withdraw && item.held && (
        <p className="lean-caution">
          {t('Work is on hold. Check with the supervisor before using paper.')}
        </p>
      )}
      {status.withdraw && (item.replace || old) && (
        <p className="lean-caution">
          {old
            ? formatUi(t('Rev {revision} is now approved.'), { revision: item.current })
            : t('A linked instruction changed.')}{' '}
          {t('Take down this copy and review the current steps.')}
        </p>
      )}
      <div className="lean-actions">
        <button
          type="button"
          className={status.place ? 'lean-primary' : undefined}
          onClick={status.archived ? () => choose('archive') : () => save()}
        >
          <Download size={16} />
          {status.archived ? t('Reference PDF') : t('Save issued PDF')}
        </button>
        {!status.archived && protectedCopy}
        {status.place && (
          <button
            type="button"
            onClick={() => {
              setNote('');
              choose('placed');
            }}
          >
            <CheckCheck size={16} /> {t('Confirm placement')}
          </button>
        )}
        {status.withdraw && (
          <button
            type="button"
            onClick={() => {
              setNote('');
              choose('withdrawn');
            }}
          >
            <Archive size={16} /> {t('Withdraw copy')}
          </button>
        )}
        {open && (
          <button type="button" onClick={() => open(item.procedure_id)}>
            {t('Current steps')}
          </button>
        )}
      </div>
      {action && (
        <div className="lean-note lean-stack tight">
          {action === 'archive' ? (
            <p>
              {t(
                'This copy is for reference only. The PDF is the unchanged original. Keep it away from the station.',
              )}
            </p>
          ) : (
            <>
              <p>
                {action === 'placed'
                  ? formatUi(
                      t(
                        'Check the printed number and confirm you posted this sheet at {location}.',
                      ),
                      { location: item.location },
                    )
                  : formatUi(
                      t(
                        'Remove the sheet from {location} first, or explain why it was never posted.',
                      ),
                      { location: item.location },
                    )}
              </p>
              <label>
                {action === 'placed'
                  ? t('Placement note (optional)')
                  : t('What happened to this copy?')}
                <input
                  maxLength={1200}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            </>
          )}
          <div className="lean-actions">
            {action === 'archive' ? (
              <button
                type="button"
                onClick={() => {
                  choose(undefined);
                  save();
                }}
              >
                {t('Save for reference')}
              </button>
            ) : (
              <button
                type="button"
                className="lean-primary"
                disabled={action === 'withdrawn' && !note.trim()}
                onClick={() => update(action, note)}
              >
                {action === 'placed' ? t('I posted this sheet') : t('Record withdrawal')}
              </button>
            )}
            {action === 'archive' && protectedCopy}
            <button type="button" onClick={() => choose(undefined)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
      <details>
        <summary>
          <History size={15} /> {t('Copy history and print settings')}
        </summary>
        <ol>
          {item.events.map((event) => (
            <li key={event.version}>
              {eventText(event, t)}
              {event.note && <p>{event.note}</p>}
            </li>
          ))}
        </ol>
        <p>
          {t('Letter ·')} {t(item.paper.orientation ?? 'portrait')} ·{' '}
          {item.paper.steps_per_page ?? 4} {t('steps per page ·')} {paperFinish(item.paper)}
          {item.paper.cover && ' ' + t('· cover sheet')}
          {item.paper.full_images && ' ' + t('· large images')}
          {item.paper.watermark && ' · ' + item.paper.watermark}
        </p>
        <p className="sop-copy-meta">SHA-256 · {item.sha256}</p>
      </details>
    </article>
  );
}
