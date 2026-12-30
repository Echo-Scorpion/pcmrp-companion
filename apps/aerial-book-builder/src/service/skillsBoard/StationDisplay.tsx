import { issueText } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ListFilter, RefreshCw, X } from 'lucide-react';
import type { LeanOwner } from '../leanClient';
import { useLeanData } from '../leanHooks';
import { LeanLoading, LeanPrint } from '../LeanShared';
import { readCoverage, verifyCoverage, type BoardFilter } from './coverage';
import { CoverageSheet } from './CoverageSheet';
import './display.css';

type Props = {
  owner: LeanOwner;
  filters: BoardFilter | null;
  apply: (value: BoardFilter) => void;
  appearance: ReactNode;
  close: () => void;
};
type Options = { stations: string[]; shifts: string[] };

function subscribe(changed: () => void) {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}
const visible = () => document.visibilityState === 'visible';

async function snapshot(owner: LeanOwner, filters: BoardFilter, signal: AbortSignal) {
  const coverage = await readCoverage(owner, filters, signal);
  return { coverage, checkedAt: new Date().toLocaleTimeString() };
}

function DisplayFilters({
  filters,
  options,
  apply,
  cancel,
}: {
  filters: BoardFilter;
  options: Options;
  apply: (value: BoardFilter) => void;
  cancel: () => void;
}) {
  const t = useUiText();
  const list = useId();
  return (
    <div className="lean-body lean-stack">
      <h2>{t('Choose station and shift')}</h2>
      <p>
        {t(
          'Choose a name shown on the board or type an exact match. Leave a field blank to include all.',
        )}
      </p>
      <form
        className="lean-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          apply({
            station: String(values.get('station')).trim() || undefined,
            shift: String(values.get('shift')).trim() || undefined,
          });
        }}
      >
        <label>
          {t('Station')}
          <input
            name="station"
            list={list + '-stations'}
            defaultValue={filters.station}
            autoComplete="off"
            maxLength={96}
            placeholder={t('All stations')}
          />
          <datalist id={list + '-stations'}>
            {options.stations.map((station) => (
              <option key={station} value={station} />
            ))}
          </datalist>
        </label>
        <label>
          {t('Shift')}
          <input
            name="shift"
            list={list + '-shifts'}
            defaultValue={filters.shift}
            autoComplete="off"
            maxLength={96}
            placeholder={t('All shifts')}
          />
          <datalist id={list + '-shifts'}>
            {options.shifts.map((shift) => (
              <option key={shift} value={shift} />
            ))}
          </datalist>
        </label>
        <button type="submit" className="lean-primary">
          {t('Apply filters')}
        </button>
        <button type="button" onClick={() => apply({})}>
          {t('Show all')}
        </button>
        <button type="button" onClick={cancel}>
          {t('Cancel')}
        </button>
      </form>
    </div>
  );
}

function LiveDisplay({
  owner,
  filters,
  appearance,
  close,
  edit,
}: Pick<Props, 'owner' | 'appearance' | 'close'> & {
  filters: BoardFilter;
  edit: (options: Options) => void;
}) {
  const t = useUiText();
  const view = useLeanData(owner, snapshot, filters);
  const [rejected, reject] = useState('');
  const [verifying, verify] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const { data, error, reload } = view;
  function refresh() {
    scroll.current = body.current?.scrollTop ?? 0;
    reject('');
    reload();
  }
  useLayoutEffect(() => {
    if (data && body.current) body.current.scrollTop = scroll.current;
  }, [data]);
  // Access updates and theme changes can rerender the shell between reads.
  // They must not postpone the next coverage check.
  const autoRefresh = useEffectEvent(() => {
    if (visible()) refresh();
  });
  useEffect(() => {
    if ((!data && !error) || verifying) return;
    const timer = window.setTimeout(() => autoRefresh(), 60_000);
    return () => window.clearTimeout(timer);
  }, [data, error, verifying]);
  function chooseTeam() {
    const rows = (!rejected && data?.coverage.shifts) || [];
    edit({
      stations: [...new Set(rows.map((row) => row.station))].sort(),
      shifts: [...new Set(rows.map((row) => row.shift))].sort(),
    });
  }
  const sheet = data && !rejected && data.coverage.shifts.length > 0 && <CoverageSheet {...data} />;
  return (
    <>
      <header className="lean-heading">
        <div className="skills-display-heading">
          <h2>{t('Station display')}</h2>
          {data && !rejected && (
            <small>
              {t('As of')} {data.coverage.today} {t('· Checked')} {data.checkedAt}{' '}
              {t('local · Refreshes every minute')}
            </small>
          )}
        </div>
        <button type="button" onClick={chooseTeam}>
          <ListFilter size={16} aria-hidden />
          {t('Station & shift')}
        </button>
        {appearance}
        <button type="button" onClick={refresh} disabled={verifying || (!data && !error)}>
          <RefreshCw size={16} aria-hidden />
          {t('Refresh')}
        </button>
        {data && sheet && (
          <LeanPrint
            owner={owner}
            verify={async (signal) => {
              verify(true);
              try {
                await verifyCoverage(owner, filters, data.coverage, signal);
              } catch (reason) {
                if (!signal.aborted)
                  reject(
                    reason instanceof Error ? issueText(reason, t) : t('Refresh before printing.'),
                  );
                throw reason;
              } finally {
                if (!signal.aborted) verify(false);
              }
            }}
          >
            {sheet}
          </LeanPrint>
        )}
        <button type="button" onClick={close}>
          <X size={16} aria-hidden />
          {t('Exit display')}
        </button>
      </header>
      <div className="lean-body" ref={body}>
        {!data || rejected ? (
          <LeanLoading error={rejected || error} reload={refresh} />
        ) : (
          sheet || (
            <p role="status">
              {t('No active skills or minimums here. Check the station and shift.')}
            </p>
          )
        )}
      </div>
    </>
  );
}

export function StationDisplay({ owner, filters, apply, appearance, close }: Props) {
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, change] = useState<'display' | 'exit' | Options>('display');
  const active = useSyncExternalStore(subscribe, visible, () => false);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  const resume = () => change('display');
  return (
    <dialog
      aria-label={t('Skills station display')}
      className="skills-display"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        change(mode === 'display' ? 'exit' : 'display');
      }}
    >
      {!owner.supervise || !filters ? (
        <div className="lean-body lean-stack" role="alert">
          <h2>{t('Station display cleared')}</h2>
          <p>
            {t('Access or the selected team changed. Stop sharing this screen before continuing.')}
          </p>
          <div className="lean-actions">
            <button type="button" onClick={close}>
              {t('Return to Skills')}
            </button>
          </div>
        </div>
      ) : mode === 'exit' ? (
        <div className="lean-body lean-stack">
          <h2>{t('Return to the private matrix?')}</h2>
          <p>
            {t('Stop sharing this screen first. The matrix shows names and individual results.')}
          </p>
          <div className="lean-actions">
            <button type="button" onClick={resume}>
              {t('Keep displaying')}
            </button>
            <button type="button" onClick={close}>
              {t('Return to matrix')}
            </button>
          </div>
        </div>
      ) : mode !== 'display' ? (
        <DisplayFilters
          filters={filters}
          options={mode}
          cancel={resume}
          apply={(next) => {
            apply(next);
            resume();
          }}
        />
      ) : active ? (
        <LiveDisplay
          owner={owner}
          filters={filters}
          appearance={appearance}
          close={() => change('exit')}
          edit={change}
        />
      ) : (
        <p role="status">{t('Station display paused.')}</p>
      )}
    </dialog>
  );
}
