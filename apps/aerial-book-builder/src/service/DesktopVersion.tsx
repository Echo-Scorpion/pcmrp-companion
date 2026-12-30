import { useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  History,
  Info,
  RefreshCw,
  X,
} from 'lucide-react';
import { ChangeHistory } from './ChangeHistory';
import { sidecarCall } from '../hooks/useSidecar';
import { readDesktopUpdate } from './desktopUpdate';
import { readOpenWindows, returnToWindow, type UpdateWindow } from './updateWindows';
import { UpdateWindowList } from './UpdateWindowList';
import './desktopVersion.css';

const messages = {
  current: 'Up to date',
  installed: 'Update installed',
  ahead: 'Newer than the published release',
  waiting: 'Update downloaded',
  unchecked: 'Waiting for the first check',
  unpublished: 'No release published on this channel',
  failed: 'Last update check failed',
};

export function DesktopVersion({
  version,
  preview = false,
}: {
  version: string;
  preview?: boolean;
}) {
  const id = useId();
  const request = useRef(0);
  const opener = useRef<HTMLButtonElement>(null);
  const updates = useRef<HTMLElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [info, setInfo] = useState<ReturnType<typeof readDesktopUpdate>>();
  const [reading, setReading] = useState(false);
  const [windows, setWindows] = useState<UpdateWindow[] | null>(null);
  const [focusFailed, setFocusFailed] = useState(false);
  const pending = info === undefined;
  async function load() {
    const current = ++request.current;
    setWindows(null);
    setFocusFailed(false);
    setReading(true);
    const result = await sidecarCall<unknown>('service.desktop.update-status')
      .then(readDesktopUpdate)
      .catch(() => null);
    if (current === request.current) {
      setInfo(result);
      setReading(false);
      if (result?.state === 'waiting') {
        const open = await readOpenWindows();
        if (current === request.current) setWindows(open);
      }
    }
  }
  async function focus(entry: UpdateWindow) {
    const current = request.current;
    const returned = await returnToWindow(entry);
    if (current === request.current) setFocusFailed(!returned);
  }
  const state = info?.state;
  const Icon =
    state === 'current' || state === 'installed'
      ? CheckCircle2
      : state === 'waiting'
        ? Download
        : pending || state === 'unchecked'
          ? Clock3
          : Info;
  return (
    <>
      <button
        type="button"
        ref={opener}
        popoverTarget={id}
        className="desktop-version"
        aria-label={`Companion version ${version}, ${preview ? 'local preview' : 'automatic updates'}`}
        title={preview ? 'About the local preview' : 'Version and automatic updates'}
      >
        v{version}
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <section
        id={id}
        ref={updates}
        className="desktop-updates"
        popover="auto"
        role="dialog"
        aria-labelledby={id + '-title'}
        onToggle={(event) => {
          if (preview) return;
          if (event.newState === 'open') void load();
          else {
            request.current++;
            setReading(false);
            setInfo(undefined);
          }
        }}
      >
        <header>
          <h2 id={id + '-title'}>{preview ? 'Companion preview' : 'Companion updates'}</h2>
          <button
            type="button"
            popoverTarget={id}
            popoverTargetAction="hide"
            aria-label="Close updates"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        {preview ? (
          <>
            <dl>
              <dt>Running version</dt>
              <dd>{version}</dd>
            </dl>
            <p>
              Automatic updates are off for this preview. Your regular Companion installation keeps
              its update channel and company data.
            </p>
          </>
        ) : (
          <>
            <div className="desktop-update-state" data-state={state} aria-live="polite">
              <Icon size={17} aria-hidden="true" />
              {pending
                ? 'Reading update status…'
                : state
                  ? messages[state]
                  : 'Update status unavailable'}
            </div>
            <dl>
              <dt>Running version</dt>
              <dd>{version}</dd>
              {info && (
                <>
                  {info.targetVersion && (
                    <>
                      <dt>Downloaded version</dt>
                      <dd>{info.targetVersion}</dd>
                    </>
                  )}
                  <dt>Update channel</dt>
                  <dd>{info.channel === 'candidate' ? 'Trial' : 'Stable'}</dd>
                  {info.checkedUtc && (
                    <>
                      <dt>Last check</dt>
                      <dd>
                        <time dateTime={info.checkedUtc}>
                          {new Date(info.checkedUtc).toLocaleString(undefined, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </time>
                      </dd>
                    </>
                  )}
                </>
              )}
            </dl>
            {state === 'waiting' && windows && (
              <UpdateWindowList windows={windows} onReturn={focus} />
            )}
            {state === 'waiting' && focusFailed && (
              <p role="status">
                Could not return to that window. Refresh status or use the Windows taskbar.
              </p>
            )}
            <p>
              {state === 'waiting'
                ? 'Save your work and close all Companion windows, including UTEM-Practice. Windows will check the download again before installing.'
                : info === null
                  ? 'This computer has no readable update record. If this continues, ask your administrator to check the installation.'
                  : state === 'failed'
                    ? 'Connect to the office network. Windows will retry automatically the next time it checks for updates.'
                    : 'Windows checks at sign-in and every 15 minutes. Updates install when all Companion windows are closed.'}
            </p>
            <button
              type="button"
              title="Read the latest update result on this computer"
              aria-disabled={pending || reading}
              aria-busy={reading}
              onClick={() => {
                if (!pending && !reading) void load();
              }}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Refresh status
            </button>
          </>
        )}
        <button
          type="button"
          className="desktop-open-changes"
          aria-haspopup="dialog"
          onClick={() => {
            updates.current?.hidePopover();
            opener.current?.focus({ preventScroll: true });
            setHistoryOpen(true);
          }}
        >
          <History size={15} aria-hidden="true" />
          What's new
        </button>
      </section>
      {historyOpen && <ChangeHistory version={version} onDismiss={() => setHistoryOpen(false)} />}
    </>
  );
}
